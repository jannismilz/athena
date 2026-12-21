/**
 * Takes the pictures of the app: `bun run screenshots`.
 *
 * Builds the app, starts it on the browser tests' database (tests/e2e/server.ts empties it),
 * fills a demo wiki with fixed content through the API and the MCP endpoint, and writes
 *
 *   design/screenshots/views/   every view, light and dark, at 1440, 1024 and 390 px (not committed)
 *   design/screenshots/         the few pictures the README and the website show (committed)
 *   website/index.html          the page picture, embedded, since the website is one file
 *
 * The demo content is fixed text below, so two runs give the same pictures apart from clock
 * times. `--out <dir>` writes somewhere else, for a before and after comparison.
 *
 * Environment: E2E_DATABASE_URL, E2E_PORT, E2E_USERNAME and E2E_PASSWORD, as in playwright.config.ts.
 */

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Browser, type BrowserContext, chromium, type Page } from '@playwright/test'

const ROOT = join(import.meta.dir, '..')
const outFlag = process.argv.indexOf('--out')
const OUT = outFlag > 0 ? process.argv[outFlag + 1]! : join(ROOT, 'design/screenshots')
const PORT = Number(process.env.E2E_PORT ?? 3210)
const BASE = `http://localhost:${PORT}`
const USERNAME = process.env.E2E_USERNAME ?? 'admin'
const PASSWORD = process.env.E2E_PASSWORD ?? 'e2e-password-1234567'
const WIDTHS = [1440, 1024, 390] as const
const THEMES = ['light', 'dark'] as const
type Theme = (typeof THEMES)[number]
const SHOTS_START = '<!-- screenshots:start -->'
const SHOTS_END = '<!-- screenshots:end -->'

// ── Demo content ────────────────────────────────────────────────────────────

const INFRASTRUCTURE = `One small server runs everything. This page says what is on it, how a request gets there, and what was decided along the way.

## Overview

| Service | Address | Runs on |
|---|---|---|
| Wiki | wiki.example.com | athena-1 |
| Git | git.example.com | athena-1 |
| Backups | none, pulled over SSH | vault-2 |

Requests arrive at the reverse proxy, which ends TLS and passes them on by host name.

\`\`\`mermaid
flowchart LR
  you([Browser]) --> proxy[Caddy]
  ai([Claude]) --> proxy
  proxy --> wiki[Athena]
  wiki --> db[(Postgres)]
  wiki --> tei[Embeddings]
\`\`\`

## Deploy

A deploy pulls the new image and restarts one container. It takes about ten seconds.

\`\`\`bash
# on athena-1
cd /srv/athena
docker compose pull wiki
docker compose up -d wiki
curl -fsS https://wiki.example.com/health
\`\`\`

The proxy needs one block per host:

\`\`\`ts
const hosts = ['wiki.example.com', 'git.example.com']

export function upstream(host: string): string {
  if (!hosts.includes(host)) throw new Error(\`unknown host: \${host}\`)
  return host.startsWith('wiki') ? 'athena:3000' : 'forgejo:3000'
}
\`\`\`

## Backups

- [x] Nightly \`pg_dump\` to vault-2
- [x] Restore tested in November
- [ ] Alert when a dump is older than 36 hours

> One dump holds pages, history, uploads and the search index. There is nothing else to copy.

## Decisions

Staging stays on the smaller instance until Q3, to keep budget for the migration.
`

type Seed = { title: string; markdown?: string; children?: Seed[] }

const WORK: Seed[] = [
  {
    title: 'Infrastructure',
    markdown: INFRASTRUCTURE,
    children: [
      {
        title: 'DNS',
        markdown: 'Records live at the registrar. The zone has a TTL of one hour.\n',
      },
      { title: 'Certificates', markdown: 'Caddy renews them. Nothing to do by hand.\n' },
      { title: 'Restore procedure', markdown: '1. Stop the wiki.\n2. Load the newest dump.\n' },
    ],
  },
  {
    title: 'Projects',
    children: [
      {
        title: 'Queue migration',
        markdown:
          '## Goal\n\nMove the job queue from Redis to Postgres before Q3.\n\n## Open questions\n\n- Retry policy for failed jobs\n- How long finished jobs are kept\n',
      },
      { title: 'Public API', markdown: '## Limits\n\n100 requests a minute for each key.\n' },
    ],
  },
  {
    title: 'Meeting notes',
    children: [
      { title: '2026-12-01 Planning', markdown: 'Agreed on the order of the migration.\n' },
      { title: '2026-12-08 Review', markdown: 'The staging run finished without errors.\n' },
    ],
  },
  { title: 'Onboarding', markdown: 'Accounts, keys and the first week.\n' },
  { title: 'Glossary', markdown: '**TEI** is the embedding model server.\n' },
]

