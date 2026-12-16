# Athena v2 plan

Status: draft for review, 2026-12-16. Branch: `v2`.

Athena v2 replaces Wiki.js with our own small wiki. One process serves the wiki, the API, the MCP
server, the indexer and the statistics page. Postgres holds everything. There is no migration from v1.

## 1. Decisions

You decided these:

| Topic | Decision |
|---|---|
| Stack | Bun, TypeScript, Hono, React SPA built by Vite |
| Editor | Tiptap, with a Notion-like feel |
| Page format | Markdown is the only stored format. Tiptap JSON exists only in an open editor |
| Tree | Pages only. A folder is a page with subpages |
| Saving | Autosave straight to Postgres. AI changes are visible on reload |
| History | One version per editing session, 10 minute gap. Every AI write is its own version |
| Login | One password in `.env`, strict rate limiter |
| AI access | OAuth plus named tokens. Full access, deletes go to a trash only you can empty |
| Page addresses | Readable slugs from the page title, no ids |
| PDF | Browser print view, always light |
| Files | In Postgres |
| Backups | Outside Athena |

I chose these, so object if you disagree:

| Topic | Choice | Why |
|---|---|---|
| S3 | Not used | Files live in Postgres and backups are yours, so S3 has no job left |
| Domain | One domain. MCP is at `/mcp`, statistics at `/stats` | One DNS record, one login, one proxy rule |
| Subpage addresses | Full path, such as `/p/work/servers/dns`. See 5.7 | You can read where a page lives, and AI clients use the same path |
| Provenance footer | Removed | The history records the author, so pages stay clean |
| Styling | Plain CSS variables and CSS modules, reusing v1's colors | No extra build tool, and v1's palette already has both modes |
| Mobile | Reading and simple editing work, drag and drop does not | Keeps the UI small |

Not in v2: several users, live co-editing, public sharing, comments, databases, AI chat inside the
wiki, Mermaid rendering.

## 2. What I tested before writing this

I ran Tiptap 3.35.2 under Node 24 in a scratch folder. Bun is not installed on this machine, so
phase 0 has to repeat the test under Bun.

- The official `@tiptap/markdown` package is MIT and runs without a browser. Its docs call it an early
  release, so we pin the exact version.
- All 21 samples were stable after one pass. Parsing and serializing the output again changed nothing.
- Out of the box it mangles front matter, footnotes and raw HTML, and it escapes too much.
  `snake_case` became `snake\_case`, and `&&` became `&amp;&amp;`.
- A subclass of about 20 lines kept raw HTML, `<br>` in table cells and footnotes intact, and removed
  most of the extra escaping.
- Two bugs remain in that prototype. A code block that contains ` ``` ` loses its longer outer fence, which
  breaks the page. An escaped `\+` or `\#` after a line break turns into a list or a heading. Phase 1
  fixes both.
- Tiptap's own Notion-like template needs a paid plan and Tiptap app credentials. We build on the
  MIT packages instead: drag handle, suggestion (slash menu), table of contents, file handler.
- `@hono/mcp` 0.4.0 has an OAuth router that accepts the same `OAuthServerProvider` interface v1
  implements. It depends on MCP SDK 1.x, so we stay on 1.x. I have read its types but not run a login.

## 3. Architecture

```
Browser ──────── / , /api ──┐
Claude, Cursor ─ /mcp ──────┤
                            ▼
                    wiki (Bun + Hono)  ──▶ tei (embedding model)
                            │
                            ▼
                    postgres + pgvector
```

The UI and the MCP tools call the same page service. Nothing else writes to the page tables, so
normalizing, versioning and index marking cannot be skipped.

```
src/
├── shared/        runs in the browser and on the server
│   └── markdown/  schema, parse, serialize, outline, append, replace
├── server/
│   ├── main.ts  config.ts  db.ts  migrations/
│   ├── pages/     the page service: tree, save, move, trash, versions
│   ├── search/    chunks, embeddings client, index worker, result merging
│   ├── auth/      password login, sessions, rate limiter, OAuth, tokens
│   ├── mcp/       server and tools
│   ├── files.ts  stats.ts
│   └── http/      routes
└── web/           React app: editor, sidebar, outline, search, settings, stats, print
```

It is one package. v1 needed workspaces for three services, and v2 has one.

## 4. Data model

