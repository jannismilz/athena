/**
 * AI access: the MCP endpoint, the OAuth routes it advertises, and the
 * settings API for named tokens and connected clients.
 *
 * Every AI login belongs to a user. On every call it can do the lower of two
 * things in each space: what its user can, and what the user set for it.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import packageJson from '../../package.json' with { type: 'json' }
import { limitAccess } from '../shared/access.ts'
import { ASK_TO_ALLOW, ASK_USER_OWNER, GuardedWiki } from './access.ts'
import type { Env } from './auth.ts'
import {
  deleteClient,
  listClients,
  oauthRoutes,
  protectedResourceMetadataUrl,
  updateClient,
  verifyAccessToken,
} from './oauth.ts'
import { NotFoundError } from './pages.ts'
import { searchPages } from './search.ts'
import type { Services } from './services.ts'
import { accessFor } from './spaces.ts'
import {
  type AiLogin,
  createToken,
  deleteToken,
  listTokens,
  updateToken,
  verifyToken,
} from './tokens.ts'
import { instructionsFor, registerTools } from './tools.ts'

/**
 * The login behind a bearer token: an OAuth access token's client, or a named
 * token. Read on every request, so a change in the settings applies to the
 * next call. Null when there is no valid token.
 */
async function authenticate(services: Services, c: Context): Promise<AiLogin | null> {
  const token = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1]
  if (!token) return null
  return (await verifyAccessToken(services.sql, token)) ?? (await verifyToken(services.sql, token))
}

/** /mcp and the OAuth routes. They check their own credentials. */
export function mcpRoutes(services: Services): Hono {
  const app = new Hono()
  app.route('/', oauthRoutes(services))

  app.use(
    '/mcp',
    cors({
      origin: '*',
      exposeHeaders: ['WWW-Authenticate', 'Mcp-Session-Id', 'Mcp-Protocol-Version'],
    }),
  )
  app.on(['GET', 'POST', 'DELETE'], '/mcp', async c => {
    const login = await authenticate(services, c)
    if (!login) {
      // Points the client at the OAuth discovery, which is how Claude.ai
      // finds out where to log in.
      const presented = /^Bearer\s/i.test(c.req.header('authorization') ?? '')
      c.header(
        'www-authenticate',
        `Bearer resource_metadata="${protectedResourceMetadataUrl(services.config.PUBLIC_URL)}"` +
          (presented ? ', error="invalid_token"' : ''),
      )
      return c.json(
        { error: 'unauthorized', error_description: 'A valid bearer token is required.' },
        401,
      )
    }
    // Stateless: there is no session to resume a stream or end, so only POST
    // means anything. 405 is what the transport spec asks for here.
    if (c.req.method !== 'POST') {
      c.header('allow', 'POST')
      return c.json({ error: 'This endpoint is stateless; use POST.' }, 405)
    }

    // A fresh server per request: nothing lives between requests, so a
    // restart or a second instance never strands a client mid-conversation.
    // Both read now, so removing the user from a space removes their AIs at once.
    const userAccess = await accessFor(services.sql, login.user.id)
    const userId = login.user.id
    const wiki = await GuardedWiki.open(services.pages, {
      access: limitAccess(userAccess, login.access),
      userAccess,
      // The user owns what their AI creates.
      userId,
      // A new space falls under the login's default level, so only Read and write everywhere may.
      canCreateSpaces: login.access.default === 'write',
      ask: ASK_TO_ALLOW,
      askOwner: ASK_USER_OWNER,
    })
    const server = new McpServer(
      { name: 'athena', version: packageJson.version },
      { instructions: instructionsFor(wiki) },
    )
    registerTools(server, {
      config: services.config,
      sql: services.sql,
      search: (query, limit) => searchPages(services, query, limit, wiki.readable),
      wiki,
      // Its name, then its user: two users' Claudes in a shared space stay apart.
      actor: { name: `${login.name} (${login.user.username})`, kind: 'ai' },
      // Each user's statistics count their own AIs.
      userId,
    })
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    await server.connect(transport)
    try {
      return await transport.handleRequest(c.req.raw)
    } finally {
      // With JSON responses the answer is complete once handleRequest returns.
      await server.close()
    }
  })

  return app
}

/**
 * Managing your own AI access (named tokens, OAuth clients). Mounted under
 * /api, behind the login. Another user's login answers 404, like a missing one.
 */
export function aiAccessRoutes(services: Services): Hono<Env> {
  const { sql } = services
  const app = new Hono<Env>()
  const me = (c: Context<Env>) => c.get('user').id

  app.get('/ai/tokens', async c => c.json(await listTokens(sql, me(c))))

  // The response is the only time the secret is shown. Without access: full access.
  app.post('/ai/tokens', async c => {
    const body = await readBody(c)
    return c.json(
      await createToken(sql, me(c), typeof body.name === 'string' ? body.name : '', body.access),
      201,
    )
  })

  app.patch('/ai/tokens/:id', async c => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id)) throw new NotFoundError('No such token.')
    return c.json(await updateToken(sql, me(c), id, await readBody(c)))
  })

  app.delete('/ai/tokens/:id', async c => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id)) throw new NotFoundError('No such token.')
    await deleteToken(sql, me(c), id)
    return c.body(null, 204)
  })

  app.get('/ai/clients', async c => c.json(await listClients(sql, me(c))))

  app.patch('/ai/clients/:id', async c =>
    c.json(await updateClient(sql, me(c), c.req.param('id'), await readBody(c))),
  )

  app.delete('/ai/clients/:id', async c => {
    await deleteClient(sql, me(c), c.req.param('id'))
    return c.body(null, 204)
  })

  return app
}

async function readBody(c: Context): Promise<{ name?: unknown; access?: unknown }> {
  const body = await c.req.json().catch(() => null)
  return body && typeof body === 'object' ? body : {}
}
