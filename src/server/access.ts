/**
 * AI permissions: reading and checking a login's access, and the one view of
 * the wiki the MCP tools get.
 *
 * Permissions belong to the login (a named token or an approved OAuth client),
 * not to the OAuth scope, and are read from the database on every request, so
 * a change in the settings applies to the next call.
 */

import { z } from 'zod'
import { type Access, LEVELS, type Level, levelFor } from '../shared/access.ts'
import type { Sql } from './db.ts'
import { log } from './log.ts'
import {
  type Actor,
  InvalidError,
  NotFoundError,
  OWNER,
  type Page,
  type PageService,
  type PageSummary,
  type Resolved,
  type Space,
  type VersionSummary,
} from './pages.ts'
import { slugify } from './slug.ts'

const levelSchema = z.enum(LEVELS as [Level, ...Level[]])

export const accessSchema = z
  .object({
    default: levelSchema,
    spaces: z.record(z.string().regex(/^\d+$/, 'Space ids are numbers.'), levelSchema),
  })
  .strict()

/** Fails closed: a broken stored value means no access, never full access. */
export const NO_ACCESS: Access = { default: 'none', spaces: {} }

/** A login's stored access. Invalid values give no access and a warning in the log. */
export function readAccess(value: unknown): Access {
  const parsed = accessSchema.safeParse(value)
  if (parsed.success) return parsed.data
  log.warn('invalid AI access, treated as no access', { error: z.prettifyError(parsed.error) })
  return NO_ACCESS
}

/**
 * Access as the owner sent it from the settings or the approval page: valid,
 * and without entries for spaces that do not exist.
 */
export async function checkAccess(sql: Sql, input: unknown): Promise<Access> {
  const parsed = accessSchema.safeParse(input)
  if (!parsed.success) throw new InvalidError('Choose an access level for every space.')
  const ids = new Set((await sql`SELECT id FROM spaces`).map(row => String(row.id)))
  const spaces = Object.fromEntries(
    Object.entries(parsed.data.spaces).filter(([id]) => ids.has(id)),
  )
  return { default: parsed.data.default, spaces }
}

/** The name an AI login writes under in the history. */
export function cleanAiName(name: string): string {
  const clean = name.replace(/\s+/g, ' ').trim()
  if (!clean) throw new InvalidError('An AI needs a name, such as Cursor.')
  if (clean.length > 60) throw new InvalidError('A name can be at most 60 characters.')
  // The history must never show an AI as you.
  if (clean.toLowerCase() === OWNER.name.toLowerCase())
    throw new InvalidError(`"${clean}" is reserved for you.`)
  return clean
}

// ── The guarded wiki ──────────────────────────────────────────────────────

/** The AI may not do this, in a space it can see. The message is for the AI. */
export class AccessError extends Error {}

const ASK_OWNER = 'The owner can allow it in Athena under Settings → AI access.'

/**
 * The page service as one AI login may use it. The MCP tools get only this, so
 * no tool can skip a check. What the login cannot read does not exist here.
 *
 * Every write loads the page again and checks the space it is in now, not the
 * one the caller saw. A page moved in the moment between the check and the
 * write is an accepted risk: the change still carries the AI's name.
 */
export class GuardedWiki {
  /** Ids of the spaces the login can read, for filters in SQL. */
  readonly readable: number[]
  readonly canWriteSomewhere: boolean
  readonly canCreateSpaces: boolean

  private constructor(
    private readonly pages: PageService,
    readonly access: Access,
    private spaces: Space[],
  ) {
    this.readable = spaces.filter(s => this.level(s.id) !== 'none').map(s => s.id)
    this.canCreateSpaces = access.default === 'write'
    // A login that may create spaces can always write into the one it creates.
    this.canWriteSomewhere = this.canCreateSpaces || spaces.some(s => this.level(s.id) === 'write')
  }

  /** Loads the spaces once; a login's view is fixed for one request. */
  static async open(pages: PageService, access: Access): Promise<GuardedWiki> {
    return new GuardedWiki(pages, access, await pages.listSpaces())
  }

  private level(spaceId: number): Level {
    return levelFor(this.access, spaceId)
  }

  private canRead(spaceId: number): boolean {
    return this.level(spaceId) !== 'none'
  }

  /** Spaces the login can read, and those it can only read, for the instructions. */
  spacesBy(level: 'read' | 'write'): Space[] {
    return this.spaces.filter(s => this.level(s.id) === level)
  }

  // ── Reading ─────────────────────────────────────────────────────────────

  async listSpaces(): Promise<Space[]> {
    return this.spaces.filter(s => this.canRead(s.id))
  }

