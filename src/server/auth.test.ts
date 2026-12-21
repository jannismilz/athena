import { describe, expect, test } from 'bun:test'
import { Auth, safeNext, secretsEqual } from './auth.ts'
import { TEST_PASSWORD as PASSWORD, testDatabase, testUser } from './testing.ts'
import { findUser, setPassword } from './users.ts'

const sql = await testDatabase()
const OPTIONS = { publicUrl: 'https://wiki.example.com', trustProxy: 1 }
const auth = await Auth.create(sql, OPTIONS)
const anna = await testUser(sql, 'anna')
const ben = await testUser(sql, 'ben', 'member')

const MINUTE = 60_000

describe('logging in', () => {
  test('the right username and password let you in, in any case of the name', async () => {
    const result = await auth.attempt('198.18.0.1', 'Anna', PASSWORD)
    expect(result.ok && result.user.username).toBe('anna')
    const [row] = await sql`SELECT last_login_at FROM users WHERE id = ${anna.id}`
    expect(row!.last_login_at).toBeInstanceOf(Date)
  })

  test('a wrong username and a wrong password give the same answer', async () => {
    const wrongName = await auth.attempt('198.18.0.2', 'nobody', PASSWORD)
    const wrongPassword = await auth.attempt('198.18.0.3', 'anna', 'not the password')
    expect(wrongName).toEqual({ ok: false, retryAfter: null })
    expect(wrongPassword).toEqual(wrongName)
    // Both are counted.
    const [row] = await sql`
      SELECT count(*)::int AS n FROM login_failures WHERE ip IN ('198.18.0.2', '198.18.0.3')
    `
    expect(row!.n).toBe(2)
    await sql`DELETE FROM login_failures`
  })

  test('confirm checks the password of one user only', async () => {
    expect((await auth.confirm('198.18.0.4', anna.id, PASSWORD)).ok).toBe(true)
    expect((await auth.confirm('198.18.0.4', anna.id, 'wrong')).ok).toBe(false)
    await sql`DELETE FROM login_failures`
  })
})

describe('sessions', () => {
  test('a minted session belongs to its user until it expires', async () => {
    const now = Date.now()
    const session = auth.mintSession(anna, now)
    expect(await auth.verifySession(session, now)).toEqual({
      id: anna.id,
      username: 'anna',
      role: 'admin',
    })
    expect(await auth.verifySession(session, now + 31 * 24 * 60 * MINUTE)).toBeNull()
    expect(await auth.verifySession(`${session}x`, now)).toBeNull()
    expect(await auth.verifySession(undefined, now)).toBeNull()
    expect(await auth.verifySession('x.y.z.w', now)).toBeNull()
  })

  test('a session of one user is not valid for another', async () => {
    const session = auth.mintSession(anna)
    const asBen = `${ben.id}${session.slice(String(anna.id).length)}`
    expect(await auth.verifySession(asBen)).toBeNull()
    expect((await auth.verifySession(auth.mintSession(ben)))?.username).toBe('ben')
  })

  test("a new password ends that user's sessions and nobody else's", async () => {
    const cara = await testUser(sql, 'cara', 'member')
    const dora = await testUser(sql, 'dora', 'member')
    const caras = auth.mintSession(cara)
    const doras = auth.mintSession(dora)
    await setPassword(sql, cara.id, 'another long password')
    expect(await auth.verifySession(caras)).toBeNull()
    expect((await auth.verifySession(doras))?.username).toBe('dora')
    const fresh = (await findUser(sql, { id: cara.id }))!
    expect((await auth.verifySession(auth.mintSession(fresh)))?.username).toBe('cara')
  })

  test('deleting a user ends their sessions at once', async () => {
    const emil = await testUser(sql, 'emil', 'member')
    const session = auth.mintSession(emil)
    expect(await auth.verifySession(session)).not.toBeNull()
    await sql`DELETE FROM users WHERE id = ${emil.id}`
    expect(await auth.verifySession(session)).toBeNull()
  })

  test('a restart ends no session', async () => {
    const session = auth.mintSession(anna)
    const restarted = await Auth.create(sql, OPTIONS)
    expect((await restarted.verifySession(session))?.username).toBe('anna')
  })
})

