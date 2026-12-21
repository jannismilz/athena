/**
 * The JSON API the browser app uses. Every route needs a login. Pages, versions
 * and the trash are reached only through the user's GuardedWiki, the same
 * guard the MCP tools get, so a space you are not in does not exist here.
 */

import type { Context } from 'hono'
import { Hono } from 'hono'
import { z } from 'zod'
import { AccessError, userWiki } from './access.ts'
import type { Env } from './auth.ts'
import { MAX_FILE_BYTES, saveFile } from './files.ts'
import { InvalidError, type Space } from './pages.ts'
import type { Services } from './services.ts'
import { listMembers, removeMember, setMember, transferSpace } from './spaces.ts'
import {
  actorOf,
  checkPassword,
  createUser,
  deleteUser,
  findUser,
  listUserNames,
  listUsers,
  setPassword,
  updateUser,
} from './users.ts'
import { getWidths, setDefaultWidth, setPageWidth } from './widths.ts'

const id = (value: string): number => {
  const n = Number(value)
  // Above Postgres' integer, the query itself would fail.
  if (!Number.isInteger(n) || n <= 0 || n > 2_147_483_647) {
    throw new InvalidError(`Not an id: ${value}`)
  }
  return n
}

/** The JSON body, checked against `schema`. With `optional`, an empty body counts as `{}`. */
async function body<T extends z.ZodType>(
  request: Request,
  schema: T,
  options: { optional?: boolean } = {},
): Promise<z.infer<T>> {
  const text = await request.text()
  let json: unknown = {}
  if (text.trim() || !options.optional) {
    try {
      json = JSON.parse(text)
    } catch {
      throw new InvalidError('The request body must be JSON.')
    }
  }
  const result = schema.safeParse(json)
  if (!result.success) {
    throw new InvalidError(
      result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '),
    )
  }
  return result.data
}

const optionalId = z.number().int().positive().optional()

/** A space as the app gets it: with what you can do there. */
export type SpaceView = Space & { level: 'read' | 'write'; owner: boolean }

