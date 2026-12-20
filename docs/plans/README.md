# Improvement plans

Ten plans, written 2026-12-17 against commit `f2f30fb` on `v2`. Each file stands on its own: the
problem, the decisions, the steps with file names, the tests and when it is done.

| # | Plan | Needs | New dependencies | Migration |
|---|---|---|---|---|
| 1 | [No empty history records](01-empty-history.md) | | | yes |
| 2 | ["All time" statistics](02-all-time-statistics.md) | | | |
| 3 | [Code highlighting and language picker](03-code-highlighting.md) | 1 | lolight, highlight.js, Tiptap's lowlight extension | |
| 4 | [Mermaid diagrams](05-mermaid.md) | 4 | mermaid | |
| 5 | [Table of contents block](05-table-of-contents.md) | 4 | | |
| 6 | [Command palette](06-command-palette.md) | | | |
| 7 | [AI names and permissions](07-ai-permissions.md) | | | yes |
| 8 | [Get CI green](08-ci-green.md) | | | |
| 9 | [Update the README for the release](09-readme.md) | 8 | | |
| 10 | [One design system](10-design-system.md) | 9 | | |

Work in this order, one commit (or pull request) per plan. Plan 4 also rebuilds the print view, which
5 and 6 rely on. Plans 7 and 8 are independent of the others.

## Export

One plan, written 2026-12-20 against commit `5d9262e` on `v2`. **Do it first**, before the multi-user
plans. It only touches the browser.

| # | Plan | Needs | New dependencies | Migration |
|---|---|---|---|---|
| 11 | [Export a page as Markdown](11-export-markdown.md) | | | |

## Multi-user

Five more plans, written 2026-12-20 against commit `5d9262e` on `v2`. They turn the one-password wiki
into one with users, and are one feature cut into steps that each leave a working app.

| # | Plan | Needs | New dependencies | Migration |
|---|---|---|---|---|
| 12 | [Users and login](12-users-and-login.md) | | | in `001` |
| 13 | [Space owners and members](13-space-access.md) | 12 | | in `001` |
| 14 | [AI logins per user](14-ai-logins-per-user.md) | 12, 13 | | in `001` |
| 15 | [Sharing a space, and reading without writing](15-sharing-and-read-only.md) | 13 | | |
| 16 | [User dashboard](16-user-dashboard.md) | 12 to 15 | | |

Work in this order, after plan 11. **A second user cannot exist before plan 16**, because only the dashboard creates
one. Every step before it can therefore be deployed without anyone seeing more than they should. Plans
13 to 15 test with users made by `createUser` directly.

### Decisions for all five

These were made with the owner of the project on 2026-12-20.

- **Login is a username and a password. Nobody can register.** The first admin is created from
  `ADMIN_USERNAME` and `ADMIN_PASSWORD` when the users table is empty. Every other user is created by an
  admin in the dashboard.
- **Two global roles: admin and member.** The only thing an admin can do that a member cannot is manage
  users. **No role sees all spaces.**
- **Two levels per space: read, and read and write.** A user who is not in a space does not know it
  exists.
- **Every user can create a space, and the user who created a space owns it.** Only the owner manages
  its members, renames it, deletes it or hands it over. Owner is a column on the space, not a third
  level.
- **Each user connects their own AIs.** An AI can never do more than its user.
- **Nothing is carried over.** v2 runs nowhere in production, so there is no existing data to hand to
  anyone.

### No data to carry over

Because v2 is not deployed anywhere, these plans break the first rule below on purpose: they **edit
`001_initial`** instead of appending migrations. That allows required columns (`spaces.owner_id`,
`tokens.user_id`, `events.user_id`) without a step that adopts old rows, and no code for a wiki from
before users existed.

The cost: a database created before a plan does not get its changes, since `001_initial` is recorded as
applied. After plans 12, 13 and 14, create the development database again
(`docker compose down -v`, which deletes its pages). Test databases are created fresh on every run.

Once v2 is deployed anywhere, this stops: append migrations again.

### How it is built

