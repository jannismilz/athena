# 7. AI names and permissions

## Goal

When you connect an AI, you give it a name and decide which spaces it can read and write. You can change
both later in the settings. Named tokens work the same way.

Today every AI login has full access. An OAuth client's name is decided at registration
(`actorFromClient`) and cannot be changed.

## The model

One default level, and exceptions per space.

| Level | The AI can |
|---|---|
| No access | Nothing. The space does not exist for it |
| Read | Search and read pages and their history |
| Read and write | Also create, edit, move, restore versions and move pages to the trash |

```ts
type Level = 'none' | 'read' | 'write'
/** Keys of `spaces` are space ids. A space without an entry uses the default. */
type Access = { default: Level; spaces: Record<string, Level> }
```

Example: read everything, write in Work, never see Private:
`{ default: 'read', spaces: { '1': 'write', '4': 'none' } }`.

Rules that follow from it:

- **New spaces use the default.**
- **Creating a space needs the default *Read and write***, because the new space would fall under it.
- **Moving a page needs write access on both sides.**
- **Deleting is part of writing.** AIs can only move pages to the trash, and only you can empty it.
- An explicit entry stays when the default changes, even if both have the same value.

## Decisions

- **Permissions belong to the login, not to the OAuth scope.** The scope stays `wiki`. Changes then work at
  once, without connecting again, and clients cannot ask for more.
- **Existing logins keep full access.** The approval page also preselects *Read and write*, as today. It is
  one constant, `FULL_ACCESS`, used as the starting value.
- **Hidden means nonexistent.** An AI gets the same answer for a hidden page as for a missing one, also
  through old addresses and page ids.
- **History keeps old names.** It records who made a change under the name they had then.
- **Two clients may share a name.** Claude registers again each time you reconnect it, and it should stay
  "Claude". The approval page points out a name that is in use. Token names stay unique.

## Steps

### 1. Database

Add a migration, `004_ai_permissions` or the next free number:

```sql
-- What each AI login can do. Existing logins keep full access.
ALTER TABLE tokens ADD COLUMN access jsonb NOT NULL
  DEFAULT '{"default":"write","spaces":{}}'::jsonb;
ALTER TABLE oauth_clients ADD COLUMN access jsonb NOT NULL
  DEFAULT '{"default":"write","spaces":{}}'::jsonb;
```

Space ids are never reused, so an entry for a deleted space is harmless.

### 2. Shared logic

Create `src/shared/access.ts`, without imports from the server or the browser:

- The types, `LEVELS`, `LEVEL_LABELS` and `FULL_ACCESS`.
- `levelFor(access, spaceId): Level`.
- `describeAccess(access, spaces): string` for the settings: *Read and write everywhere*, or
  *Read everywhere, except: Work (read and write), Private (no access)*.

Create `src/server/access.ts`:

- `accessSchema` (zod, strict) and `readAccess(value: unknown): Access`. **If the stored value is invalid,
  return no access** and log a warning. Never fall back to full access.
- `checkAccess(sql, input): Promise<Access>` for writes: validates and drops entries for spaces that do not
  exist.
- `cleanAiName(name)`: the checks that are in `createToken` today (not empty, at most 60 characters, not
  *You*). `createToken`, renaming and the approval page all use it.

### 3. One guarded view of the wiki

This is the core. Tools must not be able to forget a check, so they no longer get `PageService`.

In `src/server/access.ts`:

