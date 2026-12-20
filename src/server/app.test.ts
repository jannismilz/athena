import { expect, test } from 'bun:test'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from './app.ts'
import { Auth, SESSION_COOKIE } from './auth.ts'
import { loadConfig } from './config.ts'
import { PageService } from './pages.ts'
import { TEST_PASSWORD as PASSWORD, testDatabase, testUser } from './testing.ts'

const ORIGIN = 'https://wiki.example.com'

const sql = await testDatabase()
const config = loadConfig({ PUBLIC_URL: ORIGIN, DATABASE_URL: 'postgres://unused' })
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

test('/api/session answers who is logged in', async () => {
  const response = await app.request('/api/session', { headers: { cookie } })
  expect(await response.json()).toEqual({
    user: { id: admin.id, username: 'admin', role: 'admin' },
  })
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
