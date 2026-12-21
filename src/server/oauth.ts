/**
 * OAuth 2.1 for AI clients such as Claude.ai: discovery, dynamic client
 * registration, authorization code with PKCE, refresh token rotation and
 * revocation. Everything lives in Postgres, so a restart keeps connections.
 *
 * Written here rather than taken from @hono/mcp: its router applies CORS to
 * every route of the app, reads revocation requests as JSON instead of a form,
 * and rate limits by a forgeable X-Forwarded-For entry. These few routes are
 * easier to keep correct than to patch around.
 *
 * A client gets nothing until you approve it: /authorize needs your password
 * session and a click on Allow. Once approved it belongs to you, can never do
 * more than you can, and no other user can approve it.
 */

import { createHash, createHmac, randomUUID } from 'node:crypto'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import { cors } from 'hono/cors'
import type postgres from 'postgres'
import { z } from 'zod'
import { type Access, FULL_ACCESS, LEVEL_LABELS, LEVELS } from '../shared/access.ts'
import { checkAccess, cleanAiName, readAccess, userWiki } from './access.ts'
import { SESSION_COOKIE, secretsEqual } from './auth.ts'
import type { Sql } from './db.ts'
import { escapeHtml, htmlResponse, renderPage } from './html.ts'
import { InvalidError, NotFoundError, type Space } from './pages.ts'
import type { Services } from './services.ts'
import { accessFor } from './spaces.ts'
import { type AiLogin, hashSecret, loginUser, randomSecret, touch } from './tokens.ts'

/**
 * The one scope. What a client may do is set per login on the approval page and
 * in the settings, not by the scope, so a client cannot ask for more. Advertised
 * because some clients insist on asking for one.
 */
const SCOPE = 'wiki'
const ACCESS_TTL_SECONDS = 60 * 60
/** A refresh token lives this long unused. Each refresh starts the clock again. */
const REFRESH_TTL_MS = 90 * 24 * 60 * 60_000
const CODE_TTL_MS = 5 * 60_000
/** How long the Allow button works after the page was shown. */
const CONSENT_TTL_MS = 10 * 60_000
/**
 * Each connection registers its own client, so this happens only when someone
 * reuses the link of another user's connection.
 */
const OTHER_USERS_CLIENT = 'This connection belongs to another user. Start it again from the AI.'
/**
 * Anyone can register a client, so unapproved ones are capped and expire.
 * Approved clients are never evicted.
 */
const MAX_UNAPPROVED_CLIENTS = 20
const UNAPPROVED_CLIENT_TTL = '1 day'

const AUTH_METHODS = ['none', 'client_secret_post', 'client_secret_basic'] as const

export type ClientMetadata = {
  redirect_uris: string[]
  client_name?: string
  client_uri?: string
  software_id?: string
  token_endpoint_auth_method: (typeof AUTH_METHODS)[number]
  /** Only for confidential clients. Never sent back. */
  secret_hash?: string
}

export type ConnectedClient = {
  id: string
  /** The author name in the history. */
  name: string
  /** What the client calls itself. */
  clientName: string | null
  access: Access
  approvedAt: string
  lastUsedAt: string | null
}

// ── Who is on the other end ───────────────────────────────────────────────

/**
 * Known assistants, recognized only by where they send the login back to. A
 * client can call itself anything, but a code sent to claude.ai reaches Claude.
 */
const KNOWN: Array<{ name: string; matches: (uri: URL) => boolean }> = [
  {
    name: 'Claude',
    matches: uri => uri.protocol === 'https:' && ['claude.ai', 'claude.com'].includes(uri.hostname),
  },
  {
    name: 'ChatGPT',
    matches: uri =>
      uri.protocol === 'https:' && ['chatgpt.com', 'chat.openai.com'].includes(uri.hostname),
  },
  { name: 'Cursor', matches: uri => uri.protocol === 'cursor:' },
  { name: 'VS Code', matches: uri => uri.protocol === 'vscode:' },
]

