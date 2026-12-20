/**
 * The whole HTTP surface on one origin:
 *
 *   /mcp, /authorize, /token, /register, /.well-known/*   AI access, own credentials
 *   /login, /logout                                       the password page
 *   /api/*                                                JSON for the browser app
 *   /files/*                                              uploads
 *   everything else                                       the browser app
 */

import { join, normalize, sep } from 'node:path'
import { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { AccessError } from './access.ts'
import { apiRoutes } from './api.ts'
import { authRoutes } from './auth.ts'
import { fileResponse } from './files.ts'
import { errorMessage, log } from './log.ts'
import { aiAccessRoutes, mcpRoutes } from './mcp.ts'
import { ConflictError, InvalidError, NotFoundError } from './pages.ts'
import { searchRoutes } from './search.ts'
import type { Services } from './services.ts'
import { statsRoutes } from './stats.ts'

const APP_CSP = [
  "default-src 'self'",
  // No external images: a page an AI wrote could otherwise make your browser send
  // what it read to another server, in the image address, as soon as you open it.
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ')

/** Maps service errors to HTTP answers. */
export function errorStatus(error: unknown): ContentfulStatusCode {
  if (error instanceof NotFoundError) return 404
  // A space the user can see, but not do this in.
  if (error instanceof AccessError) return 403
  if (error instanceof ConflictError) return 409
  if (error instanceof InvalidError) return 400
  if (error instanceof Error && error.name === 'NormalizeError') return 422
  return 500
}

export function buildApp(services: Services, options: { distDir?: string } = {}): Hono {
  const { auth, config, sql } = services
  const app = new Hono()

  app.use(async (c, next) => {
    await next()
    c.header('x-content-type-options', 'nosniff')
    c.header('referrer-policy', 'same-origin')
    c.header('x-frame-options', 'DENY')
  })

  app.onError((error, c) => {
    const status = errorStatus(error)
    if (status === 500)
      log.error('request failed', { path: c.req.path, error: errorMessage(error) })
    const message = status === 500 ? 'Something went wrong on the server.' : errorMessage(error)
    if (error instanceof ConflictError) return c.json({ error: message, page: error.current }, 409)
    return c.json({ error: message }, status)
  })

  app.get('/health', c => c.json({ ok: true }))

  app.route('/', mcpRoutes(services))

  // Cookie-authenticated writes are only accepted from our own origin.
  app.use('*', async (c, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return next()
    const origin = c.req.header('origin')
    const site = c.req.header('sec-fetch-site')
    if (origin ? origin === config.PUBLIC_URL : !site || site === 'same-origin') return next()
    return c.json({ error: 'Cross-origin request refused.' }, 403)
  })

  app.route('/', authRoutes(auth))

  app.use('/api/*', auth.requireLogin())
  // AI logins belong to no user yet and reach every space their access names,
  // so only an admin manages them until plan 14 gives each one its user.
  app.use('/api/ai/*', auth.requireAdmin())
  app.route('/api', apiRoutes(services))
  app.route('/api', searchRoutes(services))
  app.route('/api', statsRoutes(services))
  app.route('/api', aiAccessRoutes(services))
  app.all('/api/*', c => c.json({ error: 'No such API route.' }, 404))

  app.use('/files/*', auth.requireLogin())
  app.get('/files/:id/:name?', c => fileResponse(sql, c.req.param('id')))

  // The browser app. Built assets are public; the app itself needs a login.
  const dist = options.distDir ?? join(import.meta.dir, '../../dist')
  app.get('/assets/*', async c => {
    const path = normalize(join(dist, c.req.path))
    if (!path.startsWith(dist + sep)) return c.notFound()
    const file = Bun.file(path)
    if (!(await file.exists())) return c.notFound()
    return new Response(file, {
      headers: {
        'content-type': file.type,
        'cache-control': 'public, max-age=31536000, immutable',
      },
    })
  })
  // Files from public/, copied to the root of dist/ by Vite.
  for (const name of ['favicon.svg', 'theme.js']) {
    app.get(`/${name}`, async c => {
      const file = Bun.file(join(dist, name))
      if (!(await file.exists())) return c.notFound()
      return new Response(file, { headers: { 'content-type': file.type } })
    })
  }
  app.use('*', auth.requireLogin())
  app.get('*', async c => {
    const index = Bun.file(join(dist, 'index.html'))
    if (!(await index.exists()))
      return c.text('The browser app is not built. Run: bun run build', 503)
    return new Response(index, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': APP_CSP,
      },
    })
  })

  return app
}
