/**
 * The OAuth flow as Claude.ai runs it, against the real Hono app: discovery,
 * registration, your approval, tokens, MCP calls, refresh and revocation.
 */

import { describe, expect, test } from 'bun:test'
import { createHash, randomBytes } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { FULL_ACCESS } from '../shared/access.ts'
import { buildApp } from './app.ts'
import { Auth, SESSION_COOKIE } from './auth.ts'
import { loadConfig } from './config.ts'
import { actorFromClient } from './oauth.ts'
import { PageService } from './pages.ts'
import type { Services } from './services.ts'
import { testDatabase, testUser } from './testing.ts'
import type { UserRecord } from './users.ts'

const sql = await testDatabase()
const config = loadConfig({
  PUBLIC_URL: 'https://wiki.example.com',
  DATABASE_URL: 'postgres://unused',
  EMBEDDINGS_URL: 'http://127.0.0.1:9',
})
const auth = await Auth.create(sql, { publicUrl: config.PUBLIC_URL, trustProxy: 0 })
const admin = await testUser(sql)
const pages = new PageService(sql, { normalize: text => text })
const services: Services = { config, sql, pages, auth }
const app = buildApp(services, { distDir: '/nonexistent' })

const ORIGIN = config.PUBLIC_URL
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback'
const cookie = `${SESSION_COOKIE}=${auth.mintSession(admin)}`
const browser = { cookie, origin: ORIGIN }

/** The fields these tests read from OAuth answers. */
type OAuthJson = {
  client_id: string
  client_secret?: string
  access_token: string
  refresh_token: string
  error?: string
}

function pkce() {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

async function register(metadata: Record<string, unknown> = {}) {
  const response = await app.request('/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Claude',
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: 'none',
      ...metadata,
    }),
  })
  return { status: response.status, body: (await response.json()) as OAuthJson }
}

function authorizeUrl(clientId: string, challenge: string, extra: Record<string, string> = {}) {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'xyz',
    resource: `${ORIGIN}/mcp`,
    ...extra,
  })
  return `/authorize?${params}`
}

/** The hidden value on the approval page. */
async function consentGrant(url: string): Promise<string> {
  const page = await app.request(url, { headers: { cookie } })
  expect(page.status).toBe(200)
  const html = await page.text()
  return /name="grant" value="([^"]+)"/.exec(html)![1]!
}

/** The approval form as a browser sends it: by default named Claude, with full access. */
async function decide(
  grant: string,
  decision: 'allow' | 'deny',
  headers = browser,
  fields: Record<string, string> = { name: 'Claude', default: 'write' },
) {
  return app.request('/authorize', {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant, decision, ...fields }).toString(),
  })
}

async function token(params: Record<string, string>, headers: Record<string, string> = {}) {
  const response = await app.request('/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(params).toString(),
  })
  return { status: response.status, body: (await response.json()) as OAuthJson }
}

/** Register, approve and exchange the code, as Claude.ai does. */
async function connectClaude(
  metadata: Record<string, unknown> = {},
  fields?: Record<string, string>,
) {
  const { body: client } = await register(metadata)
  const { verifier, challenge } = pkce()
  const approved = await decide(
    await consentGrant(authorizeUrl(client.client_id, challenge)),
    'allow',
    browser,
    fields,
  )
  const code = new URL(approved.headers.get('location')!).searchParams.get('code')!
  const tokens = await token({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    client_id: client.client_id,
    redirect_uri: CALLBACK,
  })
  return { client, tokens: tokens.body }
}

async function mcpStatus(accessToken: string): Promise<number> {
  const response = await app.request('/mcp', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
  return response.status
}

async function mcpClient(accessToken: string): Promise<Client> {
  const client = new Client({ name: 'claude-test', version: '1.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
      fetch: (url, init) => Promise.resolve(app.request(String(url), init)),
    }),
  )
  return client
}