```ts
/** The AI may not do this, in a space it can see. The message is for the AI. */
export class AccessError extends Error {}

/**
 * The page service as one AI login may use it. The MCP tools get only this, so no tool can skip a
 * check. What the login cannot read does not exist here.
 */
export class GuardedWiki {
  static async open(pages: PageService, access: Access): Promise<GuardedWiki>

  /** Ids of the spaces the login can read, for filters in SQL. */
  readonly readable: number[]
  readonly canWriteSomewhere: boolean
  readonly canCreateSpaces: boolean

  listSpaces(): Promise<Space[]>
  listPages(): Promise<PageSummary[]>
  resolve(input: string): Promise<Resolved | null>
  listVersions(page: Page): Promise<VersionSummary[]>
  createSpace(name: string): Promise<Space>
  ensureSpace(name: string): Promise<Space>
  createPage(input: …, actor: Actor): Promise<Page>
  savePage(page: Page, change: …, actor: Actor): Promise<Page>
  movePage(page: Page, target: …): Promise<Page>
  trashPage(page: Page): Promise<number>
  restoreVersion(page: Page, versionId: number, actor: Actor): Promise<Page>
}
```

- `open` loads the spaces once per request and works out the three properties from spaces that exist.
- `resolve` returns `null` for a page or space the login cannot read. The check comes **after** resolving,
  on `page.spaceId`, so old addresses, URLs and ids are covered.
- Each write loads the page again by id and checks its current space, rather than trusting the object it
  was given.
- `createPage` with a `parentId` checks the space of the parent.
- `movePage` checks the page's space and the target's space.
- `ensureSpace` (for *Conversations* and *Inbox*) looks the space up **without** the filter:
  - it exists and is writable: return it,
  - it exists but is not writable: `AccessError`, or the code would create *Conversations 2*,
  - it does not exist: `createSpace`, with its own check.

Messages say what to do next, for example: *You can read "Home", but not change it. The owner can allow it
in Athena under Settings → AI access.* For spaces the AI cannot read there is no `AccessError`, only *not
found*. The one exception is `ensureSpace`, since those two names are in the tool descriptions anyway.

**Accepted risk:** you could move a page to another space in the milliseconds between the check and the
write. The edit would still go through, under the AI's name in the history. A check inside every
transaction would complicate `PageService` for little gain.

### 4. Queries that bypass the page service

| Function | Change |
|---|---|
| `searchPages` in `search.ts` | New parameter `spaceIds: number[] \| null = null`, passed to both keyword searches and the vector search |
| `indexStatus` in `search.ts` | The same parameter, also for the count of chunks |
| `get_wiki_stats` in `tools.ts` | Filter the largest pages and the trash count |

Filter inside the SQL, not afterwards:

```ts
${spaceIds ? sql`AND p.space_id = ANY(${spaceIds}::int[])` : sql``}
```

Filtering the results later would return too few hits, and `keywordHits` and `bestSimilarity` would reveal
hidden pages. `null` means no filter and is only for your own search. An empty list must find nothing.

### 5. Tools

`src/server/tools.ts`:

- `ToolContext` becomes `{ config, sql, search, wiki: GuardedWiki, actor }`. `search` is a function already
  bound to `wiki.readable`. There is no `services.pages` left to call by mistake.
- Register write tools only if `wiki.canWriteSomewhere`, and `create_space` only if `wiki.canCreateSpaces`.
  Use `annotations.readOnlyHint` to tell them apart, so a new tool is sorted by itself.
- Not offering a tool is a convenience. The check in `GuardedWiki` is what protects.
- `isExpected` includes `AccessError`, so it is not logged as a server error.
- The instructions get a section when access is limited. It lists the writable and the read-only spaces by
  name and says if spaces cannot be created. **It never mentions hidden spaces.**

`src/server/mcp.ts`: `authenticate` returns `{ name, access } | null`. `verifyAccessToken` and `verifyToken`
return the same, read from the database on every request. A change therefore applies to the next call.

### 6. The approval page

`consentPage` in `src/server/oauth.ts`. It has no JavaScript, and its policy blocks scripts, so it uses plain
form fields:

- **Name**, prefilled with the client's name, `required maxlength="60"`.
- **Access to all spaces**: a select with the three levels.
- `<details>` **Set per space**: one select per space with *Same as above* and the three levels, named
  `space_<id>`. Open it when there are exceptions.
- A note if another approved client or token has the prefilled name.
- Keep showing what the client calls itself and where it returns to. The name you type does not prove who
  it is.

On submit:

