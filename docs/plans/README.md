# Improvement plans

Eight plans, written 2026-12-17 against commit `f2f30fb` on `v2`. Each file stands on its own: the
problem, the decisions, the steps with file names, the tests and when it is done.

| # | Plan | Needs | New dependencies | Migration |
|---|---|---|---|---|
| 1 | [Clipboard over HTTP](01-clipboard.md) | | | |
| 2 | [No empty history records](02-empty-history.md) | | | yes |
| 3 | ["All time" statistics](03-all-time-statistics.md) | | | |
| 4 | [Code highlighting and language picker](04-code-highlighting.md) | 1 | lowlight, highlight.js, Tiptap's lowlight extension | |
| 5 | [Mermaid diagrams](05-mermaid.md) | 4 | mermaid | |
| 6 | [Table of contents block](06-table-of-contents.md) | 4 | | |
| 7 | [Command palette](07-command-palette.md) | | | |
| 8 | [AI names and permissions](08-ai-permissions.md) | | | yes |

Work in this order, one commit (or pull request) per plan. Plan 4 also rebuilds the print view, which
5 and 6 rely on. Plans 7 and 8 are independent of the others.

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