| Table | Columns that matter |
|---|---|
| `spaces` | `id`, `name`, `slug`, `icon`, `position` |
| `pages` | `id`, `space_id`, `parent_id`, `position`, `title`, `slug`, `content`, `rev`, `indexed_rev`, `words`, `created_at`, `updated_at`, `updated_by`, `trashed_at`, `trash_root_id`, `search` (generated `tsvector`) |
| `page_versions` | `id`, `page_id`, `title`, `content`, `author_kind` (`user`, `ai`), `author_name`, `action` (`create`, `edit`, `restore`), `started_at`, `updated_at` |
| `path_aliases` | `path`, and the `page_id` or `space_id` it used to belong to |
| `files` | `id` (uuid), `name`, `mime`, `size`, `sha256`, `data` (`bytea`), `created_at` |
| `chunks` | `page_id`, `chunk_index`, `headings`, `content`, `embedding` |
| `tokens` | `id`, `name`, `hash`, `created_at`, `last_used_at`, `revoked_at` |
| `oauth_clients`, `oauth_tokens` | v1's JSON state file as tables, with tokens stored as hashes |
| `events` | v1's activity log plus `page_id`, `keyword_hits` and `best_score` |
| `login_failures` | address, count, locked until |
| `settings` | embedding model, session key |

Rules:

- **Paths are computed.** A path such as `work/servers/dns` comes from the space and the slugs of the
  parents. The web address is `/p/` plus this path, and AI clients use the path itself. The slug follows the title. Two
  siblings with the same title become `dns` and `dns-2`. Every page also has an id that never changes.
  It stays internal, except that AI tools accept it too.
- **`rev` goes up on every save.** It detects conflicting writes and tells the indexer what is stale.
- **Versions are full copies.** Text is small and Postgres compresses it. A diff is computed when you
  open one.
- **Moves are checked.** The service takes a lock and refuses to move a page into its own subtree.
- **Trash covers the subtree.** Deleting a page trashes its children under the same `trash_root_id`,
  and restoring brings all of them back. If the old parent is gone, the page returns to the top of its
  space.
- **A space can only be deleted when it is empty**, including its trash, and only by you.

## 5. How the main parts work

### 5.1 Markdown

`shared/markdown` defines one Tiptap schema and one pair of functions, `parse` and `serialize`. The
browser uses them to load and save. The server uses them to normalize every write, including AI writes.

1. An AI sends `* item` or a ragged table. The server stores `- item` and an aligned table.
2. You open the page and fix a typo. The editor serializes with the same code.
3. The diff shows the typo and nothing else.

Supported: headings, bold, italic, strike, inline code, links, lists, task lists, quotes, code blocks
with highlighting, tables, images, dividers, footnotes as plain text. Raw HTML becomes a code-like
block that shows its source and never runs. Front matter becomes a `yaml` code block.

In the editor, typing `## ` turns the line into a heading and the marks disappear. Pasting Markdown
converts it.

### 5.2 Saving and conflicts

- The editor saves 1 second after the last keystroke, and at least every 5 seconds while you type. The
  header shows "Saving", "Saved" or "Offline".
- Unsaved text is also kept in `localStorage`, so a crash or a lost connection costs nothing.
- Each save sends the `rev` it started from. The server locks the row, compares, normalizes, writes the
  page and the version in one transaction, and returns the new `rev`.
- If an AI changed the page in the meantime, the save is refused and a bar says "Claude changed this
  page". You choose **Keep mine** or **Load theirs**. Both texts end up in the history.
- When the tab regains focus and you have nothing unsaved, the page refreshes by itself.

A save extends the latest version if that version is yours and less than 10 minutes old. Otherwise it
starts a new one.

### 5.3 Search and index

The page table is the work queue. A page needs indexing when `indexed_rev < rev`. A worker inside the
wiki process picks those up, immediately after an AI write and after 10 quiet seconds for your edits.
This replaces v1's indexer service, its state file and its 5 minute reconciliation. If TEI is down,
pages still save and keyword search still works.

Search runs two queries and merges them with v1's rank fusion:

- Keyword: Postgres full text with the `simple` configuration, because it treats all languages alike.
  Titles count more than body text, and `pg_trgm` catches typos in titles.
- Meaning: `multilingual-e5-small` through TEI, stored in pgvector as in v1.

Three v1 problems to fix while porting:

- The chunker reads `# comment` inside a code block as a heading. The new one walks the parsed document.
- e5 models expect `query: ` and `passage: ` in front of the text. v1 sends neither.
- Semantic search always returns something, so "searches that found nothing" rarely has entries. v2 logs
  the keyword hit count and the best similarity, and lists a search when both are poor. We set the
  threshold from real queries.

Changing the model rebuilds the `chunks` table, as in v1.

### 5.4 MCP tools

| Tool | Change from v1 |
|---|---|
| `search_knowledge` | Optional `space` filter |
| `list_spaces`, `create_space` | New |
| `list_pages` | Returns a tree, optionally for one space or parent |
| `get_page` | Also returns `id`, `rev`, the web link and the subpages |
| `get_page_structure` | Same |
| `create_page` | Takes a parent and a title. The path follows from them |
| `edit_page` | New. Replaces one exact passage, so a small fix costs a few tokens |
| `append_to_page` | Same |
| `update_page` | Requires `rev`, so an AI cannot overwrite text it has not read |
| `move_page` | Takes a new parent |
| `delete_page` | Moves to the trash |
| `get_page_history`, `restore_page_version` | New |
| `save_conversation`, `capture_note` | File under the pages `Conversations` and `Inbox` in the first space |
| `get_wiki_stats` | Same |

