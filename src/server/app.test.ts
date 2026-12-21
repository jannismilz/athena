import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from './app.ts'
import { Auth, SESSION_COOKIE } from './auth.ts'
import { loadConfig } from './config.ts'
import { embeddingsFor } from './embeddings.ts'
import { startFakeEmbeddings } from './fake-embeddings.ts'
import { indexPending, syncModel } from './indexer.ts'
import { type Page, PageService, type Space } from './pages.ts'
import { setMember } from './spaces.ts'
import { TEST_PASSWORD as PASSWORD, testDatabase, testUser } from './testing.ts'
import { findUser, type UserRecord } from './users.ts'

const ORIGIN = 'https://wiki.example.com'

const sql = await testDatabase()
const fake = startFakeEmbeddings()
afterAll(() => fake.stop())
const config = loadConfig({
  PUBLIC_URL: ORIGIN,
  DATABASE_URL: 'postgres://unused',
  EMBEDDINGS_URL: fake.url,
  EMBEDDINGS_MODEL: 'test/fake-embeddings',
})
const pages = new PageService(sql, { normalize: text => text })
const auth = await Auth.create(sql, { publicUrl: ORIGIN, trustProxy: 1 })
const admin = await testUser(sql, 'admin')
const dist = await mkdtemp(join(tmpdir(), 'athena-dist-'))
await writeFile(join(dist, 'index.html'), '<!doctype html><title>app</title>')
await writeFile(join(dist, 'theme.js'), '// theme')
const app = buildApp({ config, sql, pages, auth }, { distDir: dist })

