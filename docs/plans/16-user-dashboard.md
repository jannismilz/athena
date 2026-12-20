# 16. User dashboard

Part 5 of 5 of [multi-user](README.md#multi-user). Needs plans 12 to 15. This is the plan that lets a
second user exist, which is why it comes last.

## Goal

An admin creates, changes and deletes users on one page. It is the only way to get an account.

## What an admin can do

Create users, set their role, set a new password for them, and delete them. Nothing else. An admin
sees no space, page or AI login of another user.

## Decisions

- **The admin types the first password** and passes it on. There is no mail, and no invitation link to
  build and expire. The user changes it under *Settings* (plan 12).
- **There is always at least one admin.** The last one cannot be deleted or made a member.
- **You cannot delete yourself.** Another admin has to.
- **Deleting a user who owns spaces needs someone to take them.** The admin sees how many spaces, not
  which, and picks a user. This is the one place where an admin's choice touches spaces, and it is
  explicit. Without it a deleted user's spaces would have no owner and nobody could reach them.
- **A deleted user's name stays in the history.** Their AI logins and memberships go with them.

## Steps

### 1. Server

`src/server/users.ts` (from plan 12) gets:

```ts
export type UserRow = User & { createdAt: string; lastLoginAt: string | null; ownedSpaces: number }

export async function listUsers(sql): Promise<UserRow[]>
export async function updateUser(sql, id, change: { role?: Role; password?: string }): Promise<User>
/** Hands owned spaces to `transferTo` first. Fails if the user owns spaces and none is given. */
export async function deleteUser(sql, id, options: { actingUserId: number; transferTo?: number }): Promise<void>
```

- `updateUser` with a role that would leave no admin: `InvalidError('Athena needs at least one admin.')`.
  Count and change in one transaction, with `SELECT … FOR UPDATE` on the admins, so two admins demoting
  each other at the same moment cannot both succeed.
- `deleteUser` in one transaction: refuse yourself and the last admin, then call `transferSpace` from
  plan 13 for each owned space, then delete. `space_members` (including the row the transfer just made
  for the old owner), `tokens` and `oauth_clients` follow by cascade.
- A new password ends the user's sessions, through the session key from plan 12.

Routes in a new `userRoutes(services)`, mounted under `/api` behind `auth.requireAdmin()`:

| Route | Body |
|---|---|
| `GET /api/users` | |
| `POST /api/users` | `{ username, password, role }` |
| `PATCH /api/users/:id` | `{ role?, password? }` |
| `DELETE /api/users/:id` | `{ transferTo? }` |

`GET /api/users/names` from plan 13 stays open to every user. Mount it before the admin check.

### 2. Browser

Create `src/web/Users.tsx` at `/users`, in the style of `Settings.tsx` (`plain-page`, `list`, `list-row`):

- One row per user: username, role, *created …*, *last login …* or *never logged in*.
- **New user**: a dialog with username, password, repeat password and role. *Member* is preselected. The
  rules for names and passwords are stated under the fields.
- **Edit**: role, and an optional new password. When the row is yourself, the role select is disabled if
  you are the last admin.
- **Delete**: a confirmation. If the user owns spaces it says *ben owns 3 spaces. Hand them to:* with a
  select of the other users, and deleting is disabled until one is chosen.
- Errors from the server show in the dialog.

`Sidebar.tsx`: a **Users** link in the foot, only for admins. `App.tsx`: the `/users` route. A member
who opens it gets the app's *not found* view, and the API answers 403 regardless.

`palette.ts`: a *Users* command for admins.

### 3. README

- **Day to day**: adding people.
- **Security → Your login**: no registration, what an admin can and cannot do, and what deleting a user
  removes.
- Update the screenshots list in `scripts/screenshots.ts` if the README shows the settings.

## Tests

`users.test.ts`:

- The last admin cannot be demoted or deleted. With two admins, one can be.
- Deleting yourself fails.
- Deleting an owner without `transferTo` fails and changes nothing. With it, the spaces have the new
  owner, and the deleted user's tokens and memberships are gone.
- The history still shows the deleted user's name.
- A changed password ends the user's sessions.

`app.test.ts`:

- Every `/api/users` route answers 403 for a member and 401 without a login. Add the routes to the
  route list from plan 13.
- `GET /api/users` contains no password hash. Check the raw text of the answer.
- There is no route that creates a user without an admin session: `POST /login` with an unknown
  username creates nothing.

Browser test `tests/e2e/users.e2e.ts`:

- The admin creates *dana*, logs out, and *dana* logs in to an empty wiki and changes her password.
- *dana* sees no **Users** link, and `/users` shows *not found*.
- The admin deletes *dana* after she created a space, choosing themselves to take it. The space then
  appears for the admin.

## Done when

- [ ] An admin can add a colleague, who can log in and be given a space, without touching the server.
- [ ] `git grep -n "createUser" src/server` finds callers only in `users.ts`, the admin route and the
      first-admin step.
- [ ] `bun run check` and `bun run e2e` pass.

## Not included

Invitations by link or mail, disabling a user without deleting them, an audit log of admin actions, and
letting an admin see or manage spaces.