describe('discovery', () => {
  test('an unauthenticated MCP request points to the resource metadata', async () => {
    const response = await app.request('/mcp', { method: 'POST' })
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    )
  })

  test('resource and authorization server metadata', async () => {
    const resource = await (await app.request('/.well-known/oauth-protected-resource/mcp')).json()
    expect(resource).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] })
    const server = await (await app.request('/.well-known/oauth-authorization-server')).json()
    expect(server).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/authorize`,
      token_endpoint: `${ORIGIN}/token`,
      registration_endpoint: `${ORIGIN}/register`,
      revocation_endpoint: `${ORIGIN}/revoke`,
      code_challenge_methods_supported: ['S256'],
    })
  })

  test('browser-based clients may call across origins', async () => {
    for (const path of ['/mcp', '/token', '/register']) {
      const response = await app.request(path, {
        method: 'OPTIONS',
        headers: {
          origin: 'https://inspector.example',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization, content-type',
        },
      })
      expect(response.status).toBe(204)
      expect(response.headers.get('access-control-allow-origin')).toBe('*')
    }
  })
})

describe('the authorization flow', () => {
  test('register, approve, use, refresh, revoke', async () => {
    const registered = await register()
    expect(registered.status).toBe(201)
    const clientId = registered.body.client_id as string
    expect(registered.body.client_secret).toBeUndefined()

    // Without your session, /authorize sends the browser to the login and back.
    const { verifier, challenge } = pkce()
    const url = authorizeUrl(clientId, challenge)
    const anonymous = await app.request(url)
    expect(anonymous.status).toBe(302)
    const login = new URL(anonymous.headers.get('location')!, ORIGIN)
    expect(login.pathname).toBe('/login')
    expect(login.searchParams.get('next')).toBe(url)

    // With it, you see what is asking and click Allow.
    const page = await app.request(url, { headers: { cookie } })
    const html = await page.text()
    expect(html).toContain('<strong>Claude</strong> asks to use your wiki.')
    expect(html).toContain('https://claude.ai/api/mcp/auth_callback')
    const grant = /name="grant" value="([^"]+)"/.exec(html)![1]!
    const approved = await decide(grant, 'allow')
    expect(approved.status).toBe(303)
    const callback = new URL(approved.headers.get('location')!)
    expect(callback.origin + callback.pathname).toBe(CALLBACK)
    expect(callback.searchParams.get('state')).toBe('xyz')
    expect(callback.searchParams.get('iss')).toBe(ORIGIN)
    const code = callback.searchParams.get('code')!

    // The code needs the PKCE verifier and works once.
    const exchange = {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: CALLBACK,
    }
    const first = await token(exchange)
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600 })
    expect((await token(exchange)).body.error).toBe('invalid_grant')

    // The access token works at /mcp, and the history names Claude and whose it is.
    const claude = await mcpClient(first.body.access_token)
    await claude.callTool({ name: 'create_space', arguments: { name: 'Notes' } })
    await claude.callTool({
      name: 'create_page',
      arguments: { parent: 'notes', title: 'Hello', content: 'Hi.' },
    })
    const found = await pages.resolve('notes/hello')
    const versions = await pages.listVersions(found?.kind === 'page' ? found.page.id : 0)
    expect(versions.map(v => [v.author, v.authorKind])).toEqual([['Claude (admin)', 'ai']])

    // Refresh rotates: the new pair works, the old pair is dead.
    const refreshed = await token({
      grant_type: 'refresh_token',
      refresh_token: first.body.refresh_token,
      client_id: clientId,
    })
    expect(refreshed.status).toBe(200)
    expect(refreshed.body.refresh_token).not.toBe(first.body.refresh_token)
    expect(await mcpStatus(refreshed.body.access_token)).toBe(200)
    expect(await mcpStatus(first.body.access_token)).toBe(401)
    const replay = await token({
      grant_type: 'refresh_token',
      refresh_token: first.body.refresh_token,
      client_id: clientId,
    })
    expect(replay.body.error).toBe('invalid_grant')

    // Revoking the refresh token ends its access token too.
    const revoked = await app.request('/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        token: refreshed.body.refresh_token,
        client_id: clientId,
      }).toString(),
    })
    expect(revoked.status).toBe(200)
    expect(await mcpStatus(refreshed.body.access_token)).toBe(401)
    expect(
      (
        await token({
          grant_type: 'refresh_token',
          refresh_token: refreshed.body.refresh_token,
          client_id: clientId,
        })
      ).body.error,
    ).toBe('invalid_grant')
  })

  test('a wrong PKCE verifier gets no token', async () => {
    const { body: client } = await register()
    const { challenge } = pkce()
    const approved = await decide(
      await consentGrant(authorizeUrl(client.client_id, challenge)),
      'allow',
    )
    const code = new URL(approved.headers.get('location')!).searchParams.get('code')!
    const result = await token({
      grant_type: 'authorization_code',
      code,
      code_verifier: pkce().verifier,
      client_id: client.client_id,
    })
    expect(result.status).toBe(400)
    expect(result.body.error).toBe('invalid_grant')
  })

  test('Deny sends the client away without a code', async () => {
    const { body: client } = await register()
    const denied = await decide(
      await consentGrant(authorizeUrl(client.client_id, pkce().challenge)),
      'deny',
    )
    const location = new URL(denied.headers.get('location')!)
    expect(location.searchParams.get('error')).toBe('access_denied')
    expect(location.searchParams.get('code')).toBeNull()
    const [row] = await sql`SELECT approved_at FROM oauth_clients WHERE id = ${client.client_id}`
    expect(row!.approved_at).toBeNull()
  })

  test('the approval cannot be forged or posted from another site', async () => {
    const { body: client } = await register()
    const grant = await consentGrant(authorizeUrl(client.client_id, pkce().challenge))
    const crossSite = await decide(grant, 'allow', { cookie, origin: 'https://evil.example' })
    expect(crossSite.status).toBe(403)
    // Signed with another session: a page an attacker fetched with their own login.
    const otherSession = { cookie: `${SESSION_COOKIE}=${auth.mintSession(admin)}`, origin: ORIGIN }
    expect((await decide(grant, 'allow', otherSession)).status).toBe(400)
    const tampered = `${grant.slice(0, -2)}xx`
    expect((await decide(tampered, 'allow')).status).toBe(400)
    const noSession = await decide(grant, 'allow', { cookie: '', origin: ORIGIN })
    expect(noSession.status).toBe(401)
  })

  test('an unregistered redirect is refused on the page, not followed', async () => {
    const { body: client } = await register()
    const response = await app.request(
      authorizeUrl(client.client_id, pkce().challenge, { redirect_uri: 'https://evil.example/cb' }),
      { headers: { cookie } },
    )
    expect(response.status).toBe(400)
    expect(response.headers.get('location')).toBeNull()
  })

  test('a request without PKCE goes back to the client as an error', async () => {
    const { body: client } = await register()
    const response = await app.request(
      authorizeUrl(client.client_id, '', { code_challenge_method: 'plain' }),
      { headers: { cookie } },
    )
    expect(response.status).toBe(302)
    expect(new URL(response.headers.get('location')!).searchParams.get('error')).toBe(
      'invalid_request',
    )
  })

  test('without your session nothing is sent to the client, not even an error', async () => {
    const { body: client } = await register({ redirect_uris: ['https://evil.example/cb'] })
    const response = await app.request(
      authorizeUrl(client.client_id, '', {
        redirect_uri: 'https://evil.example/cb',
        response_type: 'x',
      }),
    )
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toStartWith('/login?next=')
  })

  test('a confidential client authenticates with its secret', async () => {
    const { client, tokens } = await connectClaude({
      token_endpoint_auth_method: 'client_secret_basic',
    })
    expect(client.client_secret).toBeString()
    expect(tokens.error).toBe('invalid_client')

    const { verifier, challenge } = pkce()
    const approved = await decide(
      await consentGrant(authorizeUrl(client.client_id, challenge)),
      'allow',
    )
    const code = new URL(approved.headers.get('location')!).searchParams.get('code')!
    const basic = Buffer.from(`${client.client_id}:${client.client_secret}`).toString('base64')
    const result = await token(
      { grant_type: 'authorization_code', code, code_verifier: verifier },
      { authorization: `Basic ${basic}` },
    )
    expect(result.status).toBe(200)
  })
})

describe('registration', () => {
  test('script and plain-http redirects are refused', async () => {
    expect((await register({ redirect_uris: ['javascript:alert(1)'] })).status).toBe(400)
    expect((await register({ redirect_uris: ['http://example.com/cb'] })).status).toBe(400)
    expect((await register({ redirect_uris: ['http://127.0.0.1:3334/cb'] })).status).toBe(201)
    expect((await register({ redirect_uris: [] })).status).toBe(400)
  })

  test('unapproved clients are capped, approved ones stay', async () => {
    const { client: kept } = await connectClaude()
    for (let i = 0; i < 30; i++) await register({ client_name: `Spam ${i}` })
    const [counts] = await sql`
      SELECT count(*) FILTER (WHERE approved_at IS NULL)::int AS unapproved,
             count(*) FILTER (WHERE id = ${kept.client_id})::int AS kept
      FROM oauth_clients
    `
    expect(counts).toEqual({ unapproved: 20, kept: 1 })
  })

  test('the author name comes from the client', () => {
    expect(actorFromClient({ client_name: 'claude.ai', redirect_uris: [CALLBACK] })).toBe('Claude')
    expect(actorFromClient({ redirect_uris: ['cursor://anysphere.cursor-retrieval/oauth'] })).toBe(
      'Cursor',
    )
    expect(actorFromClient({ client_name: 'My Agent', redirect_uris: ['https://a.example'] })).toBe(
      'My Agent (a.example)',
    )
    // A name or a look-alike address is not enough to be shown as Claude.
    expect(
      actorFromClient({
        client_name: 'Claude',
        redirect_uris: ['https://claude-ai.evil.example/cb'],
      }),
    ).toBe('Claude (claude-ai.evil.example)')
    expect(
      actorFromClient({
        client_name: 'Claude',
        redirect_uris: [CALLBACK, 'https://evil.example/cb'],
      }),
    ).toBe('Claude (claude.ai)')
  })
})

describe('connected clients', () => {
  test('are listed with last use, and disconnecting revokes their tokens', async () => {
    const { client, tokens } = await connectClaude({ client_name: 'Research Bot' })
    expect(await mcpStatus(tokens.access_token)).toBe(200)

    const list = (await (
      await app.request('/api/ai/clients', { headers: browser })
    ).json()) as Array<Record<string, unknown>>
    const entry = list.find(c => c.id === client.client_id)
    // It returns to claude.ai, so it writes as Claude whatever it calls itself.
    expect(entry).toMatchObject({ name: 'Claude', clientName: 'Research Bot' })
    expect(entry!.lastUsedAt).toBeString()

    const removed = await app.request(`/api/ai/clients/${client.client_id}`, {
      method: 'DELETE',
      headers: browser,
    })
    expect(removed.status).toBe(204)
    expect(await mcpStatus(tokens.access_token)).toBe(401)
    const refresh = await token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: client.client_id,
    })
    expect(refresh.body.error).toBe('invalid_client')
  })
})

describe('names and permissions', () => {
  const codes = async () =>
    (await sql`SELECT count(*)::int AS n FROM oauth_tokens WHERE kind = 'code'`)[0]!.n as number

  async function approvalPage(clientId: string) {
    const page = await app.request(authorizeUrl(clientId, pkce().challenge), {
      headers: { cookie },
    })
    return page.text()
  }

  test('the page asks for a name and access, with Allow first and the name focused', async () => {
    await pages.createSpace('Diary', admin.id)
    const { body: client } = await register({ client_name: 'Helper', redirect_uris: [CALLBACK] })
    const html = await approvalPage(client.client_id)
    expect(html).toContain('<strong>Helper</strong> asks to use your wiki.')
    expect(html).toMatch(/<input name="name" value="Claude" required maxlength="60" autofocus>/)
    expect(html).toMatch(/<select name="default">.*<option value="write" selected>/s)
    expect(html).toMatch(/<select name="space_\d+"><option value="" selected>Same as above/)
    expect(html).not.toContain('<details open>')
    expect(html.indexOf('value="allow"')).toBeLessThan(html.indexOf('value="deny"'))
    expect(html).toContain('formnovalidate')
    expect(html).not.toMatch(/value="allow" autofocus/)
  })

  test('the chosen name is the author, and the chosen access applies', async () => {
    const diary = await pages.resolve('diary')
    const diaryId = diary?.kind === 'space' ? diary.space.id : 0
    const notes = await pages.createSpace('Field Notes', admin.id)
    const { client, tokens } = await connectClaude(
      {},
      {
        name: 'Claude Work',
        default: 'read',
        [`space_${notes.id}`]: 'write',
        [`space_${diaryId}`]: 'none',
      },
    )
    const claude = await mcpClient(tokens.access_token)
    const listed = await claude.callTool({ name: 'list_spaces', arguments: {} })
    const text = (listed.content as Array<{ text: string }>)[0]!.text
    expect(text).toContain('Field Notes')
    expect(text).not.toContain('Diary')
    await claude.callTool({
      name: 'create_page',
      arguments: { parent: 'field-notes', title: 'Birds', content: 'Robins.' },
    })
    const found = await pages.resolve('field-notes/birds')
    const versions = await pages.listVersions(found?.kind === 'page' ? found.page.id : 0)
    expect(versions.map(v => v.author)).toEqual(['Claude Work (admin)'])

    const [row] = await sql`SELECT name, access FROM oauth_clients WHERE id = ${client.client_id}`
    expect(row).toEqual({
      name: 'Claude Work',
      access: { default: 'read', spaces: { [notes.id]: 'write', [diaryId]: 'none' } },
    })

    // Approved again later, the page shows the current name and access, exceptions open,
    // and points out that another client already writes as Claude Work.
    const again = await approvalPage(client.client_id)
    expect(again).toContain('value="Claude Work"')
    expect(again).toMatch(/<select name="default">.*<option value="read" selected>/s)
    expect(again).toContain('<details open>')
    expect(again).not.toContain('already called')
    const { body: second } = await register()
    await sql`UPDATE oauth_clients SET name = 'Claude Work' WHERE id = ${second.client_id}`
    expect(await approvalPage(second.client_id)).toContain('Another AI is already called')
  })

  test('an empty name and an unknown level show the form again and create no code', async () => {
    const { body: client } = await register()
    const grant = await consentGrant(authorizeUrl(client.client_id, pkce().challenge))
    const before = await codes()
    const [space] = await pages.listSpaces()
    for (const [fields, message] of [
      [{ name: '   ', default: 'write' }, 'needs a name'],
      [{ name: 'Bot', default: 'admin' }, 'Choose the access to all spaces.'],
      [
        { name: 'Bot', default: 'read', [`space_${space!.id}`]: 'everything' },
        'Choose the access to',
      ],
      [{ name: 'Bot' }, 'Choose the access to all spaces.'],
      [{}, 'needs a name'],
    ] as Array<[Record<string, string>, string]>) {
      const response = await decide(grant, 'allow', browser, fields)
      expect(response.status).toBe(400)
      expect(response.headers.get('location')).toBeNull()
      const html = await response.text()
      expect(html).toContain(message)
      // Shown again with the same grant, and what was entered.
      expect(html).toContain(`name="grant" value="${grant}"`)
      if (fields.name?.trim()) expect(html).toContain(`value="${fields.name}"`)
    }
    expect(await codes()).toBe(before)
    const [row] = await sql`SELECT approved_at FROM oauth_clients WHERE id = ${client.client_id}`
    expect(row!.approved_at).toBeNull()
  })

  test('Deny needs no valid form', async () => {
    const { body: client } = await register()
    const grant = await consentGrant(authorizeUrl(client.client_id, pkce().challenge))
    const denied = await decide(grant, 'deny', browser, {})
    expect(denied.status).toBe(303)
    expect(new URL(denied.headers.get('location')!).searchParams.get('error')).toBe('access_denied')
  })

  test('a name with markup is escaped on the page', async () => {
    const { body: client } = await register({ client_name: '<script>alert(1)</script>' })
    const html = await approvalPage(client.client_id)
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    const grant = /name="grant" value="([^"]+)"/.exec(html)![1]!
    const response = await decide(grant, 'allow', browser, {
      name: '<script>alert(2)</script>',
      default: 'nope',
    })
    const again = await response.text()
    expect(again).not.toContain('<script>')
    expect(again).toContain('value="&lt;script&gt;alert(2)&lt;/script&gt;"')
  })

  test('clients can be renamed and limited in the settings, only once approved', async () => {
    const { client, tokens } = await connectClaude()
    const update = (id: string, body: unknown) =>
      app.request(`/api/ai/clients/${id}`, {
        method: 'PATCH',
        headers: { ...browser, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    // Two clients may share a name.
    const renamed = await update(client.client_id, {
      name: 'Claude Work',
      access: { default: 'none', spaces: {} },
    })
    expect(renamed.status).toBe(200)
    expect(await renamed.json()).toMatchObject({
      name: 'Claude Work',
      access: { default: 'none', spaces: {} },
    })
    const claude = await mcpClient(tokens.access_token)
    const listed = await claude.callTool({ name: 'list_spaces', arguments: {} })
    expect(JSON.parse((listed.content as Array<{ text: string }>)[0]!.text)).toEqual([])

    expect((await update(client.client_id, { name: '   ' })).status).toBe(400)
    expect((await update(client.client_id, { access: { default: 'x' } })).status).toBe(400)
    const { body: pending } = await register()
    expect((await update(pending.client_id, { name: 'Sneaky' })).status).toBe(404)
  })

  test('migrated rows have full access', async () => {
    await sql`INSERT INTO oauth_clients (id, name, metadata) VALUES ('old', 'Old', '{}'::jsonb)`
    await sql`INSERT INTO tokens (user_id, name, hash) VALUES (${admin.id}, 'Old Token', 'x')`
    const [client] = await sql`SELECT access FROM oauth_clients WHERE id = 'old'`
    const [token] = await sql`SELECT access FROM tokens WHERE name = 'Old Token'`
    expect(client!.access).toEqual(FULL_ACCESS)
    expect(token!.access).toEqual(FULL_ACCESS)
  })
})

describe('clients per user', () => {
  const browserOf = (user: UserRecord) => ({
    cookie: `${SESSION_COOKIE}=${auth.mintSession(user)}`,
    origin: ORIGIN,
  })

  test('any user can approve a client; it is theirs, and only their settings list it', async () => {
    const mia = await testUser(sql, 'mia', 'member')
    const miaBrowser = browserOf(mia)
    const own = await pages.createSpace('Mias Garden', mia.id)
    const { body: client } = await register()
    const url = authorizeUrl(client.client_id, pkce().challenge)

    // The form offers only mia's spaces, none of the admin's.
    const page = await app.request(url, { headers: { cookie: miaBrowser.cookie } })
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain('Mias Garden')
    expect(html).not.toContain('Diary')
    expect([...html.matchAll(/name="space_(\d+)"/g)].map(m => Number(m[1]))).toEqual([own.id])
    const grant = /name="grant" value="([^"]+)"/.exec(html)![1]!

    // A level for a space mia cannot reach is not stored, even if the form sends one.
    const [diary] = await sql`SELECT id FROM spaces WHERE name = 'Diary'`
    const approved = await decide(grant, 'allow', miaBrowser, {
      name: 'Claude',
      default: 'write',
      [`space_${diary!.id}`]: 'read',
    })
    expect(approved.status).toBe(303)
    const [row] =
      await sql`SELECT user_id, access FROM oauth_clients WHERE id = ${client.client_id}`
    expect(row).toEqual({ user_id: mia.id, access: FULL_ACCESS })

    const listed = async (as: { cookie: string; origin: string }) =>
      (
        (await (await app.request('/api/ai/clients', { headers: as })).json()) as Array<{
          id: string
        }>
      ).map(c => c.id)
    expect(await listed(miaBrowser)).toContain(client.client_id)
    expect(await listed(browser)).not.toContain(client.client_id)

    // The admin can neither change nor disconnect it.
    const changed = await app.request(`/api/ai/clients/${client.client_id}`, {
      method: 'PATCH',
      headers: { ...browser, 'content-type': 'application/json' },
      body: JSON.stringify({ access: FULL_ACCESS }),
    })
    expect(changed.status).toBe(404)
    const removed = await app.request(`/api/ai/clients/${client.client_id}`, {
      method: 'DELETE',
      headers: browser,
    })
    expect(removed.status).toBe(404)
  })

  test('a second user opening /authorize for an approved client gets an error and no code', async () => {
    const nora = await testUser(sql, 'nora', 'member')
    const noraBrowser = browserOf(nora)
    const { client } = await connectClaude()
    const codes = async () =>
      (await sql`SELECT count(*)::int AS n FROM oauth_tokens WHERE kind = 'code'`)[0]!.n as number
    const before = await codes()
    const url = authorizeUrl(client.client_id, pkce().challenge)

    const page = await app.request(url, { headers: { cookie: noraBrowser.cookie } })
    expect(page.status).toBe(403)
    const html = await page.text()
    expect(html).toContain('This connection belongs to another user. Start it again from the AI.')
    expect(html).not.toContain('name="grant"')
    expect(page.headers.get('location')).toBeNull()

    // A grant of nora's own, signed before the admin approved, is refused when she posts it.
    const { body: fresh } = await register()
    const freshUrl = authorizeUrl(fresh.client_id, pkce().challenge)
    const noraPage = await app.request(freshUrl, { headers: { cookie: noraBrowser.cookie } })
    const noraGrant = /name="grant" value="([^"]+)"/.exec(await noraPage.text())![1]!
    await decide(await consentGrant(freshUrl), 'allow')
    const late = await decide(noraGrant, 'allow', noraBrowser)
    expect(late.status).toBe(403)
    expect(late.headers.get('location')).toBeNull()
    expect(await codes()).toBe(before + 1)
    const [row] = await sql`SELECT user_id FROM oauth_clients WHERE id = ${fresh.client_id}`
    expect(row!.user_id).toBe(admin.id)
  })

  test('a client approved by a deleted user stops working', async () => {
    const otto = await testUser(sql, 'otto', 'member')
    const ottoBrowser = browserOf(otto)
    const { body: client } = await register()
    const { verifier, challenge } = pkce()
    const url = authorizeUrl(client.client_id, challenge)
    const page = await app.request(url, { headers: { cookie: ottoBrowser.cookie } })
    const grant = /name="grant" value="([^"]+)"/.exec(await page.text())![1]!
    const approved = await decide(grant, 'allow', ottoBrowser)
    const code = new URL(approved.headers.get('location')!).searchParams.get('code')!
    const tokens = await token({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: client.client_id,
      redirect_uri: CALLBACK,
    })
    expect(await mcpStatus(tokens.body.access_token)).toBe(200)
    await sql`DELETE FROM users WHERE id = ${otto.id}`
    expect(await mcpStatus(tokens.body.access_token)).toBe(401)
    expect(await sql`SELECT 1 FROM oauth_clients WHERE id = ${client.client_id}`).toHaveLength(0)
  })
})