export function apiRoutes(services: Services): Hono<Env> {
  const { sql, pages, auth } = services
  const app = new Hono<Env>()

  /** The wiki as the user of this request sees it. */
  const wikiFor = (c: Context<Env>) => userWiki(sql, pages, c.var.user.id)

  /**
   * A space the user owns, for the routes only its owner may use. A hidden
   * space answers 404, a visible one owned by someone else 403.
   */
  const ownedSpace = async (c: Context<Env>): Promise<Space> => {
    const space = await (await wikiFor(c)).getSpace(id(c.req.param('id') ?? ''))
    if (space.ownerId !== c.var.user.id) {
      throw new AccessError(`Only the owner of "${space.name}" can do that.`)
    }
    return space
  }

  // ── Who you are ─────────────────────────────────────────────────────────

  /** You, and the page width you read with. */
  app.get('/session', async c =>
    c.json({ user: c.var.user, widths: await getWidths(sql, c.var.user.id) }),
  )

  /** Your default page width, kept with your account. Answers with all your widths. */
  app.put('/widths/default', async c => {
    const { width } = await body(c.req.raw, z.object({ width: z.enum(['normal', 'full']) }))
    await setDefaultWidth(sql, c.var.user.id, width)
    return c.json(await getWidths(sql, c.var.user.id))
  })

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

  app.get('/spaces', async c => {
    const wiki = await wikiFor(c)
    const spaces: SpaceView[] = (await wiki.listSpaces()).map(space => ({
      ...space,
      level: wiki.level(space.id) === 'write' ? 'write' : 'read',
      owner: space.ownerId === c.var.user.id,
    }))
    return c.json(spaces)
  })

  /** Every user can create a space, and owns it. */
  app.post('/spaces', async c => {
    const { name } = await body(c.req.raw, z.object({ name: z.string() }))
    return c.json(await (await wikiFor(c)).createSpace(name), 201)
  })

  app.patch('/spaces/:id', async c => {
    const { name } = await body(c.req.raw, z.object({ name: z.string() }))
    return c.json(await (await wikiFor(c)).renameSpace(id(c.req.param('id')), name))
  })

  app.delete('/spaces/:id', async c => {
    const space = await ownedSpace(c)
    await pages.deleteSpace(space.id)
    return c.json({ ok: true })
  })

  app.get('/spaces/:id/pages', async c => {
    return c.json(await (await wikiFor(c)).listPages(id(c.req.param('id'))))
  })

  // ── Members ─────────────────────────────────────────────────────────────

  /** Readable by every member, so they can see who else is in the space. */
  app.get('/spaces/:id/members', async c => {
    const space = await (await wikiFor(c)).getSpace(id(c.req.param('id')))
    return c.json(await listMembers(sql, space.id))
  })

  app.put('/spaces/:id/members/:userId', async c => {
    const { level } = await body(c.req.raw, z.object({ level: z.enum(['read', 'write']) }))
    const space = await ownedSpace(c)
    await setMember(sql, space.id, id(c.req.param('userId')), level)
    return c.json(await listMembers(sql, space.id))
  })

  /** The owner removes a member, or a member leaves. */
  app.delete('/spaces/:id/members/:userId', async c => {
    const space = await (await wikiFor(c)).getSpace(id(c.req.param('id')))
    const userId = id(c.req.param('userId'))
    if (userId !== c.var.user.id && space.ownerId !== c.var.user.id) {
      throw new AccessError(`Only the owner of "${space.name}" can remove its members.`)
    }
    await removeMember(sql, space.id, userId)
    return c.json({ ok: true })
  })

  /** Hands the space over. You stay in it with write access. */
  app.post('/spaces/:id/owner', async c => {
    const { userId } = await body(c.req.raw, z.object({ userId: z.number().int().positive() }))
    const space = await ownedSpace(c)
    await transferSpace(sql, space.id, userId)
    return c.json(await listMembers(sql, space.id))
  })

  /**
   * Every user's name, for picking members. It tells who has an account, nothing
   * else. Open to every user, unlike the rest of /users in userRoutes below.
   */
  app.get('/users/names', async c => c.json(await listUserNames(sql)))

  // ── Pages ───────────────────────────────────────────────────────────────

  /** `?path=work/servers/dns`. Old addresses answer with `redirect` set. */
  app.get('/resolve', async c => {
    const found = await (await wikiFor(c)).resolve(c.req.query('path') ?? '')
    if (!found) return c.json({ error: 'No page at this address.' }, 404)
    return c.json(found)
  })

  app.get('/pages/:id', async c => c.json(await (await wikiFor(c)).getPage(id(c.req.param('id')))))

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
    return c.json(await (await wikiFor(c)).createPage(input, actorOf(c.var.user)), 201)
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
    const wiki = await wikiFor(c)
    return c.json(await wiki.savePage({ id: id(c.req.param('id')) }, change, actorOf(c.var.user)))
  })

  /**
   * Your own width for a page you can read, `{ width: 'normal' | 'full' | null }`; null follows
   * your default again. Answers with all your widths.
   */
  app.put('/pages/:id/width', async c => {
    const { width } = await body(
      c.req.raw,
      z.object({ width: z.enum(['normal', 'full']).nullable() }),
    )
    const page = await (await wikiFor(c)).getPage(id(c.req.param('id')))
    await setPageWidth(sql, c.var.user.id, page.id, width)
    return c.json(await getWidths(sql, c.var.user.id))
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
    return c.json(await (await wikiFor(c)).movePage({ id: id(c.req.param('id')) }, target))
  })

  app.delete('/pages/:id', async c => {
    const wiki = await wikiFor(c)
    return c.json({ trashed: await wiki.trashPage({ id: id(c.req.param('id')) }) })
  })

  app.get('/pages/:id/versions', async c => {
    return c.json(await (await wikiFor(c)).listVersions({ id: id(c.req.param('id')) }))
  })

  app.get('/versions/:id', async c => {
    return c.json(await (await wikiFor(c)).getVersion(id(c.req.param('id'))))
  })

  app.post('/pages/:id/versions/:version/restore', async c => {
    const wiki = await wikiFor(c)
    const page = await wiki.restoreVersion(
      { id: id(c.req.param('id')) },
      id(c.req.param('version')),
      actorOf(c.var.user),
    )
    return c.json(page)
  })

  // ── Trash ───────────────────────────────────────────────────────────────

  /** What is in the trash of the spaces you can read. */
  app.get('/trash', async c => c.json(await (await wikiFor(c)).listTrash()))

  app.post('/trash/:id/restore', async c => {
    return c.json(await (await wikiFor(c)).restorePage(id(c.req.param('id'))))
  })

  app.delete('/trash/:id', async c => {
    await (await wikiFor(c)).purgePage(id(c.req.param('id')))
    return c.json({ ok: true })
  })

  /** Empties the trash of the spaces you can write. Others' trash stays. */
  app.delete('/trash', async c => c.json({ deleted: await (await wikiFor(c)).emptyTrash() }))

  // ── Files ───────────────────────────────────────────────────────────────

  /**
   * Multipart with one `file` field. Answers with the URL to put in the
   * Markdown. Needs write access to a space: someone who can only read has
   * nothing to put an upload into.
   */
  app.post('/files', async c => {
    if (!(await wikiFor(c)).writable.length) {
      throw new AccessError('You can upload files once you can write in a space.')
    }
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

/**
 * The user dashboard: only for admins, and the only way to get an account.
 * Mounted after apiRoutes, so GET /users/names stays open to everyone.
 */
export function userRoutes(services: Services): Hono<Env> {
  const { sql, auth } = services
  const app = new Hono<Env>()
  const admin = auth.requireAdmin()
  const role = z.enum(['admin', 'member'])

  app.get('/users', admin, async c => c.json(await listUsers(sql)))

  app.post('/users', admin, async c => {
    const input = await body(
      c.req.raw,
      z.object({ username: z.string(), password: z.string(), role }),
    )
    return c.json(await createUser(sql, input), 201)
  })

  /** A new password ends the user's sessions. Your own, here, gets a fresh one. */
  app.patch('/users/:id', admin, async c => {
    const change = await body(
      c.req.raw,
      z.object({ role: role.optional(), password: z.string().optional() }),
    )
    const userId = id(c.req.param('id'))
    const user = await updateUser(sql, userId, change)
    if (change.password !== undefined && userId === c.var.user.id) {
      const fresh = await findUser(sql, { id: userId })
      if (fresh) auth.startSession(c, fresh)
    }
    return c.json(user)
  })

  /** `{ transferTo }` names who takes the spaces the user owns. The body may be empty. */
  app.delete('/users/:id', admin, async c => {
    const { transferTo } = await body(c.req.raw, z.object({ transferTo: optionalId }), {
      optional: true,
    })
    await deleteUser(sql, id(c.req.param('id')), { actingUserId: c.var.user.id, transferTo })
    return c.json({ ok: true })
  })

  return app
}
