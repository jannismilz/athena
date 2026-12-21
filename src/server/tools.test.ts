/**
 * The MCP tools end to end: the MCP SDK client talks to the real Hono app
 * with a named token, as Cursor would.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { type Access, FULL_ACCESS } from '../shared/access.ts'
import { buildApp } from './app.ts'
import { Auth, SESSION_COOKIE } from './auth.ts'
import { loadConfig } from './config.ts'
import { embeddingsFor } from './embeddings.ts'
import { startFakeEmbeddings } from './fake-embeddings.ts'
import { indexPending, syncModel } from './indexer.ts'
import { PageService, type Space } from './pages.ts'
import type { Services } from './services.ts'
import { removeMember, setMember } from './spaces.ts'
import { ME, testDatabase, testUser } from './testing.ts'
import type { UserRecord } from './users.ts'

const sql = await testDatabase()
const fake = startFakeEmbeddings()
afterAll(() => fake.stop())
const config = loadConfig({
  PUBLIC_URL: 'https://wiki.example.com',
  DATABASE_URL: 'postgres://unused',
  EMBEDDINGS_URL: fake.url,
  EMBEDDINGS_MODEL: 'test/fake-embeddings',
})
const auth = await Auth.create(sql, { publicUrl: config.PUBLIC_URL, trustProxy: 0 })
const admin = await testUser(sql)
const pages = new PageService(sql, { normalize: text => text })
const services: Services = { config, sql, pages, auth }
const app = buildApp(services, { distDir: '/nonexistent' })
const browser = {
  cookie: `${SESSION_COOKIE}=${auth.mintSession(admin)}`,
  origin: config.PUBLIC_URL,
}

const browserOf = (user: UserRecord) => ({
  cookie: `${SESSION_COOKIE}=${auth.mintSession(user)}`,
  origin: config.PUBLIC_URL,
})

/** A token of the admin's, or of the user whose browser is given. */
async function createToken(
  name: string,
  access?: Access,
  as = browser,
): Promise<{ id: number; token: string }> {
  const response = await app.request('/api/ai/tokens', {
    method: 'POST',
    headers: { ...as, 'content-type': 'application/json' },
    body: JSON.stringify({ name, access }),
  })
  expect(response.status).toBe(201)
  return response.json()
}

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: 'test', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL(`${config.PUBLIC_URL}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: (url, init) => Promise.resolve(app.request(String(url), init)),
  })
  await client.connect(transport)
  return client
}

// biome-ignore lint/suspicious/noExplicitAny: tool results are JSON the tests pick apart
type Result = { ok: boolean; data: any; text: string }

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args })
  const text = (result.content as Array<{ text: string }>)[0]!.text
  return { ok: !result.isError, text, data: result.isError ? null : JSON.parse(text) } as Result
}

let cursor: Client
let cursorToken: { id: number; token: string }

beforeAll(async () => {
  cursorToken = await createToken('Cursor')
  cursor = await connect(cursorToken.token)
})

describe('named tokens', () => {
  test('the list never shows secrets, and a name is unique', async () => {
    const response = await app.request('/api/ai/tokens', { headers: browser })
    const list = await response.json()
    expect(list).toEqual([
      {
        id: cursorToken.id,
        name: 'Cursor',
        access: FULL_ACCESS,
        createdAt: expect.any(String),
        lastUsedAt: expect.any(String),
      },
    ])
    const again = await app.request('/api/ai/tokens', {
      method: 'POST',
      headers: { ...browser, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Cursor' }),
    })
    expect(again.status).toBe(400)
  })

  test('the token API needs the login', async () => {
    const response = await app.request('/api/ai/tokens')
    expect(response.status).toBe(401)
  })

  test('deleting a token locks it out at once', async () => {
    const { id, token } = await createToken('Temporary')
    const client = await connect(token)
    expect((await call(client, 'list_spaces')).ok).toBe(true)

    const deleted = await app.request(`/api/ai/tokens/${id}`, {
      method: 'DELETE',
      headers: browser,
    })
    expect(deleted.status).toBe(204)
    const response = await app.request('/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain('error="invalid_token"')
  })
})

describe('tools', () => {
  test('all tools are listed with the server instructions', async () => {
    const { tools } = await cursor.listTools()
    expect(tools.map(t => t.name).sort()).toEqual([
      'append_to_page',
      'capture_note',
      'create_page',
      'create_space',
      'delete_page',
      'edit_page',
      'get_page',
      'get_page_history',
      'get_page_structure',
      'get_wiki_stats',
      'list_pages',
      'list_spaces',
      'move_page',
      'rename_space',
      'restore_page_version',
      'save_conversation',
      'search_knowledge',
      'update_page',
    ])
    expect(cursor.getInstructions()).toContain('edit_page')
  })

  test('create, read and outline pages', async () => {
    const space = await call(cursor, 'create_space', { name: 'Work' })
    expect(space.data).toEqual({ name: 'Work', slug: 'work' })

    const servers = await call(cursor, 'create_page', {
      parent: 'work',
      title: 'Servers',
      content: '',
    })
    expect(servers.data.path).toBe('work/servers')
    const dns = await call(cursor, 'create_page', {
      parent: 'work/servers',
      title: 'DNS',
      content: '## Setup\n\n```sh\n# comment\n```\n\n## Zones\n\nexample.com\n',
    })
    expect(dns.data).toMatchObject({ path: 'work/servers/dns', title: 'DNS', rev: 1 })
    expect(dns.data.url).toBe('https://wiki.example.com/p/work/servers/dns')

    const page = await call(cursor, 'get_page', { path: '/p/work/servers/dns' })
    expect(page.data).toMatchObject({
      path: 'work/servers/dns',
      rev: 1,
      updatedBy: 'Cursor (admin)',
    })
    expect(page.data.markdown).toContain('example.com')

    const outline = await call(cursor, 'get_page_structure', { path: 'work/servers/dns' })
    expect(outline.data.headings).toEqual([
      { level: 2, text: 'Setup' },
      { level: 2, text: 'Zones' },
    ])

    const list = await call(cursor, 'list_pages', { space: 'work' })
    expect(list.data.map((p: { path: string }) => p.path)).toEqual([
      'work/servers',
      'work/servers/dns',
    ])
    const below = await call(cursor, 'list_pages', { space: 'work/servers' })
    expect(below.data.map((p: { path: string }) => p.path)).toEqual(['work/servers/dns'])

    const spaces = await call(cursor, 'list_spaces')
    expect(spaces.data).toContainEqual({ name: 'Work', slug: 'work', pages: 2 })
  })

  test('a missing page and a space are explained', async () => {
    const missing = await call(cursor, 'get_page', { path: 'work/nothing' })
    expect(missing.ok).toBe(false)
    expect(missing.text).toContain('search_knowledge')
    const space = await call(cursor, 'get_page', { path: 'work' })
    expect(space.text).toContain('is a space')
  })

  test('edit_page replaces exactly one passage', async () => {
    await call(cursor, 'create_page', {
      parent: 'work',
      title: 'Hosts',
      content: 'host: a\nhost: b\nport: 53\n',
    })
    const ambiguous = await call(cursor, 'edit_page', {
      path: 'work/hosts',
      old_text: 'host:',
      new_text: 'server:',
    })
    expect(ambiguous.ok).toBe(false)
    expect(ambiguous.text).toContain('appears 2 times')

    const missing = await call(cursor, 'edit_page', {
      path: 'work/hosts',
      old_text: 'port: 54',
      new_text: 'port: 55',
    })
    expect(missing.ok).toBe(false)
    expect(missing.text).toContain('not found')

    const edited = await call(cursor, 'edit_page', {
      path: 'work/hosts',
      old_text: 'host: b',
      new_text: 'host: c',
    })
    expect(edited.data.rev).toBe(2)
    const page = await call(cursor, 'get_page', { path: 'work/hosts' })
    expect(page.data.markdown).toBe('host: a\nhost: c\nport: 53\n')
  })

  test('append_to_page adds under a heading and leaves the rest alone', async () => {
    const result = await call(cursor, 'append_to_page', {
      path: 'work/servers/dns',
      heading: 'Setup',
      content: 'Run named.',
    })
    expect(result.data.createdHeading).toBe(false)
    const page = await call(cursor, 'get_page', { path: 'work/servers/dns' })
    expect(page.data.markdown).toBe(
      '## Setup\n\n```sh\n# comment\n```\n\nRun named.\n\n## Zones\n\nexample.com\n',
    )
  })

  test('update_page needs the current rev', async () => {
    const page = await call(cursor, 'get_page', { path: 'work/hosts' })
    const stale = await call(cursor, 'update_page', {
      path: 'work/hosts',
      content: 'overwritten',
      rev: page.data.rev - 1,
    })
    expect(stale.ok).toBe(false)
    expect(stale.text).toContain('Nothing was saved')
    expect(stale.text).toContain('get_page')
    expect((await call(cursor, 'get_page', { path: 'work/hosts' })).data.markdown).toContain('port')

    const updated = await call(cursor, 'update_page', {
      path: 'work/hosts',
      content: 'host: d\n',
      rev: page.data.rev,
      title: 'Name Servers',
    })
    expect(updated.data).toMatchObject({ path: 'work/name-servers', rev: page.data.rev + 1 })
    // The old address still works.
    expect((await call(cursor, 'get_page', { path: 'work/hosts' })).data.title).toBe('Name Servers')
  })

  test('history names each AI, and an old version can be restored', async () => {
    const claude = await connect((await createToken('Claude Desktop')).token)
    await call(claude, 'append_to_page', {
      path: 'work/name-servers',
      heading: 'Notes',
      content: 'From Claude.',
    })
    const history = await call(cursor, 'get_page_history', { path: 'work/name-servers' })
    const authors = history.data.versions.map((v: { author: string }) => v.author)
    expect(authors[0]).toBe('Claude Desktop (admin)')
    expect(authors).toContain('Cursor (admin)')
    expect(history.data.versions.every((v: { authorKind: string }) => v.authorKind === 'ai')).toBe(
      true,
    )

    const first = history.data.versions.at(-1)
    const restored = await call(claude, 'restore_page_version', {
      path: 'work/name-servers',
      version_id: first.versionId,
    })
    expect(restored.ok).toBe(true)
    const page = await call(cursor, 'get_page', { path: restored.data.path })
    expect(page.data.markdown).toBe('host: a\nhost: b\nport: 53\n')
    expect(page.data.updatedBy).toBe('Claude Desktop (admin)')
  })

  test('move_page moves and renames, keeping the old address', async () => {
    await call(cursor, 'create_space', { name: 'Archive' })
    const moved = await call(cursor, 'move_page', {
      path: 'work/servers',
      new_parent: 'archive',
      title: 'Old Servers',
    })
    expect(moved.data).toMatchObject({ path: 'archive/old-servers', previousPath: 'work/servers' })
    const dns = await call(cursor, 'get_page', { path: 'work/servers/dns' })
    expect(dns.data.path).toBe('archive/old-servers/dns')
  })

  test('rename_space renames and keeps the old address', async () => {
    await call(cursor, 'create_space', { name: 'Garden' })
    await call(cursor, 'create_page', { parent: 'garden', title: 'Roses', content: 'Prune.' })
    const renamed = await call(cursor, 'rename_space', { space: 'garden', name: 'Back Garden' })
    expect(renamed.data).toEqual({
      name: 'Back Garden',
      slug: 'back-garden',
      previousSlug: 'garden',
    })
    const roses = await call(cursor, 'get_page', { path: 'garden/roses' })
    expect(roses.data.path).toBe('back-garden/roses')
    const spaces = await call(cursor, 'list_spaces')
    expect(spaces.data).toContainEqual({ name: 'Back Garden', slug: 'back-garden', pages: 1 })
    expect(spaces.text).not.toContain('"Garden"')
    // The old slug finds the space too.
    const again = await call(cursor, 'rename_space', { space: 'garden', name: 'Yard' })
    expect(again.data).toEqual({ name: 'Yard', slug: 'yard', previousSlug: 'back-garden' })
  })

  test('rename_space refuses a page path and a missing space', async () => {
    const page = await call(cursor, 'rename_space', { space: 'yard/roses', name: 'Roses' })
    expect(page.ok).toBe(false)
    expect(page.text).toBe('No space at "yard/roses". list_spaces shows the spaces.')
    const missing = await call(cursor, 'rename_space', { space: 'nowhere', name: 'Somewhere' })
    expect(missing.ok).toBe(false)
    expect(missing.text).toStartWith('No space at "nowhere"')
    expect((await pages.listSpaces()).map(s => s.name)).toContain('Yard')
    expect((await pages.listSpaces()).map(s => s.name)).not.toContain('Roses')
  })

  test('delete_page sends a page to the trash', async () => {
    const result = await call(cursor, 'delete_page', { path: 'archive/old-servers' })
    expect(result.data).toMatchObject({ path: 'archive/old-servers', trashedPages: 2 })
    expect(result.data.note).toContain('restore')
    expect((await call(cursor, 'get_page', { path: 'archive/old-servers/dns' })).ok).toBe(false)
    expect(
      (await pages.listTrash((await pages.listSpaces()).map(s => s.id))).map(item => item.path),
    ).toEqual(['archive/old-servers'])
  })

  test('save_conversation files under Conversations and the month', async () => {
    const first = await call(cursor, 'save_conversation', {
      title: 'DNS plan',
      content: 'We chose bind.',
    })
    const second = await call(cursor, 'save_conversation', {
      title: 'Backups',
      content: 'Nightly.',
    })
    const now = new Date()
    const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
    expect(first.data.path).toBe(`conversations/${month}/dns-plan`)
    expect(second.data.path).toBe(`conversations/${month}/backups`)
  })

  test('capture_note drops a note at the top of the Inbox', async () => {
    const note = await call(cursor, 'capture_note', {
      title: 'Call ISP',
      content: 'About the outage.',
    })
    expect(note.data.path).toBe('inbox/call-isp')
    expect((await call(cursor, 'list_spaces')).data).toContainEqual({
      name: 'Inbox',
      slug: 'inbox',
      pages: 1,
    })
  })

  test('search and statistics answer', async () => {
    const search = await call(cursor, 'search_knowledge', { query: 'bind' })
    expect(search.ok).toBe(true)
    expect(search.data.map((hit: { path: string }) => hit.path)).toContainEqual(
      expect.stringMatching(/^conversations\/.*\/dns-plan$/),
    )

    const stats = await call(cursor, 'get_wiki_stats')
    expect(stats.data.pages).toBeGreaterThan(0)
    expect(stats.data.pagesInTrash).toBe(1)
    expect(stats.data.largestPages[0].characters).toBeGreaterThan(0)
    expect(stats.data.searchIndex.pendingPages).toBeGreaterThan(0)
  })

  test('every call leaves one activity log row', async () => {
    const before = await sql`SELECT count(*)::int AS n FROM events`
    await call(cursor, 'search_knowledge', { query: 'zones', limit: 3 })
    await call(cursor, 'edit_page', { path: 'inbox/call-isp', old_text: 'nope', new_text: 'x' })
    const rows = await sql`SELECT * FROM events ORDER BY id DESC LIMIT 2`
    const after = await sql`SELECT count(*)::int AS n FROM events`
    expect(after[0]!.n - before[0]!.n).toBe(2)
    expect(rows[1]).toMatchObject({
      // The calls count in the statistics of the token's user.
      user_id: admin.id,
      actor: 'Cursor (admin)',
      tool: 'search_knowledge',
      query: 'zones',
      result_count: expect.any(Number),
      keyword_hits: expect.any(Number),
      ok: true,
    })
    expect(rows[0]).toMatchObject({
      actor: 'Cursor (admin)',
      tool: 'edit_page',
      page_path: 'inbox/call-isp',
      ok: false,
    })
    expect(rows[0]!.error).toContain('not found')
    expect(rows[0]!.duration_ms).toBeGreaterThanOrEqual(0)
  })
})