- **Put Allow before Deny in the HTML** and swap them with `flex-direction: row-reverse`. Pressing Enter in a
  text field uses the first submit button, which is Deny today. Move `autofocus` from Allow to the name.
- Validate with `cleanAiName` and `checkAccess`. On an error, show the page again with the message and
  everything that was entered.
- A missing or unknown level is an error, never full access.
- Store `name`, `access` and `approved_at` in the transaction that creates the code.
- The signed `grant` stays as it is. The new fields are not secret and come from your own form.
- If the client was approved before, prefill its current name and access.

Add `select`, `label` and `details` to `STYLE` in `html.ts`, for both color schemes.

### 7. Settings

API in `mcp.ts`, behind the login like the rest:

| Route | Body |
|---|---|
| `POST /api/ai/tokens` | `{ name, access? }`. Without `access`: full access, as today |
| `PATCH /api/ai/tokens/:id` | `{ name?, access? }` |
| `PATCH /api/ai/clients/:id` | `{ name?, access? }`. Only approved clients, otherwise 404 |

`NamedToken` and `ConnectedClient` get `access`. A token name that is taken answers 400, also on rename.

Create `src/web/AiLoginDialog.tsx`, used for a new token and for editing tokens and clients:

- Name, default level, and a list of all spaces with the same choices as the approval page.
- In the space list, name the inherited level: *Default (Read)*.
- One sentence at the bottom with the result, from `describeAccess`.
- When editing a name: *Older changes keep the name they were made with.*
- Errors appear in the dialog, and it stays open.

`Settings.tsx`: **New token** opens it instead of the prompt. Each row shows `describeAccess` and gets an
**Edit** button.

### 8. README

- **Connect your AI:** replace *Every AI login has full access* with names and permissions.
- **Security:** the levels, that hidden spaces look nonexistent, and the limit below.

## Tests

`src/server/access.test.ts`:

- `levelFor` with the default and with exceptions. `readAccess` with broken values gives no access.
- `GuardedWiki`: every method against every level.

`tools.test.ts`, through a real MCP client, with spaces *Open* (write), *Library* (read) and *Secret* (none):

- **Run every tool against all three.** Build the list from `listTools()` of a full-access login and fail if
  a tool has no case. A new tool then cannot be added without a decision.
- *Secret* never appears in any answer: list, search by keyword and by meaning, statistics, structure,
  history. Put a unique word in its page and look for it in the raw text of every answer.
- A hidden page gives exactly the same message as a missing one, by path, old path, URL and id.
- Moving out of *Library* and moving into it both fail. The page does not move.
- A read-only login sees no write tools, and calling one by name still changes nothing.
- A change in the settings applies to the next call of a connected client.
- `save_conversation` when *Conversations* is read-only: a clear error, and no *Conversations 2*.
- A new space follows the default.
- The instructions do not contain the name of the hidden space.

`search.test.ts`: the filter with one space, with none, and that `limit` is still filled when many better
hits are hidden.

`oauth.test.ts`:

- Update the `decide` helper to send the new fields.
- The chosen name is the author in the history, and the chosen access applies.
- *You*, an empty name and an unknown level show the form again and create no code.
- A form without the access fields does not connect anything.
- `<script>` in the name is escaped on the page.
- Migrated rows have full access.

Browser test: create a token with *Read* as the default and one exception, reload, and edit it.

## Done when

- [ ] You can name an AI and set its access while connecting it, using only the keyboard.
- [ ] Both can be changed later and apply at once.
- [ ] `git grep "services.pages" src/server/tools.ts` finds nothing.
- [ ] Existing connections work as before.
- [ ] `bun run check` and `bun run e2e` pass.

## Limits to document

- If a page the AI can read links to a hidden page, the AI sees that link's text and address, since they
  are part of the text it can read.
- What an AI has already read, it has read. Removing access does not take it back.

## Not included

Permissions for single pages, an expiry date for tokens, a separate permission for deleting, and limits on
how many changes an AI can make.
