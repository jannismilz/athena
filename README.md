<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design/wordmark-dark.svg">
    <img src="design/wordmark.svg" alt="Athena" height="44">
  </picture>
</p>

<h1 align="center">A personal wiki your AI writes to</h1>

<p align="center">
  Athena is a small wiki with an MCP server built in. You browse and edit pages in the browser<br>
  like in Notion. Claude, ChatGPT or Cursor search the same pages, read them,<br>
  and file what you tell them back as plain Markdown.
</p>

<p align="center">
  <a href="#install"><b>Install</b></a> ·
  <a href="#connect-your-ai"><b>Connect your AI</b></a> ·
  <a href="#reference"><b>Reference</b></a> ·
  <a href="https://jannismilz.github.io/athena/"><b>Website</b></a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="design/screenshots/page-dark.png">
  <img src="design/screenshots/page-light.png" alt="Athena with a page open: the page tree on the left, a table, a diagram and code in the middle, the outline on the right.">
</picture>

## What you get

Most AI memory is a store you cannot open. This one is a wiki you can open, edit and search
yourself.

<table>
  <tr>
    <td width="50%" valign="top">
      <b>Two kinds of search</b><br>
      Exact terms go to the full-text index, vague questions go to the vector index, and
      reciprocal rank fuses the two lists. Neither can bury the other's hits.
    </td>
    <td width="50%" valign="top">
      <b>An editor you would use anyway</b><br>
      Spaces with subpages, slash commands, code, diagrams, autosave, a trash, PDF export, light
      and dark. If an AI changed a page while you were typing, you choose between your text and
      theirs.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>History names the AI</b><br>
      Every AI write is its own version, with a diff and a restore button. The name comes from
      the login you approved, never from what the model says about itself.
    </td>
    <td valign="top">
      <b>Appends, not rewrites</b><br>
      Adding one fact adds one paragraph, and the rest of the page stays as you wrote it. A full
      rewrite must name the version it read, so an AI cannot overwrite text it has not seen.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>Share a space</b><br>
      Every user has their own spaces and adds others to read, or to read and write. Nobody
      else knows a space exists, admins included. Accounts are made by an admin.
    </td>
    <td valign="top">
      <b>Statistics with an opinion</b><br>
      Past the page counts they list the searches that found nothing, which AI did what, and
      the state of the search index.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>Permissions per space</b><br>
      Each AI login has a name and a level: no access, read, or read and write. Set one for all
      spaces and exceptions per space. A space an AI may not see does not exist for it.
    </td>
    <td valign="top">
      <b>Nothing to escape from</b><br>
      Plain Markdown in Postgres, self-hosted, Apache 2.0. One <code>pg_dump</code> is a
      complete backup, uploads included.
    </td>
  </tr>
</table>

## Day to day

You talk normally. The assistant picks the tool and the place, and leaves a page you can open
yourself.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="design/example-dark.svg">
  <img src="design/example.svg" alt="You tell the assistant that backups move to the second site. It adds the sentence under Decisions on the Infrastructure page, and the history names Claude." width="760">
</picture>

More of the same:

| You say | The assistant calls | What happens |
|---|---|---|
| "The API limit is 100 requests a minute, write that down." | `append_to_page` | One line under *Limits* in `work/api`. The rest of the page stays untouched |
| "Staging runs on db-2 now, not db-1." | `get_page`, `edit_page` | Replaces that one passage in `work/infrastructure` |
| "What did we decide about the queue retry policy?" | `search_knowledge` | Finds nothing and says so. Statistics list the search, so you see what your wiki is missing |
| "That was a useful debugging session, keep it." | `save_conversation` | A summary at `conversations/2026-12/queue-backlog` |
| "Remind me to look at the firewall rules sometime." | `capture_note` | A note in the *Inbox* space, for you to file later |

<details>
<summary>What the first call looks like</summary>

The assistant sends this to `append_to_page`:

```json
{
  "path": "work/infrastructure",
  "heading": "Decisions",
  "content": "Backups move to the second site once vault-2 is replaced."
}
```

Athena adds the sentence at the end of the *Decisions* section, or creates the heading at the
end of the page if it is missing. It normalizes the Markdown and stores a version under the
login's name.

</details>