const HOME: Seed[] = [
  { title: 'Reading list', markdown: '- [ ] Designing Data-Intensive Applications\n' },
  { title: 'Recipes', children: [{ title: 'Sourdough', markdown: '500 g flour, 350 g water.\n' }] },
]

// ── Helpers ─────────────────────────────────────────────────────────────────

async function run(command: string[], env?: Record<string, string>): Promise<void> {
  const child = Bun.spawn(command, { cwd: ROOT, env: { ...process.env, ...env }, stdout: 'ignore' })
  if ((await child.exited) !== 0) throw new Error(`${command.join(' ')} failed`)
}

async function untilHealthy(): Promise<void> {
  for (let i = 0; i < 240; i++) {
    const ok = await fetch(`${BASE}/health`).then(
      r => r.ok,
      () => false,
    )
    if (ok) return
    await Bun.sleep(250)
  }
  throw new Error('The server did not start.')
}

async function api<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const response = await page.request.fetch(`${BASE}/api${path}`, {
    method,
    data,
    headers: { origin: BASE },
  })
  if (!response.ok()) throw new Error(`${method} ${path}: ${response.status()}`)
  return (await response.json()) as T
}

type Created = { id: number; path: string; rev: number }

async function seed(page: Page, spaceId: number, items: Seed[], parentId?: number): Promise<void> {
  for (const item of items) {
    const created = await api<Created>(page, 'POST', '/pages', {
      spaceId,
      parentId,
      title: item.title,
      markdown: item.markdown ?? '',
    })
    if (item.children) await seed(page, spaceId, item.children, created.id)
  }
}

/** One tool call as an AI, with a named token. Fills the history and the statistics. */
async function tool(token: string, name: string, args: Record<string, unknown>): Promise<void> {
  const response = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  if (!response.ok) throw new Error(`${name}: ${response.status} ${await response.text()}`)
}

async function fill(page: Page): Promise<void> {
  const work = await api<{ id: number }>(page, 'POST', '/spaces', { name: 'Work' })
  const home = await api<{ id: number }>(page, 'POST', '/spaces', { name: 'Home' })
  await api(page, 'POST', '/spaces', { name: 'Private' })
  // Work is shared, so the Members dialog has someone in it.
  const names = await api<{ id: number; username: string }[]>(page, 'GET', '/users/names')
  for (const [username, level] of [
    ['anna', 'write'],
    ['ben', 'read'],
  ]) {
    const user = names.find(n => n.username === username)!
    await api(page, 'PUT', `/spaces/${work.id}/members/${user.id}`, { level })
  }
  await seed(page, work.id, WORK)
  await seed(page, home.id, HOME)

  const claude = await api<{ token: string }>(page, 'POST', '/ai/tokens', {
    name: 'Claude',
    access: { default: 'write', spaces: {} },
  })
  await api(page, 'POST', '/ai/tokens', {
    name: 'Cursor',
    access: { default: 'read', spaces: { [home.id]: 'none' } },
  })
  for (const query of ['deploy', 'restore procedure', 'queue retry policy', 'mqtt credentials'])
    await tool(claude.token, 'search_knowledge', { query })
  await tool(claude.token, 'search_knowledge', { query: 'queue retry policy' })
  await tool(claude.token, 'get_page', { path: 'work/infrastructure' })
  await tool(claude.token, 'append_to_page', {
    path: 'work/infrastructure',
    heading: 'Decisions',
    content: 'Backups move to the second site once vault-2 is replaced.',
  })
  await tool(claude.token, 'capture_note', {
    title: 'Staging certificate',
    content: 'The staging certificate expires in March.',
  })

  // A trashed page, so the trash is not empty.
  const draft = await api<Created>(page, 'POST', '/pages', {
    spaceId: work.id,
    title: 'Old draft',
    markdown: 'Superseded.\n',
  })
  await api(page, 'DELETE', `/pages/${draft.id}`)
}

async function context(browser: Browser, theme: Theme, width: number, state: object, scale = 1) {
  const ctx = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 900 },
    deviceScaleFactor: scale,
    colorScheme: theme,
    reducedMotion: 'reduce',
    storageState: state as never,
  })
  // The app reads its theme from localStorage before the first paint.
  await ctx.addInitScript(t => localStorage.setItem('athena.theme', t), theme)
  return ctx
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle')
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'))
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(150)
}