const cookie = `${SESSION_COOKIE}=${auth.mintSession(admin)}`
const json = (method: string, body: unknown) => ({
  method,
  headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

test('the app and the API need a login', async () => {
  const page = await app.request('/p/work/dns')
  expect(page.status).toBe(302)
  expect(page.headers.get('location')).toBe('/login?next=%2Fp%2Fwork%2Fdns')
  expect((await app.request('/api/spaces')).status).toBe(401)
  expect((await app.request('/files/00000000-0000-0000-0000-000000000000/x')).status).toBe(401)

  const loggedIn = await app.request('/p/work/dns', { headers: { cookie } })
  expect(loggedIn.status).toBe(200)
  const csp = loggedIn.headers.get('content-security-policy') ?? ''
  expect(csp).toContain("script-src 'self'")
  expect(csp).toContain("img-src 'self' data: blob:;")
})

test('the theme script loads before login, as JavaScript', async () => {
  const response = await app.request('/theme.js')
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('javascript')
})

test('the login page asks for a username, then the password', async () => {
  const html = await (await app.request('/login')).text()
  expect(html).toContain('name="username"')
  expect(html).toContain('autocomplete="username"')
  expect(html.indexOf('name="username"')).toBeLessThan(html.indexOf('name="password"'))
})

test('logging in sets a session cookie and goes where you wanted', async () => {
  const form = (username: string, password: string) =>
    new URLSearchParams({ username, password, next: '/p/work' }).toString()
  const headers = {
    origin: ORIGIN,
    'content-type': 'application/x-www-form-urlencoded',
    'x-forwarded-for': '192.0.2.50',
  }
  const wrong = await app.request('/login', {
    method: 'POST',
    headers,
    body: form('admin', 'nope'),
  })
  expect(wrong.status).toBe(401)
  const wrongText = await wrong.text()
  expect(wrongText).toContain('Wrong username or password.')
  // The name you typed stays in the form.
  expect(wrongText).toContain('value="admin"')
  const unknown = await app.request('/login', {
    method: 'POST',
    headers,
    body: form('nobody', PASSWORD),
  })
  expect(unknown.status).toBe(401)
  expect(await unknown.text()).toContain('Wrong username or password.')

  const right = await app.request('/login', {
    method: 'POST',
    headers,
    body: form('admin', PASSWORD),
  })
  expect(right.status).toBe(303)
  expect(right.headers.get('location')).toBe('/p/work')
  const setCookie = right.headers.get('set-cookie') ?? ''
  expect(setCookie).toContain(`${SESSION_COOKIE}=`)
  expect(setCookie).toContain('HttpOnly')
  expect(setCookie).toContain('Secure')
})

test('writes from another origin are refused', async () => {
  const response = await app.request('/api/spaces', {
    ...json('POST', { name: 'Evil' }),
    headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/json' },
  })
  expect(response.status).toBe(403)
  const login = await app.request('/login', {
    method: 'POST',
    headers: {
      origin: 'https://evil.example',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: `username=admin&password=${PASSWORD}`,
  })
  expect(login.status).toBe(403)
})

test('a save from an old revision answers 409 with the current page', async () => {
  const space = await (await app.request('/api/spaces', json('POST', { name: 'Work' }))).json()
  const created = await app.request('/api/pages', json('POST', { spaceId: space.id, title: 'DNS' }))
  expect(created.status).toBe(201)
  const page = await created.json()
  expect(page.path).toBe('work/dns')

  await pages.savePage(
    page.id,
    { markdown: 'theirs\n', baseRev: 1 },
    { name: 'Claude', kind: 'ai' },
  )
  const response = await app.request(
    `/api/pages/${page.id}`,
    json('PUT', { markdown: 'mine\n', baseRev: 1 }),
  )
  expect(response.status).toBe(409)
  const body = await response.json()
  expect(body.page.markdown).toBe('theirs\n')

  const resolved = await app.request('/api/resolve?path=/p/work/dns', { headers: { cookie } })
  expect((await resolved.json()).page.id).toBe(page.id)
  expect((await app.request('/api/resolve?path=work/none', { headers: { cookie } })).status).toBe(
    404,
  )
})

test('bad input answers 400', async () => {
  const response = await app.request('/api/pages', json('POST', { title: '' }))
  expect(response.status).toBe(400)
  expect((await response.json()).error).toBeString()
})

test('uploaded images display inline, anything else downloads', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  const upload = async (name: string, data: Uint8Array<ArrayBuffer>, type: string) => {
    const form = new FormData()
    form.append('file', new File([data], name, { type }))
    const response = await app.request('/api/files', {
      method: 'POST',
      headers: { cookie, origin: ORIGIN },
      body: form,
    })
    expect(response.status).toBe(201)
    return response.json()
  }

  const image = await upload('chart.png', png, 'image/png')
  const shown = await app.request(image.url, { headers: { cookie } })
  expect(shown.headers.get('content-type')).toBe('image/png')
  expect(shown.headers.get('content-disposition')).toStartWith('inline')
  expect(new Uint8Array(await shown.arrayBuffer())).toEqual(png)

  const svg = await upload(
    'x.svg',
    new TextEncoder().encode('<svg onload="alert(1)"/>'),
    'image/svg+xml',
  )
  const downloaded = await app.request(svg.url, { headers: { cookie } })
  expect(downloaded.headers.get('content-type')).toBe('application/octet-stream')
  expect(downloaded.headers.get('content-disposition')).toStartWith('attachment')
})

test('the first admin is optional in the configuration', () => {
  const minimal = loadConfig({ PUBLIC_URL: ORIGIN, DATABASE_URL: 'postgres://x' })
  expect(minimal.ADMIN_USERNAME).toBe('admin')
  expect(minimal.ADMIN_PASSWORD).toBeUndefined()
})

test('without TRUST_PROXY, https means one proxy and http means none', () => {
  const at = (url: string, more = {}) =>
    loadConfig({ PUBLIC_URL: url, DATABASE_URL: 'postgres://x', ...more }).TRUST_PROXY
  expect(at('https://wiki.example.com')).toBe(1)
  expect(at('http://localhost:3000')).toBe(0)
  expect(at('https://wiki.example.com', { TRUST_PROXY: '2' })).toBe(2)
  expect(at('https://wiki.example.com', { TRUST_PROXY: '0' })).toBe(0)
})

test('/api/session answers who is logged in', async () => {
  const response = await app.request('/api/session', { headers: { cookie } })
  expect(await response.json()).toEqual({
    user: { id: admin.id, username: 'admin', role: 'admin' },
    widths: { default: 'normal', pages: {} },
  })
})

test('the default page width is kept with the account', async () => {
  const set = (width: unknown) => app.request('/api/widths/default', json('PUT', { width }))
  expect(await (await set('full')).json()).toEqual({ default: 'full', pages: {} })
  const session = await (await app.request('/api/session', { headers: { cookie } })).json()
  expect(session.widths).toEqual({ default: 'full', pages: {} })
  expect((await set('wide')).status).toBe(400)
  expect((await set(null)).status).toBe(400)
  await set('normal')
})

test('a page saved through the API has the username as author', async () => {
  const space = await (await app.request('/api/spaces', json('POST', { name: 'Authors' }))).json()
  const page = await (
    await app.request('/api/pages', json('POST', { spaceId: space.id, title: 'Mine' }))
  ).json()
  expect(page.updatedBy).toBe('admin')
  const saved = await app.request(
    `/api/pages/${page.id}`,
    json('PUT', { markdown: 'text\n', baseRev: page.rev }),
  )
  expect((await saved.json()).updatedBy).toBe('admin')
  const versions = await (
    await app.request(`/api/pages/${page.id}/versions`, { headers: { cookie } })
  ).json()
  expect(versions.length).toBeGreaterThan(0)
  expect(versions.every((v: { author: string }) => v.author === 'admin')).toBe(true)
})

test('changing the password needs the current one, keeps this session and ends older ones', async () => {
  const user = await testUser(sql, 'pat', 'member')
  const older = `${SESSION_COOKIE}=${auth.mintSession(user)}`
  const mine = `${SESSION_COOKIE}=${auth.mintSession(user)}`
  const change = (current: string, next: string) =>
    app.request('/api/session/password', {
      method: 'POST',
      headers: {
        cookie: mine,
        origin: ORIGIN,
        'content-type': 'application/json',
        'x-forwarded-for': '192.0.2.77',
      },
      body: JSON.stringify({ current, next }),
    })

  const wrong = await change('not my password', 'a brand new password')
  expect(wrong.status).toBe(400)
  expect((await wrong.json()).error).toBe('Your current password is wrong.')
  const short = await change(PASSWORD, 'short')
  expect(short.status).toBe(400)
  expect((await short.json()).error).toContain('at least 12')

  const right = await change(PASSWORD, 'a brand new password')
  expect(right.status).toBe(200)
  const fresh = /athena_session=([^;]+)/.exec(right.headers.get('set-cookie') ?? '')?.[1]
  expect(fresh).toBeString()
  const session = (value: string) => app.request('/api/session', { headers: { cookie: value } })
  expect((await session(`${SESSION_COOKIE}=${fresh}`)).status).toBe(200)
  expect((await session(older)).status).toBe(401)
  expect((await session(mine)).status).toBe(401)
  // Others are not affected.
  expect((await session(cookie)).status).toBe(200)
  const login = await auth.attempt('192.0.2.78', 'pat', 'a brand new password')
  expect(login.ok).toBe(true)
})

test('statistics take a period of up to a year, or all time', async () => {
  const days = async (query: string) =>
    (await (await app.request(`/api/stats?days=${query}`, { headers: { cookie } })).json()).days
  expect(await days('all')).toBeNull()
  expect(await days('9999')).toBe(365)
  expect(await days('x')).toBe(30)
  expect(await days('7')).toBe(7)
})

// ── Who can reach what ─────────────────────────────────────────────────────

describe('space access', () => {
  type Name = 'anna' | 'ben' | 'cara'
  const users = {} as Record<Name | 'dora' | 'erik', UserRecord>
  const NAMES: Name[] = ['anna', 'ben', 'cara']
  const UNIQUE = 'zebrafinch'
  let open: Space
  let shared: Space
  let plan: Page
  let planVersion: number
  let sharedPage: Page

  /** A request as one of the three, from their own address so rate limits stay apart. */
  const as = (name: keyof typeof users, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {
      cookie: `${SESSION_COOKIE}=${auth.mintSession(users[name])}`,
      origin: ORIGIN,
      'x-forwarded-for': `198.51.100.${Object.keys(users).indexOf(name) + 1}`,
    }
    if (body instanceof FormData) return app.request(path, { method, headers, body })
    if (body !== undefined) headers['content-type'] = 'application/json'
    return app.request(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  }
  const read = async (name: keyof typeof users, path: string) =>
    (await as(name, 'GET', path)).json()

  /** A space of anna's that ben reads, as Open is, for routes that change or delete it. */
  const openLike = async (name: string) => {
    const space = await pages.createSpace(name, users.anna.id)
    await setMember(sql, space.id, users.ben.id, 'read')
    return space
  }
  const pageInOpen = () =>
    pages.createPage({ spaceId: open.id, title: 'Scratch', markdown: 'first' }, ME)
  const trashedInOpen = async () => {
    const page = await pageInOpen()
    await pages.trashPage(page.id)
    return page
  }
  const ME = { name: 'anna', kind: 'human' } as const
  const upload = () => {
    const form = new FormData()
    form.append('file', new File([new Uint8Array([1, 2, 3])], 'a.bin'))
    return form
  }
  let tokenCount = 0
  const annaToken = async () => {
    const response = await as('anna', 'POST', '/api/ai/tokens', { name: `T${++tokenCount}` })
    return (await response.json()).id as number
  }

  beforeAll(async () => {
    users.anna = await testUser(sql, 'anna', 'admin')
    users.ben = await testUser(sql, 'ben', 'member')
    users.cara = await testUser(sql, 'cara', 'member')
    open = await pages.createSpace('Open', users.anna.id)
    shared = await pages.createSpace('Shared', users.anna.id)
    await setMember(sql, open.id, users.ben.id, 'read')
    await setMember(sql, shared.id, users.ben.id, 'write')
    const draft = await pages.createPage(
      { spaceId: open.id, title: 'Draft', markdown: `The ${UNIQUE} sings.` },
      ME,
    )
    // An old address: open/draft now leads to open/plan.
    plan = await pages.savePage(draft.id, { title: 'Plan', baseRev: 1, updateSlug: true }, ME)
    planVersion = (await pages.listVersions(plan.id))[0]!.id
    sharedPage = await pages.createPage({ spaceId: shared.id, title: 'Board' }, ME)
    const embeddings = embeddingsFor(config)
    await syncModel(sql, embeddings.model)
    await indexPending(sql, embeddings)
  })

  /**
   * Every /api route, with what each of the three gets. anna owns Open, ben
   * reads it, cara is in no space. Routes that change something make what
   * they change first, so each call starts from the same state.
   */
  const CASES: Record<
    string,
    { run: (name: Name) => Response | Promise<Response> } & Record<Name, number>
  > = {
    'GET /api/session': { run: n => as(n, 'GET', '/api/session'), anna: 200, ben: 200, cara: 200 },
    'POST /api/session/password': {
      run: n => as(n, 'POST', '/api/session/password', { current: 'wrong', next: 'x'.repeat(20) }),
      anna: 400,
      ben: 400,
      cara: 400,
    },
    'GET /api/spaces': { run: n => as(n, 'GET', '/api/spaces'), anna: 200, ben: 200, cara: 200 },
    'POST /api/spaces': {
      // Deleted again, so cara stays in no space.
      run: async n => {
        const response = await as(n, 'POST', '/api/spaces', { name: `By ${n}` })
        if (response.ok) await pages.deleteSpace((await response.clone().json()).id)
        return response
      },
      anna: 201,
      ben: 201,
      cara: 201,
    },
    'PATCH /api/spaces/:id': {
      run: n => as(n, 'PATCH', `/api/spaces/${open.id}`, { name: 'Open' }),
      anna: 200,
      ben: 403,
      cara: 404,
    },
    'DELETE /api/spaces/:id': {
      run: async n => as(n, 'DELETE', `/api/spaces/${(await openLike(`Gone ${n}`)).id}`),
      anna: 200,
      ben: 403,
      cara: 404,
    },
    'GET /api/spaces/:id/pages': {
      run: n => as(n, 'GET', `/api/spaces/${open.id}/pages`),
      anna: 200,
      ben: 200,
      cara: 404,
    },
    'GET /api/spaces/:id/members': {
      run: n => as(n, 'GET', `/api/spaces/${open.id}/members`),
      anna: 200,
      ben: 200,
      cara: 404,
    },
    'PUT /api/spaces/:id/members/:userId': {
      run: n => as(n, 'PUT', `/api/spaces/${open.id}/members/${users.ben.id}`, { level: 'read' }),
      anna: 200,
      ben: 403,
      cara: 404,
    },
    'DELETE /api/spaces/:id/members/:userId': {
      // anna removes ben, ben leaves, cara cannot see the space.
      run: async n =>
        as(n, 'DELETE', `/api/spaces/${(await openLike(`Left ${n}`)).id}/members/${users.ben.id}`),
      anna: 200,
      ben: 200,
      cara: 404,
    },
    'POST /api/spaces/:id/owner': {
      run: async n =>
        as(n, 'POST', `/api/spaces/${(await openLike(`Given ${n}`)).id}/owner`, {
          userId: users.ben.id,
        }),
      anna: 200,
      ben: 403,
      cara: 404,
    },
    // Your own width: everyone has one.
    'PUT /api/widths/default': {
      run: n => as(n, 'PUT', '/api/widths/default', { width: 'normal' }),
      anna: 200,
      ben: 200,
      cara: 200,
    },
    'GET /api/users/names': {
      run: n => as(n, 'GET', '/api/users/names'),
      anna: 200,
      ben: 200,
      cara: 200,
    },
    // The dashboard: anna is an admin, ben and cara are members.
    'GET /api/users': { run: n => as(n, 'GET', '/api/users'), anna: 200, ben: 403, cara: 403 },
    'POST /api/users': {
      run: n =>
        as(n, 'POST', '/api/users', {
          username: `made-by-${n}`,
          password: 'x'.repeat(20),
          role: 'member',
        }),
      anna: 201,
      ben: 403,
      cara: 403,
    },
    'PATCH /api/users/:id': {
      run: n => as(n, 'PATCH', `/api/users/${users.cara.id}`, { role: 'member' }),
      anna: 200,
      ben: 403,
      cara: 403,
    },
    'DELETE /api/users/:id': {
      run: async n =>
        as(n, 'DELETE', `/api/users/${(await testUser(sql, `gone-${n}`, 'member')).id}`),
      anna: 200,
      ben: 403,
      cara: 403,
    },
    'GET /api/resolve': {
      run: n => as(n, 'GET', `/api/resolve?path=${plan.path}`),
      anna: 200,
      ben: 200,
      cara: 404,
    },
    'GET /api/pages/:id': {
      run: n => as(n, 'GET', `/api/pages/${plan.id}`),
      anna: 200,
      ben: 200,
      cara: 404,
    },
    'POST /api/pages': {
      run: n => as(n, 'POST', '/api/pages', { spaceId: open.id, title: 'New' }),
      anna: 201,
      ben: 403,
      cara: 404,
    },
    'PUT /api/pages/:id': {
      run: async n => {
        const page = await pageInOpen()
        return as(n, 'PUT', `/api/pages/${page.id}`, { markdown: 'second', baseRev: page.rev })
      },
      anna: 200,
      ben: 403,
      cara: 404,
    },
    // Your own width, so reading the page is enough.
    'PUT /api/pages/:id/width': {
      run: n => as(n, 'PUT', `/api/pages/${plan.id}/width`, { width: 'full' }),
      anna: 200,
      ben: 200,
      cara: 404,
    },
    'POST /api/pages/:id/move': {
      run: async n =>
        as(n, 'POST', `/api/pages/${(await pageInOpen()).id}/move`, {
          parentId: null,
          position: 0,
        }),
      anna: 200,
      ben: 403,
      cara: 404,
    },
    'DELETE /api/pages/:id': {
      run: async n => as(n, 'DELETE', `/api/pages/${(await pageInOpen()).id}`),
      anna: 200,
      ben: 403,
      cara: 404,
    },
    'GET /api/pages/:id/versions': {
      run: n => as(n, 'GET', `/api/pages/${plan.id}/versions`),
      anna: 200,
      ben: 200,
      cara: 404,
    },
    'GET /api/versions/:id': {
      run: n => as(n, 'GET', `/api/versions/${planVersion}`),
      anna: 200,
      ben: 200,
      cara: 404,
    },
    'POST /api/pages/:id/versions/:version/restore': {
      run: async n => {
        const page = await pageInOpen()
        const [version] = await pages.listVersions(page.id)
        return as(n, 'POST', `/api/pages/${page.id}/versions/${version!.id}/restore`)
      },
      anna: 200,
      ben: 403,
      cara: 404,
    },
    'GET /api/trash': { run: n => as(n, 'GET', '/api/trash'), anna: 200, ben: 200, cara: 200 },
    'POST /api/trash/:id/restore': {
      run: async n => as(n, 'POST', `/api/trash/${(await trashedInOpen()).id}/restore`),
      anna: 200,
      ben: 403,
      cara: 404,
    },
    'DELETE /api/trash/:id': {
      run: async n => as(n, 'DELETE', `/api/trash/${(await trashedInOpen()).id}`),
      anna: 200,
      ben: 403,
      cara: 404,
    },
    // Empties only the spaces each can write: what that leaves is tested below.
    'DELETE /api/trash': {
      run: n => as(n, 'DELETE', '/api/trash'),
      anna: 200,
      ben: 200,
      cara: 200,
    },
    // ben writes Shared; cara has nowhere to put an upload.
    'POST /api/files': {
      run: n => as(n, 'POST', '/api/files', upload()),
      anna: 201,
      ben: 201,
      cara: 403,
    },
    'GET /api/search': {
      run: n => as(n, 'GET', `/api/search?q=${UNIQUE}`),
      anna: 200,
      ben: 200,
      cara: 200,
    },
    'GET /api/stats': { run: n => as(n, 'GET', '/api/stats'), anna: 200, ben: 200, cara: 200 },
    // Everyone manages their own AI logins; another user's answers like a missing one.
    'GET /api/ai/tokens': {
      run: n => as(n, 'GET', '/api/ai/tokens'),
      anna: 200,
      ben: 200,
      cara: 200,
    },
    'POST /api/ai/tokens': {
      run: n => as(n, 'POST', '/api/ai/tokens', { name: `Token of ${n}` }),
      anna: 201,
      ben: 201,
      cara: 201,
    },
    'PATCH /api/ai/tokens/:id': {
      run: async n => as(n, 'PATCH', `/api/ai/tokens/${await annaToken()}`, { name: `R${n}` }),
      anna: 200,
      ben: 404,
      cara: 404,
    },
    'DELETE /api/ai/tokens/:id': {
      run: async n => as(n, 'DELETE', `/api/ai/tokens/${await annaToken()}`),
      anna: 204,
      ben: 404,
      cara: 404,
    },
    'GET /api/ai/clients': {
      run: n => as(n, 'GET', '/api/ai/clients'),
      anna: 200,
      ben: 200,
      cara: 200,
    },
    'PATCH /api/ai/clients/:id': {
      run: n => as(n, 'PATCH', '/api/ai/clients/none', { name: 'X' }),
      anna: 404,
      ben: 404,
      cara: 404,
    },
    'DELETE /api/ai/clients/:id': {
      run: n => as(n, 'DELETE', '/api/ai/clients/none'),
      anna: 404,
      ben: 404,
      cara: 404,
    },
  }

  test('every /api route has a decision for each kind of user', () => {
    const routes = new Set(
      app.routes
        .filter(r => r.path.startsWith('/api/') && r.method !== 'ALL')
        .map(r => `${r.method} ${r.path}`),
    )
    // A new route fails here until it has a case above.
    expect([...routes].sort()).toEqual(Object.keys(CASES).sort())
  })

  for (const [route, expected] of Object.entries(CASES)) {
    test(route, async () => {
      for (const name of NAMES) {
        const response = await expected.run(name)
        expect({ name, status: response.status }).toEqual({ name, status: expected[name] })
      }
    })
  }

  test("a page's width is each user's own, and leaves the page as it was", async () => {
    const page = await pageInOpen()
    const widths = async (n: keyof typeof users) =>
      (await (await as(n, 'GET', '/api/session')).json()).widths.pages
    const set = (n: keyof typeof users, width: string | null) =>
      as(n, 'PUT', `/api/pages/${page.id}/width`, { width })

    // ben only reads the space, and the width is his all the same.
    expect((await (await set('ben', 'full')).json()).pages[page.id]).toBe('full')
    expect((await widths('anna'))[page.id]).toBeUndefined()
    await set('anna', 'normal')
    expect((await widths('anna'))[page.id]).toBe('normal')
    expect((await widths('ben'))[page.id]).toBe('full')
    expect(await pages.getPage(page.id)).toEqual(page)
    expect(await pages.listVersions(page.id)).toHaveLength(1)

    // Left out while the page is in the trash, back with it.
    await pages.trashPage(page.id)
    expect((await widths('ben'))[page.id]).toBeUndefined()
    await pages.restorePage(page.id)
    expect((await widths('ben'))[page.id]).toBe('full')

    await set('ben', null)
    expect((await widths('ben'))[page.id]).toBeUndefined()
  })

  test('a hidden page answers exactly like a missing one, by path, old path and id', async () => {
    const [version] = await pages.listVersions(plan.id)
    const missingId = 99_999_999
    const answer = async (path: string, id: number) => {
      const response = await as('cara', 'GET', path)
      const body = JSON.stringify(await response.json()).replaceAll(String(id), '<id>')
      return { status: response.status, body }
    }
    const pairs: Array<[string, number, string, number]> = [
      [`/api/resolve?path=${plan.path}`, 0, '/api/resolve?path=open/missing', 0],
      ['/api/resolve?path=open/draft', 0, '/api/resolve?path=open/missing', 0],
      [`/api/resolve?path=${plan.id}`, 0, `/api/resolve?path=${missingId}`, 0],
      ['/api/resolve?path=open', 0, '/api/resolve?path=nowhere', 0],
      [`/api/pages/${plan.id}`, plan.id, `/api/pages/${missingId}`, missingId],
      [`/api/pages/${plan.id}/versions`, plan.id, `/api/pages/${missingId}/versions`, missingId],
      [`/api/versions/${version!.id}`, version!.id, `/api/versions/${missingId}`, missingId],
      [`/api/spaces/${open.id}/pages`, open.id, `/api/spaces/${missingId}/pages`, missingId],
    ]
    for (const [hidden, hiddenId, missing, missingAt] of pairs) {
      const got = await answer(hidden, hiddenId)
      expect(got.status).toBe(404)
      expect(got).toEqual(await answer(missing, missingAt))
    }
    // anna, who owns it, finds it at its old address too.
    expect((await read('anna', '/api/resolve?path=open/draft')).redirect).toBe('open/plan')
  })

  test('ben reads Open but cannot change it, and the page stays as it was', async () => {
    const before = await pages.getPage(plan.id)
    const attempts = [
      as('ben', 'PUT', `/api/pages/${plan.id}`, { markdown: 'mine', baseRev: before.rev }),
      as('ben', 'POST', `/api/pages/${plan.id}/move`, { spaceId: shared.id, parentId: null }),
      as('ben', 'DELETE', `/api/pages/${plan.id}`),
      as('ben', 'POST', `/api/pages/${plan.id}/versions/${planVersion}/restore`),
    ]
    for (const response of await Promise.all(attempts)) {
      expect(response.status).toBe(403)
      expect((await response.json()).error).toBe(
        `You can read "Open", but not change it. Ask the space's owner for write access.`,
      )
    }
    expect(await pages.getPage(plan.id)).toEqual(before)
  })

  test('ben cannot move a page from Shared into Open', async () => {
    const atTop = await as('ben', 'POST', `/api/pages/${sharedPage.id}/move`, {
      spaceId: open.id,
      parentId: null,
    })
    expect(atTop.status).toBe(403)
    const under = await as('ben', 'POST', `/api/pages/${sharedPage.id}/move`, {
      parentId: plan.id,
    })
    expect(under.status).toBe(403)
    expect((await pages.getPage(sharedPage.id)).spaceId).toBe(shared.id)
    // Within Shared he can.
    const inside = await as('ben', 'POST', `/api/pages/${sharedPage.id}/move`, {
      spaceId: shared.id,
      parentId: null,
      position: 0,
    })
    expect(inside.status).toBe(200)
  })

  test('the space list says what each can do there', async () => {
    const spaces = (list: Array<Space & { level: string; owner: boolean }>) =>
      Object.fromEntries(
        list
          .filter(s => [open.id, shared.id].includes(s.id))
          .map(s => [s.name, `${s.level}${s.owner ? ', owner' : ''}`]),
      )
    expect(spaces(await read('anna', '/api/spaces'))).toEqual({
      Open: 'write, owner',
      Shared: 'write, owner',
    })
    expect(spaces(await read('ben', '/api/spaces'))).toEqual({ Open: 'read', Shared: 'write' })
    const caras = await read('cara', '/api/spaces')
    expect(caras.some((s: Space) => s.ownerId !== users.cara.id)).toBe(false)
  })

  test('ben cannot rename, delete or share Open, and can leave it, after which it is gone', async () => {
    const club = await openLike('Club')
    const page = await pages.createPage({ spaceId: club.id, title: 'Rules' }, ME)
    const refused = [
      as('ben', 'PATCH', `/api/spaces/${club.id}`, { name: 'Mine' }),
      as('ben', 'DELETE', `/api/spaces/${club.id}`),
      as('ben', 'PUT', `/api/spaces/${club.id}/members/${users.cara.id}`, { level: 'read' }),
      as('ben', 'POST', `/api/spaces/${club.id}/owner`, { userId: users.ben.id }),
    ]
    for (const response of await Promise.all(refused)) expect(response.status).toBe(403)
    expect((await pages.getSpace(club.id)).name).toBe('Club')
    expect((await read('anna', `/api/spaces/${club.id}/members`)).members).toEqual([
      { userId: users.ben.id, username: 'ben', level: 'read' },
    ])
    // He sees who else is in it.
    expect((await read('ben', `/api/spaces/${club.id}/members`)).owner.username).toBe('anna')

    const leave = await as('ben', 'DELETE', `/api/spaces/${club.id}/members/${users.ben.id}`)
    expect(leave.status).toBe(200)
    expect((await read('ben', '/api/spaces')).some((s: Space) => s.id === club.id)).toBe(false)
    expect((await as('ben', 'GET', `/api/resolve?path=${page.path}`)).status).toBe(404)
    expect((await as('ben', 'GET', `/api/pages/${page.id}`)).status).toBe(404)
    // The owner cannot leave: she hands the space over first.
    const ownerLeaves = await as(
      'anna',
      'DELETE',
      `/api/spaces/${club.id}/members/${users.anna.id}`,
    )
    expect(ownerLeaves.status).toBe(400)
  })

  test('search as cara finds nothing, not even a word only a page in Open has', async () => {
    expect(
      (await read('anna', `/api/search?q=${UNIQUE}`)).map((h: { pageId: number }) => h.pageId),
    ).toEqual([plan.id])
    expect(await read('ben', `/api/search?q=${UNIQUE}`)).toHaveLength(1)
    const response = await as('cara', 'GET', `/api/search?q=${UNIQUE}`)
    const text = await response.text()
    expect(JSON.parse(text)).toEqual([])
    expect(await read('cara', '/api/search?q=sings')).toEqual([])
    expect(await read('cara', '/api/search?q=plan')).toEqual([])
  })

  test('the trash lists what you can read and empties only what you can write', async () => {
    const annas = await pages.createPage({ spaceId: open.id, title: 'Annas bin' }, ME)
    const bens = await pages.createPage({ spaceId: shared.id, title: 'Bens bin' }, ME)
    await pages.trashPage(annas.id)
    await pages.trashPage(bens.id)
    const ids = async (name: Name) =>
      ((await read(name, '/api/trash')) as Array<{ id: number }>).map(item => item.id)
    expect(await ids('ben')).toEqual(expect.arrayContaining([annas.id, bens.id]))
    expect(await ids('cara')).toEqual([])

    expect((await as('cara', 'DELETE', '/api/trash')).status).toBe(200)
    expect((await as('ben', 'DELETE', '/api/trash')).status).toBe(200)
    expect((await pages.getPage(annas.id, { trashed: true })).deletedAt).not.toBeNull()
    expect(pages.getPage(bens.id, { trashed: true })).rejects.toThrow()
    expect(await ids('anna')).toContain(annas.id)
  })

  test('statistics as cara count no pages and none of the searches of others', async () => {
    await as('anna', 'GET', '/api/search?q=annasquery')
    const caras = await read('cara', '/api/stats?days=all')
    expect(caras.totals).toMatchObject({
      spaces: 0,
      pages: 0,
      words: 0,
      versions: 0,
      files: null,
      fileBytes: null,
      databaseBytes: null,
    })
    expect(caras.pagesPerSpace).toEqual([])
    expect(caras.largest).toEqual([])
    expect(caras.stale).toEqual([])
    expect(caras.index).toMatchObject({ pages: 0, chunks: 0 })
    expect(JSON.stringify(caras)).not.toContain('annasquery')
    // Her own searches are hers to see.
    expect(caras.topQueries.map((q: { query: string }) => q.query)).toContain(UNIQUE)

    const annas = await read('anna', '/api/stats?days=all')
    expect(annas.totals.pages).toBeGreaterThan(0)
    expect(annas.totals.files).toBeNumber()
    expect(annas.topQueries.map((q: { query: string }) => q.query)).toContain('annasquery')
    const bens = await read('ben', '/api/stats?days=all')
    expect(JSON.stringify(bens)).not.toContain('annasquery')
  })

  test('a space created by ben is his and invisible to anna, the admin', async () => {
    const created = await as('ben', 'POST', '/api/spaces', { name: 'Diary of ben' })
    const space = await created.json()
    expect(space.ownerId).toBe(users.ben.id)
    expect((await read('anna', '/api/spaces')).some((s: Space) => s.id === space.id)).toBe(false)
    expect((await as('anna', 'GET', `/api/resolve?path=${space.slug}`)).status).toBe(404)
    expect((await as('anna', 'GET', `/api/spaces/${space.id}/members`)).status).toBe(404)
    // Usable at once by the one who made it.
    const page = await as('ben', 'POST', '/api/pages', { spaceId: space.id, title: 'Day one' })
    expect(page.status).toBe(201)
  })

  test('a new user sees an empty wiki', async () => {
    users.dora = await testUser(sql, 'dora', 'member')
    expect(await read('dora', '/api/spaces')).toEqual([])
    expect(await read('dora', '/api/trash')).toEqual([])
    expect(await read('dora', `/api/search?q=${UNIQUE}`)).toEqual([])
    expect((await read('dora', '/api/stats')).totals.pages).toBe(0)
  })

  test('the user list names everyone, and nothing else', async () => {
    const names = await read('cara', '/api/users/names')
    expect(names).toEqual(
      expect.arrayContaining([
        { id: users.anna.id, username: 'anna' },
        { id: users.ben.id, username: 'ben' },
      ]),
    )
    expect(Object.keys(names[0]).sort()).toEqual(['id', 'username'])
  })

  test('every /api/users route needs a login', async () => {
    const routes: Array<[string, string, unknown?]> = [
      ['GET', '/api/users'],
      ['POST', '/api/users', { username: 'sneaky', password: 'x'.repeat(20), role: 'admin' }],
      ['PATCH', `/api/users/${users.cara.id}`, { role: 'admin' }],
      ['DELETE', `/api/users/${users.cara.id}`],
    ]
    for (const [method, path, data] of routes) {
      const response = await app.request(path, {
        method,
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: data === undefined ? undefined : JSON.stringify(data),
      })
      expect({ method, path, status: response.status }).toEqual({ method, path, status: 401 })
    }
    expect(
      (await read('anna', '/api/users')).some((u: { username: string }) => u.username === 'sneaky'),
    ).toBe(false)
    expect(
      (await read('anna', '/api/users')).find((u: { id: number }) => u.id === users.cara.id).role,
    ).toBe('member')
  })

  test('the user list has no password hash', async () => {
    const response = await as('anna', 'GET', '/api/users')
    const text = await response.text()
    expect(text).not.toContain('argon2')
    expect(text.toLowerCase()).not.toContain('password')
    expect(text.toLowerCase()).not.toContain('hash')
    const ben = JSON.parse(text).find((u: { id: number }) => u.id === users.ben.id)
    expect(ben).toMatchObject({ username: 'ben', role: 'member' })
  })

  test('logging in with an unknown name creates nobody', async () => {
    const before = (await read('anna', '/api/users')).length
    const response = await app.request('/login', {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/x-www-form-urlencoded',
        'x-forwarded-for': '192.0.2.77',
      },
      body: new URLSearchParams({ username: 'newcomer', password: 'x'.repeat(20) }).toString(),
    })
    expect(response.status).toBe(401)
    expect((await read('anna', '/api/users')).length).toBe(before)
    expect(
      (await read('anna', '/api/users/names')).some(
        (u: { username: string }) => u.username === 'newcomer',
      ),
    ).toBe(false)
  })

  test('an admin creates, changes and deletes a user who owns a space', async () => {
    const created = await as('anna', 'POST', '/api/users', {
      username: 'erik',
      password: 'eriks first password',
      role: 'member',
    })
    expect(created.status).toBe(201)
    const erik = await created.json()
    expect(Object.keys(erik).sort()).toEqual(['id', 'role', 'username'])
    const taken = await as('anna', 'POST', '/api/users', {
      username: 'ERIK',
      password: 'x'.repeat(20),
      role: 'member',
    })
    expect(taken.status).toBe(400)
    expect((await taken.json()).error).toBe('A user named "ERIK" already exists.')

    // erik logs in and makes a space of his own.
    users.erik = (await findUser(sql, { id: erik.id }))!
    const space = await (await as('erik', 'POST', '/api/spaces', { name: 'Eriks' })).json()
    // A new password ends his session.
    const changed = await as('anna', 'PATCH', `/api/users/${erik.id}`, {
      password: 'eriks second password',
    })
    expect(changed.status).toBe(200)
    expect((await as('erik', 'GET', '/api/session')).status).toBe(401)

    const listed = (await read('anna', '/api/users')).find((u: { id: number }) => u.id === erik.id)
    expect(listed.ownedSpaces).toBe(1)
    const refused = await as('anna', 'DELETE', `/api/users/${erik.id}`)
    expect(refused.status).toBe(400)
    expect((await refused.json()).error).toBe('erik owns a space. Choose who takes them.')
    const deleted = await as('anna', 'DELETE', `/api/users/${erik.id}`, {
      transferTo: users.anna.id,
    })
    expect(deleted.status).toBe(200)
    const annas = await read('anna', '/api/spaces')
    expect(annas.find((s: Space & { owner: boolean }) => s.id === space.id)?.owner).toBe(true)
  })

  test('an admin cannot delete themselves, and their new password keeps them logged in', async () => {
    const self = await as('anna', 'DELETE', `/api/users/${users.anna.id}`)
    expect(self.status).toBe(400)
    expect((await self.json()).error).toBe('You cannot delete yourself. Another admin has to.')

    const response = await as('anna', 'PATCH', `/api/users/${users.anna.id}`, {
      password: 'annas next long password',
    })
    expect(response.status).toBe(200)
    const cookie = /athena_session=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1]
    expect(cookie).toBeString()
    expect((await auth.verifySession(cookie))?.id).toBe(users.anna.id)
    // The tests above mint anna's sessions from her record, so it is read again.
    users.anna = (await findUser(sql, { id: users.anna.id }))!
    expect((await as('anna', 'GET', '/api/session')).status).toBe(200)
  })
})
