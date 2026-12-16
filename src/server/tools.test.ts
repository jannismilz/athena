/**
 * The MCP tools end to end: the MCP SDK client talks to the real Hono app
 * with a named token, as Cursor would.
 */

import { beforeAll, describe, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { buildApp } from './app.ts'
import { Auth, SESSION_COOKIE } from './auth.ts'
import { loadConfig } from './config.ts'
import { PageService } from './pages.ts'
import type { Services } from './services.ts'
import { testDatabase } from './testing.ts'

const sql = await testDatabase()
const config = loadConfig({
  PUBLIC_URL: 'https://wiki.example.com',
  WIKI_PASSWORD: 'correct horse battery staple',
  DATABASE_URL: 'postgres://unused',
})
const auth = await Auth.create(sql, {
  password: config.WIKI_PASSWORD,
  publicUrl: config.PUBLIC_URL,
  trustProxy: 0,
})
const pages = new PageService(sql, { normalize: text => text })
const services: Services = { config, sql, pages, auth }
const app = buildApp(services, { distDir: '/nonexistent' })
const browser = { cookie: `${SESSION_COOKIE}=${auth.mintSession()}`, origin: config.PUBLIC_URL }

async function createToken(name: string): Promise<{ id: number; token: string }> {
  const response = await app.request('/api/ai/tokens', {
    method: 'POST',
    headers: { ...browser, 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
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
    expect(page.data).toMatchObject({ path: 'work/servers/dns', rev: 1, updatedBy: 'Cursor' })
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
    expect(authors[0]).toBe('Claude Desktop')
    expect(authors).toContain('Cursor')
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
    expect(page.data.updatedBy).toBe('Claude Desktop')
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

  test('delete_page sends a page to the trash', async () => {
    const result = await call(cursor, 'delete_page', { path: 'archive/old-servers' })
    expect(result.data).toMatchObject({ path: 'archive/old-servers', trashedPages: 2 })
    expect(result.data.note).toContain('restore')
    expect((await call(cursor, 'get_page', { path: 'archive/old-servers/dns' })).ok).toBe(false)
    expect((await pages.listTrash()).map(item => item.path)).toEqual(['archive/old-servers'])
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
      actor: 'Cursor',
      tool: 'search_knowledge',
      query: 'zones',
      result_count: expect.any(Number),
      keyword_hits: expect.any(Number),
      ok: true,
    })
    expect(rows[0]).toMatchObject({
      actor: 'Cursor',
      tool: 'edit_page',
      page_path: 'inbox/call-isp',
      ok: false,
    })
    expect(rows[0]!.error).toContain('not found')
    expect(rows[0]!.duration_ms).toBeGreaterThanOrEqual(0)
  })
})