  async listPages(): Promise<PageSummary[]> {
    return (await this.pages.listPages()).filter(p => this.canRead(p.spaceId))
  }

  /**
   * Like PageService.resolve, null for what the login cannot read. The check
   * comes after resolving, on where the page is now, so old addresses, URLs
   * and ids of hidden pages are as unknown as missing ones.
   */
  async resolve(input: string): Promise<Resolved | null> {
    const found = await this.pages.resolve(input)
    if (!found) return null
    const spaceId = found.kind === 'page' ? found.page.spaceId : found.space.id
    return this.canRead(spaceId) ? found : null
  }

  async listVersions(page: Page): Promise<VersionSummary[]> {
    const current = await this.readablePage(page.id)
    return this.pages.listVersions(current.id)
  }

  // ── Writing ─────────────────────────────────────────────────────────────

  async createSpace(name: string): Promise<Space> {
    if (!this.canCreateSpaces) {
      throw new AccessError(`You cannot create spaces. ${ASK_OWNER}`)
    }
    const space = await this.pages.createSpace(name)
    this.spaces = [...this.spaces, space]
    this.readable.push(space.id)
    return space
  }

  /**
   * A space by name, created on first use, for save_conversation and
   * capture_note. Looked up without the filter: a space that exists but may
   * not be written must not turn into "Conversations 2". Its name is in the
   * tool descriptions anyway, so saying that it exists gives nothing away.
   */
  async ensureSpace(name: string): Promise<Space> {
    const found = await this.pages.resolve(slugify(name))
    if (found?.kind === 'space') {
      const level = this.level(found.space.id)
      if (level === 'write') return found.space
      throw new AccessError(
        level === 'read'
          ? `You can read "${found.space.name}", but not change it. ${ASK_OWNER}`
          : `You cannot write to "${found.space.name}". ${ASK_OWNER}`,
      )
    }
    return this.createSpace(name)
  }

  async createPage(
    input: { spaceId?: number; parentId?: number | null; title: string; markdown?: string },
    actor: Actor,
  ): Promise<Page> {
    if (input.parentId != null) {
      const parent = await this.readablePage(input.parentId)
      await this.requireWrite(parent.spaceId)
      return this.pages.createPage({ ...input, spaceId: undefined }, actor)
    }
    if (input.spaceId === undefined) {
      throw new InvalidError('A new page needs a space or a parent page.')
    }
    await this.requireWrite(input.spaceId)
    return this.pages.createPage(input, actor)
  }

  async savePage(
    page: Page,
    change: { title?: string; markdown?: string; baseRev: number; updateSlug?: boolean },
    actor: Actor,
  ): Promise<Page> {
    const current = await this.writablePage(page.id)
    return this.pages.savePage(current.id, change, actor)
  }

  /** Needs write access where the page is and where it goes. */
  async movePage(page: Page, target: { spaceId?: number; parentId: number | null }): Promise<Page> {
    const current = await this.writablePage(page.id)
    if (target.parentId !== null) {
      const parent = await this.readablePage(target.parentId)
      await this.requireWrite(parent.spaceId)
      return this.pages.movePage(current.id, { parentId: parent.id })
    }
    const spaceId = target.spaceId ?? current.spaceId
    await this.requireWrite(spaceId)
    return this.pages.movePage(current.id, { spaceId, parentId: null })
  }

  /** Deleting is part of writing. Only the owner can empty the trash. */
  async trashPage(page: Page): Promise<number> {
    const current = await this.writablePage(page.id)
    return this.pages.trashPage(current.id)
  }

  async restoreVersion(page: Page, versionId: number, actor: Actor): Promise<Page> {
    const current = await this.writablePage(page.id)
    return this.pages.restoreVersion(current.id, versionId, actor)
  }

  // ── Checks ──────────────────────────────────────────────────────────────

  /** The page as it is now, if the login can read where it is now. */
  private async readablePage(id: number): Promise<Page> {
    const page = await this.pages.getPage(id)
    if (!this.canRead(page.spaceId)) throw new NotFoundError(`No page with id ${id}.`)
    return page
  }

  private async writablePage(id: number): Promise<Page> {
    const page = await this.readablePage(id)
    await this.requireWrite(page.spaceId)
    return page
  }

  private async requireWrite(spaceId: number): Promise<void> {
    const level = this.level(spaceId)
    if (level === 'write') return
    if (level === 'none') throw new NotFoundError(`No space with id ${spaceId}.`)
    const space = this.spaces.find(s => s.id === spaceId) ?? (await this.pages.getSpace(spaceId))
    throw new AccessError(`You can read "${space.name}", but not change it. ${ASK_OWNER}`)
  }
}
