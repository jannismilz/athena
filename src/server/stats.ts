import { Hono } from 'hono'
import type { Services } from './services.ts'

/** Mounted under /api, behind the login. */
export function statsRoutes(_services: Services): Hono {
  return new Hono()
}