// ── Permissions ───────────────────────────────────────────────────────────

async function patch(path: string, body: unknown): Promise<Response> {
  return app.request(path, {
    method: 'PATCH',
    headers: { ...browser, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** A call that may be refused by the MCP layer itself, for a tool that is not offered. */
async function attempt(client: Client, name: string, args: Record<string, unknown>) {
  try {
    const result = await client.callTool({ name, arguments: args })
    return { ok: !result.isError, text: JSON.stringify(result.content) }
  } catch (error) {
    return { ok: false, text: String(error) }
  }
}

describe('permissions', () => {
  /** One space per level for the login under test, each with a page holding a unique word. */
  type Target = {
    name: 'Open' | 'Library' | 'Secret'
    level: 'write' | 'read' | 'none'
    word: string
    space: Space
    path: string
    pageId: number
    /** A page delete_page may take. */
    spare: string
  }
  const targets: Target[] = []
  const secretWord = 'xylophonist'
  let limited: Client
  let instructions: string

  const target = (name: Target['name']) => targets.find(t => t.name === name)!

  beforeAll(async () => {
    const plan = [
      ['Open', 'write', 'zebrafinch'],
      ['Library', 'read', 'quokkaroo'],
      ['Secret', 'none', secretWord],
    ] as const
    for (const [name, level, word] of plan) {
      const space = await pages.createSpace(name, admin.id)
      // The hidden page also says "feline", for a search by meaning without its word.
      const extra = name === 'Secret' ? ' A feline sleeps on the piano.' : ''
      const page = await pages.createPage(
        { spaceId: space.id, title: 'Notes', markdown: `First ${word}.${extra}\n` },
        ME,
      )
      await pages.savePage(page.id, { markdown: `Second ${word}.${extra}\n`, baseRev: 1 }, ME)
      const spare = await pages.createPage({ spaceId: space.id, title: 'Spare' }, ME)
      targets.push({
        name,
        level,
        word,
        space,
        path: page.path,
        pageId: page.id,
        spare: spare.path,
      })
    }
    // Your writes wait for a pause before they are indexed; these need not.
    await sql`UPDATE pages SET index_after = now()`
    const embeddings = embeddingsFor(config)
    await syncModel(sql, embeddings.model)
    await indexPending(sql, embeddings)

    const access: Access = {
      default: 'write',
      spaces: { [target('Library').space.id]: 'read', [target('Secret').space.id]: 'none' },
    }
    limited = await connect((await createToken('Limited', access)).token)
    instructions = limited.getInstructions() ?? ''
  })

  const readable = (t: Target, result: Result) => {
    if (t.level === 'none') {
      expect(result.ok).toBe(false)
      expect(result.text).toMatch(/^No (page|space or page) at /)
    } else expect(result.ok).toBe(true)
  }
  const writable = (t: Target, result: Result) => {
    if (t.level === 'write') return expect(result.ok).toBe(true)
    expect(result.ok).toBe(false)
    if (t.level === 'none') expect(result.text).toMatch(/^No (page|space|space or page) at /)
    else expect(result.text).toContain('You can read "Library", but not change it.')
  }

  /**
   * Every tool, with what it should do in a space of each level. A tool without a
   * case fails the test below, so a new tool cannot be added without a decision.
   */
  const CASES: Record<
    string,
    (t: Target) => Promise<{
      args: Record<string, unknown>
      check: (r: Result) => void
      after?: () => Promise<unknown>
    }>
  > = {
    search_knowledge: async t => ({
      args: { query: t.word },
      check: r => {
        const paths = r.data.map((hit: { path: string }) => hit.path)
        // The nearest passages by meaning always come back, so other pages may.
        if (t.level === 'none') expect(paths).not.toContain(t.path)
        else expect(paths).toContain(t.path)
      },
    }),
    list_spaces: async t => ({
      args: {},
      check: r => {
        const names = r.data.map((space: { name: string }) => space.name)
        expect(names.includes(t.name)).toBe(t.level !== 'none')
      },
    }),
    list_pages: async t => ({
      args: { space: t.space.slug },
      check: r => {
        readable(t, r)
        if (r.ok) expect(r.data.map((p: { path: string }) => p.path)).toContain(t.path)
      },
    }),
    get_page: async t => ({ args: { path: t.path }, check: r => readable(t, r) }),
    get_page_structure: async t => ({ args: { path: t.path }, check: r => readable(t, r) }),
    get_page_history: async t => ({ args: { path: t.path }, check: r => readable(t, r) }),
    get_wiki_stats: async t => ({
      args: {},
      check: r => {
        const names = r.data.spaces.map((space: { name: string }) => space.name)
        expect(names.includes(t.name)).toBe(t.level !== 'none')
        expect(r.data.largestPages.every((p: { path?: string }) => p.path)).toBe(true)
      },
    }),
    create_space: async t => ({
      args: { name: `Made from ${t.space.slug}` },
      check: r => expect(r.ok).toBe(true),
    }),
    rename_space: async t => ({
      args: { space: t.space.slug, name: `${t.name} Renamed` },
      check: r => {
        writable(t, r)
        expect(r.data?.slug ?? null).toBe(t.level === 'write' ? `${t.space.slug}-renamed` : null)
      },
      // Back to the old name, so the cases after this one find their slugs.
      after: () => pages.updateSpace(t.space.id, { name: t.name }),
    }),
    create_page: async t => ({
      args: { parent: t.space.slug, title: 'Fresh', content: 'New.' },
      check: r => writable(t, r),
    }),
    edit_page: async t => ({
      args: { path: t.path, old_text: `${t.word}.`, new_text: `${t.word}, edited.` },
      check: r => writable(t, r),
    }),
    append_to_page: async t => ({
      args: { path: t.path, heading: 'More', content: 'Appended.' },
      check: r => writable(t, r),
    }),
    update_page: async t => ({
      args: {
        path: t.path,
        content: `Replaced ${t.word}.\n`,
        rev: (await pages.getPage(t.pageId)).rev,
      },
      check: r => writable(t, r),
    }),
    move_page: async t => ({
      args: { path: t.path, new_parent: t.space.slug },
      check: r => writable(t, r),
    }),
    delete_page: async t => ({ args: { path: t.spare }, check: r => writable(t, r) }),
    restore_page_version: async t => ({
      args: { path: t.path, version_id: (await pages.listVersions(t.pageId)).at(-1)!.id },
      check: r => writable(t, r),
    }),
    save_conversation: async t => ({
      args: { title: `About ${t.space.slug}`, content: 'Talked.' },
      check: r => expect(r.ok).toBe(true),
    }),
    capture_note: async t => ({
      args: { title: `Note on ${t.space.slug}`, content: 'Later.' },
      check: r => expect(r.ok).toBe(true),
    }),
  }

  test('every tool against all three levels, and the hidden space never appears', async () => {
    const { tools } = await cursor.listTools()
    expect(Object.keys(CASES).sort()).toEqual(tools.map(tool => tool.name).sort())

    for (const tool of tools) {
      for (const t of targets) {
        const before = await pages.getPage(t.pageId)
        const { args, check, after } = await CASES[tool.name]!(t)
        const result = await call(limited, tool.name, args)
        await after?.()
        try {
          check(result)
          expect(result.text).not.toContain(secretWord)
          expect(result.text).not.toContain('Secret')
        } catch (error) {
          throw new Error(`${tool.name} in ${t.name}: ${result.text}\n${error}`)
        }
        // Only writable pages change.
        if (t.level !== 'write') expect(await pages.getPage(t.pageId)).toEqual(before)
      }
    }
  })

  test('search by meaning leaves the hidden space out too', async () => {
    const full = await call(cursor, 'search_knowledge', { query: 'kitten' })
    expect(full.data.map((hit: { path: string }) => hit.path)).toContain('secret/notes')
    const result = await call(limited, 'search_knowledge', { query: 'kitten' })
    expect(result.text).not.toContain('secret')
    const [event] = await sql`
      SELECT keyword_hits FROM events WHERE actor = 'Limited (admin)' AND query = ${secretWord}
      ORDER BY id DESC LIMIT 1
    `
    expect(event!.keyword_hits).toBe(0)
  })

  test('a hidden page gives the same answer as a missing one', async () => {
    const page = await pages.createPage({ spaceId: target('Secret').space.id, title: 'Diary' }, ME)
    await pages.savePage(page.id, { title: 'Journal', baseRev: 1, updateSlug: true }, ME)
    const pairs = [
      ['secret/journal', 'open/nothing'],
      ['secret/diary', 'open/nowhere'],
      ['https://wiki.example.com/p/secret/journal', 'https://wiki.example.com/p/open/nothing'],
      ['/p/secret/journal', '/p/open/nothing'],
      [String(page.id), '987654'],
      ['secret', 'nothing'],
    ]
    for (const tool of ['get_page', 'get_page_history', 'edit_page', 'delete_page']) {
      for (const [hidden, missing] of pairs) {
        const args = (path: string) => ({ path, old_text: 'a', new_text: 'b' })
        const a = await call(limited, tool, args(hidden!))
        const b = await call(limited, tool, args(missing!))
        expect(a.ok).toBe(false)
        expect(a.text).toBe(b.text.replace(missing!, hidden!))
      }
    }
    const parent = await call(limited, 'create_page', {
      parent: 'secret',
      title: 'X',
      content: '',
    })
    const none = await call(limited, 'create_page', { parent: 'nothing', title: 'X', content: '' })
    expect(parent.text).toBe(none.text.replace('nothing', 'secret'))
  })

  test('moving out of a read-only space and into it both fail', async () => {
    const open = await pages.createPage({ spaceId: target('Open').space.id, title: 'Mover' }, ME)
    const library = await pages.createPage(
      { spaceId: target('Library').space.id, title: 'Book' },
      ME,
    )
    const into = await call(limited, 'move_page', { path: open.path, new_parent: 'library' })
    const under = await call(limited, 'move_page', { path: open.path, new_parent: library.path })
    const out = await call(limited, 'move_page', { path: library.path, new_parent: 'open' })
    const hidden = await call(limited, 'move_page', { path: open.path, new_parent: 'secret' })
    for (const result of [into, under, out]) {
      expect(result.ok).toBe(false)
      expect(result.text).toContain('You can read "Library", but not change it.')
    }
    expect(hidden.text).toStartWith('No space or page at "secret"')
    expect((await pages.getPage(open.id)).path).toBe(open.path)
    expect((await pages.getPage(library.id)).path).toBe(library.path)
  })

  test('a read-only login sees no write tools, and calling one still changes nothing', async () => {
    const reader = await connect(
      (await createToken('Reader', { default: 'read', spaces: {} })).token,
    )
    const { tools } = await reader.listTools()
    expect(tools.length).toBeGreaterThan(0)
    expect(tools.every(tool => tool.annotations?.readOnlyHint === true)).toBe(true)
    expect(tools.map(tool => tool.name)).toContain('get_page')
    expect(reader.getInstructions()).toContain('You cannot change anything')

    const count = async () => (await pages.listPages()).length
    const before = await count()
    const spaces = (await pages.listSpaces()).length
    for (const [name, args] of [
      ['create_page', { parent: 'open', title: 'Sneaky', content: 'x' }],
      ['create_space', { name: 'Sneaky' }],
      ['rename_space', { space: 'open', name: 'Sneaky' }],
      ['delete_page', { path: target('Open').path }],
      ['capture_note', { title: 'Sneaky', content: 'x' }],
    ] as const) {
      expect((await attempt(reader, name, args)).ok).toBe(false)
    }
    expect(await count()).toBe(before)
    expect((await pages.listSpaces()).length).toBe(spaces)
    expect((await pages.getSpace(target('Open').space.id)).name).toBe('Open')
  })

  test('a change in the settings applies to the next call', async () => {
    const { id, token } = await createToken('Changing')
    const client = await connect(token)
    const names = async () =>
      (await call(client, 'list_spaces')).data.map((space: { name: string }) => space.name)
    expect(await names()).toContain('Secret')

    const secret = target('Secret').space.id
    const changed = await patch(`/api/ai/tokens/${id}`, {
      access: { default: 'write', spaces: { [secret]: 'none' } },
    })
    expect(changed.status).toBe(200)
    expect((await changed.json()).access).toEqual({
      default: 'write',
      spaces: { [secret]: 'none' },
    })
    expect(await names()).not.toContain('Secret')

    // A new name applies to the next change; older ones keep theirs.
    const created = await call(client, 'create_page', {
      parent: 'open',
      title: 'Renamed',
      content: '',
    })
    expect((await patch(`/api/ai/tokens/${id}`, { name: 'Changed' })).status).toBe(200)
    await call(client, 'append_to_page', { path: created.data.path, heading: 'A', content: 'b' })
    const history = await call(client, 'get_page_history', { path: created.data.path })
    expect(history.data.versions.map((v: { author: string }) => v.author)).toEqual([
      'Changed (admin)',
      'Changing (admin)',
    ])
  })

  test('the token API checks names and levels', async () => {
    const { id } = await createToken('Second')
    expect((await patch(`/api/ai/tokens/${id}`, { name: 'Cursor' })).status).toBe(400)
    expect((await patch('/api/ai/tokens/999999', { name: 'Ghost' })).status).toBe(404)
    const bad = await patch(`/api/ai/tokens/${id}`, { access: { default: 'all', spaces: {} } })
    expect(bad.status).toBe(400)
    const missing = await app.request('/api/ai/tokens', {
      method: 'POST',
      headers: { ...browser, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Broken', access: { spaces: {} } }),
    })
    expect(missing.status).toBe(400)
    const list = await (await app.request('/api/ai/tokens', { headers: browser })).json()
    expect(list.find((t: { id: number }) => t.id === id).access).toEqual(FULL_ACCESS)
    expect(list.some((t: { name: string }) => t.name === 'Broken')).toBe(false)
  })

  test('save_conversation into a read-only Conversations says so and makes no second one', async () => {
    const found = await pages.resolve('conversations')
    const conversations =
      found?.kind === 'space' ? found.space : await pages.createSpace('Conversations', admin.id)
    const client = await connect(
      (await createToken('Archivist', { default: 'write', spaces: { [conversations.id]: 'read' } }))
        .token,
    )
    const result = await call(client, 'save_conversation', { title: 'Plan', content: 'x' })
    expect(result.ok).toBe(false)
    expect(result.text).toContain('You can read "Conversations", but not change it.')
    expect(result.text).toContain('Settings → AI access')
    const slugs = (await pages.listSpaces()).map(space => space.slug)
    expect(slugs.filter(slug => slug.startsWith('conversations'))).toEqual(['conversations'])
  })

  test('a new space follows the default', async () => {
    const reader = await connect(
      (await createToken('Default Reader', { default: 'read', spaces: {} })).token,
    )
    const blind = await connect(
      (
        await createToken('Default None', {
          default: 'none',
          spaces: { [target('Open').space.id]: 'write' },
        })
      ).token,
    )
    await pages.createSpace('Brand New', admin.id)
    const listed = async (client: Client) =>
      (await call(client, 'list_spaces')).data.map((space: { name: string }) => space.name)
    expect(await listed(reader)).toContain('Brand New')
    expect(await listed(blind)).toEqual(['Open'])
    const refused = await call(blind, 'create_page', {
      parent: 'brand-new',
      title: 'X',
      content: '',
    })
    expect(refused.text).toStartWith('No space or page at')
  })

  test('the instructions name what the login can do, never the hidden space', () => {
    expect(instructions).toContain('You can only read: "Library".')
    expect(instructions).toContain('"Open"')
    expect(instructions).not.toContain('Secret')
    expect(cursor.getInstructions()).not.toContain('Your access is limited')
  })
})

// ── Users ─────────────────────────────────────────────────────────────────

describe('AI logins per user', () => {
  /** In a page of anna's that ben cannot reach. */
  const annasWord = 'quetzalcoatlus'
  let anna: UserRecord
  let ben: UserRecord
  let open: Space
  let bens: Space
  let benClient: Client
  let annaClient: Client
  const annasPaths: string[] = []

  beforeAll(async () => {
    anna = await testUser(sql, 'anna', 'member')
    ben = await testUser(sql, 'ben', 'member')
    const diary = await pages.createSpace('Annas Diary', anna.id)
    // Also says "turtle", for a search by meaning without the word.
    const page = await pages.createPage(
      {
        spaceId: diary.id,
        title: 'Hidden Notes',
        markdown: `The ${annasWord} is a turtle that sleeps.\n`,
      },
      { name: 'anna', kind: 'human' },
    )
    annasPaths.push(page.path, diary.slug)
    open = await pages.createSpace('Open Club', anna.id)
    await pages.createPage({ spaceId: open.id, title: 'Rules', markdown: 'Be kind.' }, ME)
    await setMember(sql, open.id, ben.id, 'read')
    bens = await pages.createSpace('Bens Lab', ben.id)
    await pages.createPage({ spaceId: bens.id, title: 'Bench', markdown: 'Tortoise care.' }, ME)
    await sql`UPDATE pages SET index_after = now()`
    const embeddings = embeddingsFor(config)
    await syncModel(sql, embeddings.model)
    await indexPending(sql, embeddings)

    benClient = await connect((await createToken('Cursor', undefined, browserOf(ben))).token)
    annaClient = await connect((await createToken('Cursor', undefined, browserOf(anna))).token)
  })

  test("ben's full-access token sees only ben's spaces, in every answer", async () => {
    const answers = [
      await call(benClient, 'list_spaces'),
      await call(benClient, 'list_pages'),
      await call(benClient, 'search_knowledge', { query: annasWord }),
      await call(benClient, 'search_knowledge', { query: 'turtle' }),
      await call(benClient, 'get_wiki_stats'),
    ]
    expect(answers[0]!.data.map((space: { name: string }) => space.name).sort()).toEqual([
      'Bens Lab',
      'Open Club',
    ])
    for (const answer of answers) {
      expect(answer.text).not.toContain(annasWord)
      expect(answer.text).not.toContain('Annas Diary')
      expect(answer.text).not.toContain(annasPaths[1]!)
      // Nor the admin's spaces from the tests above.
      expect(answer.text).not.toContain('"work"')
    }
    // Her page answers like a missing one, which only repeats the path ben gave.
    for (const tool of ['get_page', 'get_page_history']) {
      const hidden = await call(benClient, tool, { path: annasPaths[0]! })
      const missing = await call(benClient, tool, { path: 'bens-lab/nothing' })
      expect(hidden.ok).toBe(false)
      expect(hidden.text).toBe(missing.text.replace('bens-lab/nothing', annasPaths[0]!))
    }
    expect(benClient.getInstructions()).toContain('You can only read: "Open Club".')
    expect(benClient.getInstructions()).not.toContain('Annas Diary')
    // anna's own token finds it.
    const found = await call(annaClient, 'search_knowledge', { query: annasWord })
    expect(found.text).toContain(annasWord)
  })

  test('ben reads Open Club: his token cannot write there, but writes in his own space', async () => {
    const rules = await call(benClient, 'get_page', { path: 'open-club/rules' })
    expect(rules.ok).toBe(true)
    const refused = await call(benClient, 'append_to_page', {
      path: 'open-club/rules',
      heading: 'More',
      content: 'Mine.',
    })
    expect(refused.ok).toBe(false)
    expect(refused.text).toContain('You can read "Open Club", but not change it.')
    // His user cannot write there either, so Settings would not help.
    expect(refused.text).toContain("the space's owner can give them write access")
    expect((await pages.getPage(rules.data.id)).markdown).toBe('Be kind.')

    const written = await call(benClient, 'append_to_page', {
      path: 'bens-lab/bench',
      heading: 'More',
      content: 'Feed daily.',
    })
    expect(written.ok).toBe(true)
  })

  test("the history shows the AI's name and its user", async () => {
    const history = await call(benClient, 'get_page_history', { path: 'bens-lab/bench' })
    expect(history.data.versions[0].author).toBe('Cursor (ben)')
    const [event] = await sql`SELECT user_id, actor FROM events ORDER BY id DESC LIMIT 1`
    expect(event).toEqual({ user_id: ben.id, actor: 'Cursor (ben)' })
  })

  test("removing ben from Open Club applies to his client's next call", async () => {
    const names = async () =>
      (await call(benClient, 'list_spaces')).data.map((space: { name: string }) => space.name)
    expect(await names()).toContain('Open Club')
    await removeMember(sql, open.id, ben.id)
    expect(await names()).toEqual(['Bens Lab'])
    expect((await call(benClient, 'get_page', { path: 'open-club/rules' })).ok).toBe(false)
    await setMember(sql, open.id, ben.id, 'read')
  })

  test('save_conversation gives ben his own space while anna owns one, and never names hers', async () => {
    const annas = await call(annaClient, 'save_conversation', { title: 'Hers', content: 'x' })
    expect(annas.ok).toBe(true)
    const annasSlug = annas.data.path.split('/')[0]
    const [annasSpace] = await sql`SELECT owner_id FROM spaces WHERE slug = ${annasSlug}`
    expect(annasSpace!.owner_id).toBe(anna.id)

    const his = await call(benClient, 'save_conversation', { title: 'His', content: 'y' })
    expect(his.ok).toBe(true)
    const hisSlug = his.data.path.split('/')[0]
    expect(hisSlug).not.toBe(annasSlug)
    expect(his.text).not.toContain(`${annasSlug}/`)
    const [hisSpace] = await sql`SELECT name, owner_id FROM spaces WHERE slug = ${hisSlug}`
    expect(hisSpace).toEqual({ name: 'Conversations', owner_id: ben.id })
    // The next one goes into the same space.
    const again = await call(benClient, 'save_conversation', { title: 'Again', content: 'z' })
    expect(again.data.path.split('/')[0]).toBe(hisSlug)
  })

  test("a space created through create_space belongs to the token's user", async () => {
    const created = await call(benClient, 'create_space', { name: 'Bens Garage' })
    expect(created.ok).toBe(true)
    const [row] = await sql`SELECT owner_id FROM spaces WHERE slug = ${created.data.slug}`
    expect(row!.owner_id).toBe(ben.id)
    // anna cannot see it.
    const annas = await call(annaClient, 'list_spaces')
    expect(annas.text).not.toContain('Bens Garage')
  })

  test("only the owner's AI renames a space", async () => {
    const shared = await pages.createSpace('Annas Workshop', anna.id)
    await setMember(sql, shared.id, ben.id, 'write')
    for (const space of [shared.slug, open.slug]) {
      const refused = await call(benClient, 'rename_space', { space, name: 'Bens Now' })
      expect(refused.ok).toBe(false)
      expect(refused.text).toContain('Only the owner')
    }
    expect((await pages.getSpace(shared.id)).name).toBe('Annas Workshop')
    expect((await pages.getSpace(open.id)).name).toBe('Open Club')
    // anna's space ben cannot see is as unknown as a missing one.
    const hidden = await call(benClient, 'rename_space', { space: annasPaths[1]!, name: 'X' })
    const missing = await call(benClient, 'rename_space', { space: 'nothing', name: 'X' })
    expect(hidden.text).toBe(missing.text.replace('nothing', annasPaths[1]!))

    const own = await call(annaClient, 'rename_space', { space: shared.slug, name: 'Annas Shed' })
    expect(own.data).toEqual({
      name: 'Annas Shed',
      slug: 'annas-shed',
      previousSlug: shared.slug,
    })
  })

  test('two users can each have a token named Cursor, and cannot touch each other’s', async () => {
    const bensList = await (await app.request('/api/ai/tokens', { headers: browserOf(ben) })).json()
    expect(bensList.map((t: { name: string }) => t.name)).toEqual(['Cursor'])
    const annasList = await (
      await app.request('/api/ai/tokens', { headers: browserOf(anna) })
    ).json()
    expect(annasList.map((t: { name: string }) => t.name)).toEqual(['Cursor'])
    // A second Cursor of ben's own is still refused.
    const twice = await app.request('/api/ai/tokens', {
      method: 'POST',
      headers: { ...browserOf(ben), 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Cursor' }),
    })
    expect(twice.status).toBe(400)

    const annasId = annasList[0].id
    const edit = await app.request(`/api/ai/tokens/${annasId}`, {
      method: 'PATCH',
      headers: { ...browserOf(ben), 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Taken', access: { default: 'none', spaces: {} } }),
    })
    expect(edit.status).toBe(404)
    const remove = await app.request(`/api/ai/tokens/${annasId}`, {
      method: 'DELETE',
      headers: browserOf(ben),
    })
    expect(remove.status).toBe(404)
    const [row] = await sql`SELECT name, access FROM tokens WHERE id = ${annasId}`
    expect(row).toEqual({ name: 'Cursor', access: FULL_ACCESS })
    expect((await call(annaClient, 'list_spaces')).ok).toBe(true)
  })

  test('a level for a space the user cannot reach is not stored', async () => {
    const [diary] = await sql`SELECT id FROM spaces WHERE name = 'Annas Diary'`
    const { id } = await createToken(
      'Peeker',
      { default: 'read', spaces: { [diary!.id]: 'write', [bens.id]: 'none' } },
      browserOf(ben),
    )
    const [row] = await sql`SELECT access FROM tokens WHERE id = ${id}`
    expect(row!.access).toEqual({ default: 'read', spaces: { [bens.id]: 'none' } })
  })

  test('a token whose user was deleted answers 401', async () => {
    const gus = await testUser(sql, 'gus', 'member')
    const { token } = await createToken('Doomed', undefined, browserOf(gus))
    const client = await connect(token)
    expect((await call(client, 'list_spaces')).ok).toBe(true)
    await sql`DELETE FROM users WHERE id = ${gus.id}`
    expect(await sql`SELECT 1 FROM tokens WHERE name = 'Doomed'`).toHaveLength(0)
    const response = await app.request('/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    expect(response.status).toBe(401)
  })

  test('an AI limited to reading a space its user owns cannot rename it', async () => {
    const reader = await connect(
      (
        await createToken(
          'Owner Reader',
          { default: 'write', spaces: { [bens.id]: 'read' } },
          browserOf(ben),
        )
      ).token,
    )
    const refused = await call(reader, 'rename_space', { space: bens.slug, name: 'Bens Den' })
    expect(refused.ok).toBe(false)
    expect(refused.text).toContain('You can read "Bens Lab", but not change it.')
    expect((await pages.getSpace(bens.id)).name).toBe('Bens Lab')
  })
})