/**
 * The author name for a registered client. A known assistant gets its usual
 * name only when every redirect address belongs to it. Anyone else gets the
 * name it registered with plus where it returns to, such as `My Agent
 * (agent.example)`, so a client cannot pass itself off as another. Decided once
 * at registration, shown on the approval page, never taken from a tool argument.
 */
export function actorFromClient(metadata: Partial<ClientMetadata>): string {
  const uris = (metadata.redirect_uris ?? []).filter(uri => URL.canParse(uri)).map(u => new URL(u))
  const known = KNOWN.find(k => uris.length > 0 && uris.every(k.matches))
  if (known) return known.name
  const declared = metadata.client_name?.replace(/\s+/g, ' ').trim().slice(0, 60) || 'AI'
  const first = uris[0]
  if (!first) return declared
  const where = first.protocol.startsWith('http') ? first.hostname : first.protocol.slice(0, -1)
  return `${declared} (${where})`
}

// ── Helpers ───────────────────────────────────────────────────────────────

class OAuthFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 401 = 400,
  ) {
    super(message)
  }
}

/** Token endpoint answers: JSON, never cached, errors in the RFC 6749 shape. */
async function oauthJson(c: Context, run: () => Promise<unknown>): Promise<Response> {
  c.header('cache-control', 'no-store')
  c.header('pragma', 'no-cache')
  try {
    return c.json((await run()) ?? {})
  } catch (error) {
    if (!(error instanceof OAuthFailure)) throw error
    if (error.status === 401) c.header('www-authenticate', 'Basic realm="athena"')
    return c.json({ error: error.code, error_description: error.message }, error.status)
  }
}

/** Token and revocation requests are forms by the RFCs; some clients send JSON. */
async function readParams(c: Context): Promise<Record<string, string>> {
  let raw: unknown
  try {
    raw = (c.req.header('content-type') ?? '').includes('application/json')
      ? await c.req.json()
      : await c.req.parseBody()
  } catch {
    throw new OAuthFailure('invalid_request', 'The request body could not be read.')
  }
  if (!raw || typeof raw !== 'object') return {}
  return Object.fromEntries(
    Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  )
}

function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]']

/**
 * Redirect targets a client may register: https, a loopback address for
 * desktop apps, or a private scheme like `cursor://`. Never script or file URLs.
 */
function acceptableRedirect(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.hash) return false
  if (['javascript:', 'data:', 'vbscript:', 'file:', 'blob:'].includes(url.protocol)) return false
  if (url.protocol === 'http:') return LOOPBACK.includes(url.hostname)
  return true
}

/** Exact match, except that a loopback redirect may use any port (RFC 8252 7.3). */
function redirectRegistered(requested: string, registered: string[]): boolean {
  if (registered.includes(requested)) return true
  let want: URL
  try {
    want = new URL(requested)
  } catch {
    return false
  }
  if (!LOOPBACK.includes(want.hostname)) return false
  return registered.some(uri => {
    const have = URL.canParse(uri) ? new URL(uri) : null
    return (
      have?.protocol === want.protocol &&
      have.hostname === want.hostname &&
      have.pathname === want.pathname &&
      have.search === want.search
    )
  })
}

function withParams(target: string, params: Record<string, string | undefined>): string {
  const url = new URL(target)
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value)
  }
  return url.href
}

type ClientRow = {
  id: string
  /** The user who approved it; null until then. */
  user_id: number | null
  name: string
  metadata: ClientMetadata
  access: unknown
  approved_at: Date | null
}

async function getClient(sql: Sql, id: string): Promise<ClientRow | null> {
  const [row] = await sql`
    SELECT id, user_id, name, metadata, access, approved_at FROM oauth_clients WHERE id = ${id}
  `
  return (row as ClientRow | undefined) ?? null
}

/** Another user approved this client already. */
const someoneElses = (client: ClientRow, userId: number) =>
  client.user_id !== null && client.user_id !== userId

/**
 * Client authentication at /token and /revoke: public clients name
 * themselves, confidential ones also prove their secret, in the body or
 * with HTTP Basic.
 */