Afterwards the history shows who wrote what, with a diff, and you can restore any version:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="design/screenshots/history-dark.png">
  <img src="design/screenshots/history-light.png" alt="The history of the Infrastructure page: a version by Claude, marked AI, with the added sentence in a diff, and the version you created.">
</picture>

**Adding people.** Nobody can sign up. An admin opens **Users** at the bottom of the sidebar (or
types `>users` in the command palette), picks *New user* and enters a username, a first password
and a role. Tell the new user their password yourself. They log in to an empty wiki and change
it under **Settings → Session**. On the same page an admin can make someone an admin or a member,
set a new password for someone who forgot theirs, and delete users.

**Sharing a space.** Every space belongs to the user who created it. To share one, open the
space menu at the top of the sidebar and pick *Members…* (or type `>members` in the command
palette). Add someone from the list of users as *Read* or *Read and write*, change their level
or remove them. Each change counts at once.

- **Read** shows the pages, their history and the trash, with nothing that would change them:
  the text cannot be edited, and there is no new page, move, restore or delete. The page bar
  says *Read only*.
- **Read and write** is everything except managing the space itself.
- **Leaving.** A member leaves with *Leave “…”* in the same menu. Only the owner can add them
  again.
- **Handing over.** The owner picks *Make owner* on a member's row. The new owner then manages
  the space, and the old one stays in it with write access.

A user who is in no space yet gets a start page that offers to create one.

## How it fits together

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="design/architecture-dark.svg">
  <img src="design/architecture.svg" alt="The browser and AI clients reach the wiki process, which uses the embedding model tei and stores everything in Postgres with pgvector." width="760">
</picture>

One process serves the wiki, the API, the MCP server, the search indexer and the statistics.
Postgres holds everything, uploads included. Passwords and the database credentials never
leave the server.

## Install

You need Docker and about ten minutes. Claude.ai also needs a domain with TLS to reach it.

```bash
mkdir athena && cd athena
curl -fsSLO https://raw.githubusercontent.com/jannismilz/athena/main/docker-compose.yml
curl -fsSL -o .env https://raw.githubusercontent.com/jannismilz/athena/main/.env.example
$EDITOR .env          # PUBLIC_URL, ADMIN_PASSWORD (12+ characters), POSTGRES_PASSWORD
docker compose up -d
```

Those two files are the whole installation. The wiki itself is the image
`ghcr.io/jannismilz/athena`, published for amd64 and arm64 with each release, so nothing is built
on your machine.

1. **Fill in three values.** `PUBLIC_URL`, `ADMIN_PASSWORD` with 12 characters or more, and
   `POSTGRES_PASSWORD`. Everything else has a default.
2. **Bring the stack up.** Docker pulls the images and starts three containers: the wiki, the
   embedding model and Postgres. On first start TEI downloads the model, a few hundred MB. Saving and keyword search work
   right away, and search by meaning starts once the model is loaded.
