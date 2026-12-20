# 14. AI logins per user

Part 3 of 5 of [multi-user](README.md#multi-user). Needs plans 12 and 13.

## Goal

Each user connects their own AIs. A named token or an approved OAuth client belongs to the user who
created or approved it, and it can never do more than that user.

Today tokens and OAuth clients belong to nobody. The settings list all of them, and an AI's access is
checked only against its own `access` value.

## Decisions

- **An AI's access is the smaller of two**: what its user can reach, and what the user set for the AI.
  Both are read on every call. Removing a user from a space therefore removes their AIs at once.
- **The stored AI access keeps its meaning.** `{ default: 'write', spaces: {} }` now reads as *everything
  I can do*.
- **An AI appears in the history as `Claude (jannis)`**: its name, then its user. Two users can both have
  a *Claude* in a shared space and stay apart.
- **A space an AI creates belongs to its user.**
- **Token names are unique per user**, not across the install.
- **An OAuth client approved by one user cannot be approved by another.** Each connection registers its
  own client, so this only happens when someone reuses a link.

## Steps

### 1. Database

In `001_initial`:

```sql
-- tokens: the name is unique per user, so drop UNIQUE from the name column.
user_id integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
UNIQUE (user_id, name)

-- oauth_clients: NULL until a user approves the client. Anyone can register one.
user_id integer REFERENCES users (id) ON DELETE CASCADE,
```

Deleting a user deletes their tokens and clients, and through the existing cascade the OAuth tokens of
those clients.

Remove the line from plan 13 that records tool calls under the first admin.

### 2. Combining the two

`src/shared/access.ts`:

```ts
/** The lower of two levels per space. `user` lists every space the user can reach. */
export function limitAccess(user: Access, login: Access): Access
```

For each space in `user.spaces`, take the lower of the user's level and `levelFor(login, id)`. Leave out
spaces that end at `none`. The default of the result is always `'none'`.

### 3. Who is calling

`tokens.ts`: `AiLogin` becomes `{ name: string; access: Access; user: User }`. `verifyToken` and
`verifyAccessToken` join `users`. The inner join also keeps out a client nobody approved.

`mcp.ts`, in the `/mcp` handler:

```ts
const userAccess = await accessFor(sql, login.user.id)
const wiki = await GuardedWiki.open(services.pages, {
  access: limitAccess(userAccess, login.access),
  userId: login.user.id,
  canCreateSpaces: login.access.default === 'write',
  ask: 'Your user can allow it in Athena under Settings → AI access.',
})
const actor = { name: `${login.name} (${login.user.username})`, kind: 'ai' }
```

`canCreateSpaces` keeps today's rule: a new space would fall under the AI's default level.

`recordEvent` in `tools.ts` gets `userId: login.user.id`, so each user's statistics show their own AIs
(plan 13). Add it to `ToolContext`.

### 4. Conversations and Inbox

`GuardedWiki.ensureSpace` finds the space with `pages.resolve(slugify(name))`, across all spaces. With
several users that is wrong twice: it would find another user's *Conversations*, and its error message
would confirm that the space exists.

Change it to look only at what the **user** can reach, before the AI's own limit:

1. Among the user's spaces with that name, prefer one the user owns, then the oldest.
2. Found and the AI can write it: use it.
3. Found and the AI cannot write it: `AccessError`, as today. The user knows the space exists.
4. Not found: `createSpace`. The user gets their own *Conversations*, with the address
   `conversations-2` if the plain one is taken.

For step 1 the guard needs the user's access next to the limited one: add `userAccess?: Access` to
`open`, defaulting to `access`.

### 5. Texts for the AI

`tools.ts` says *the owner* in ten places, meaning the one human. Replace it:

- In the instructions and in `instructionsFor`: *your user*.
- For the trash (`delete_page` and its note): *Someone with write access to the space can restore it in
  the app.*

### 6. Settings API

`aiAccessRoutes` in `mcp.ts`: every function takes the user id and filters by it.

| Function | Change |
|---|---|
| `listTokens`, `listClients` | `WHERE user_id = …` |
| `createToken` | Stores `user_id`. The name clash is checked per user |
| `updateToken`, `deleteToken`, `updateClient`, `deleteClient` | `AND user_id = …`. Another user's login answers 404 |

`checkAccess` drops entries for spaces that do not exist. It should also drop entries for spaces the
user cannot reach, so nobody stores a level for a space they have never seen: pass the user's `Access`.

### 7. The approval page

`oauth.ts`:

- `GET /authorize`: list only the user's spaces (`GuardedWiki.listSpaces()` for the user) in the form.
  If `client.user_id` is set and is not this user, show an error page:
  *This connection belongs to another user. Start it again from the AI.*
- `POST /authorize`: the same check, then store `user_id` with the name and access in the transaction
  that creates the code.
- `nameInUse` looks only at this user's logins.
- `error_description: 'The owner declined.'` becomes *The user declined.*

### 8. Browser

`Settings.tsx` needs no structural change: the lists now hold only your own logins. Change the
introduction to say that an AI can reach at most what you can. `AiLoginDialog` gets the spaces from the
workspace, which are already only yours.

### 9. README

- **Connect your AI** and **Names and permissions**: logins are per user, the `Name (user)` form in the
  history, and the rule of the smaller access.
- **Security → What an AI can reach**: an AI is bounded by its user on every call.

## Tests

`access.test.ts`: `limitAccess` for every pair of levels, for a space only the login names, and for a
login with full access under a user with one read-only space.

`tools.test.ts`, with users *anna* and *ben* and one full-access token each:

- *ben*'s token sees only *ben*'s spaces: list, search by keyword and by meaning, statistics, history.
  Put a unique word in a page of *anna* and look for it in the raw text of every answer.
- *ben* reads *Open*: his full-access token cannot write there, and the write tools still work in his
  own space.
- Removing *ben* from *Open* applies to the next call of his connected client.
- `save_conversation` for *ben* while *anna* owns a *Conversations*: *ben* gets his own space, and the
  answer does not contain *anna*'s.
- A space created through `create_space` is owned by the token's user.
- The history shows `Cursor (ben)`.
- A token whose user was deleted answers 401.

`oauth.test.ts`:

- Approving stores the user. The settings of another user do not list the client.
- A second user opening `/authorize` for an approved client gets the error page and no code.
- The form offers only the approving user's spaces.

Settings API: two users can each have a token named *Cursor*. One user cannot edit or delete the
other's token (404).

## Done when

- [ ] No answer to an AI names a space its user cannot reach.
- [ ] `git grep -n "the owner\|The owner" src/server/tools.ts` finds nothing.
- [ ] `bun run check` and `bun run e2e` pass.

## Not included

AI logins that belong to a space rather than a user, an admin view of everyone's AI logins, and an
expiry date for tokens.