async function authenticateClient(
  sql: Sql,
  c: Context,
  params: Record<string, string>,
): Promise<ClientRow> {
  let id = params.client_id
  let secret = params.client_secret
  const basic = /^Basic\s+(.+)$/i.exec(c.req.header('authorization') ?? '')?.[1]
  if (basic) {
    const decoded = Buffer.from(basic, 'base64').toString('utf8')
    const colon = decoded.indexOf(':')
    try {
      id = decodeURIComponent(decoded.slice(0, colon))
      secret = decodeURIComponent(decoded.slice(colon + 1))
    } catch {
      throw new OAuthFailure('invalid_client', 'Malformed Basic credentials.', 401)
    }
  }
  const client = id ? await getClient(sql, id) : null
  if (!client) throw new OAuthFailure('invalid_client', 'Unknown client. Register again.', 401)
  const expected = client.metadata.secret_hash
  if (expected && !(secret && secretsEqual(hashSecret(secret), expected))) {
    throw new OAuthFailure('invalid_client', 'Wrong client secret.', 401)
  }
  return client
}

/** A fresh access and refresh token pair. Each knows the other, so revoking one ends both. */
async function issueTokens(
  sql: Sql | postgres.TransactionSql,
  clientId: string,
  resource: string | null,
) {
  const access = randomSecret()
  const refresh = randomSecret()
  const accessHash = hashSecret(access)
  const refreshHash = hashSecret(refresh)
  const now = Date.now()
  await sql`DELETE FROM oauth_tokens WHERE expires_at < now()`
  await sql`
    INSERT INTO oauth_tokens (hash, kind, client_id, data, expires_at) VALUES
      (${accessHash}, 'access', ${clientId}, ${sql.json({ pair: refreshHash })},
       ${new Date(now + ACCESS_TTL_SECONDS * 1000)}),
      (${refreshHash}, 'refresh', ${clientId}, ${sql.json({ pair: accessHash, resource })},
       ${new Date(now + REFRESH_TTL_MS)})
  `
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: ACCESS_TTL_SECONDS,
    refresh_token: refresh,
    scope: SCOPE,
  }
}

// ── The consent step ──────────────────────────────────────────────────────

/** A validated authorization request, carried through the approval page. */
type Grant = {
  clientId: string
  redirectUri: string
  codeChallenge: string
  state?: string
  resource: string | null
  expires: number
}

/**
 * The approval form's hidden value is signed with your session cookie, which
 * no other site can read, so a forged form cannot approve a client.
 */
function signGrant(grant: Grant, session: string): string {
  const payload = Buffer.from(JSON.stringify(grant)).toString('base64url')
  const mac = createHmac('sha256', session).update(`oauth-consent.${payload}`).digest('base64url')
  return `${payload}.${mac}`
}

function verifyGrant(value: string, session: string): Grant | null {
  const [payload, mac] = value.split('.')
  if (!payload || !mac) return null
  const expected = createHmac('sha256', session)
    .update(`oauth-consent.${payload}`)
    .digest('base64url')
  if (!secretsEqual(mac, expected)) return null
  const grant = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Grant
  return grant.expires > Date.now() ? grant : null
}

function errorPage(message: string, status = 400): Response {
  return htmlResponse(
    renderPage(
      'Cannot connect',
      `<h1>Cannot connect</h1><p class="error">${escapeHtml(message)}</p>`,
    ),
    status,
  )
}

/** What the approval form shows: the values to prefill, or what you entered. */
type ConsentForm = { name: string; access: Access; error?: string }

function levelOptions(selected: string, inherit?: string): string {
  const options = inherit === undefined ? [] : [['', inherit]]
  options.push(...LEVELS.map(level => [level, LEVEL_LABELS[level]]))
  return options
    .map(
      ([value, label]) =>
        `<option value="${value}"${value === selected ? ' selected' : ''}>${escapeHtml(label!)}</option>`,
    )
    .join('')
}

/**
 * The approval page. It has no JavaScript, so the per-space choices are plain
 * selects in a <details>, and a choice of "Same as above" sends no exception.
 */
