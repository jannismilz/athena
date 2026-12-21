# Athena v2 plan

Branch `v2`, 2026-12-16. Athena v2 replaces Wiki.js with our own small wiki. One process serves the
wiki, API, MCP server, indexer and statistics. Postgres holds everything. Nothing migrates from v1.

## 1. Decisions

| Topic | Decision |
|---|---|
| Stack | Bun, TypeScript, Hono, React SPA built by Vite, plain CSS with v1's colors |
| Editor | Tiptap, MIT packages only. Its Notion-like template needs a paid plan |
| Page format | Markdown is the only stored format. Tiptap JSON exists only in an open editor |
| Tree | Spaces contain pages, pages contain subpages. A folder is an empty page |
| Addresses | `/p/<space>/<page(s)>`, for example `/p/work/servers/dns` |
| History | Your edits merge into one version until a 10 minute gap. Every AI write is its own version |
| Login | One password in `.env`, strict rate limiter |
| AI access | OAuth plus named tokens, full access. Deletes go to a trash only you can empty |
| PDF | Browser print view, always light |
| Files | In Postgres. S3 is not used, but could be added later behind `files.ts` |
| Backups | Outside Athena |
| Domain | One. The app uses `/api`, `/mcp`, `/stats`, `/settings`, `/trash`, `/files`, `/login` and the OAuth routes |

Not in v2: several users, live co-editing, public sharing, comments, databases, built-in AI chat.

## 2. Architecture

```
Browser ──────── /p, /api ──┐
Claude, Cursor ─ /mcp ──────┤
                            ▼
                    wiki (Bun + Hono) ──▶ tei (embedding model)
                            │
                            ▼
                    postgres + pgvector
```

It is one package with three folders: `src/shared` (Markdown code for browser and server), `src/server`
and `src/web`. The UI and the MCP tools call the same page service, and nothing else writes pages.

| Table | Holds |
|---|---|
| `spaces` | Name, slug, position |
| `pages` | Space, parent, position, title, slug, Markdown, `rev`, `indexed_rev`, trash state, search text |
| `page_versions` | Full copy of title and Markdown, author, action, time |
| `path_aliases` | Old paths of renamed and moved pages and spaces |
| `files` | Uploads as `bytea`, 25 MB limit |
| `chunks` | Text pieces with headings and embedding |
| `tokens`, `oauth_clients`, `oauth_tokens` | AI logins. Secrets are stored as hashes |
| `events` | v1's activity log plus search quality |
| `login_failures`, `settings` | Rate limiter state, session key, embedding model |

## 3. How it works

### Markdown

The browser and the server share one `parse` and one `serialize` function. The server normalizes every
write with them, so an AI's `* item` is stored as `- item`, and your next typo fix shows up in the diff
as a typo fix only. If normalizing would change the text itself, the server rejects the write.

Raw HTML becomes a block that shows its source and never runs. Front matter becomes a `yaml` code block.

### Saving

- The editor saves 1 second after the last keystroke, and every 5 seconds while you type. Unsaved text is
  also kept in `localStorage`.
- Each save sends the `rev` it started from. If an AI changed the page since, the save is refused and you
  choose **Keep mine** or **Load theirs**. Both texts stay in the history.
- When you return to the tab with nothing unsaved, the page refreshes by itself.

### Addresses

- The slug comes from the title: lowercase, hyphens, `ä` becomes `ae`. Siblings with the same title
  become `dns` and `dns-2`. It updates when you leave the title field, not while you type.
- Old addresses redirect after a rename or move, also for subpages. If a new page takes an old address,
  the new page wins.
- Print and history are `?view=print` and `?view=history`. `/` opens the page you used last.
- AI tools use the path without the prefix, `work/servers/dns`, and also accept a `/p/...` address or the
  internal page id.

### Trash

Deleting a page trashes its subpages with it, and restoring brings them all back. If the old parent is
gone, the page returns to the top of its space. Only you can delete a space, and only when it is empty.

### Search

- A page needs indexing when `indexed_rev < rev`. A worker in the wiki process picks it up, at once after
  an AI write and after 10 quiet seconds for your edits. This replaces v1's indexer service.
- Search merges Postgres full text and `multilingual-e5-small` vectors with v1's rank fusion. If TEI is
  down, saving and keyword search still work.
