import { Hono } from 'hono'
import type { Services } from './services.ts'

/** /mcp and the OAuth routes. They check their own credentials. */
export function mcpRoutes(_services: Services): Hono {
  return new Hono()
}

/** Managing AI access (named tokens, OAuth clients). Mounted under /api, behind the login. */
export function aiAccessRoutes(_services: Services): Hono {
  return new Hono()
}
