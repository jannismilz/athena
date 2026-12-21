/**
 * The login: users with passwords, signed session cookies and a strict rate limiter.
 *
 * Sessions are stateless HMAC-signed cookies, `userId.expires.nonce.mac`. Each
 * user's key mixes a random secret kept in Postgres with their password hash,
 * so a new password ends that user's sessions, deleting a user ends them at
 * once, and a restart ends none.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Context, MiddlewareHandler } from 'hono'
import { Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { getSetting, type Sql } from './db.ts'
import { escapeHtml, htmlResponse, renderPage } from './html.ts'
import { findUser, hashPassword, publicUser, type User, type UserRecord } from './users.ts'

export const SESSION_COOKIE = 'athena_session'
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60

/** Wrong passwords from one address before it is locked out. */
const FAILURES_PER_LOCK = 5
const FIRST_LOCK_MS = 15 * 60_000
const MAX_LOCK_MS = 24 * 60 * 60_000
/** Failures from all addresses in an hour before the whole login slows down. */
const GLOBAL_FAILURES_PER_HOUR = 20
const GLOBAL_SLOW_INTERVAL_MS = 10_000

/** The Hono apps behind the login: `c.var.user` is who is logged in. */
export type Env = { Variables: { user: User } }

export type AttemptResult =
  { ok: true; user: UserRecord } | { ok: false; retryAfter: number | null }

/** Constant-time comparison that does not leak the expected length. */
export function secretsEqual(presented: string, expected: string): boolean {
  const a = createHash('sha256').update(presented).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b) && presented.length === expected.length
}

export class Auth {
  /** Only kept in memory: a restart allows one extra attempt, the counters stay. */
  private lastSlowAttempt = 0
  /** Attempts run one at a time, so parallel guesses cannot all read the same old counts. */
  private queue: Promise<unknown> = Promise.resolve()

  private constructor(
    private readonly sql: Sql,
    private readonly secret: string,
    /** Verified for an unknown username, so it takes as long as a wrong password. */
    private readonly dummyHash: string,
    readonly secureCookie: boolean,
    private readonly trustProxy: number,
  ) {}

  static async create(sql: Sql, options: { publicUrl: string; trustProxy: number }): Promise<Auth> {
    let secret = await getSetting(sql, 'session_secret')
    if (!secret) {
      await sql`
        INSERT INTO settings (key, value) VALUES ('session_secret', ${randomBytes(32).toString('hex')})
        ON CONFLICT (key) DO NOTHING
      `
      secret = (await getSetting(sql, 'session_secret'))!
    }
    return new Auth(
      sql,
      secret,
      await hashPassword(randomBytes(16).toString('hex')),
      options.publicUrl.startsWith('https:'),
      options.trustProxy,
    )
  }

  // ── Sessions ────────────────────────────────────────────────────────────

  mintSession(user: { id: number; passwordHash: string }, now = Date.now()): string {
    const payload = `${user.id}.${now + SESSION_TTL_SECONDS * 1000}.${randomBytes(9).toString('base64url')}`
    return `${payload}.${this.sign(user.passwordHash, payload)}`
  }

  /** The user a session belongs to, or null when it is forged, expired or the user is gone. */
  async verifySession(value: string | undefined, now = Date.now()): Promise<User | null> {
    const [userId, expires, nonce, mac] = (value ?? '').split('.')
    if (!userId || !expires || !nonce || !mac || !/^[1-9]\d{0,9}$/.test(userId)) return null
    const user = await findUser(this.sql, { id: Number(userId) })
    if (!user) return null
    if (!secretsEqual(mac, this.sign(user.passwordHash, `${userId}.${expires}.${nonce}`)))
      return null
    if (!(Number(expires) > now)) return null
    return publicUser(user)
  }

  private sign(passwordHash: string, payload: string): string {
    const key = createHmac('sha256', this.secret).update(passwordHash).digest()
    return createHmac('sha256', key).update(payload).digest('base64url')
  }

  /** Who is logged in with this request's cookie, if anyone. */
  user(c: Context): Promise<User | null> {
    return this.verifySession(getCookie(c, SESSION_COOKIE))
  }