/** Every view: a name and how to get there. */
const VIEWS: { name: string; open: (page: Page, width: number) => Promise<void> }[] = [
  {
    name: 'page',
    open: async page => {
      await page.goto(`${BASE}/p/work/infrastructure`)
      await page.locator('.tiptap').waitFor()
    },
  },
  {
    name: 'page-code',
    open: async page => {
      await page.goto(`${BASE}/p/work/infrastructure`)
      await page.locator('.tiptap h2', { hasText: 'Deploy' }).scrollIntoViewIfNeeded()
      await page.evaluate(() => window.scrollBy(0, 260))
    },
  },
  {
    name: 'diagram-edit',
    open: async page => {
      await page.goto(`${BASE}/p/work/infrastructure`)
      await page.locator('.diagram img').click()
      await page.locator('.diagram-block.editing').waitFor()
    },
  },
  {
    name: 'sidebar',
    open: async (page, width) => {
      await page.goto(`${BASE}/p/work/infrastructure`)
      await page.locator('.tiptap').waitFor()
      if (width <= 860) await page.locator('.mobile-bar button').first().click()
      else await page.locator('.space-switcher > button').click()
    },
  },
  {
    name: 'palette',
    open: async page => {
      await page.goto(`${BASE}/p/work/infrastructure`)
      await page.locator('.tiptap').waitFor()
      await page.keyboard.press('Control+k')
      await page.locator('.palette-input input').fill('restore')
      await page.locator('.result-title').first().waitFor()
    },
  },
  {
    name: 'move',
    open: async page => {
      await page.goto(`${BASE}/p/work/infrastructure/dns`)
      await page.locator('.tiptap').waitFor()
      await page.keyboard.press('Control+k')
      await page.locator('.palette-input input').fill('>move')
      await page.keyboard.press('Enter')
      await page.locator('dialog[open]:not(.palette)').waitFor()
    },
  },
  {
    name: 'space',
    open: async page => {
      await page.goto(`${BASE}/p/work`)
    },
  },
  {
    name: 'history',
    open: async page => {
      await page.goto(`${BASE}/p/work/infrastructure?view=history`)
      await page.locator('.history-list button').first().waitFor()
    },
  },
  {
    name: 'settings',
    open: async page => {
      await page.goto(`${BASE}/settings`)
      await page.locator('.list-row').first().waitFor()
    },
  },
  {
    name: 'ai-access',
    open: async page => {
      await page.goto(`${BASE}/settings`)
      await page.getByRole('button', { name: 'Edit Cursor' }).click()
      await page.locator('dialog[open]').waitFor()
    },
  },
  {
    name: 'members',
    open: async page => {
      await page.goto(`${BASE}/p/work/infrastructure`)
      await page.locator('.tiptap').waitFor()
      await page.keyboard.press('Control+k')
      await page.locator('.palette-input input').fill('>members')
      await page.keyboard.press('Enter')
      await page.locator('dialog[open]:not(.palette)').waitFor()
    },
  },
  {
    name: 'users',
    open: async page => {
      await page.goto(`${BASE}/users`)
      await page.locator('.list-row').first().waitFor()
    },
  },
  {
    name: 'stats',
    open: async page => {
      await page.goto(`${BASE}/stats`)
      await page.locator('.tile').first().waitFor()
    },
  },
  {
    name: 'trash',
    open: async page => {
      await page.goto(`${BASE}/trash`)
    },
  },
  {
    name: 'print',
    open: async page => {
      await page.addInitScript(() => {
        window.print = () => {}
      })
      await page.goto(`${BASE}/p/work/infrastructure?view=print`)
      await page.locator('.print-title').waitFor()
    },
  },
]

async function shoot(
  ctx: BrowserContext,
  view: (typeof VIEWS)[number],
  width: number,
  file: string,
) {
  const page = await ctx.newPage()
  try {
    await view.open(page, width)
    await settle(page)
    await page.screenshot({ path: file })
  } catch (error) {
    console.error(`  failed: ${file}\n  ${String(error).split('\n')[0]}`)
  } finally {
    await page.close()
  }
}