- Three v1 problems get fixed. The chunker read `#` inside code blocks as headings. The model never got
  its `query: ` and `passage: ` prefixes. "Searches that found nothing" stayed almost empty, because
  semantic search always returns something, so v2 lists searches where both methods scored poorly.

### MCP tools

- **Read:** `search_knowledge`, `list_spaces`, `list_pages`, `get_page`, `get_page_structure`,
  `get_page_history`, `get_wiki_stats`
- **Write:** `create_space`, `create_page`, `edit_page`, `append_to_page`, `update_page`, `move_page`,
  `delete_page`, `restore_page_version`, `save_conversation`, `capture_note`

`edit_page` is new and replaces one exact passage. `update_page` requires the current `rev`, so an AI
cannot overwrite text it has not read. The author comes from the login or the token name, never from a
tool argument. v1's provenance footer goes away.

### Security

- `WIKI_PASSWORD` needs at least 16 characters, or the process refuses to start.
- 5 wrong passwords lock an address for 15 minutes, doubling up to 24 hours. After 20 failures in an hour
  overall, the server accepts one attempt every 10 seconds. Restarts do not reset the counters.
- Sessions are signed `HttpOnly` cookies for 30 days. Changing the password ends them all.
- Changes are only accepted from our own origin. OAuth clients need your approval with a click.
- Files need a login. Only known image types display inline.

### Interface

- **Left:** space switcher, search (`⌘K`), page tree with drag and drop, trash, statistics, settings.
- **Middle:** the page, editable in place, with slash menu, selection toolbar, drag handle, tables and
  image paste.
- **Right:** the page outline.
- **Page menu:** history with diff and restore, export PDF, copy as Markdown, move, delete.
- **Theme:** system, light or dark.
- **Statistics:** v1's panels without the backup one, plus the space used by files.

## 4. Deployment

Three containers: `wiki`, `tei` and `postgres`. `.env` needs `PUBLIC_URL`, `ADMIN_PASSWORD` and
`POSTGRES_PASSWORD`. Only Postgres holds state, apart from TEI's downloaded model. No container
publishes a port: a reverse proxy forwards to `wiki:3000`. The project is named `athena`; Dokploy
names each app's containers and volumes itself, so a second install does not touch the first.

**v1's hourly backup does not carry over. Set up your own before you put real content into v2.** One
`pg_dump` covers everything, and the README will give the dump and restore commands.

## 5. Phases

| Phase | Work | Done when |
|---|---|---|
| 0 Setup | Tag `main` as `v1` and open it in a worktree. Remove v1 code we do not port. Project setup, compose, CI. Test Tiptap under Bun and `@hono/mcp` with Claude.ai | Three containers run, and Claude.ai logs in and calls a test tool |
| 1 Core | Markdown, database, page service, addresses, versions, trash, files, login | Tests cover conflicts, version merging, old addresses, restore and lockouts |
| 2 Wiki | Sidebar, editor, outline, autosave, themes, images | You can use it daily without AI. Try it for a few days here |
| 3 Search | Chunks, embeddings, worker, search dialog | An edit is searchable within 15 seconds, and search survives TEI being down |
| 4 AI | MCP tools, OAuth, named tokens, activity log | Claude.ai and a token client can do everything, and the history names each one |
| 5 History and PDF | Diff, restore, trash view, print view | Every AI change can be undone, and a long page prints cleanly from dark mode |
| 6 Release | Statistics, README, website, security review, restore test, merge | A fresh server works from the README alone |

Tests run against a real Postgres in CI with a fake embedding service. A few Playwright tests cover login,
edit and reload, an AI conflict, and print. v1's tests move over with their code.

## 6. Known risks

- **Markdown bugs.** I tested 21 samples with Tiptap 3.35.2 under Node, not yet under Bun. All were stable
  after one pass. A small subclass fixed raw HTML, footnotes and most extra escaping. Two bugs are left for
  phase 1: nested code fences break, and an escaped `\#` or `\+` after a line break turns into a heading or
  list. Phase 1 also adds tests with generated pages.
- **Early release.** `@tiptap/markdown` is marked as one, so we pin the exact version.
- **OAuth on Hono.** `@hono/mcp` accepts the provider interface v1 already implements, but I have not run a
  login. If it fails in phase 0, we write the routes ourselves.
- **Speed.** Normalizing a 30 KB page took about 0.4 seconds in a first run. If it blocks other requests,
  it moves to a worker.
- **ARM hosts.** The TEI image is amd64 only. TEI is the only embedding service, so ARM runs it emulated.
