import { Hono } from 'hono'
import type { Services } from './services.ts'

/** Mounted under /api, behind the login. */
export function searchRoutes(_services: Services): Hono {
  const app = new Hono()
  app.get('/search', c => c.json([]))
  return app
}
