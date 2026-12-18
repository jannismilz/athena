<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design/wordmark-dark.svg">
    <img src="design/wordmark.svg" alt="Athena" height="40">
  </picture>
</h1>

**A personal wiki that you and your AI both write to.**

Athena is a small wiki with an MCP server built in. You browse and edit pages in
the browser like in Notion. Claude, ChatGPT or Cursor search the same pages,
read them, and file new ones back. Every page is plain Markdown in Postgres, and
the history shows who changed what, you or which AI.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="design/screenshots/page-dark.png">
  <img src="design/screenshots/page-light.png" alt="Athena with a page open: the page tree on the left, a table, a diagram and code in the middle, the outline on the right.">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="design/architecture-dark.svg">
  <img src="design/architecture.svg" alt="The browser and AI clients reach the wiki process, which uses the embedding model tei and stores everything in Postgres with pgvector." width="760">
</picture>

One process serves the wiki, the API, the MCP server, the search indexer and the
statistics. Postgres holds everything, uploads included, so one `pg_dump` is a
complete backup.

| | |
|---|---|
| **Get running** | [Quickstart](#quickstart) · [Connect your AI](#connect-your-ai) |
| **Use it** | [The wiki](#the-wiki) · [Tools](#tools) · [Search](#search) |
| **Run it for real** | [Deploy to a server](#deploy-to-a-server) · [Backups](#backups) |
| **Reference** | [Configuration](#configuration) · [Security](#security) · [Development](#development) |

> **v2 starts empty.** Nothing migrates from v1, the Wiki.js version on `main`.
> v2 runs as the compose project `athena-v2` with its data in `../data-v2`, so it
> can run next to v1 while you try it.

---

## Quickstart

```bash
git clone https://github.com/jannismilz/athena.git
cd athena
git checkout v2
cp .env.example .env
$EDITOR .env          # PUBLIC_URL, WIKI_PASSWORD (16+ characters), POSTGRES_PASSWORD
docker compose up -d
```

No container publishes a port. To try it locally, add a temporary mapping to the
`wiki` service and set `PUBLIC_URL=http://localhost:3000` and `TRUST_PROXY=0`:

```yaml
    ports: ['127.0.0.1:3000:3000']
```

Open the address, log in with `WIKI_PASSWORD`, and create your first space.

On first start TEI downloads the embedding model, a few hundred MB. Saving and
keyword search work right away; search by meaning starts once the model is
loaded.

## Connect your AI

The MCP endpoint is `PUBLIC_URL` plus `/mcp`, for example
`https://wiki.example.com/mcp`.

**Claude.ai and other OAuth clients.** Add a custom connector with that URL.
Claude opens Athena in your browser. Log in if you aren't already, give the AI a
name, choose what it may read and write, and click **Allow**. Approved clients
are listed under **Settings → AI access**, where you can change both or revoke
them.

**Cursor and other clients that send a token.** Create a named token under
**Settings → AI access**, with the same choices. Athena shows the secret once.
Send it as a bearer token:

```json
{
  "mcpServers": {
    "athena": {
      "url": "https://wiki.example.com/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

**Names and permissions.** Each AI login has a name and an access level: one
for all spaces, and exceptions per space.

| Level | The AI can |
|---|---|
| No access | Nothing. The space does not exist for it |
| Read | Search and read pages and their history |
| Read and write | Also create, edit, move, restore versions and move pages to the trash |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="design/screenshots/ai-access-dark.png">
  <img src="design/screenshots/ai-access-light.png" alt="The dialog for an AI login: its name, the access to all spaces, and an exception for each space.">
</picture>

For example: read everything, write in Work, never see Private. New spaces use
the level for all spaces, so only an AI with *Read and write* there can create
spaces. Moving a page needs write access on both sides. Logins from before
permissions existed keep full access.

The history names each change after the login's name at the time, never after
something the AI typed. A new name applies to the next change; older ones keep
theirs. Two OAuth clients may share a name, since Claude registers again each
time you reconnect it; token names are unique. A change to a login's name or
access applies to its next call. Deleting a token or revoking a client locks it
out at once.

## The wiki

- **Spaces** hold pages, and pages hold subpages. A folder is a page without
  text. Addresses follow the tree: `/p/work/servers/dns`.
- **Command palette.** ⌘K (Ctrl+K) finds pages by title and by text, and runs
  commands: create a page or a space, go to a space, the trash, statistics or
  settings, act on the open page (history, PDF, copy as Markdown, move, trash),
  rename or delete the space, switch the theme, log out. Start with `>` for
  commands only. A name nothing has yet is offered as *Create page "…"* and
  *Create space "…"* once the search has finished. The page menu lists the same
  page commands.

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design/screenshots/palette-dark.png">
    <img src="design/screenshots/palette-light.png" alt="The command palette with pages found by title and by text, and commands.">
  </picture>

- **Editing** happens in place: type `/` for blocks, select text for formatting,
  drag blocks by their handle, paste or drop images.
- **Code blocks** are colored by language. Pick the language at the top left of
  a block (it is stored in the fence, as in ` ```ts `), and copy the code with
  **Copy**. Blocks without a language stay plain text; nothing is guessed.
- **Diagrams** are code blocks in the language `mermaid`: type `/diagram`, or
  pick *Mermaid* for a block. The page shows the drawing; click it to edit the
  source with a live preview, and press Escape or **Done** to leave. Diagrams
  follow the theme and appear in the PDF. See
  [Mermaid's syntax](https://mermaid.js.org/intro/syntax-reference.html).
- **Table of contents.** Type `/toc` for a block that lists the page's headings
  and jumps to one on click. It follows the headings as you type and appears in
  the PDF. The page stores only the marker `[TOC]` on a line of its own, so
  renaming a heading changes nothing else in the history. Write `\[TOC]` for
  the literal text.
- **Saving** is automatic, one second after you stop typing and every five
  seconds while you type. Unsaved text also stays in the browser until it is
  saved.
- **Conflicts.** If an AI changed the page while you were typing, Athena does
  not save over it. You choose **Keep mine** or **Load theirs**, and both texts
  stay in the history.
- **History** merges your edits into one version until you pause for ten
  minutes. Edits that cancel each other out leave no version. Every AI write is
  its own version. Open it from the page menu to see a diff and restore any
  version.
- **Addresses** come from titles (`Größe` becomes `groesse`) and change when you
  leave the title field. Old addresses keep working after a rename or a move,
  subpages included.
- **Trash.** Deleting a page sends it and its subpages to the trash. Only you
  can empty it. AIs with write access can delete, but not for good.
- **PDF.** Export from the page menu. The print view is always light, even in
  dark mode.
- **Statistics** show what is in the wiki, which AI did what, searches that
  found nothing, the state of the search index, and how much space uploads use.
  The AI calls, searches and failures cover the last 7, 30 or 90 days, the last
  year, or all time; beyond a year the chart counts calls per month.

Markdown is the only stored format. The browser and the server share one parser
and one serializer, and the server normalizes every write with them. An AI's
`* item` is stored as `- item`, so your next typo fix shows up in the diff as a
typo fix and nothing else. If normalizing would change the words of a page, the
server refuses the write. Raw HTML is kept as source and never runs. A page can hold up to 200,000
characters; beyond that, split it into subpages.

## Tools

| Read | Write |
|---|---|
| `search_knowledge` | `create_space`, `create_page` |
| `list_spaces`, `list_pages` | `edit_page` replaces one exact passage |
| `get_page` | `append_to_page` adds under a heading |
| `get_page_structure` | `update_page` replaces the page, needs the current `rev` |
| `get_page_history` | `move_page`, `delete_page` (to the trash) |
| `get_wiki_stats` | `restore_page_version` |
| | `save_conversation`, `capture_note` |

Tools take a path without the prefix, `work/servers/dns`. They also accept a
`/p/...` address, a full URL or a page id.

`update_page` requires the `rev` the AI read, so it cannot overwrite text it has
not seen. `save_conversation` files under the *Conversations* space by month.
`capture_note` drops a note into the *Inbox* space.

## Search

Search combines Postgres full text with vectors from `multilingual-e5-small`,
merged by reciprocal rank fusion. The indexer runs inside the wiki process. It
picks up an AI write at once and your edits after ten quiet seconds, so a change
is searchable within about 15 seconds.

Search by meaning always has a nearest page, however unrelated, so with the
default model a passage must score at least 0.78 and be within 0.05 of the best
one to count. Statistics list a search as one that found nothing when no page
had all its words and the best passage stayed below 0.82. These values were
measured for `multilingual-e5-small`; other models skip them.

If TEI is down, saving and keyword search keep working, and the indexer catches
up once it is back. Changing `EMBEDDINGS_MODEL` re-indexes every page.

TEI's image is amd64 only. On ARM, point Athena at any OpenAI-compatible
endpoint, such as Ollama, and remove the `tei` service:

```bash
EMBEDDINGS_PROVIDER=openai
EMBEDDINGS_URL=http://ollama:11434
EMBEDDINGS_MODEL=nomic-embed-text
```

## Deploy to a server

A VPS with 2 GB of memory runs all three containers, the embedding model on
CPU included.

### 1. Lay it out

Keep the checkout and the data side by side, never nested:

```
/athena
├── app/        the git repository, replaceable
└── data-v2/    Postgres and the model, irreplaceable
```

`git clean -xdf` deletes ignored files, so data inside the checkout is one
command away from being wiped. The default `ATHENA_DATA_DIR=../data-v2` gives you
this layout.

```bash
sudo mkdir -p /athena && sudo chown "$USER" /athena
cd /athena
git clone -b v2 https://github.com/jannismilz/athena.git app
cd app
cp .env.example .env
chmod 600 .env
$EDITOR .env
docker compose up -d --build
```

### 2. Reverse proxy

Route your domain to `wiki:3000` on the `athena-v2-edge` network. Only the
`wiki` container joins it, so the proxy cannot reach Postgres. Forward
`X-Forwarded-For`, because the login rate limiter counts per address, and don't
buffer `/mcp` responses.

<details>
<summary><b>nginx</b></summary>

```nginx
server {
    listen 443 ssl;
    server_name wiki.example.com;

    location / {
        proxy_pass http://wiki:3000;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection        "";
        client_max_body_size 30M;
        # MCP streams responses.
        proxy_buffering off;
        proxy_read_timeout 300s;
    }
}
```

</details>

<details>
<summary><b>Dokploy, CapRover or another PaaS</b></summary>

Set these in `.env`:

```bash
ATHENA_DATA_DIR=../files          # Dokploy's persistent directory
ATHENA_EDGE_NETWORK=dokploy-network
ATHENA_EDGE_EXTERNAL=true
```

Keep `ATHENA_DATA_DIR` relative. Dokploy cleans up absolute bind-mount paths on
redeploy, which would delete the database. Then add your domain in the platform
UI, pointing at service `wiki`, port `3000`.

</details>

### 3. Check it

```bash
docker compose ps                     # all three healthy or running
docker compose logs -f wiki           # "listening", then the indexer
```

Log in, create a page, connect your AI and ask it to find that page.

## Backups

**Athena v2 makes no backups by itself. Set them up before you put real content
into it.** v1's hourly backup container does not carry over.

Everything lives in one Postgres database: pages, history, uploads, logins, the
search index and the statistics. One dump covers it:

```bash
docker compose exec -T postgres pg_dump -U athena -Fc athena > athena-$(date +%F).dump
```

Run that from cron, or with whatever already backs up your server, and copy the
file somewhere else. To restore into a fresh installation:

```bash
docker compose up -d postgres
docker compose exec -T postgres pg_restore -U athena -d athena --clean --if-exists < athena-2026-12-16.dump
docker compose up -d
```

Try a restore once before you rely on the dumps. The search index comes back
with the dump; if you skip it, the indexer rebuilds it.

## Configuration

| Variable | Default | |
|---|---|---|
| `PUBLIC_URL` | required | The one address Athena is served at, no path |
| `WIKI_PASSWORD` | required | Your login, 16 characters or more. Changing it logs out every browser |
| `POSTGRES_PASSWORD` | required | Used only inside the compose network. Use hex |
| `ATHENA_DATA_DIR` | `../data-v2` | Where Postgres and the model live |
| `TRUST_PROXY` | `1` | Reverse proxies in front. `0` without one |
| `EMBEDDINGS_PROVIDER` | `tei` | `tei` or `openai` |
| `EMBEDDINGS_URL` | `http://tei:80` | |
| `EMBEDDINGS_MODEL` | `intfloat/multilingual-e5-small` | |
| `EMBEDDINGS_API_KEY` | | For hosted OpenAI-compatible endpoints |
| `ATHENA_EDGE_NETWORK` | `athena-v2-edge` | The network your proxy joins |
| `ATHENA_EDGE_EXTERNAL` | `false` | `true` when the platform owns that network |
| `TZ` | `UTC` | |

## Security

- One user, one password. Athena refuses to start with a password under 16
  characters.
- Five wrong passwords lock an address for 15 minutes, doubling up to 24 hours.
  After 20 failures in an hour from anywhere, Athena accepts one attempt every
  10 seconds. The counters live in Postgres, so a restart does not reset them.
- The rate limiter trusts `X-Forwarded-For` as written by your proxy. Anything
  else on the edge network could reach the wiki directly and forge it, so keep
  that network to the proxy where you can.
- Sessions are signed `HttpOnly` cookies that last 30 days. The signing key
  depends on the password, so changing it ends every session.
- The server accepts writes from browsers only from its own origin.
- OAuth clients register themselves but cannot do anything until you click
  **Allow**. Token secrets are stored as hashes.
- What an AI may do belongs to its login, not to the OAuth scope, so a client
  cannot ask for more than you gave it. Every request reads it again. A stored
  value that cannot be read counts as no access, never as full access.
- A space an AI has no access to does not exist for it: not in lists, search,
  statistics or history, and a page there gives the same answer as a missing
  page, also by an old address or its id. Its name is never mentioned to it,
  except *Conversations* and *Inbox*, which the tools name themselves.
- Two limits remain. If a page the AI can read links to a hidden page, the AI
  sees that link's text and address, since they are part of the text it reads.
  And what an AI has already read, it has read: removing access does not take
  it back.
- Uploads need a login. Only PNG, JPEG, GIF, WebP and AVIF, recognized by their
  bytes, display inline. Everything else, SVG included, downloads.
- Raw HTML in pages shows as source and never runs. The app sends a strict
  Content Security Policy.
- Diagrams are drawn as images. Whatever a diagram contains, it cannot run
  scripts, load anything or change the page; the cost is that links in a
  diagram are not clickable.
- Pages show only uploaded images. An image from another server would let a
  page an AI wrote send data elsewhere the moment you open it, so the browser
  does not load it. Upload the image instead.

## Development

You need Bun 1.3 or later and a Postgres with pgvector for the tests:

```bash
bun install
docker run -d --name athena-test-pg -e POSTGRES_USER=athena -e POSTGRES_PASSWORD=test \
  -e POSTGRES_DB=athena_test -p 127.0.0.1:55432:5432 pgvector/pgvector:pg18
bun run check         # typecheck, lint, tests
```

Tests create a database per file on `TEST_DATABASE_URL`, which defaults to that
container. Search tests use a fake embedding server.

To run the app, build the browser app once and start the server, or use Vite
for the browser app while you work on it:

```bash
bun run build
DATABASE_URL=postgres://athena:test@127.0.0.1:55432/athena_dev \
PUBLIC_URL=http://localhost:3000 TRUST_PROXY=0 \
WIKI_PASSWORD=dev-password-0123456789 bun run dev
bun run dev:web       # Vite on :5173, proxies the server routes to :3000
```

With Vite, set `PUBLIC_URL=http://localhost:5173` for the server, because it
only accepts writes from its own origin.

The code is one package in three folders:

| Folder | |
|---|---|
| `src/shared` | The Markdown parser and serializer, used by the browser and the server |
| `src/server` | Hono app, page service, login, MCP, search, statistics |
| `src/web` | The React app and the Tiptap editor |

The browser API and the MCP tools both call the page service in
`src/server/pages.ts`, and nothing else writes pages.

Colors, type sizes, spacing and radii live in `design/tokens.json`, for the app,
the website and the login pages alike. After changing it, run `bun run tokens`.
`bun run screenshots` takes the pictures in this README again; it needs the
test database and Playwright's Chromium. See [design/README.md](design/README.md).

## License

Apache 2.0, see [LICENSE](LICENSE).