describe('rate limiter', () => {
  test('5 wrong passwords lock an address for 15 minutes, doubling each time', async () => {
    const ip = '203.0.113.1'
    let now = Date.parse('2026-01-01T00:00:00Z')
    for (let i = 0; i < 5; i++) {
      expect(await auth.attempt(ip, 'anna', 'wrong', now)).toEqual({ ok: false, retryAfter: null })
      now += 1000
    }
    // Locked, even for the right password, and for another user from the same address.
    expect(await auth.attempt(ip, 'anna', PASSWORD, now)).toEqual({
      ok: false,
      retryAfter: 15 * 60 - 1,
    })
    expect((await auth.attempt(ip, 'ben', PASSWORD, now)).ok).toBe(false)
    // Counted per address: anna can still log in from elsewhere.
    expect((await auth.attempt('203.0.113.2', 'anna', PASSWORD, now)).ok).toBe(true)

    now += 15 * MINUTE
    for (let i = 0; i < 5; i++) {
      expect((await auth.attempt(ip, 'anna', 'wrong', now)).ok).toBe(false)
      now += 1000
    }
    const second = await auth.attempt(ip, 'anna', PASSWORD, now)
    expect(second.ok === false && second.retryAfter).toBe(30 * 60 - 1)

    now += 30 * MINUTE
    expect((await auth.attempt(ip, 'anna', PASSWORD, now)).ok).toBe(true)
    // Success clears the address.
    const [left] = await sql`SELECT count(*)::int AS n FROM login_failures WHERE ip = ${ip}`
    expect(left?.n).toBe(0)
  })

  test('logging in as yourself does not forgive guesses at someone else', async () => {
    await sql`DELETE FROM login_failures`
    const ip = '203.0.113.9'
    let now = Date.parse('2026-02-01T00:00:00Z')
    for (let i = 0; i < 4; i++) await auth.attempt(ip, 'anna', 'wrong', now++)
    expect((await auth.attempt(ip, 'ben', PASSWORD, now++)).ok).toBe(true)
    expect((await auth.attempt(ip, 'anna', 'wrong', now++)).ok).toBe(false)
    expect(await auth.attempt(ip, 'anna', PASSWORD, now + 1000)).toMatchObject({ ok: false })
  })

  test('parallel guesses are counted one by one', async () => {
    const ip = '203.0.113.9'
    const now = Date.parse('2026-04-01T00:00:00Z')
    const results = await Promise.all(
      Array.from({ length: 30 }, () => auth.attempt(ip, 'anna', 'wrong', now)),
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
    const result = await auth.attempt(ip, 'anna', PASSWORD, now)
    expect(result.ok === false && result.retryAfter).toBe(24 * 60 * 60)
  })

  test('after 20 failures in an hour overall, one attempt per 10 seconds is accepted', async () => {
    const now = Date.parse('2026-03-01T00:00:00Z')
    for (let i = 0; i < 20; i++) {
      await sql`INSERT INTO login_failures (ip, ts) VALUES (${`198.51.100.${i}`}, ${new Date(now - i * 1000)})`
    }
    expect((await auth.attempt('192.0.2.1', 'anna', 'wrong', now)).ok).toBe(false)
    expect(await auth.attempt('192.0.2.2', 'anna', PASSWORD, now + 1000)).toEqual({
      ok: false,
      retryAfter: 9,
    })
    expect((await auth.attempt('192.0.2.2', 'anna', PASSWORD, now + 10_000)).ok).toBe(true)
    await sql`DELETE FROM login_failures`
  })

  test('asking for the current password counts against the same limit', async () => {
    const ip = '203.0.113.20'
    const now = Date.parse('2026-05-01T00:00:00Z')
    for (let i = 0; i < 5; i++) await auth.confirm(ip, anna.id, 'wrong', now)
    const locked = await auth.confirm(ip, anna.id, PASSWORD, now + 1000)
    expect(locked.ok === false && locked.retryAfter).toBeGreaterThan(0)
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
