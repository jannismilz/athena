/**
 * Permissions: reading and checking an AI login's access, and GuardedWiki, the
 * one view of the wiki that both the browser API and the MCP tools get.
 *
 * A person's access comes from the spaces they own and are a member of
 * (spaces.ts). An AI's belongs to the login (a named token or an approved OAuth
 * client), not to the OAuth scope. Both are read from the database on every
 * request, so a change applies to the next call.
 */

import { z } from 'zod'
import { type Access, LEVELS, type Level, levelFor } from '../shared/access.ts'
import type { Sql } from './db.ts'
import { log } from './log.ts'
import {
  type Actor,
  InvalidError,
  NotFoundError,
  type Page,
  type PageService,
  type PageSummary,
  type PageWidth,
  type Resolved,
  type Space,
  type TrashItem,
  type Version,
  type VersionSummary,
} from './pages.ts'
import { slugify } from './slug.ts'
import { accessFor } from './spaces.ts'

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
 * An AI login's access as its user sent it from the settings or the approval
 * page: valid, and with entries only for spaces the user can reach, so nobody
 * stores a level for a space that does not exist or that they have never seen.
 */
export function checkAccess(input: unknown, user: Access): Access {
  const parsed = accessSchema.safeParse(input)
  if (!parsed.success) throw new InvalidError('Choose an access level for every space.')
  const spaces = Object.fromEntries(
    Object.entries(parsed.data.spaces).filter(([id]) => levelFor(user, Number(id)) !== 'none'),
  )
  return { default: parsed.data.default, spaces }
}

/** The name an AI login writes under in the history. */
export function cleanAiName(name: string): string {
  const clean = name.replace(/\s+/g, ' ').trim()
  if (!clean) throw new InvalidError('An AI needs a name, such as Cursor.')
  if (clean.length > 60) throw new InvalidError('A name can be at most 60 characters.')
  return clean
}

// ── The guarded wiki ──────────────────────────────────────────────────────

/** The login may not do this, in a space it can see. The message is for whoever called. */
export class AccessError extends Error {}

/** What an AI is told when its own limit refuses a write. */
export const ASK_TO_ALLOW = 'Your user can allow it in Athena under Settings → AI access.'

/** What an AI is told when its user cannot write there either. */
export const ASK_USER_OWNER =
  "Your user cannot change it either: the space's owner can give them write access."

/** What a person is told to do when a write is refused. */
export const ASK_OWNER = "Ask the space's owner for write access."

/** What differs between a person and an AI login. */
export type Who = {
  /** What the login may do. For an AI, already limited by its user. */
  access: Access
  /**
   * What the login's user can reach, before any limit of the login's own. For a
   * person the same as `access`, which is the default.
   */
  userAccess?: Access
  /** Owns the spaces this login creates. */
  userId: number
  canCreateSpaces: boolean
  /** Ends the message when the login's own limit refuses a write. */
  ask: string
  /**
   * Ends the message when the user cannot write there either. Defaults to
   * "Ask the space's owner for write access."
   */
  askOwner?: string
}

/** A page by id; only `id` is read, the rest is loaded again. */
type PageRef = Pick<Page, 'id'>

/**
 * The page service as one login may use it: a person in the browser, or an AI
 * through the MCP tools. Neither gets anything else, so no route or tool can
 * skip a check. What the login cannot read does not exist here.
 *
 * Every write loads the page again and checks the space it is in now, not the
 * one the caller saw. A page moved in the moment between the check and the
 * write is an accepted risk: the change still carries the author's name.
 */
export class GuardedWiki {
  /** Ids of the spaces the login can read, for filters in SQL. */
  readonly readable: number[]
  readonly canWriteSomewhere: boolean
  readonly canCreateSpaces: boolean
  /** The login's access, with the spaces it creates during this request. */
  readonly access: Access
  /** What the login's user can reach, with the spaces created during this request. */
  private readonly userAccess: Access