  startSession(c: Context, user: { id: number; passwordHash: string }): void {
    setCookie(c, SESSION_COOKIE, this.mintSession(user), {
      httpOnly: true,
      secure: this.secureCookie,
      // Lax, so the session survives the top-level redirect from an AI client to /authorize.
      sameSite: 'Lax',
      path: '/',
      maxAge: SESSION_TTL_SECONDS,
    })
  }

  endSession(c: Context): void {
    deleteCookie(c, SESSION_COOKIE, { path: '/', secure: this.secureCookie })
  }

  // ── Client address ──────────────────────────────────────────────────────

  /**
   * The address the rate limiter counts against. Behind N proxies it is the
   * Nth X-Forwarded-For entry from the right, which a client cannot forge.
   */
  clientIp(c: Context): string {
    if (this.trustProxy > 0) {
      const forwarded = (c.req.header('x-forwarded-for') ?? '')
        .split(',')
        .map(part => part.trim())
        .filter(Boolean)
      const ip = forwarded[forwarded.length - this.trustProxy]
      if (ip) return ip
    }
    const server = c.env as { requestIP?: (req: Request) => { address: string } | null } | undefined
    return server?.requestIP?.(c.req.raw)?.address ?? 'unknown'
  }

  // ── Password attempts ───────────────────────────────────────────────────

  /**
   * Log in, behind the rate limiter. 5 failures lock an address for 15
   * minutes, doubling up to 24 hours. After 20 failures in an hour from
   * anywhere, one attempt per 10 seconds is accepted. Counted per address, not
   * per username: otherwise anyone could lock a colleague out by guessing.
   */
  attempt(ip: string, username: string, password: string, now?: number): Promise<AttemptResult> {
    return this.limited(ip, now ?? Date.now(), username.trim().toLowerCase(), async () => {
      const user = await this.verify({ username }, password)
      if (user) await this.sql`UPDATE users SET last_login_at = now() WHERE id = ${user.id}`
      return user
    })
  }

  /** A logged-in user's password, asked again before changing it. Behind the same limiter. */
  confirm(ip: string, userId: number, password: string, now?: number): Promise<AttemptResult> {
    return this.limited(ip, now ?? Date.now(), `#${userId}`, () =>
      this.verify({ id: userId }, password),
    )
  }

  /** A wrong username and a wrong password take the same time: both verify a hash. */
  private async verify(
    by: { id: number } | { username: string },
    password: string,
  ): Promise<UserRecord | null> {
    const user = await findUser(this.sql, by)
    const ok = await Bun.password.verify(password, user?.passwordHash ?? this.dummyHash)
    return ok && user ? user : null
  }

  private limited(
    ip: string,
    now: number,
    account: string,
    verify: () => Promise<UserRecord | null>,
  ): Promise<AttemptResult> {
    const run = this.queue.then(() => this.check(ip, now, account, verify))
    this.queue = run.catch(() => {})
    return run
  }