The author comes from the login, never from a tool argument. OAuth clients use v1's name detection.
Named tokens use the name you gave them.

### 5.5 Login and security

- `WIKI_PASSWORD` must have at least 16 characters, or the process refuses to start.
- The session cookie is signed, `HttpOnly`, `Secure` and `SameSite=Lax`, and lasts 30 days. The signing
  key is random and stored in Postgres. Changing the password ends every session.
- **Rate limit per address.** 5 wrong passwords lock the address for 15 minutes. Each further lock
  doubles, up to 24 hours. IPv6 counts per /64 network.
- **Rate limit overall.** After 20 failures in an hour from any addresses, the server accepts one attempt
  every 10 seconds. It does not lock completely, because then anyone could lock you out.
- The counters live in Postgres, so a restart does not reset them.
- Requests that change something must come from our own origin.
- OAuth approval shows the client name and where it returns to, and needs a click from you when you are
  already logged in. Otherwise it asks for the password through the same rate limiter.
- Tokens are shown once and stored as SHA-256 hashes.
- Files need a login, carry `nosniff`, and only known image types display inline. SVG downloads. The
  size limit is 25 MB.

### 5.6 Interface

```
┌──────────────┬───────────────────────────────┬────────────┐
│ Space ▾      │ Servers / DNS     Saved   ⋯   │ On this    │
│ Search  ⌘K   │                               │ page       │
│              │ DNS                           │  Records   │
│ ▾ Servers    │                               │  Failover  │
│    DNS       │ The page, editable in place   │            │
│    Backups   │                               │            │
│ ▸ Recipes    │                               │            │
│              │                               │            │
│ Trash        │                               │            │
│ Stats  ⚙     │                               │            │
└──────────────┴───────────────────────────────┴────────────┘
```

- Sidebar: space switcher, page tree with drag and drop, and a "Move to" dialog for keyboard use.
- Editor: slash menu, selection toolbar, drag handle, table controls, image paste and drop, link picker
  that searches pages.
- Page menu: history, export PDF, copy as Markdown, move, delete.
- History: versions with author and time, a line diff, and a restore button. Restoring adds a version.
- Theme: system, light or dark, remembered per browser. Colors come from v1's dashboard.
- PDF: `/p/work/servers/dns?view=print` renders the page in light colors whatever the theme, waits for fonts and images,
  then opens the print dialog. The page title becomes the suggested file name.

### 5.7 Page addresses

I compared four forms for a page "DNS" under "Servers" in the space "Work":

| Form | Example | Verdict |
|---|---|---|
| Id | `/p/12` | Never breaks, says nothing |
| Title slug only | `/dns` | Shortest. Every title must be unique in the whole wiki, so a second "Notes" page becomes `/notes-2`, and you cannot tell which is which |
| Title slug plus id | `/dns-12` | Never breaks, but the number is noise and the parent is missing |
| **Full path** | `/p/work/servers/dns` | **Chosen.** Most readable, and "Notes" can exist under every parent. Addresses change when a page moves |

Old addresses keep working, which removes the drawback of the full path:

- Renaming or moving a page or space stores its old path in `path_aliases`. One row covers all subpages.
  `/p/work/servers/dns` still opens after "Servers" moves to another space, and the address bar switches
  to the new path.
- If a new page later takes an old path, the new page wins. An old link to that path then opens the new
  page. This should be rare, and I prefer it to a `-2` in the new address.
- The slug updates when you leave the title field, not on every autosave. Otherwise typing "DNS" would
  store `d` and `dn` as old addresses. Leaving "Untitled" for the first time stores no alias.

Details:

- Slugs use v1's rules: lowercase, hyphens, `ä` becomes `ae`.
- Every wiki address starts with `/p/`, followed by the space and the page path. `/p/work` is the space
  itself. Everything outside `/p/` belongs to the app: `/api`, `/mcp`, `/stats`, `/settings`, `/trash`,
  `/files`, `/login` and the OAuth routes. So no space or page name is reserved, and a route we add
  later cannot collide with your content.
- I also considered `/s/work/p/servers/dns`. The first segment is always the space, so the second
  marker adds length and no information.
- The prefix belongs to the web address only. AI tools use `work/servers/dns` and also accept a pasted
  `/p/...` address. `path_aliases` stores paths without the prefix.