- A user's spaces become the same `Access` value that AI logins use since plan 7
  (`src/shared/access.ts`). One guard, `GuardedWiki`, then checks people and AIs alike, and an AI's
  access is the lower of its own and its user's.
- Sessions stay stateless signed cookies. The key depends on the user's password hash, so a new
  password or a deleted user ends the sessions without a session table.
- No new dependency: passwords are hashed with `Bun.password`.

### Assumptions to confirm

Decided while writing the plans, not asked. Change them in the plan before starting it.

| Assumption | Plan |
|---|---|
| Passwords need 12 characters, down from the 16 of the single wiki password | 12 |
| Usernames cannot be changed | 12 |
| `WIKI_PASSWORD` is dropped without a fallback, since v2 is not released | 12 |
| A deleted user's statistics are deleted with them | 12 |
| Statistics are per user: your spaces, your searches, your AIs | 13 |
| Every logged-in user can list all usernames, to pick members | 13 |
| An upload link works for any logged-in user | 13 |
| An AI is named `Claude (jannis)` in the history | 14 |
| A member can leave a space, and members can see who else is in it | 13, 15 |
| Deleting a user who owns spaces makes the admin pick who takes them | 16 |

## Rules for every plan

- **Migrations** are appended to `MIGRATIONS` in `src/server/db.ts` with the next free number. Never
  edit one that has shipped.
- **Pages are written only by `PageService`** (`src/server/pages.ts`). The browser API and the MCP tools
  both call it.
- **Markdown is the only stored format.** A new block needs a Markdown form that survives
  `normalize()` unchanged, on the server without a DOM.
- **The Content Security Policy in `src/server/app.ts` stays as it is.** No plan needs it loosened. If
  something does not work under it, the approach is wrong.
- **Style:** no new UI library, plain CSS with the tokens in `styles.css`, a short comment for every
  decision that is not obvious. Match the file you are in.
- **Design:** colors, sizes, spacing and radii come from `design/tokens.json`. Run `bun run tokens`
  after changing it. See `design/README.md`.
- **README:** update the section a change affects, in the same commit.

## Checking

```bash
docker run -d --name athena-test-pg -e POSTGRES_USER=athena -e POSTGRES_PASSWORD=test \
  -e POSTGRES_DB=athena_test -p 127.0.0.1:55432:5432 pgvector/pgvector:pg18
bun run check       # typecheck, lint, unit tests
bun run e2e         # browser tests
```

Two things about this development machine:

- Chromium does not start here because system libraries such as `libatk-1.0.so.0` are missing.
  `sudo bunx playwright install-deps chromium` installs them. CI already does this.
  Without root, the libraries and a few fonts can be unpacked into `~/.cache/playwright-libs` with
  `apt-get download` and `dpkg -x`. Then run the browser tests and `bun run screenshots` with
  `LD_LIBRARY_PATH=~/.cache/playwright-libs/usr/lib/x86_64-linux-gnu` and
  `FONTCONFIG_FILE=~/.cache/playwright-libs/fonts.conf`. That is how this machine is set up.
- `bun` lives in `~/.bun/bin`, which is not on the `PATH` of non-interactive shells.

In browser tests, pass functions to `page.waitForFunction`, or use `expect.poll`. A string predicate
needs `eval`, which the Content Security Policy blocks.

## What was already tried

These were checked in a scratch copy, outside the repository:

| Claim | Result |
|---|---|
| Both causes of empty history records | Reproduced with the real `PageService` |
| The history fix | Removes the empty record. All 107 server tests still pass |
| The cleanup SQL of plan 2 | Removes only the no-op edits from a mixed sample |
| `[TOC]` as a Markdown block | 15 inputs stable after one round. All 61 Markdown tests still pass |
| Highlighting, language change, live ToC, read-only rendering | Work in Chromium. Opening a page changes nothing |
| Mermaid 13.0.0 and 12.4.1 | Both render under Athena's Content Security Policy |
| Diagrams drawn as `<img>` | Works. Nothing in a diagram can run or load |

Not tried: the command palette, the permission layer, and the new parts inside the full app.