function consentPage(
  client: ClientRow,
  grant: Grant,
  signed: string,
  spaces: Space[],
  form: ConsentForm,
  nameInUse: boolean,
): Response {
  const target = new URL(grant.redirectUri)
  // An app's own scheme, such as cursor://, has no origin.
  const returnsTo = `${target.protocol}//${target.host}${target.pathname}`
  const shownName = client.metadata.client_name?.trim() || client.name
  const exceptions = Object.keys(form.access.spaces).length > 0
  const perSpace = spaces
    .map(
      space => `<label>${escapeHtml(space.name)}
          <select name="space_${space.id}">${levelOptions(form.access.spaces[String(space.id)] ?? '', 'Same as above')}</select>
        </label>`,
    )
    .join('')
  return htmlResponse(
    renderPage(
      'Connect an AI',
      `<h1>Connect an AI</h1>
      <p><strong>${escapeHtml(shownName)}</strong> asks to use your wiki. It returns to
      <code>${escapeHtml(returnsTo)}</code>.</p>
      ${form.error ? `<p class="error" role="alert">${escapeHtml(form.error)}</p>` : ''}
      <form method="post" action="/authorize">
        <input type="hidden" name="grant" value="${escapeHtml(signed)}">
        <label>Name in the history
          <input name="name" value="${escapeHtml(form.name)}" required maxlength="60" autofocus>
        </label>
        ${
          nameInUse
            ? `<p class="note">Another AI is already called “${escapeHtml(form.name)}”. Both
            write under this name unless you choose another one.</p>`
            : ''
        }
        <label>Access to all spaces
          <select name="default">${levelOptions(form.access.default)}</select>
        </label>
        ${
          spaces.length
            ? `<details${exceptions ? ' open' : ''}><summary>Set per space</summary>${perSpace}</details>`
            : ''
        }
        <p>The name above is your choice: it does not prove which AI this is. Deleted pages go to
        the trash. You can change all of this, or disconnect it, in the settings.</p>
        <div class="row reverse">
          <button type="submit" name="decision" value="allow">Allow</button>
          <button type="submit" name="decision" value="deny" class="secondary" formnovalidate>Deny</button>
        </div>
      </form>`,
    ),
    form.error ? 400 : 200,
  )
}

/**
 * The name and access from the approval form. A missing or unknown level is an
 * error, never full access. `spaces` and `user` are what the approving user can reach.
 */
function readConsentForm(
  form: Record<string, unknown>,
  spaces: Space[],
  user: Access,
): { entered: ConsentForm; valid: Pick<AiLogin, 'name' | 'access'> | null } {
  const name = typeof form.name === 'string' ? form.name : ''
  const isLevel = (value: unknown): value is Access['default'] =>
    typeof value === 'string' && (LEVELS as readonly string[]).includes(value)
  const entered: ConsentForm = {
    name,
    access: { default: isLevel(form.default) ? form.default : 'write', spaces: {} },
  }
  let error: string | undefined
  if (!isLevel(form.default)) error = 'Choose the access to all spaces.'
  for (const space of spaces) {
    const value = form[`space_${space.id}`]
    if (value === undefined || value === '') continue
    if (isLevel(value)) entered.access.spaces[String(space.id)] = value
    else error = `Choose the access to ${space.name}.`
  }
  try {
    const cleanName = cleanAiName(name)
    if (error) throw new InvalidError(error)
    return { entered, valid: { name: cleanName, access: checkAccess(entered.access, user) } }
  } catch (caught) {
    if (!(caught instanceof InvalidError)) throw caught
    return { entered: { ...entered, error: caught.message }, valid: null }
  }
}

/**
 * Whether another of the user's approved clients or tokens already writes
 * under this name. Other users' logins do not count: the history adds whose
 * AI it is.
 */
