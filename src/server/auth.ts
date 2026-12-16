/**
 * The login: one password, signed session cookies and a strict rate limiter.
 *
 * Sessions are stateless HMAC-signed cookies. The signing key mixes a random
 * secret kept in Postgres with the password, so changing the password ends
 * every session and a restart ends none.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Context, MiddlewareHandler } from 'hono'
import { Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { getSetting, type Sql } from './db.ts'
import { escapeHtml, htmlResponse, renderPage } from './html.ts'

export const SESSION_COOKIE = 'athena_session'
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60

/** Wrong passwords from one address before it is locked out. */
const FAILURES_PER_LOCK = 5
const FIRST_LOCK_MS = 15 * 60_000
const MAX_LOCK_MS = 24 * 60 * 60_000
/** Failures from all addresses in an hour before the whole login slows down. */
const GLOBAL_FAILURES_PER_HOUR = 20
const GLOBAL_SLOW_INTERVAL_MS = 10_000

export type AttemptResult = { ok: true } | { ok: false; retryAfter: number | null }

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
    private readonly password: string,
    private readonly key: string,
    readonly secureCookie: boolean,
    private readonly trustProxy: number,
  ) {}

  static async create(
    sql: Sql,
    options: { password: string; publicUrl: string; trustProxy: number },
  ): Promise<Auth> {
    let secret = await getSetting(sql, 'session_secret')
    if (!secret) {
      await sql`
        INSERT INTO settings (key, value) VALUES ('session_secret', ${randomBytes(32).toString('hex')})
        ON CONFLICT (key) DO NOTHING
      `
      secret = (await getSetting(sql, 'session_secret'))!
    }
    const key = createHmac('sha256', secret).update(options.password).digest('hex')
    return new Auth(
      sql,
      options.password,
      key,
      options.publicUrl.startsWith('https:'),
      options.trustProxy,
    )
  }

  // ── Sessions ────────────────────────────────────────────────────────────

  mintSession(now = Date.now()): string {
    const payload = `${now + SESSION_TTL_SECONDS * 1000}.${randomBytes(9).toString('base64url')}`
    return `${payload}.${this.sign(payload)}`
  }

  verifySession(value: string | undefined, now = Date.now()): boolean {
    const [expires, nonce, mac] = (value ?? '').split('.')
    if (!expires || !nonce || !mac) return false
    if (!secretsEqual(mac, this.sign(`${expires}.${nonce}`))) return false
    return Number(expires) > now
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.key).update(payload).digest('base64url')
  }

  isLoggedIn(c: Context): boolean {
    return this.verifySession(getCookie(c, SESSION_COOKIE))
  }

  startSession(c: Context): void {
    setCookie(c, SESSION_COOKIE, this.mintSession(), {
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
   * Check a password against the rate limiter. 5 wrong passwords lock an
   * address for 15 minutes, doubling up to 24 hours. After 20 failures in an
   * hour from anywhere, one attempt per 10 seconds is accepted.
   */
  attempt(ip: string, password: string, now?: number): Promise<AttemptResult> {
    const run = this.queue.then(() => this.check(ip, password, now ?? Date.now()))
    this.queue = run.catch(() => {})
    return run
  }

  private async check(ip: string, password: string, now: number): Promise<AttemptResult> {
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

    if (secretsEqual(password, this.password)) {
      await this.sql`DELETE FROM login_failures WHERE ip = ${ip}`
      return { ok: true }
    }
    await this.sql`INSERT INTO login_failures (ip, ts) VALUES (${ip}, ${new Date(now)})`
    await this.sql`DELETE FROM login_failures WHERE ts < ${new Date(now - 2 * MAX_LOCK_MS)}`
    return { ok: false, retryAfter: null }
  }

  // ── Middleware ──────────────────────────────────────────────────────────

  /** API and files answer 401; pages send the browser to the login. */
  requireLogin(): MiddlewareHandler {
    return async (c, next) => {
      if (this.isLoggedIn(c)) return next()
      const path = c.req.path
      if (path.startsWith('/api/') || path.startsWith('/files/')) {
        return c.json({ error: 'Not logged in.' }, 401)
      }
      const target = path + new URL(c.req.url).search
      return c.redirect(`/login?next=${encodeURIComponent(target)}`, 302)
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

function loginPage(next: string, error?: string, status = 200): Response {
  return htmlResponse(
    renderPage(
      'Log in',
      `<h1>Athena</h1>
      <p>Enter your password.</p>
      ${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
      <form method="post" action="/login">
        <input type="hidden" name="next" value="${escapeHtml(next)}">
        <input type="password" name="password" aria-label="Password" autocomplete="current-password" autofocus required>
        <div class="row"><button type="submit">Log in</button></div>
      </form>`,
    ),
    status,
  )
}

export function authRoutes(auth: Auth): Hono {
  const app = new Hono()

  app.get('/login', c => {
    const next = safeNext(c.req.query('next'))
    if (auth.isLoggedIn(c)) return c.redirect(next, 302)
    return loginPage(next)
  })

  app.post('/login', async c => {
    const form = await c.req.parseBody()
    const next = safeNext(String(form.next ?? ''))
    const result = await auth.attempt(auth.clientIp(c), String(form.password ?? ''))
    if (result.ok) {
      auth.startSession(c)
      return c.redirect(next, 303)
    }
    if (result.retryAfter !== null) {
      const minutes = Math.ceil(result.retryAfter / 60)
      const response = loginPage(
        next,
        `Too many wrong passwords. Try again in ${result.retryAfter < 60 ? `${result.retryAfter} seconds` : `${minutes} minutes`}.`,
        429,
      )
      response.headers.set('retry-after', String(result.retryAfter))
      return response
    }
    return loginPage(next, 'Wrong password.', 401)
  })

  app.post('/logout', c => {
    auth.endSession(c)
    return c.redirect('/login', 303)
  })

  return app
}