3. **Log in and create a space.** Open `PUBLIC_URL`, log in as `admin` with `ADMIN_PASSWORD`
   and write your first page. Change the password under **Settings → Session**; the one in
   `.env` is only read on the first start. Accounts for other people are made under **Users**,
   see [Day to day](#day-to-day).
4. **Connect your assistant.** See the next section.

No container publishes a port: the wiki is reached through a [reverse proxy](#2-reverse-proxy).
To try it on your own machine, set `PUBLIC_URL=http://localhost:3000` and put a port mapping
into a `docker-compose.override.yml` next to the compose file:

```yaml
services:
  wiki:
    ports: ['127.0.0.1:3000:3000']
```

> [!WARNING]
> Athena makes no backups by itself. Set up [backups](#backups) before you put real content
> into it.

> [!NOTE]
> **Coming from v1?** Nothing migrates from the Wiki.js version; this one starts empty, and
> the two can run side by side under two addresses. Use a new folder, not the one v1
> runs from. On Dokploy, deploy it as a new app, and the old one stays untouched. With plain
> Docker Compose both are the project `athena` and would replace each other's containers,
> so add `COMPOSE_PROJECT_NAME=athena-v2` to the new `.env`. The volumes and the network
> then start with `athena-v2` instead of `athena`.

**Updating.** The compose file asks for the image tag `2`, which moves with each 2.x release,
and looks for a newer one on every start. So this updates Athena, and the database migrates
itself when the new version starts:

```bash
docker compose up -d
```

To stay on one release, name it in `.env`, for example `ATHENA_VERSION=2.0.0`. Make a
[backup](#backups) before you update.

For a real server, see [Deploy to a server](#deploy-to-a-server).

## Connect your AI

The MCP endpoint is `PUBLIC_URL` plus `/mcp`, for example `https://wiki.example.com/mcp`.

**Claude.ai and other OAuth clients.** Add a custom connector with that URL. Claude opens
Athena in your browser. Log in if you aren't already, give the AI a name, choose what it may
read and write, and click **Allow**.

**Cursor and other clients that send a token.** Create a named token under
**Settings → AI access**, with the same choices. Athena shows the secret once. Send it as a
bearer token:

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

Every user connects their own AIs. Both kinds of login appear under **Settings → AI access** of
the user who made or approved them, and of nobody else. There you can rename them, change what
they may do, or lock them out. An AI can never do more than you: if you can only read a space,
so can your AI. In the history it appears under its name and yours, such as `Claude (jannis)`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="design/screenshots/ai-access-dark.png">
  <img src="design/screenshots/ai-access-light.png" alt="The dialog for an AI login: its name, the access to all spaces, and an exception for each space.">
</picture>

---

## Reference

The details, for when you run Athena for real.

| | |
|---|---|
| **Use it** | [The wiki](#the-wiki) · [Names and permissions](#names-and-permissions) · [Tools](#tools) · [Search](#search) |
| **Run it** | [Deploy to a server](#deploy-to-a-server) · [Backups](#backups) · [Configuration](#configuration) |
| **Trust it** | [Security](#security) |
| **Change it** | [Development](#development) |

### The wiki

- **Spaces** hold pages, and pages hold subpages. A folder is a page without
  text. Addresses follow the tree: `/p/work/servers/dns`.
- **Owners and members.** Every user can create a space and owns it. The owner
  adds members, who can read, or read and write. Nobody else knows the space
  exists, admins included.

  | You are | You can |
  |---|---|
  | Not a member | Nothing. The space does not exist for you |
  | Member, read | Read pages and their history, and search them |
  | Member, write | Also create, edit, move, restore versions, use the trash and upload |
  | Owner | Also rename the space, delete it, manage its members and hand it over |

  A space has exactly one owner. Handing it over makes you a member with write
  access. A member can leave a space; the owner hands it over first. All of
  this is in *Members…* in the space menu; see
  [Sharing a space](#day-to-day).
- **Command palette.** ⌘K (Ctrl+K) finds pages by title and by text, and runs
  commands: create a page or a space, go to a space, the trash, statistics or
  settings, act on the open page (history, PDF and Markdown export, copy as
  Markdown, page width, move, trash), show the space's members, rename, delete or leave
  the space, switch the theme, log out. Commands that would change a space
  you can only read are left out. Start with `>` for commands only. A name
  nothing has yet is offered as *Create page "…"* and *Create space "…"* once
  the search has finished. The page menu lists the same page commands.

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
- **Page width.** A page's text is a reading column by default.
  **Settings → Page width** can widen it to the whole screen beside the
  outline, and the button beside a page's save status, also *Full width* in
  the page menu and the palette, changes it for one page. Both are kept with
  your account, so they follow you to every browser, and nobody else sees
  them. Readers have the button too.
- **Sidebar.** **Settings → Sidebar → Compact** turns the links at the bottom of
  the sidebar into one row of icons, named when you point at them. Each browser
  keeps its own choice, like the theme.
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
- **Trash.** Deleting a page sends it and its subpages to the trash. It lists
  what was deleted in the spaces you can read. Restoring, deleting for good and
  *Empty trash* need write access, and empty only the spaces you can write. AIs
  with write access can delete, but not for good.
- **PDF.** Export from the page menu. The print view is always light, even in
  dark mode.
- **Markdown.** *Export Markdown* in the page menu downloads the page as a file
  named after its address (`dns.md`), with the title as the first heading.
  Images and links to pages point back to the wiki, for someone logged in.
- **Statistics** show what is in the wiki, which AI did what, searches that
  found nothing, the state of the search index, and how much space uploads use.
  They are your own: pages of the spaces you can read, your own searches and AI
  calls. The sizes of uploads and the database cover the whole install, so only
  admins see them. The AI calls, searches and failures cover the last 7, 30 or
  90 days, the last year, or all time; beyond a year the chart counts calls per
  month.

Markdown is the only stored format. The browser and the server share one parser
and one serializer, and the server normalizes every write with them. An AI's
`* item` is stored as `- item`, so your next typo fix shows up in the diff as a
typo fix and nothing else. If normalizing would change the words of a page, the
server refuses the write. Raw HTML is kept as source and never runs. A page can
hold up to 200,000 characters; beyond that, split it into subpages.

### Names and permissions

Each AI login belongs to the user who created or approved it. It has a name and an access level:
one for all spaces, and exceptions per space. On every call it gets the lower of two levels in
each space: what its user can do there, and what the user set for the AI. *Read and write*
everywhere therefore means everything you can do, and removing you from a space removes your AIs
from it at the same moment. The settings and the approval page offer only the spaces you can
reach.

| Level | The AI can |
|---|---|
| No access | Nothing. The space does not exist for it |
| Read | Search and read pages and their history |
| Read and write | Also create, edit, move, restore versions and move pages to the trash |

For example: read everything, write in Work, never see Private. New spaces use
the level for all spaces, so only an AI with *Read and write* there can create
spaces, and a space it creates belongs to its user. Moving a page needs write
access on both sides.

The history names each change after the login's name at the time and its user,
such as `Cursor (anna)`, never after something the AI typed. Two users can both
have a *Claude* in a shared space and stay apart. A new name applies to the next
change; older ones keep theirs. Two OAuth clients may share a name, since Claude
registers again each time you reconnect it; token names are unique per user. A
change to a login's name or access applies to its next call. Deleting a token,
revoking a client or deleting its user locks it out at once. An OAuth client
approved by one user cannot be approved by another, which only matters if
someone reuses the link of another user's connection.

*Conversations* and *Inbox*, where `save_conversation` and `capture_note` write,
are looked up among your own spaces: one you own first, then the oldest you are
in. If you have none, your AI creates one for you, even if someone else already
has a *Conversations*.

### Tools

Your assistant gets 18 tools.

| Reading | |
|---|---|
| `search_knowledge` | Keyword and semantic search, fused into one ranked list |
| `list_spaces` | The spaces in the wiki |
| `list_pages` | Pages in a space, with paths and timestamps |
| `get_page` | The full Markdown of a page and its `rev` |
| `get_page_structure` | The heading outline without the body, for deciding where things belong |
| `get_page_history` | The versions of a page and who made each one |
| `get_wiki_stats` | Size, activity and searches that found nothing |

| Writing | |
|---|---|
| `create_space` | Start a new space |
| `rename_space` | Rename a space |
| `create_page` | Start a new page |
| `edit_page` | Replace one exact passage and leave the rest alone |
| `append_to_page` | Add under a heading and leave the rest alone |
| `update_page` | Replace the page. Needs the current `rev` |
| `move_page` | Move or rename |
| `delete_page` | Send a page and its subpages to the trash, which only people can restore or empty |
| `restore_page_version` | Bring back an earlier version |
| `save_conversation` | File a summary in the *Conversations* space, by month |
| `capture_note` | Drop a note into the *Inbox* space |

Tools take a path without the prefix, `work/servers/dns`. They also accept a `/p/...` address,
a full URL or a page id.

`update_page` requires the `rev` the AI read, so it cannot overwrite text it has not seen.
`edit_page` needs a passage that appears exactly once on the page. If it appears twice or not
at all, Athena saves nothing and tells the AI why.

### Search

Search combines Postgres full text with vectors from `multilingual-e5-small`,
merged by reciprocal rank fusion. The indexer runs inside the wiki process. It
picks up an AI write at once and your edits after ten quiet seconds, so a change
is searchable within about 15 seconds.

Search by meaning always has a nearest page, however unrelated, so with the
default model a passage must score at least 0.78 and be within 0.05 of the best
one to count. Statistics list a search as one that found nothing when no page
had all its words and the best passage stayed below 0.82. These values were
measured for `multilingual-e5-small`.

If TEI is down, saving and keyword search keep working, and the indexer catches
up once it is back. TEI's image is amd64; an ARM host runs it emulated, which
works but is slower.

### Deploy to a server

A VPS with 2 GB of memory runs all three containers, the embedding model on
CPU included.

#### 1. Start it

Follow [Install](#install) with your domain as `PUBLIC_URL`, and keep the secrets to yourself:
`chmod 600 .env`.

The database and the embedding model live in two Docker volumes, `athena_postgres` and
`athena_tei`. On Dokploy, or with `COMPOSE_PROJECT_NAME` set, they start with that name
instead. The folder holds no data, only the compose file and `.env`.
`docker compose down` keeps the volumes. `docker compose down -v` deletes them, and with them
every page.

#### 2. Reverse proxy

The proxy does TLS and forwards your domain to the `wiki` service on port `3000`.

**Dokploy.** Create a Docker Compose app from this repository, or paste `docker-compose.yml`
into a raw one. Put the three values under
*Environment*, and add your domain under *Domains* with service `wiki` and port `3000`. Dokploy
connects its proxy by itself and names the containers and volumes after the app, so the compose
file needs no change and a second install never touches the first. A redeploy pulls the newest
2.x image.

**A proxy of your own.** Connect its container to the network `athena_default`
(`docker network connect athena_default <proxy>`) and forward to `http://wiki:3000`.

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

The login rate limiter counts per address and takes it from `X-Forwarded-For`, which every
common proxy sets. With an `https` address Athena expects exactly one proxy. Behind two, such
as a CDN in front of your own, set `TRUST_PROXY=2`.

#### 3. Check it

```bash
docker compose ps                     # all three healthy or running
docker compose logs -f wiki           # "listening", then the indexer
```

Log in, create a page, connect your AI and ask it to find that page.

### Backups

**Athena makes no backups by itself. Set them up before you put real content
into it.**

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

### Configuration

Three values are required. The rest is optional and not in `.env.example`; add a line to
`.env` to change one.

| Variable | Default | |
|---|---|---|
| `PUBLIC_URL` | required | The address you open Athena at, no path |
| `ADMIN_PASSWORD` | required once | Password of the first admin, 12 characters or more. Only read on the first start |
| `POSTGRES_PASSWORD` | required | Used only between the containers. Use hex |
| `ADMIN_USERNAME` | `admin` | Name of the first admin. Only read on the first start |
| `ATHENA_VERSION` | `2` | Tag of the image `ghcr.io/jannismilz/athena`. `2` follows the 2.x releases, `2.0.0` stays on one |
| `TRUST_PROXY` | `1` with https, else `0` | Reverse proxies in front |
| `TZ` | `UTC` | Decides the month `save_conversation` files under |

### Security

**Your login**

- Everyone logs in with a username and a password. Nobody can register: the first admin comes
  from `ADMIN_USERNAME` and `ADMIN_PASSWORD`, and Athena refuses to start without a user and
  without a password of 12 characters or more. Every other account is made by an admin. Every
  change in the history carries the username of who made it, and usernames cannot change.
- Passwords are stored as argon2id hashes. A wrong username and a wrong password give the same
  answer in the same time, so the login does not tell which names exist.
- Five failed logins lock an address for 15 minutes, doubling up to 24 hours. After 20
  failures in an hour from anywhere, Athena accepts one attempt every 10 seconds. The counters
  live in Postgres, so a restart does not reset them. They count per address, not per user, so
  nobody can lock a colleague out by guessing their name. Asking for your current password
  before a new one counts the same way.
- The rate limiter trusts `X-Forwarded-For` as written by your proxy. Anything else on the
  proxy's network could reach the wiki directly and forge it. Logging in forgives only your
  own failed attempts, not the ones the same address made for another name.
- Sessions are signed `HttpOnly` cookies that last 30 days. Each user's signing key depends on
  their password, so a new password ends that user's other sessions, and deleting a user ends
  theirs at once. A restart ends none. A new password does not end the user's AI logins:
  after a password someone else knew, check **Settings → AI access** too.
- An admin who is locked out gets a new password on the server, printed once:
  `docker compose exec wiki bun run reset-password admin`, or `bun run reset-password <username>`
  with `DATABASE_URL` set outside Docker.
- The server accepts writes from browsers only from its own origin.

**What an admin can do**

- An admin creates users under **Users**, makes them admins or members, sets a new password
  for them, which ends their sessions, and deletes them. Nothing else: an admin sees no space,
  page or AI login of another user, only how many spaces each one owns. Logging in with an
  unknown name creates nothing.
- There is always at least one admin. The last one cannot be made a member or deleted, and
  nobody can delete themselves: another admin has to.
- Deleting a user ends their sessions and removes their AI logins, their memberships and their
  statistics. Their name stays in the page history. If they own spaces, the admin picks who takes
  them over in the same step. The admin sees how many spaces, not which.

**What a user can reach**

- A user sees only the spaces they own or are a member of. The server checks this on every
  request, in search, the trash and the statistics. A space you are not in gives the same answer
  as one that does not exist, also by an old address or a page id. One you can read but not
  change answers that you can only read it.
- Every user manages their own AI logins, and nobody else's: another user's login answers as
  if it did not exist.
- Four limits remain:
  - A link to an upload works for every logged-in user. Someone removed from a space who kept
    such a link can still open the file.
  - Space addresses are shared by all users. If your new space *Notes* gets the address
    `notes-2`, you learn that a space with the address `notes` exists somewhere.
  - If a page you can read links to a page in a space you cannot, you see the link's text and
    address.
  - What someone has read, they have read. Removing a member does not take it back.

**What an AI can reach**

- OAuth clients register themselves but cannot do anything until you click **Allow**. Athena
  stores token secrets as hashes.
- Every AI login belongs to a user and is bounded by that user on every call: it reaches at
  most the spaces its user owns or is a member of, at no more than their level. Both are read
  again on every request, so removing a user from a space, or deleting the user, applies to
  their AIs' next call.
- What an AI may do within that belongs to its login, not to the OAuth scope, so a client
  cannot ask for more than you gave it. A stored value that cannot be read counts as no
  access, never as full access.
- A space an AI has no access to does not exist for it: not in lists, search, statistics or
  history, and a page there gives the same answer as a missing page, also by an old address or
  its id. Its name is never mentioned to it. *Conversations* and *Inbox* are looked up only
  among its user's spaces, so another user's are neither used nor named.
- Two limits remain. If a page the AI can read links to a hidden page, the AI sees that link's
  text and address, since they are part of the text it reads. And what an AI has already read,
  it has read. Removing access does not take it back.

**What a page can do**

- Uploads need a login. Only PNG, JPEG, GIF, WebP and AVIF, recognized by their bytes, display
  inline. Everything else, SVG included, downloads.
- Raw HTML in pages shows as source and never runs. The app sends a strict Content Security
  Policy.
- Athena draws diagrams as images. Whatever a diagram contains, it cannot run scripts, load
  anything or change the page. The cost is that links in a diagram are not clickable.
- Pages show only uploaded images. An image from another server would let a page an AI wrote
  send data elsewhere the moment you open it, so the browser does not load it. Upload the
  image instead.

### Development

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
PUBLIC_URL=http://localhost:3000 \
ADMIN_PASSWORD=dev-password-0123 bun run dev
bun run dev:web       # Vite on :5173, proxies the server routes to :3000
```

With Vite, set `PUBLIC_URL=http://localhost:5173` for the server, because it
only accepts writes from its own origin.

`docker-compose.yml` runs the released image. To run the whole stack on the image built from
your checkout:

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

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

### Release

```bash
git tag v2.0.0
git push origin v2.0.0
```

The tag decides the version; nobody sets `version` in `package.json` by hand. The tag starts
`.github/workflows/release.yml`. It runs every CI job on the tagged commit, writes the tag's
version into the image's `package.json`, and pushes the image to
`ghcr.io/jannismilz/athena` for amd64 and arm64. `v2.3.1` becomes the image tags `2.3.1`, `2.3`,
`2` and `latest`. A prerelease such as `v2.4.0-rc.1` becomes only `2.4.0-rc.1`. A release made in
the GitHub UI creates its tag and starts the same run.

After the push, the workflow commits the version to `package.json` on `main`, so pull before
your next commit. It skips this for a prerelease and for a tag below the version `main` already
has.

- **Once, after the first push:** the package starts private. On GitHub, open the profile's
  **Packages** tab, then `athena`, **Package settings**, **Change visibility**, **Public**. No
  workflow can do this, and until then a pull without a login is denied.
- `latest` goes to the tag pushed last, not to the highest version.
- Don't push a tag twice: the second run overwrites the image tags. Tag the next version instead.

## License

Apache 2.0, see [LICENSE](LICENSE).