async function nameInUse(
  sql: Sql,
  userId: number,
  name: string,
  clientId: string,
): Promise<boolean> {
  const [row] = await sql`
    SELECT 1 FROM oauth_clients
    WHERE user_id = ${userId} AND approved_at IS NOT NULL AND id <> ${clientId}
      AND lower(name) = lower(${name})
    UNION ALL
    SELECT 1 FROM tokens WHERE user_id = ${userId} AND lower(name) = lower(${name})
    LIMIT 1
  `
  return Boolean(row)
}

// ── Routes ────────────────────────────────────────────────────────────────

const registrationSchema = z.object({
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
  client_name: z.string().max(200).optional(),
  client_uri: z.string().max(2000).optional(),
  software_id: z.string().max(200).optional(),
  // RFC 7591's default. Other values (private_key_jwt) are refused: we cannot check them.
  token_endpoint_auth_method: z.enum(AUTH_METHODS).default('client_secret_basic'),
  // grant_types, response_types and scope are not checked: the answer says
  // what this server does, and clients go by that.
})

export function protectedResourceMetadataUrl(publicUrl: string): string {
  return `${publicUrl}/.well-known/oauth-protected-resource/mcp`
}

export function oauthRoutes(services: Services): Hono {
  const { sql, auth, config, pages } = services
  const issuer = config.PUBLIC_URL
  const app = new Hono()

  // Browser-based MCP clients call these from other origins. None of them
  // uses cookies, so allowing any origin gives nothing away.
  const anyOrigin = cors({ origin: '*', exposeHeaders: ['WWW-Authenticate'] })
  const resourceMetadata = (c: Context) =>
    c.json({
      resource: `${issuer}/mcp`,
      authorization_servers: [issuer],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ['header'],
      resource_name: 'Athena',
    })
  // RFC 9728 puts the resource path after the well-known name; some clients
  // only try the bare one.
  for (const path of [
    '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-protected-resource',
  ]) {
    app.use(path, anyOrigin)
    app.get(path, resourceMetadata)
  }

  app.use('/.well-known/oauth-authorization-server', anyOrigin)
  app.get('/.well-known/oauth-authorization-server', c =>
    c.json({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      registration_endpoint: `${issuer}/register`,
      revocation_endpoint: `${issuer}/revoke`,
      scopes_supported: [SCOPE],
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: AUTH_METHODS,
      revocation_endpoint_auth_methods_supported: AUTH_METHODS,
      authorization_response_iss_parameter_supported: true,
    }),
  )

  // Dynamic client registration (RFC 7591).
  app.use('/register', anyOrigin)
  app.post('/register', async c => {
    c.header('cache-control', 'no-store')
    const invalid = (message: string) =>
      c.json({ error: 'invalid_client_metadata', error_description: message }, 400)
    if (Number(c.req.header('content-length') ?? 0) > 16_384) return invalid('Too large.')
    const parsed = registrationSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return invalid(z.prettifyError(parsed.error))
    const input = parsed.data
    const bad = input.redirect_uris.find(uri => !acceptableRedirect(uri))
    if (bad) {
      return c.json(
        { error: 'invalid_redirect_uri', error_description: `Not an acceptable redirect: ${bad}` },
        400,
      )
    }

    const id = randomUUID()
    const secret = input.token_endpoint_auth_method === 'none' ? undefined : randomSecret()
    const metadata: ClientMetadata = {
      redirect_uris: input.redirect_uris,
      client_name: input.client_name,
      client_uri: input.client_uri,
      software_id: input.software_id,
      token_endpoint_auth_method: input.token_endpoint_auth_method,
      secret_hash: secret ? hashSecret(secret) : undefined,
    }
    await sql.begin(async tx => {
      await tx`
        DELETE FROM oauth_clients
        WHERE approved_at IS NULL AND created_at < now() - ${UNAPPROVED_CLIENT_TTL}::interval
      `
      // Make room by dropping the oldest unapproved clients. Someone flooding
      // registrations can at worst cost a pending login a retry.
      await tx`
        DELETE FROM oauth_clients WHERE id IN (
          SELECT id FROM oauth_clients WHERE approved_at IS NULL
          ORDER BY created_at DESC OFFSET ${MAX_UNAPPROVED_CLIENTS - 1}
        )
      `
      await tx`
        INSERT INTO oauth_clients (id, name, metadata)
        VALUES (${id}, ${actorFromClient(metadata)}, ${tx.json(metadata as never)})
      `
    })
    return c.json(
      {
        client_id: id,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
        redirect_uris: input.redirect_uris,
        client_name: input.client_name,
        client_uri: input.client_uri,
        software_id: input.software_id,
        token_endpoint_auth_method: input.token_endpoint_auth_method,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: SCOPE,
      },
      201,
    )
  })

  // The authorization request. Problems with the client or its redirect are
  // shown here; anything else goes back to the client as an error redirect.
  app.get('/authorize', async c => {
    c.header('cache-control', 'no-store')
    const q = c.req.query()
    const client = q.client_id ? await getClient(sql, q.client_id) : null
    if (!client) {
      return errorPage('This AI client is not registered. Start the connection again from the AI.')
    }
    const registered = client.metadata.redirect_uris
    const redirectUri =
      q.redirect_uri ?? (registered.length === 1 ? registered[0] : undefined) ?? ''
    if (!redirectRegistered(redirectUri, registered)) {
      return errorPage('The AI client asked to return to an address it did not register.')
    }

    // Before any redirect to the client: otherwise anyone could register a client
    // and use this server to bounce visitors to an address of their choice.
    const user = await auth.user(c)
    if (!user) {
      const back = c.req.path + new URL(c.req.url).search
      return c.redirect(`/login?next=${encodeURIComponent(back)}`, 302)
    }
    if (someoneElses(client, user.id)) return errorPage(OTHER_USERS_CLIENT, 403)

    const fail = (error: string, description: string) =>
      c.redirect(
        withParams(redirectUri, {
          error,
          error_description: description,
          state: q.state,
          iss: issuer,
        }),
        302,
      )
    if (q.response_type !== 'code')
      return fail('unsupported_response_type', 'Use response_type=code.')
    if (!q.code_challenge || q.code_challenge_method !== 'S256') {
      return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required.')
    }
    // Every token is for this wiki's MCP endpoint; a resource elsewhere is a mistake.
    const resource = q.resource ?? null
    if (resource && (!URL.canParse(resource) || new URL(resource).origin !== issuer)) {
      return fail('invalid_target', `This server only grants access to ${issuer}/mcp.`)
    }

    const grant: Grant = {
      clientId: client.id,
      redirectUri,
      codeChallenge: q.code_challenge,
      state: q.state,
      resource,
      expires: Date.now() + CONSENT_TTL_MS,
    }
    // A client approved before shows its current name and access.
    const form: ConsentForm = {
      name: client.name,
      access: client.approved_at ? readAccess(client.access) : FULL_ACCESS,
    }
    // Only the spaces you can reach: an AI can never do more than you.
    const wiki = await userWiki(sql, pages, user.id)
    return consentPage(
      client,
      grant,
      signGrant(grant, getCookie(c, SESSION_COOKIE)!),
      await wiki.listSpaces(),
      form,
      await nameInUse(sql, user.id, form.name, client.id),
    )
  })

  // Your click on Allow or Deny.
  app.post('/authorize', async c => {
    c.header('cache-control', 'no-store')
    // These routes sit before the app's same-origin check, so do it here.
    const origin = c.req.header('origin')
    const site = c.req.header('sec-fetch-site')
    if (origin ? origin !== issuer : site && site !== 'same-origin') {
      return errorPage('Cross-origin request refused.', 403)
    }
    const user = await auth.user(c)
    if (!user) return errorPage('Your login expired. Connect again from the AI.', 401)
    const form = await c.req.parseBody()
    const signed = String(form.grant ?? '')
    const grant = verifyGrant(signed, getCookie(c, SESSION_COOKIE)!)
    if (!grant) return errorPage('This approval page expired. Connect again from the AI.')
    const client = await getClient(sql, grant.clientId)
    if (!client || !redirectRegistered(grant.redirectUri, client.metadata.redirect_uris)) {
      return errorPage('This AI client is no longer registered. Connect again from the AI.')
    }
    if (someoneElses(client, user.id)) return errorPage(OTHER_USERS_CLIENT, 403)

    // 303, so the browser follows with a GET instead of repeating the POST.
    if (form.decision !== 'allow') {
      return c.redirect(
        withParams(grant.redirectUri, {
          error: 'access_denied',
          error_description: 'The user declined.',
          state: grant.state,
          iss: issuer,
        }),
        303,
      )
    }
    // The name and access come from your own form, so they need no signature.
    const wiki = await userWiki(sql, pages, user.id)
    const spaces = await wiki.listSpaces()
    const { entered, valid } = readConsentForm(form, spaces, wiki.access)
    if (!valid) {
      return consentPage(
        client,
        grant,
        signed,
        spaces,
        entered,
        await nameInUse(sql, user.id, entered.name, client.id),
      )
    }
    const code = randomSecret()
    const approved = await sql.begin(async tx => {
      // The client becomes yours, unless another user approved it in the meantime.
      const [row] = await tx`
        UPDATE oauth_clients
        SET user_id = ${user.id}, name = ${valid.name}, access = ${tx.json(valid.access)},
            approved_at = coalesce(approved_at, now())
        WHERE id = ${client.id} AND (user_id IS NULL OR user_id = ${user.id})
        RETURNING id
      `
      if (!row) return false
      await tx`
        INSERT INTO oauth_tokens (hash, kind, client_id, data, expires_at)
        VALUES (${hashSecret(code)}, 'code', ${client.id},
                ${tx.json({ redirectUri: grant.redirectUri, codeChallenge: grant.codeChallenge, resource: grant.resource })},
                ${new Date(Date.now() + CODE_TTL_MS)})
      `
      return true
    })
    if (!approved) return errorPage(OTHER_USERS_CLIENT, 403)
    return c.redirect(withParams(grant.redirectUri, { code, state: grant.state, iss: issuer }), 303)
  })

  app.use('/token', anyOrigin)
  app.post('/token', c =>
    oauthJson(c, async () => {
      const params = await readParams(c)
      const client = await authenticateClient(sql, c, params)

      if (params.grant_type === 'authorization_code') {
        // Deleted as it is read: a code works once, even under a race.
        const [row] = await sql`
          DELETE FROM oauth_tokens
          WHERE hash = ${hashSecret(params.code ?? '')} AND kind = 'code' AND client_id = ${client.id}
          RETURNING data, expires_at
        `
        if (!row || new Date(row.expires_at).getTime() < Date.now()) {
          throw new OAuthFailure('invalid_grant', 'The authorization code is invalid or expired.')
        }
        const data = row.data as {
          redirectUri: string
          codeChallenge: string
          resource: string | null
        }
        const verifier = params.code_verifier ?? ''
        if (
          !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
          pkceChallenge(verifier) !== data.codeChallenge
        ) {
          throw new OAuthFailure(
            'invalid_grant',
            'code_verifier does not match the code_challenge.',
          )
        }
        if (params.redirect_uri && params.redirect_uri !== data.redirectUri) {
          throw new OAuthFailure(
            'invalid_grant',
            'redirect_uri does not match the authorization request.',
          )
        }
        return issueTokens(sql, client.id, data.resource)
      }

      if (params.grant_type === 'refresh_token') {
        // Rotation: the presented refresh token and its access token end here.
        return sql.begin(async tx => {
          const [row] = await tx`
            DELETE FROM oauth_tokens
            WHERE hash = ${hashSecret(params.refresh_token ?? '')} AND kind = 'refresh'
              AND client_id = ${client.id} AND expires_at > now()
            RETURNING data
          `
          if (!row)
            throw new OAuthFailure('invalid_grant', 'The refresh token is invalid or expired.')
          const data = row.data as { pair: string; resource: string | null }
          await tx`DELETE FROM oauth_tokens WHERE hash = ${data.pair}`
          return issueTokens(tx, client.id, data.resource)
        })
      }

      throw new OAuthFailure('unsupported_grant_type', 'Use authorization_code or refresh_token.')
    }),
  )

  // RFC 7009: always 200, also for tokens that are unknown or already gone.
  app.use('/revoke', anyOrigin)
  app.post('/revoke', c =>
    oauthJson(c, async () => {
      const params = await readParams(c)
      const client = await authenticateClient(sql, c, params)
      const [row] = await sql`
        DELETE FROM oauth_tokens
        WHERE hash = ${hashSecret(params.token ?? '')} AND client_id = ${client.id}
          AND kind IN ('access', 'refresh')
        RETURNING data
      `
      const pair = (row?.data as { pair?: string } | undefined)?.pair
      if (pair) await sql`DELETE FROM oauth_tokens WHERE hash = ${pair}`
      return {}
    }),
  )

  return app
}

