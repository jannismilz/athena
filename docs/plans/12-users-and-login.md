# 12. Users and login

Part 1 of 5 of [multi-user](README.md#multi-user). Read the shared decisions there first.

## Goal

Athena has users. You log in with a username and a password. The first admin comes from `.env`, and
there is no way to register. Every change in the history carries the username of who made it.

After this plan there is still only one user, the admin, and everything else works as before. Other
users can only be created by code (`createUser`), which the tests of plans 13 to 15 use. The dashboard
that creates them comes last, in plan 16.

Today there is one password, `WIKI_PASSWORD`, compared in `Auth.check`, and one human actor,
`OWNER = { name: 'You', kind: 'human' }`, hard-coded in `api.ts` and `search.ts`.

## Decisions

- **Passwords are hashed with `Bun.password`** (argon2id). It is built in, so there is no new dependency.
- **Sessions stay stateless signed cookies**, now `userId.expires.nonce.mac`. The key is
  `HMAC(session_secret, user.password_hash)`. Changing a password therefore ends that user's sessions,
  deleting a user ends them at once, and a restart ends none. The cost is one query per request to load
  the user, which the role check needs anyway.
- **`ADMIN_USERNAME` and `ADMIN_PASSWORD` are only read while the users table is empty.** After that
  they are ignored and can be removed from `.env`. `WIKI_PASSWORD` is removed without a fallback: v2 has
  not been released.
- **Nothing is carried over from before users existed.** v2 runs nowhere yet, so the schema changes go
  straight into `001_initial` and a development database is created again. See the
  [note on migrations](README.md#no-data-to-carry-over).
- **Passwords need at least 12 characters**, for the admin in `.env` and for every user. One constant,
  `MIN_PASSWORD_LENGTH`. (Today's 16 guarded the whole wiki with a single password.)
- **Usernames** are 2 to 32 characters from `a-z A-Z 0-9 . _ -`, unique without regard to case, and
  **cannot be changed**. The history stores names as text, so a rename would split one person in two.
- **The rate limiter keeps counting per address, not per username.** Otherwise anyone could lock a
  colleague out by guessing their name.
- **A wrong username and a wrong password give the same answer in the same time.** For an unknown
  username, verify against a fixed dummy hash.
- **A locked-out admin is rescued on the server**: `bun run reset-password <username>`.

## Steps

### 1. Database

In `001_initial`, before `spaces`:

```sql
CREATE TABLE users (
  id            serial PRIMARY KEY,
  username      text        NOT NULL,
  password_hash text        NOT NULL,
  role          text        NOT NULL CHECK (role IN ('admin', 'member')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);
CREATE UNIQUE INDEX users_username_idx ON users (lower(username));

```

And in `events`, a column for per-user statistics (plan 13). A deleted user's activity goes with them:

```sql
user_id integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
```

### 2. Users

Create `src/server/users.ts`:

```ts
export type Role = 'admin' | 'member'
export type User = { id: number; username: string; role: Role }

export const MIN_PASSWORD_LENGTH = 12
export function cleanUsername(raw: string): string        // InvalidError with the rule
export function checkPassword(raw: string): string        // InvalidError when too short

export async function createUser(sql, input: { username; password; role }): Promise<User>
export async function setPassword(sql, userId: number, password: string): Promise<void>
/** Creates the first admin when there is no user yet. */
export async function ensureFirstAdmin(sql, env: { username?: string; password?: string }): Promise<void>
```

- `createUser` answers a taken name (unique index, code `23505`) with
  `InvalidError('A user named "…" already exists.')`.
- `ensureFirstAdmin` does nothing when a user exists. Otherwise, in one transaction with the migration
  lock id from `db.ts` (two instances starting together must not both create an admin):
  1. Fail with a readable message if `ADMIN_PASSWORD` is missing or too short.
  2. Create the admin. `ADMIN_USERNAME` defaults to `admin`.

Delete `OWNER` from `pages.ts`. `Actor` stays `{ name, kind }`. A human actor is built in one place:
`const actorOf = (user: User): Actor => ({ name: user.username, kind: 'human' })`.

The version merge in `PageService.write` matches on `author = actor.name`, so each user's quick edits
merge only with their own. Nothing to change there.

### 3. Configuration

`src/server/config.ts`: remove `WIKI_PASSWORD`. Add `ADMIN_USERNAME` (optional, default `admin`) and
`ADMIN_PASSWORD` (optional). They cannot be required in the schema, because a running install does not
need them. `main.ts` calls `ensureFirstAdmin` after `migrate` and exits with its message on failure.

Also update `.env.example`, `docker-compose.yml` (`ADMIN_USERNAME: ${ADMIN_USERNAME:-admin}`,
`ADMIN_PASSWORD: ${ADMIN_PASSWORD:-}`), `.github/workflows/ci.yml`, `playwright.config.ts`,
`scripts/screenshots.ts` and `website/index.html`.

### 4. Login and sessions

`src/server/auth.ts`:

- `Auth.create(sql, { publicUrl, trustProxy })`: no password. Keep the `session_secret` setting.
- `mintSession(user: { id; passwordHash })` and
  `verifySession(value): Promise<User | null>`: parse the user id, load the row, check the signature with
  that user's key, then the expiry. A missing user is `null`.
- `attempt(ip, username, password)`: the rate limiter as it is, then look the user up by
  `lower(username)` and call `Bun.password.verify`. On success return the user and set `last_login_at`.
- `requireLogin()` stores the user: `c.set('user', user)`. Type it once
  (`type Env = { Variables: { user: User } }`) and use that type for the Hono apps behind the login.
- `requireAdmin()`: 403 `Only an admin can do this.` unless `role === 'admin'`. Used in plan 16.
- The login page gets a `username` field before the password
  (`autocomplete="username" autofocus required`). Errors say *Wrong username or password.*

`oauth.ts` calls `auth.isLoggedIn(c)` in three places. Replace it with `await auth.user(c)`. The signed
grant uses the raw cookie value and needs no change.

### 5. Who you are, and your password

`api.ts`:

- `GET /api/session` answers `{ user: { id, username, role } }`.
- `POST /api/session/password` with `{ current, next }`: verify `current` (400 when wrong), call
  `setPassword`, and start a new session in the same response so this browser stays logged in. Every
  other browser of the user is logged out.
- Replace `OWNER` with `actorOf(c.var.user)` in the three page routes.

`search.ts`: record the search with the username and `userId`. `events.ts`: `EventInput` gets `userId`.

### 6. Browser

- `App.tsx` loads `/api/session` with the spaces and puts `user` into the workspace context.
- `PageView.tsx` line 264 compares `conflict.updatedBy === 'You'`. Compare with `user.username`.
- `Settings.tsx`: the *Session* section shows *Logged in as …* and gets a **Change password** dialog
  (current, new, repeat). Errors stay in the dialog.

### 7. AI names

`cleanAiName` in `access.ts` and `actorFromClient` in `oauth.ts` refuse the name *You*. Remove both
checks and their tests. Plan 14 makes a clash impossible: an AI is recorded as `Claude (jannis)`, and a
username cannot contain a space or a bracket.

### 8. Reset script

`scripts/reset-password.ts`, as `bun run reset-password <username>`: connects with `DATABASE_URL`, sets a
random 20-character password, prints it once, and exits 1 for an unknown user. In Docker:
`docker compose exec athena bun run reset-password admin`. Check that the `Dockerfile` copies `scripts/`.

### 9. README

- **Install** and **Configuration**: the two new variables, and that they only matter on first start.
- **Security → Your login**: users instead of one password, argon2id, what ends a session, the reset
  command.

## Tests

`users.test.ts`:

- Username rules, the password minimum, a taken name in another case.
- `ensureFirstAdmin`: creates the admin once, does nothing on a second call, and fails without a
  password or with one that is too short.

`auth.test.ts`:

- Login with the right and wrong username and password. The same message for both mistakes.
- A session of user A is not valid for B. Changing A's password ends A's sessions and not B's.
  Deleting a user ends theirs. A new `Auth` on the same database keeps sessions valid.
- The lock still applies per address, also with the right password.

`app.test.ts`: `/api/session` returns the user. Changing the password needs the current one, keeps this
session and ends an older cookie. A page saved through the API has the username as author.

`tests/e2e/helpers.ts`: `login(page, { username, password })`, defaulting to the admin from the config.

## Done when

- [ ] A fresh install starts with `ADMIN_USERNAME` and `ADMIN_PASSWORD` and lets that user in.
- [ ] `git grep -n "OWNER\|WIKI_PASSWORD" src` finds nothing.
- [ ] `bun run check` and `bun run e2e` pass.

## Not included

Email addresses, password reset by mail, two-factor login, single sign-on, renaming a user, and a list of
active sessions.