  private async check(
    ip: string,
    now: number,
    account: string,
    verify: () => Promise<UserRecord | null>,
  ): Promise<AttemptResult> {
    const [counts] = await this.sql`
      SELECT
        count(*) FILTER (WHERE ts > ${new Date(now - 3_600_000)})::int AS global_hour,
        count(*) FILTER (WHERE ip = ${ip} AND ts > ${new Date(now - MAX_LOCK_MS)})::int AS mine,
        max(ts) FILTER (WHERE ip = ${ip}) AS my_last
      FROM login_failures
    `
    const mine = counts!.mine as number
    if (mine >= FAILURES_PER_LOCK && mine % FAILURES_PER_LOCK === 0) {
      const lockMs = Math.min(FIRST_LOCK_MS * 2 ** (mine / FAILURES_PER_LOCK - 1), MAX_LOCK_MS)
      const until = new Date(counts!.my_last).getTime() + lockMs
      if (until > now) return { ok: false, retryAfter: Math.ceil((until - now) / 1000) }
    }
    if ((counts!.global_hour as number) >= GLOBAL_FAILURES_PER_HOUR) {
      const wait = this.lastSlowAttempt + GLOBAL_SLOW_INTERVAL_MS - now
      if (wait > 0) return { ok: false, retryAfter: Math.ceil(wait / 1000) }
      this.lastSlowAttempt = now
    }

    const user = await verify()
    if (user) {
      // Only this user's own typos are forgiven. Logging in as yourself must not clear what
      // the address ran up guessing at someone else.
      await this.sql`
        DELETE FROM login_failures
        WHERE ip = ${ip} AND account IN (${user.username.toLowerCase()}, ${`#${user.id}`})
      `
      return { ok: true, user }
    }
    await this.sql`
      INSERT INTO login_failures (ip, account, ts) VALUES (${ip}, ${account}, ${new Date(now)})
    `
    await this.sql`DELETE FROM login_failures WHERE ts < ${new Date(now - 2 * MAX_LOCK_MS)}`
    return { ok: false, retryAfter: null }
  }

  // ── Middleware ──────────────────────────────────────────────────────────

  /** API and files answer 401; pages send the browser to the login. Sets `c.var.user`. */
  requireLogin(): MiddlewareHandler<Env> {
    return async (c, next) => {
      const user = c.get('user') ?? (await this.user(c))
      if (user) {
        c.set('user', user)
        return next()
      }
      const path = c.req.path
      if (path.startsWith('/api/') || path.startsWith('/files/')) {
        return c.json({ error: 'Not logged in.' }, 401)
      }
      const target = path + new URL(c.req.url).search
      return c.redirect(`/login?next=${encodeURIComponent(target)}`, 302)
    }
  }

  /**
   * For the user dashboard: 401 without a login, 403 for a member. The role is
   * read with the user on every request, so a demoted admin loses it at once.
   */
  requireAdmin(): MiddlewareHandler<Env> {
    return async (c, next) => {
      const user = c.get('user') ?? (await this.user(c))
      if (!user) return c.json({ error: 'Not logged in.' }, 401)
      if (user.role !== 'admin') return c.json({ error: 'Only an admin can manage users.' }, 403)
      c.set('user', user)
      return next()
    }
  }
}

/** Only local paths, so the login cannot be used to send you elsewhere. */
export function safeNext(next: string | undefined): string {
  // Browsers drop tabs and newlines in URLs and read a backslash as a slash, so
  // `/<tab>/evil.example` would leave the site. Only a plain local path is allowed.
  if (!next?.startsWith('/') || next.startsWith('//') || /[\\\p{Cc}]/u.test(next)) return '/'
  return next
}

function loginPage(next: string, error?: string, status = 200, username = ''): Response {
  return htmlResponse(
    renderPage(
      'Log in',
      `<h1>Athena</h1>
      <p>Log in with your username and password.</p>
      ${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
      <form method="post" action="/login">
        <input type="hidden" name="next" value="${escapeHtml(next)}">
        <label>Username
          <input type="text" name="username" value="${escapeHtml(username)}" autocomplete="username" autocapitalize="none" spellcheck="false" ${username ? '' : 'autofocus '}required></label>
        <label>Password
          <input type="password" name="password" autocomplete="current-password" ${username ? 'autofocus ' : ''}required></label>
        <div class="row"><button type="submit">Log in</button></div>
      </form>`,
    ),
    status,
  )
}

export function authRoutes(auth: Auth): Hono {
  const app = new Hono()

  app.get('/login', async c => {
    const next = safeNext(c.req.query('next'))
    if (await auth.user(c)) return c.redirect(next, 302)
    return loginPage(next)
  })

  app.post('/login', async c => {
    const form = await c.req.parseBody()
    const next = safeNext(String(form.next ?? ''))
    const username = String(form.username ?? '').trim()
    const result = await auth.attempt(auth.clientIp(c), username, String(form.password ?? ''))
    if (result.ok) {
      auth.startSession(c, result.user)
      return c.redirect(next, 303)
    }
    if (result.retryAfter !== null) {
      const minutes = Math.ceil(result.retryAfter / 60)
      const response = loginPage(
        next,
        `Too many wrong passwords. Try again in ${result.retryAfter < 60 ? `${result.retryAfter} seconds` : `${minutes} minutes`}.`,
        429,
        username,
      )
      response.headers.set('retry-after', String(result.retryAfter))
      return response
    }
    return loginPage(next, 'Wrong username or password.', 401, username)
  })

  app.post('/logout', c => {
    auth.endSession(c)
    return c.redirect('/login', 303)
  })

  return app
}
