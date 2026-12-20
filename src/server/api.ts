/**
 * The JSON API the browser app uses. Every route needs a login, and every
 * write goes through the page service, like the MCP tools.
 */

import { Hono } from 'hono'
import { z } from 'zod'
import type { Auth, Env } from './auth.ts'
import type { Sql } from './db.ts'
import { MAX_FILE_BYTES, saveFile } from './files.ts'
import { InvalidError, type PageService } from './pages.ts'
import { actorOf, checkPassword, findUser, setPassword } from './users.ts'

const id = (value: string): number => {
  const n = Number(value)
  if (!Number.isInteger(n) || n <= 0) throw new InvalidError(`Not an id: ${value}`)
  return n
}

async function body<T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T>> {
  const json = await request.json().catch(() => {
    throw new InvalidError('The request body must be JSON.')
  })
  const result = schema.safeParse(json)
  if (!result.success) {
    throw new InvalidError(
      result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '),
    )
  }
  return result.data
}

const optionalId = z.number().int().positive().optional()

export function apiRoutes(sql: Sql, pages: PageService, auth: Auth): Hono<Env> {
  const app = new Hono<Env>()

  // ── Who you are ─────────────────────────────────────────────────────────

  app.get('/session', c => c.json({ user: c.var.user }))

  /**
   * Asks for the current password, behind the login's rate limiter. The new
   * password ends every session of the user, so this browser gets a new one.
   */
  app.post('/session/password', async c => {
    const { current, next } = await body(
      c.req.raw,
      z.object({ current: z.string(), next: z.string() }),
    )
    checkPassword(next)
    const result = await auth.confirm(auth.clientIp(c), c.var.user.id, current)
    if (!result.ok) {
      if (result.retryAfter !== null) {
        c.header('retry-after', String(result.retryAfter))
        return c.json({ error: 'Too many wrong passwords. Try again later.' }, 429)
      }
      throw new InvalidError('Your current password is wrong.')
    }
    await setPassword(sql, c.var.user.id, next)
    const fresh = await findUser(sql, { id: c.var.user.id })
    if (fresh) auth.startSession(c, fresh)
    return c.json({ ok: true })
  })

  // ── Spaces ──────────────────────────────────────────────────────────────

  app.get('/spaces', async c => c.json(await pages.listSpaces()))

  app.post('/spaces', async c => {
    const { name } = await body(c.req.raw, z.object({ name: z.string() }))
    return c.json(await pages.createSpace(name), 201)
  })

  app.patch('/spaces/:id', async c => {
    const change = await body(
      c.req.raw,
      z.object({ name: z.string().optional(), position: z.number().int().min(0).optional() }),
    )
    return c.json(await pages.updateSpace(id(c.req.param('id')), change))
  })

  app.delete('/spaces/:id', async c => {
    await pages.deleteSpace(id(c.req.param('id')))
    return c.json({ ok: true })
  })

  app.get('/spaces/:id/pages', async c => c.json(await pages.listPages(id(c.req.param('id')))))

  // ── Pages ───────────────────────────────────────────────────────────────

  /** `?path=work/servers/dns`. Old addresses answer with `redirect` set. */
  app.get('/resolve', async c => {
    const found = await pages.resolve(c.req.query('path') ?? '')
    if (!found) return c.json({ error: 'No page at this address.' }, 404)
    return c.json(found)
  })

  app.get('/pages/:id', async c => c.json(await pages.getPage(id(c.req.param('id')))))

  app.post('/pages', async c => {
    const input = await body(
      c.req.raw,
      z.object({
        spaceId: optionalId,
        parentId: z.number().int().positive().nullable().optional(),
        title: z.string(),
        markdown: z.string().optional(),
        position: z.number().int().min(0).optional(),
      }),
    )
    return c.json(await pages.createPage(input, actorOf(c.var.user)), 201)
  })

  /** Answers 409 with the current page when it changed since `baseRev`. */
  app.put('/pages/:id', async c => {
    const change = await body(
      c.req.raw,
      z.object({
        title: z.string().optional(),
        markdown: z.string().optional(),
        baseRev: z.number().int().positive(),
        updateSlug: z.boolean().optional(),
      }),
    )
    return c.json(await pages.savePage(id(c.req.param('id')), change, actorOf(c.var.user)))
  })

  app.post('/pages/:id/move', async c => {
    const target = await body(
      c.req.raw,
      z.object({
        spaceId: optionalId,
        parentId: z.number().int().positive().nullable(),
        position: z.number().int().min(0).optional(),
      }),
    )
    return c.json(await pages.movePage(id(c.req.param('id')), target))
  })

  app.delete('/pages/:id', async c => {
    return c.json({ trashed: await pages.trashPage(id(c.req.param('id'))) })
  })

  app.get('/pages/:id/versions', async c => {
    return c.json(await pages.listVersions(id(c.req.param('id'))))
  })

  app.get('/versions/:id', async c => c.json(await pages.getVersion(id(c.req.param('id')))))

  app.post('/pages/:id/versions/:version/restore', async c => {
    const page = await pages.restoreVersion(
      id(c.req.param('id')),
      id(c.req.param('version')),
      actorOf(c.var.user),
    )
    return c.json(page)
  })

  // ── Trash ───────────────────────────────────────────────────────────────

  app.get('/trash', async c => c.json(await pages.listTrash()))

  app.post('/trash/:id/restore', async c => c.json(await pages.restorePage(id(c.req.param('id')))))

  app.delete('/trash/:id', async c => {
    await pages.purgePage(id(c.req.param('id')))
    return c.json({ ok: true })
  })

  app.delete('/trash', async c => c.json({ deleted: await pages.emptyTrash() }))

  // ── Files ───────────────────────────────────────────────────────────────

  /** Multipart with one `file` field. Answers with the URL to put in the Markdown. */
  app.post('/files', async c => {
    const length = Number(c.req.header('content-length') ?? 0)
    if (length > MAX_FILE_BYTES + 64 * 1024) throw new InvalidError('Files can be at most 25 MB.')
    const form = await c.req.formData()
    const file = form.get('file')
    if (!(file instanceof File)) throw new InvalidError('Send the upload as the field "file".')
    const data = new Uint8Array(await file.arrayBuffer())
    return c.json(await saveFile(sql, { name: file.name, data }), 201)
  })

  return app
}