/** The login and OAuth approval pages come from the server and follow the OS setting. */
async function serverPages(browser: Browser, state: object, views: string): Promise<void> {
  const registered = await fetch(`${BASE}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://claude.ai/callback'] }),
  }).then(r => r.json() as Promise<{ client_id: string }>)
  const authorize =
    `${BASE}/authorize?response_type=code&client_id=${registered.client_id}` +
    `&redirect_uri=${encodeURIComponent('https://claude.ai/callback')}` +
    '&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256'
  for (const theme of THEMES) {
    for (const width of [1440, 390]) {
      const anonymous = await browser.newContext({
        viewport: { width, height: width === 390 ? 844 : 900 },
        colorScheme: theme,
      })
      const login = await anonymous.newPage()
      await login.goto(`${BASE}/login`)
      await login.screenshot({ path: join(views, `login-${theme}-${width}.png`) })
      await login.locator('input[name=username]').fill(USERNAME)
      await login.locator('input[name=password]').fill('wrong password')
      await login.locator('button').first().click()
      await login.screenshot({ path: join(views, `login-error-${theme}-${width}.png`) })
      await anonymous.close()

      const ctx = await context(browser, theme, width, state)
      const consent = await ctx.newPage()
      await consent.goto(authorize)
      await consent.screenshot({
        path: join(views, `approve-${theme}-${width}.png`),
        fullPage: true,
      })
      await ctx.close()
    }
  }
}

/**
 * The website is one file, so its screenshot is inside it: writes the page picture of both
 * themes into website/index.html, between the screenshot markers. CSS shows the one that fits.
 */
async function embed(): Promise<void> {
  const file = join(ROOT, 'website/index.html')
  const html = await readFile(file, 'utf8')
  const start = html.indexOf(SHOTS_START)
  const end = html.indexOf(SHOTS_END)
  if (start < 0 || end < start) return
  const alt =
    'Athena with a page named Infrastructure open: the page tree on the left, a table, a diagram and code in the middle, the outline on the right.'
  const images = await Promise.all(
    THEMES.map(async theme => {
      const data = await readFile(join(OUT, `page-${theme}.png`))
      return `        <img class="shot-${theme}" width="1280" height="800" alt="${alt}" src="data:image/png;base64,${data.toString('base64')}">`
    }),
  )
  await writeFile(
    file,
    `${html.slice(0, start + SHOTS_START.length)}\n${images.join('\n')}\n        ${html.slice(end)}`,
  )
}

// ── Run ─────────────────────────────────────────────────────────────────────

await run(['bun', 'run', 'build'])
const server = Bun.spawn(['bun', 'tests/e2e/server.ts'], {
  cwd: ROOT,
  stdout: 'ignore',
  env: {
    ...process.env,
    DATABASE_URL:
      process.env.E2E_DATABASE_URL ?? 'postgres://athena:test@127.0.0.1:55432/athena_e2e',
    PORT: String(PORT),
    PUBLIC_URL: BASE,
    ADMIN_USERNAME: USERNAME,
    ADMIN_PASSWORD: PASSWORD,
    EMBEDDINGS_URL: 'http://127.0.0.1:9',
    TRUST_PROXY: '0',
  },
})

const browser = await chromium.launch()
try {
  await untilHealthy()
  const views = join(OUT, 'views')
  await rm(views, { recursive: true, force: true })
  await mkdir(views, { recursive: true })

  // Log in once and fill the wiki. Every later context reuses the session.
  const first = await browser.newContext()
  const page = await first.newPage()
  await page.goto(`${BASE}/login`)
  await page.locator('input[name=username]').fill(USERNAME)
  await page.locator('input[name=password]').fill(PASSWORD)
  await page.locator('button').first().click()
  await page.waitForURL(url => !url.pathname.startsWith('/login'))
  await fill(page)
  const state = await first.storageState()
  await first.close()

  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      const ctx = await context(browser, theme, width, state)
      for (const view of VIEWS)
        await shoot(ctx, view, width, join(views, `${view.name}-${theme}-${width}.png`))
      await ctx.close()
      console.log(`${theme} ${width}`)
    }
  }
  await serverPages(browser, state, views)

  // The pictures the README and the website show: a tighter window, sharp on dense screens.
  for (const theme of THEMES) {
    const ctx = await context(browser, theme, 1280, state, 2)
    await ctx.pages()[0]?.close()
    for (const name of ['page', 'palette', 'ai-access', 'history']) {
      const view = VIEWS.find(v => v.name === name)!
      const shot = await ctx.newPage()
      await shot.setViewportSize({ width: 1280, height: 800 })
      await view.open(shot, 1280)
      await settle(shot)
      await shot.screenshot({ path: join(OUT, `${name}-${theme}.png`) })
      await shot.close()
    }
    await ctx.close()
  }
  if (outFlag < 0) await embed()
  console.log(`Written to ${OUT}`)
} finally {
  await browser.close()
  server.kill()
}