// ── Used by /mcp and the settings ─────────────────────────────────────────

/**
 * The author name, access and user for a valid access token, else null. The
 * inner join with users also keeps out a client nobody approved.
 */
export async function verifyAccessToken(sql: Sql, token: string): Promise<AiLogin | null> {
  const [row] = await sql`
    SELECT c.id, c.name, c.access, c.last_used_at, c.user_id, u.username, u.role
    FROM oauth_tokens t
    JOIN oauth_clients c ON c.id = t.client_id
    JOIN users u ON u.id = c.user_id
    WHERE t.hash = ${hashSecret(token)} AND t.kind = 'access' AND t.expires_at > now()
      AND c.approved_at IS NOT NULL
  `
  if (!row) return null
  await touch(sql, 'oauth_clients', row.id, row.last_used_at)
  return { name: String(row.name), access: readAccess(row.access), user: loginUser(row) }
}

/** The clients the user approved. */
export async function listClients(sql: Sql, userId: number): Promise<ConnectedClient[]> {
  const rows = await sql`
    SELECT id, name, metadata, access, approved_at, last_used_at FROM oauth_clients
    WHERE user_id = ${userId} AND approved_at IS NOT NULL ORDER BY approved_at
  `
  return rows.map(toConnectedClient)
}

const toConnectedClient = (row: Record<string, unknown>): ConnectedClient => ({
  id: String(row.id),
  name: String(row.name),
  clientName: (row.metadata as ClientMetadata).client_name ?? null,
  access: readAccess(row.access),
  approvedAt: new Date(String(row.approved_at)).toISOString(),
  lastUsedAt: row.last_used_at ? new Date(String(row.last_used_at)).toISOString() : null,
})