- Views of a page use a parameter, `?view=print` or `?view=history`, so a subpage may be called "Print".
- Links inside Markdown are stored as paths: `[DNS](/p/work/servers/dns)`. That reads well for AI clients
  and in exports.
- `/` opens the page you used last.

### 5.8 Statistics

`/stats` shows v1's panels: pages, words, tool calls per day, tools used, calls per assistant, read
versus write, pages per space, top searches, searches that found nothing, stale pages, largest pages,
index health, and recent failures. New are edits per author and the space used by files. The backup
panel goes away.

v1's SVG chart code is ported to React, so there is no chart library.

## 6. Deployment

```yaml
services:
  wiki:      # built from this repository, the only service the proxy reaches
  tei:       # ghcr.io/huggingface/text-embeddings-inference:cpu-1.9
  postgres:  # pgvector/pgvector:pg18
```

- `.env` needs three values: `PUBLIC_URL`, `WIKI_PASSWORD`, `POSTGRES_PASSWORD`. Everything else has a
  default.
- The wiki container has no volume. Postgres holds all state, so v1's `init` container goes too.
- Networks stay as in v1, including the Dokploy setup. No service publishes a port.
- The project is named `athena-v2` and writes to `../data-v2`, so v1 can keep running beside it and v2
  can never start on v1's database.
- Migrations run at start, under v1's lock.
- As v1 notes, the TEI image is amd64 only. `EMBEDDINGS_PROVIDER=openai` stays for ARM hosts.

One `pg_dump` of the database contains pages, history, files and tokens. The README will give the dump
and restore commands. **v1's hourly backup does not carry over, so set up your own before you put real
content into v2.** Include a test restore.

## 7. Phases

Each phase ends with something that runs and its tests passing.

### Phase 0: setup and risk check

- Tag `main` as `v1`. Run `git worktree add ../athena-v1 main` to keep v1 open for reference.
- On `v2`, move the files we port and delete the rest of v1.
- Set up Vite, Hono, Biome, TypeScript, the Dockerfile, the new compose file and CI.
- Repeat the Markdown test under Bun. Connect Claude.ai to a one-tool MCP server through `@hono/mcp`.

Done when the three containers start, and Claude.ai logs in and calls the tool. If `@hono/mcp` fails, we
write the OAuth routes ourselves around v1's provider.

### Phase 1: core

- `shared/markdown`, including the two open bugs.
- Schema, page service, paths and aliases, versions, trash, files.
- Password login, sessions, rate limiter.

Done when tests cover the Markdown samples, conflicting saves, version merging, moves into the own
subtree, old addresses after renames and moves, trash and restore, and lockouts that survive a restart.

### Phase 2: wiki interface

- App shell, spaces, tree, themes, editor, outline, autosave, conflict bar, image upload.

Done when you can use it as a daily wiki without AI. Please try it for a few days here, since changes to
the editor are cheapest at this point.

### Phase 3: search

- Chunker, embeddings client, index worker, merged search, the ⌘K dialog.

Done when an edit is searchable within 15 seconds, and stopping TEI breaks neither saving nor keyword
search.

### Phase 4: AI access

- All MCP tools, OAuth in Postgres, the named tokens page, the activity log.

Done when Claude.ai and one token client can search, create, edit and delete, and the history names each
of them correctly.

### Phase 5: history, trash, PDF

- History view with diff and restore, trash view, print view.

Done when every AI change can be undone from the interface, and a long page with tables, code and images
prints cleanly from dark mode.

### Phase 6: statistics, docs, release

- Statistics page, README, `.env.example`, website text.
- Security review, full run on a fresh server, a dump and restore test.
- Merge to `main`.

Done when a fresh server works from the README alone.

## 8. Tests

- **Markdown.** A folder of sample pages, plus generated documents. Two rules must hold: normalizing
  twice equals normalizing once, and the rendered text stays the same.
- **Server.** Tests run against a real Postgres with pgvector in CI, with a fake embedding service.
- **Browser.** A few Playwright tests: log in, edit and reload, conflict with an AI write, print view.
- v1's tests for rank fusion, sessions, OAuth and client names move over with their code.

## 9. Risks

| Risk | Answer |
|---|---|
| Normalizing damages a page | Sample and generated tests. If the text changes during normalizing, the server rejects the write with an error |
| `@tiptap/markdown` changes | Exact version pinned, all use goes through `shared/markdown` |
| Large pages save slowly | A 30 KB page took about 0.4 seconds in my first-run test. Phase 1 measures it properly. If it blocks other requests, normalizing moves to a worker |
| Many images bloat the database | Statistics show the size. File access sits in `files.ts`, so S3 can be added there later |
| An AI makes many bad edits | Every AI write is a separate version, and deletes can be restored |
| No backup exists | README warning and commands. The responsibility is yours by decision |
