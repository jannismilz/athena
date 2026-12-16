import { describe, expect, test } from 'bun:test'
import { Auth, safeNext, secretsEqual } from './auth.ts'
import { testDatabase } from './testing.ts'

const sql = await testDatabase()
const PASSWORD = 'correct horse battery staple'
const auth = await Auth.create(sql, {
  password: PASSWORD,
  publicUrl: 'https://wiki.example.com',
  trustProxy: 1,
})

const MINUTE = 60_000

describe('sessions', () => {
  test('a minted session verifies until it expires', () => {
    const now = Date.now()
    const session = auth.mintSession(now)
    expect(auth.verifySession(session, now)).toBe(true)
    expect(auth.verifySession(session, now + 31 * 24 * 60 * MINUTE)).toBe(false)
    expect(auth.verifySession(`${session}x`, now)).toBe(false)
    expect(auth.verifySession(undefined, now)).toBe(false)
  })

  test('changing the password ends every session, a restart ends none', async () => {
    const session = auth.mintSession()
    const restarted = await Auth.create(sql, {
      password: PASSWORD,
      publicUrl: 'https://wiki.example.com',
      trustProxy: 1,
    })
    expect(restarted.verifySession(session)).toBe(true)
    const changed = await Auth.create(sql, {
      password: `${PASSWORD}!`,
      publicUrl: 'https://wiki.example.com',
      trustProxy: 1,
    })
    expect(changed.verifySession(session)).toBe(false)
  })
})

describe('rate limiter', () => {
  test('5 wrong passwords lock an address for 15 minutes, doubling each time', async () => {
    const ip = '203.0.113.1'
    let now = Date.parse('2026-01-01T00:00:00Z')
    for (let i = 0; i < 5; i++) {
      expect(await auth.attempt(ip, 'wrong', now)).toEqual({ ok: false, retryAfter: null })
      now += 1000
    }
    // Locked, even for the right password.
    expect(await auth.attempt(ip, PASSWORD, now)).toEqual({ ok: false, retryAfter: 15 * 60 - 1 })
    expect((await auth.attempt('203.0.113.2', PASSWORD, now)).ok).toBe(true)

    now += 15 * MINUTE
    for (let i = 0; i < 5; i++) {
      expect((await auth.attempt(ip, 'wrong', now)).ok).toBe(false)
      now += 1000
    }
    const second = await auth.attempt(ip, PASSWORD, now)
    expect(second.ok === false && second.retryAfter).toBe(30 * 60 - 1)

    now += 30 * MINUTE
    expect((await auth.attempt(ip, PASSWORD, now)).ok).toBe(true)
    // Success clears the address.
    const [left] = await sql`SELECT count(*)::int AS n FROM login_failures WHERE ip = ${ip}`
    expect(left?.n).toBe(0)
  })

  test('parallel guesses are counted one by one', async () => {
    const ip = '203.0.113.9'
    const now = Date.parse('2026-04-01T00:00:00Z')
    const results = await Promise.all(
      Array.from({ length: 30 }, () => auth.attempt(ip, 'wrong', now)),
    )
    expect(results.filter(r => !r.ok && r.retryAfter === null)).toHaveLength(5)
    await sql`DELETE FROM login_failures`
  })

  test('the lock never exceeds 24 hours', async () => {
    const ip = '203.0.113.3'
    const now = Date.parse('2026-02-01T00:00:00Z')
    for (let i = 0; i < 45; i++) {
      await sql`INSERT INTO login_failures (ip, ts) VALUES (${ip}, ${new Date(now - i * 1000)})`
    }
    const result = await auth.attempt(ip, PASSWORD, now)
    expect(result.ok === false && result.retryAfter).toBe(24 * 60 * 60)
  })

  test('after 20 failures in an hour overall, one attempt per 10 seconds is accepted', async () => {
    const now = Date.parse('2026-03-01T00:00:00Z')
    for (let i = 0; i < 20; i++) {
      await sql`INSERT INTO login_failures (ip, ts) VALUES (${`198.51.100.${i}`}, ${new Date(now - i * 1000)})`
    }
    expect((await auth.attempt('192.0.2.1', 'wrong', now)).ok).toBe(false)
    expect(await auth.attempt('192.0.2.2', PASSWORD, now + 1000)).toEqual({
      ok: false,
      retryAfter: 9,
    })
    expect((await auth.attempt('192.0.2.2', PASSWORD, now + 10_000)).ok).toBe(true)
    await sql`DELETE FROM login_failures`
  })
})

test('the client address is the one the proxy wrote', async () => {
  const { Hono } = await import('hono')
  const app = new Hono()
  app.get('/', c => c.text(auth.clientIp(c)))
  const response = await app.request('/', { headers: { 'x-forwarded-for': '6.6.6.6, 192.0.2.9' } })
  expect(await response.text()).toBe('192.0.2.9')
})

test('helpers', () => {
  expect(secretsEqual('abc', 'abc')).toBe(true)
  expect(secretsEqual('abc', 'abd')).toBe(false)
  expect(secretsEqual('abc', 'abcd')).toBe(false)
  expect(safeNext('/p/work')).toBe('/p/work')
  expect(safeNext('//evil.example')).toBe('/')
  expect(safeNext('https://evil.example')).toBe('/')
  expect(safeNext('/\t/evil.example')).toBe('/')
  expect(safeNext('/\\evil.example')).toBe('/')
  expect(safeNext('/x\r\nSet-Cookie: a=b')).toBe('/')
})