  private constructor(
    private readonly pages: PageService,
    private readonly who: Who,
    private spaces: Space[],
  ) {
    this.access = { default: who.access.default, spaces: { ...who.access.spaces } }
    const user = who.userAccess ?? who.access
    this.userAccess = { default: user.default, spaces: { ...user.spaces } }
    this.readable = spaces.filter(s => this.level(s.id) !== 'none').map(s => s.id)
    this.canCreateSpaces = who.canCreateSpaces
    // A login that may create spaces can always write into the one it creates.
    this.canWriteSomewhere = this.canCreateSpaces || this.writable.length > 0
  }

  /** Loads the spaces once; a login's view is fixed for one request. */
  static async open(pages: PageService, who: Who): Promise<GuardedWiki> {
    return new GuardedWiki(pages, who, await pages.listSpaces())
  }

  /** Ids of the spaces that exist and the login can write. */
  get writable(): number[] {
    return this.spaces.filter(s => this.level(s.id) === 'write').map(s => s.id)
  }

  level(spaceId: number): Level {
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

  /** A space the login can read. Hidden and missing spaces give the same answer. */
  async getSpace(id: number): Promise<Space> {
    const space = this.spaces.find(s => s.id === id)
    if (!space || !this.canRead(id)) throw new NotFoundError(`No space with id ${id}.`)
    return space
  }

  /** Live pages in tree order, of every readable space or of one. */
  async listPages(spaceId?: number): Promise<PageSummary[]> {
    if (spaceId !== undefined) {
      if (!this.readable.includes(spaceId)) throw new NotFoundError(`No space with id ${spaceId}.`)
      return this.pages.listPages(spaceId)
    }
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

  async getPage(id: number): Promise<Page> {
    return this.readablePage(id)
  }

  async listVersions(page: PageRef): Promise<VersionSummary[]> {
    const current = await this.readablePage(page.id)
    return this.pages.listVersions(current.id)
  }

  /** A version of a page the login can read, also while the page is in the trash. */
  async getVersion(id: number): Promise<Version> {
    const missing = () => new NotFoundError(`No version with id ${id}.`)
    const version = await this.pages.getVersion(id)
    const page = await this.pages.getPage(version.pageId, { trashed: true }).catch(() => null)
    if (!page || !this.canRead(page.spaceId)) throw missing()
    return version
  }

  /** What is in the trash of the spaces the login can read. */
  async listTrash(): Promise<TrashItem[]> {
    return this.pages.listTrash(this.readable)
  }

  // ── Writing ─────────────────────────────────────────────────────────────

  async createSpace(name: string): Promise<Space> {
    if (!this.canCreateSpaces) {
      throw new AccessError(`You cannot create spaces. ${this.who.ask}`)
    }
    const space = await this.pages.createSpace(name, this.who.userId)
    this.spaces = [...this.spaces, space]
    this.access.spaces[String(space.id)] = 'write'
    this.userAccess.spaces[String(space.id)] = 'write'
    this.readable.push(space.id)
    return space
  }

  /**
   * Only the owner renames a space, and an AI of theirs only where it may
   * write. The slug follows the name; the old one keeps working.
   */
  async renameSpace(id: number, name: string): Promise<Space> {
    const space = await this.getSpace(id) // hidden and missing give the same 404
    if (space.ownerId !== this.who.userId) {
      throw new AccessError(`Only the owner of "${space.name}" can rename it.`)
    }
    await this.requireWrite(id)
    const renamed = await this.pages.updateSpace(id, { name })
    this.spaces = this.spaces.map(s => (s.id === id ? renamed : s))
    return renamed
  }

  /**
   * A space by name, created on first use, for save_conversation and
   * capture_note. Looked up among the spaces the user can reach, before the
   * login's own limit: a space the user has but the login may not write must
   * not turn into a second "Conversations", and a space of someone else's the
   * user cannot reach must neither be used nor named. Among several, the one
   * the user owns wins, then the oldest.
   */
  async ensureSpace(name: string): Promise<Space> {
    const slug = slugify(name)
    const found = this.spaces
      .filter(s => levelFor(this.userAccess, s.id) !== 'none' && slugify(s.name) === slug)
      .sort((a, b) => {
        const owned = Number(b.ownerId === this.who.userId) - Number(a.ownerId === this.who.userId)
        return owned || a.id - b.id
      })[0]
    if (!found) return this.createSpace(name)
    const level = this.level(found.id)
    if (level === 'write') return found
    throw new AccessError(
      level === 'read'
        ? `You can read "${found.name}", but not change it. ${this.askFor(found.id)}`
        : `You cannot write to "${found.name}". ${this.askFor(found.id)}`,
    )
  }

  async createPage(
    input: {
      spaceId?: number
      parentId?: number | null
      title: string
      markdown?: string
      position?: number
    },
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
    page: PageRef,
    change: { title?: string; markdown?: string; baseRev: number; updateSlug?: boolean },
    actor: Actor,
  ): Promise<Page> {
    const current = await this.writablePage(page.id)
    return this.pages.savePage(current.id, change, actor)
  }

  /** Needs write access where the page is and where it goes. */
  async movePage(
    page: PageRef,
    target: { spaceId?: number; parentId: number | null; position?: number },
  ): Promise<Page> {
    const current = await this.writablePage(page.id)
    const { position } = target
    if (target.parentId !== null) {
      const parent = await this.readablePage(target.parentId)
      await this.requireWrite(parent.spaceId)
      return this.pages.movePage(current.id, { parentId: parent.id, position })
    }
    const spaceId = target.spaceId ?? current.spaceId
    await this.requireWrite(spaceId)
    return this.pages.movePage(current.id, { spaceId, parentId: null, position })
  }

  /** The page's layout is part of writing it. */
  async setPageWidth(page: PageRef, width: PageWidth | null): Promise<Page> {
    const current = await this.writablePage(page.id)
    return this.pages.setPageWidth(current.id, width)
  }

  /** Deleting is part of writing. */
  async trashPage(page: PageRef): Promise<number> {
    const current = await this.writablePage(page.id)
    return this.pages.trashPage(current.id)
  }

  async restoreVersion(page: PageRef, versionId: number, actor: Actor): Promise<Page> {
    const current = await this.writablePage(page.id)
    return this.pages.restoreVersion(current.id, versionId, actor)
  }

  /** Brings a page back from the trash, in a space the login can write. */
  async restorePage(id: number): Promise<Page> {
    await this.writableTrashed(id)
    return this.pages.restorePage(id)
  }

  /** Deletes a page from the trash for good, in a space the login can write. */
  async purgePage(id: number): Promise<void> {
    await this.writableTrashed(id)
    await this.pages.purgePage(id)
  }

  /** Empties the trash of the spaces the login can write, and of no other. */
  async emptyTrash(): Promise<number> {
    return this.pages.emptyTrash(this.writable)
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

  /**
   * A page in the trash, or one that went with it, in a space the login can
   * write. Hidden and missing pages give the page service's own answer.
   */
  private async writableTrashed(id: number): Promise<void> {
    const page = await this.pages.getPage(id, { trashed: true }).catch(() => null)
    if (!page || !this.canRead(page.spaceId)) {
      throw new NotFoundError(`No page with id ${id} in the trash.`)
    }
    await this.requireWrite(page.spaceId)
  }

  private async requireWrite(spaceId: number): Promise<void> {
    const level = this.level(spaceId)
    if (level === 'write') return
    if (level === 'none') throw new NotFoundError(`No space with id ${spaceId}.`)
    const space = this.spaces.find(s => s.id === spaceId) ?? (await this.pages.getSpace(spaceId))
    throw new AccessError(
      `You can read "${space.name}", but not change it. ${this.askFor(spaceId)}`,
    )
  }

  /** Who can lift a refusal in a space: the login's user, or only the space's owner. */
  private askFor(spaceId: number): string {
    return levelFor(this.userAccess, spaceId) === 'write'
      ? this.who.ask
      : (this.who.askOwner ?? ASK_OWNER)
  }
}

/** The wiki as a person sees it in the browser: the spaces they own and are a member of. */
export async function userWiki(sql: Sql, pages: PageService, userId: number): Promise<GuardedWiki> {
  return GuardedWiki.open(pages, {
    access: await accessFor(sql, userId),
    userId,
    // Every user can create a space, and owns it.
    canCreateSpaces: true,
    ask: ASK_OWNER,
  })
}