/**
 * Rename a client the user approved or change its access; it applies to its
 * next call. Two clients may share a name: Claude registers again on every
 * reconnect. Another user's client is not found.
 */
export async function updateClient(
  sql: Sql,
  userId: number,
  id: string,
  change: { name?: unknown; access?: unknown },
): Promise<ConnectedClient> {
  const name = change.name === undefined ? undefined : cleanAiName(String(change.name))
  const access =
    change.access === undefined
      ? undefined
      : checkAccess(change.access, await accessFor(sql, userId))
  const [row] = await sql`
    UPDATE oauth_clients
    SET name = coalesce(${name ?? null}, name),
        access = coalesce(${access ? sql.json(access) : null}::jsonb, access)
    WHERE id = ${id} AND user_id = ${userId} AND approved_at IS NOT NULL
    RETURNING id, name, metadata, access, approved_at, last_used_at
  `
  if (!row) throw new NotFoundError(`No AI client with id ${id}.`)
  return toConnectedClient(row)
}

/**
 * Disconnect a client the user approved. Its tokens go with it; to come back
 * it must register and be approved again. Another user's client is not found.
 */
export async function deleteClient(sql: Sql, userId: number, id: string): Promise<void> {
  const deleted =
    await sql`DELETE FROM oauth_clients WHERE id = ${id} AND user_id = ${userId} RETURNING id`
  if (!deleted.length) throw new NotFoundError(`No AI client with id ${id}.`)
}
