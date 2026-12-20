# 13. Space owners and members

Part 2 of 5 of [multi-user](README.md#multi-user). Needs plan 12.

## Goal

Every space has an owner and members. A user sees only the spaces they own or are a member of. A member
can read, or read and write. The server enforces this on every browser route, in search, in the trash and
in the statistics. This plan is server only. The dialogs come in plan 15.

Today every route in `api.ts` calls `PageService` directly, and whoever is logged in can do everything.

## The model

| You are | You can |
|---|---|
| Not a member | Nothing. The space does not exist for you |
| Member, read | Read pages and their history, and search them |
| Member, write | Also create, edit, move, restore versions, use the trash and upload |
| Owner | Everything a writer can, and rename the space, delete it, manage its members and hand it over |

- **Every user can create a space** and owns it.
- **The owner is the user who created the space.** There is exactly one. Owner is not a third member
  level: it is a column on the space.
- **The global role plays no part here.** An admin sees no space they were not given.

The owner and the member rows of one user become the `Access` value that AI logins already use
(`src/shared/access.ts`): `{ default: 'none', spaces: { '3': 'write', '7': 'read' } }`. The same guard then
serves people and AIs.

## Decisions

- **Hidden means nonexistent**, as for AIs: 404, also by an old address or an id. A space you can read
  but not change answers 403 with a sentence that says so.
- **One guard for people and AIs.** `GuardedWiki` grows the methods the browser needs. A second class
  would repeat every check.
- **Statistics are per user**: content from the spaces you can read, activity from your own searches and
  your own AI logins. Global statistics would show an admin other people's page names and queries.
- **Uploads stay reachable by any logged-in user who has the link.** File ids are random UUIDs and files
  are not tied to a page. See *Limits*.
- **Space addresses stay global.** Two users may both have a space named *Notes*; the second gets the
  address `notes-2`. See *Limits*.

## Steps

### 1. Database

In `001_initial`, a column in `spaces` and a new table after it:

```sql
owner_id integer NOT NULL REFERENCES users (id),

CREATE TABLE space_members (
  space_id integer NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  user_id  integer NOT NULL REFERENCES users (id)  ON DELETE CASCADE,
  level    text    NOT NULL CHECK (level IN ('read', 'write')),
  PRIMARY KEY (space_id, user_id)
);
CREATE INDEX space_members_user_idx ON space_members (user_id);
```

`owner_id` has no `ON DELETE`: deleting a user who owns spaces must fail in the database too. Plan 16
hands the spaces over first. The owner has no row in `space_members`.

### 2. Spaces and their members

Create `src/server/spaces.ts`:

```ts
export type Member = { userId: number; username: string; level: 'read' | 'write' }
export type SpaceMembers = { owner: { userId: number; username: string }; members: Member[] }

/** What a user can reach: write for spaces they own, the member level for the rest. */
export async function accessFor(sql, userId: number): Promise<Access>

export async function listMembers(sql, spaceId): Promise<SpaceMembers>
export async function setMember(sql, spaceId, userId, level: 'read' | 'write'): Promise<void>  // upsert
export async function removeMember(sql, spaceId, userId): Promise<void>
/** The old owner stays as a member with write access. */
export async function transferSpace(sql, spaceId, toUserId): Promise<void>
```

- `accessFor` is one query: owned spaces as `write`, `UNION ALL` the member rows.
- `setMember` refuses the owner (`InvalidError`) and an unknown user (`NotFoundError`).
- `transferSpace` runs in one transaction: set `owner_id`, delete the new owner's member row, insert the
  old owner as `write`.

`PageService.createSpace(name, ownerId: number)`: the owner is required, so no caller can forget it.
`Space` gets `ownerId`. Remove `position` from `updateSpace` and from `PATCH /api/spaces/:id`: nothing in
the app uses it, and one user reordering a global list would reorder it for everyone.

### 3. The guard

`src/server/access.ts`. `GuardedWiki.open` takes what differs between a person and an AI:

```ts
static async open(pages: PageService, who: {
  access: Access
  /** Owns the spaces this login creates. */
  userId: number
  canCreateSpaces: boolean
  /** Ends the message when a write is refused, such as "Ask the space's owner for write access." */
  ask: string
}): Promise<GuardedWiki>
```

- `canCreateSpaces` is no longer read from `access.default`, which is `'none'` for every user.
- `createSpace` passes `userId` on and adds the new space to `access.spaces` as `write` for the rest of
  the request.
- The texts in `AccessError` use `who.ask` in place of the `ASK_OWNER` constant.

Add the methods the browser API needs, each with the same pattern as the existing ones (load the row
again, check where it is now):

| Method | Needs |
|---|---|
| `getPage(id)`, `getVersion(id)`, `listPages(spaceId?)` | read |
| `listTrash()` | read. Only items in readable spaces |
| `restorePage(id)`, `purgePage(id)` | write in the page's space |
| `emptyTrash()` | Deletes only in spaces the login can write |

`PageService`: `listTrash(spaceIds)` and `emptyTrash(spaceIds)` take the filter and apply it in SQL.
`getPage(id, { trashed: true })` already exists for the trash checks.

`createPage` and `movePage` on the guard must pass `position` through, which the browser sends and the
tools do not.

### 4. The browser API

`api.ts` becomes `apiRoutes(services)`. One helper builds the guard for the request:

```ts
const wikiFor = async (c) => GuardedWiki.open(pages, {
  access: await accessFor(sql, c.var.user.id),
  userId: c.var.user.id,
  canCreateSpaces: true,
  ask: "Ask the space's owner for write access.",
})
```

- **Every page, version and trash route calls the guard.** After this step `api.ts` does not import
  `PageService` methods at all, except through the guard and the owner routes below.
- `GET /api/spaces` returns each readable space with `level: 'read' | 'write'` and `owner: boolean`, so
  the app knows what to offer.
- Owner routes check `space.ownerId === user.id` in one helper, `ownedSpace(c)`, which answers 404 for a
  hidden space and 403 for a visible one:

| Route | Body |
|---|---|
| `PATCH /api/spaces/:id` | `{ name }` |
| `DELETE /api/spaces/:id` | |
| `GET /api/spaces/:id/members` | Readable by every member, so they can see who else is in the space |
| `PUT /api/spaces/:id/members/:userId` | `{ level }` |
| `DELETE /api/spaces/:id/members/:userId` | The owner, or the member themselves (leaving a space) |
| `POST /api/spaces/:id/owner` | `{ userId }` |

- `GET /api/users/names` returns `[{ id, username }]` for every user, to any logged-in user. The members
  dialog needs it to offer names. It reveals who has an account, nothing else.
- `POST /api/files` needs write access to at least one space. A user who can only read has nothing to
  put an upload into.
- `app.ts`: `errorStatus` maps `AccessError` to 403.

### 5. Search

`searchRoutes` passes `wiki.readable` to `searchPages`, which has the `spaceIds` parameter since plan 7.
An empty list finds nothing.

### 6. Statistics

`collectStats(sql, thresholds, days, staleDays, scope: { userId: number; spaceIds: number[] })`:

- Add `AND user_id = ${scope.userId}` to the six queries on `events`.
- Add `AND p.space_id = ANY(${scope.spaceIds})` to the page queries: totals, per space, stale, largest,
  the index status and the path list. Count versions through a join on those pages.
- `files`, `file_bytes` and `database_bytes` are sizes of the whole install. Return them only when the
  user is an admin, `null` otherwise, and hide those tiles in `Stats.tsx` when they are `null`.

`events.user_id` is required since plan 12. Until plan 14 gives tokens and clients a user, the MCP
handler records tool calls under the first admin, the only user there is. Mark that line with a comment
naming plan 14, which removes it.

### 7. README

- **Reference → The wiki**: owners, members and the two levels.
- **Security**: a section *What a user can reach*, with the limits below.

## Tests

`spaces.test.ts`: `accessFor` for an owner, a reader, a writer and a stranger. Setting the owner as a
member fails. A transfer leaves the old owner with write access and exactly one owner.

`access.test.ts`: the new guard methods against none, read and write, like the existing table of cases.

`app.test.ts`, with users *anna* (owner of *Open*), *ben* (reads *Open*, writes *Shared*) and *cara* (no
spaces), each with a session:

- **Run every `/api` route as each of the three.** Build the list from the routes of the Hono app and
  fail if a route has no case, so a new route cannot be added without a decision.
- *cara* gets exactly the same answer for a page in *Open* as for a missing page: by path, old path and
  id, for versions too.
- *ben* cannot save, move, trash or restore in *Open* (403), and the page is unchanged afterwards.
- Moving from *Shared* into *Open* fails for *ben*.
- *ben* cannot rename, delete or share *Open*, and can leave it. After leaving it is gone for him.
- Search as *cara* finds nothing, also for a unique word on a page in *Open*.
- The trash lists and empties only what the user can write. *anna*'s trashed page survives *ben*'s
  *Empty trash*.
- Statistics as *cara* count no pages and none of *anna*'s searches.
- A space created by *ben* is owned by *ben* and invisible to *anna*, the admin.

`search.test.ts` already covers the filter.

## Done when

- [ ] `git grep -n "pages\.\(get\|save\|move\|trash\|restore\|purge\|list\|create\|resolve\)" src/server/api.ts`
      finds no direct call to the page service.
- [ ] A second user created with `createUser` sees an empty wiki.
- [ ] For the admin, who owns every space they create, the app works as before.
- [ ] `bun run check` and `bun run e2e` pass.

## Limits to document

- A link to an upload works for every logged-in user. Someone removed from a space who kept such a link
  can still open the file.
- Space addresses are shared. If your new space *Notes* gets the address `notes-2`, you learn that a
  space with the address `notes` exists somewhere.
- If a page you can read links to a page in a space you cannot, you see the link's text and address.
- What someone has read, they have read. Removing a member does not take it back.

## Not included

Permissions for single pages, groups of users, public or link sharing, and a level between read and
write (such as commenting).
