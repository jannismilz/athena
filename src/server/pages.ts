/**
 * The page service: the only code that writes spaces and pages.
 *
 * The browser API and the MCP tools both call it, so conflicts, history,
 * old addresses and the trash behave the same for you and for an AI.
 */

import type postgres from 'postgres'
import type { Sql } from './db.ts'
import { pathSegments, slugify, uniqueSlug } from './slug.ts'

/** Who made a change, as the history shows it. A user's name is their username. */
export type Actor = { name: string; kind: 'human' | 'ai' }

/** `ownerId` is the user who manages the space: its name, its members and its owner. */
export type Space = { id: number; name: string; slug: string; position: number; ownerId: number }

export type PageSummary = {
  id: number
  spaceId: number
  parentId: number | null
  position: number
  title: string
  slug: string
  /** Without the `/p/` prefix: `work/servers/dns`. */
  path: string
  rev: number
  updatedAt: string
  updatedBy: string
}

/** How wide a page's text is: the reading column, or all the room beside the outline. */
export type PageWidth = 'normal' | 'full'

export type Page = PageSummary & {
  markdown: string
  createdAt: string
  deletedAt: string | null
  /** The page's own width. `null` follows the reader's setting. */
  width: PageWidth | null
}

export type VersionSummary = {
  id: number
  pageId: number
  rev: number
  title: string
  author: string
  authorKind: Actor['kind']
  action: 'create' | 'edit' | 'restore' | 'conflict'
  createdAt: string
  updatedAt: string
}

export type Version = VersionSummary & { markdown: string }

export type TrashItem = {
  id: number
  spaceId: number
  title: string
  path: string
  spaceName: string
  deletedAt: string
  subpages: number
}

export type Resolved =
  | { kind: 'page'; page: Page; redirect?: string }
  | { kind: 'space'; space: Space; redirect?: string }

export class NotFoundError extends Error {}
/** The request makes no sense for the current state, such as moving a page into itself. */
export class InvalidError extends Error {}
/** The page changed since the caller read it. Carries the current page. */
export class ConflictError extends Error {
  constructor(readonly current: Page) {
    super(`The page changed since revision you started from. It is now at rev ${current.rev}.`)
  }
}

/** Your edits merge into one version until a pause this long. */
const MERGE_WINDOW = '10 minutes'
/**
 * Normalizing takes time that grows faster than the text: about 0.3 s for 30 KB
 * and 2 s for 120 KB, during which the server answers nothing else.
 */
export const MAX_MARKDOWN_CHARS = 200_000

/** Your typing is indexed once you pause this long. AI writes are indexed at once. */
const HUMAN_INDEX_DELAY_MS = 10_000

type Row = postgres.Row
type Tx = postgres.TransactionSql

type Normalize = (markdown: string) => string

const iso = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : String(value ?? '')

const toSpace = (row: Row): Space => ({
  id: row.id,
  name: row.name,
  slug: row.slug,
  position: row.position,
  ownerId: row.owner_id,
})

const toVersion = (row: Row): VersionSummary => ({
  id: Number(row.id),
  pageId: row.page_id,
  rev: row.rev,
  title: row.title,
  author: row.author,
  authorKind: row.author_kind,
  action: row.action,
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
})

const PAGE_COLUMNS = 'id, space_id, parent_id, position, title, slug, rev, updated_at, updated_by'

export class PageService {
  private readonly normalize: Normalize

  constructor(
    private readonly sql: Sql,
    options: { normalize: Normalize },
  ) {
    this.normalize = options.normalize
  }

  private normalizeChecked(markdown: string): string {
    if (markdown.length > MAX_MARKDOWN_CHARS) {
      throw new InvalidError(
        `A page can be at most ${MAX_MARKDOWN_CHARS} characters. Split it into subpages.`,
      )
    }
    try {
      return this.normalize(markdown)
    } catch (error) {
      if (error instanceof RangeError) throw new InvalidError('The page is nested too deeply.')
      throw error
    }
  }

  // ── Spaces ──────────────────────────────────────────────────────────────

  async listSpaces(): Promise<Space[]> {
    const rows = await this.sql`SELECT * FROM spaces ORDER BY position, id`
    return rows.map(toSpace)
  }

  async getSpace(id: number): Promise<Space> {
    const [row] = await this.sql`SELECT * FROM spaces WHERE id = ${id}`
    if (!row) throw new NotFoundError(`No space with id ${id}.`)
    return toSpace(row)
  }

  /** The owner is required, so no caller can make a space that belongs to nobody. */
  async createSpace(name: string, ownerId: number): Promise<Space> {
    const clean = cleanTitle(name)
    return this.sql.begin(async tx => {
      await lockStructure(tx)
      const taken = new Set((await tx`SELECT slug FROM spaces`).map(r => r.slug as string))
      const [row] = await tx`
        INSERT INTO spaces (name, slug, position, owner_id)
        VALUES (${clean}, ${uniqueSlug(slugify(clean), taken)},
                (SELECT coalesce(max(position) + 1, 0) FROM spaces), ${ownerId})
        RETURNING *
      `
      return toSpace(row!)
    }) as Promise<Space>
  }

  /** Rename. The old address keeps working. */
  async updateSpace(id: number, change: { name?: string }): Promise<Space> {
    await this.sql.begin(async tx => {
      await lockStructure(tx)
      const [space] = await tx`SELECT * FROM spaces WHERE id = ${id}`
      if (!space) throw new NotFoundError(`No space with id ${id}.`)

      if (change.name !== undefined) {
        const name = cleanTitle(change.name)
        const taken = new Set(
          (await tx`SELECT slug FROM spaces WHERE id <> ${id}`).map(r => r.slug as string),
        )
        const slug = uniqueSlug(slugify(name), taken)
        await tx`UPDATE spaces SET name = ${name}, slug = ${slug} WHERE id = ${id}`
        if (slug !== space.slug) await addAlias(tx, space.slug, { spaceId: id })
      }
    })
    return this.getSpace(id)
  }

  /** Only an empty space can go, trash included, so nothing is lost by accident. */
  async deleteSpace(id: number): Promise<void> {
    await this.sql.begin(async tx => {
      await lockStructure(tx)
      const [counts] = await tx`
        SELECT count(*) FILTER (WHERE deleted_at IS NULL)::int AS live,
               count(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS trashed
        FROM pages WHERE space_id = ${id}
      `
      if (counts!.live > 0) throw new InvalidError('Only an empty space can be deleted.')
      if (counts!.trashed > 0) {
        throw new InvalidError('This space still has pages in the trash. Empty the trash first.')
      }
      const deleted = await tx`DELETE FROM spaces WHERE id = ${id} RETURNING id`
      if (!deleted.length) throw new NotFoundError(`No space with id ${id}.`)
    })
  }

  // ── Reading ─────────────────────────────────────────────────────────────

  /** Live pages in tree order, without their Markdown. Optionally one space only. */
  async listPages(spaceId?: number): Promise<PageSummary[]> {
    const rows = await this.sql.unsafe(
      `SELECT ${PAGE_COLUMNS} FROM pages WHERE deleted_at IS NULL
       ${spaceId === undefined ? '' : 'AND space_id = $1'}
       ORDER BY space_id, position, id`,
      spaceId === undefined ? [] : [spaceId],
    )
    const spaces = new Map((await this.listSpaces()).map(s => [s.id, s.slug]))
    const byId = new Map(rows.map(r => [r.id as number, r]))
    // Ancestors of a listed page are always live and in the same space, so
    // they are in the same result.
    const pathOf = (row: Row): string => {
      const parts: string[] = []
      for (let at: Row | undefined = row; at; at = byId.get(at.parent_id)) parts.unshift(at.slug)
      return [spaces.get(row.space_id), ...parts].join('/')
    }
    // Depth first, so the list reads like the tree in the sidebar.
    const children = new Map<number | null, Row[]>()
    for (const row of rows)
      children.set(row.parent_id, [...(children.get(row.parent_id) ?? []), row])
    const ordered: PageSummary[] = []
    const visit = (row: Row) => {
      ordered.push(toSummary(row, pathOf(row)))
      for (const child of children.get(row.id) ?? []) visit(child)
    }
    for (const row of children.get(null) ?? []) visit(row)
    return ordered
  }

  async getPage(id: number, options: { trashed?: boolean } = {}): Promise<Page> {
    const [row] = await this.sql`SELECT * FROM pages WHERE id = ${id}`
    if (!row || (row.deleted_at && !options.trashed))
      throw new NotFoundError(`No page with id ${id}.`)
    return {
      ...toSummary(row, await this.pathOf(id)),
      markdown: row.markdown,
      createdAt: iso(row.created_at),
      deletedAt: row.deleted_at ? iso(row.deleted_at) : null,
      width: row.width ?? null,
    }
  }

  /**
   * Find a page or space by what a caller typed: `work/servers/dns`, `/p/work/servers/dns`,
   * a full URL, or a page id. Old addresses resolve with `redirect` set to the current path.
   */
  async resolve(input: string): Promise<Resolved | null> {
    const trimmed = input.trim()
    if (/^\d+$/.test(trimmed)) {
      const page = await this.getPage(Number(trimmed)).catch(() => null)
      return page ? { kind: 'page', page } : null
    }
    const segments = pathSegments(trimmed)
    if (!segments.length) return null

    const live = await this.findLive(segments)
    if (live) return live

    // The longest old address that is a prefix of this one decides where it went.
    for (let length = segments.length; length > 0; length--) {
      const [alias] = await this.sql`
        SELECT * FROM path_aliases WHERE path = ${segments.slice(0, length).join('/')}
      `
      if (!alias) continue
      let target: string | null = null
      if (alias.space_id) target = (await this.getSpace(alias.space_id)).slug
      else
        target = await this.getPage(alias.page_id).then(
          p => p.path,
          () => null,
        )
      if (!target) continue
      const moved = [...target.split('/'), ...segments.slice(length)]
      const found = await this.findLive(moved)
      if (found) return { ...found, redirect: moved.join('/') }
    }
    return null
  }

  private async findLive(segments: string[]): Promise<Resolved | null> {
    const [spaceSlug, ...rest] = segments
    const [space] = await this.sql`SELECT * FROM spaces WHERE slug = ${spaceSlug!}`
    if (!space) return null
    if (!rest.length) return { kind: 'space', space: toSpace(space) }

    let parentId: number | null = null
    for (const slug of rest) {
      const rows: Row[] = await this.sql`
        SELECT id FROM pages
        WHERE space_id = ${space.id} AND parent_id IS NOT DISTINCT FROM ${parentId}
          AND slug = ${slug} AND deleted_at IS NULL
      `
      if (!rows[0]) return null
      parentId = rows[0].id as number
    }
    return { kind: 'page', page: await this.getPage(parentId!) }
  }

  private async pathOf(id: number, sql: Sql | Tx = this.sql): Promise<string> {
    const [row] = await sql`
      WITH RECURSIVE up AS (
        SELECT id, parent_id, slug, space_id, 0 AS depth FROM pages WHERE id = ${id}
        UNION ALL
        SELECT p.id, p.parent_id, p.slug, p.space_id, up.depth + 1
        FROM pages p JOIN up ON p.id = up.parent_id
      )
      SELECT s.slug || '/' || string_agg(up.slug, '/' ORDER BY up.depth DESC) AS path
      FROM up JOIN spaces s ON s.id = (SELECT space_id FROM pages WHERE id = ${id})
      GROUP BY s.slug
    `
    return String(row?.path ?? '')
  }

  // ── Writing ─────────────────────────────────────────────────────────────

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
    const title = cleanTitle(input.title)
    const markdown = this.normalizeChecked(input.markdown ?? '')
    const id = await this.sql.begin(async tx => {
      await lockStructure(tx)
      const parentId = input.parentId ?? null
      let spaceId = input.spaceId
      if (parentId !== null) {
        const [parent] =
          await tx`SELECT space_id FROM pages WHERE id = ${parentId} AND deleted_at IS NULL`
        if (!parent) throw new NotFoundError(`No page with id ${parentId}.`)
        spaceId = parent.space_id
      }
      if (spaceId === undefined)
        throw new InvalidError('A new page needs a space or a parent page.')
      const [space] = await tx`SELECT id FROM spaces WHERE id = ${spaceId}`
      if (!space) throw new NotFoundError(`No space with id ${spaceId}.`)

      const siblings = await liveChildren(tx, spaceId, parentId)
      const [row] = await tx`
        INSERT INTO pages (space_id, parent_id, position, title, slug, markdown, updated_by, index_after)
        VALUES (${spaceId}, ${parentId}, ${siblings.length}, ${title},
                ${uniqueSlug(slugify(title), new Set(siblings.map(s => s.slug)))}, ${markdown},
                ${actor.name}, ${indexAfter(actor)})
        RETURNING id
      `
      const newId = row!.id as number
      if (input.position !== undefined) {
        await renumber(
          tx,
          insertAt(
            siblings.map(s => s.id),
            newId,
            input.position,
          ),
        )
      }
      await tx`
        INSERT INTO page_versions (page_id, rev, title, markdown, author, author_kind, action)
        VALUES (${newId}, 1, ${title}, ${markdown}, ${actor.name}, ${actor.kind}, 'create')
      `
      return newId
    })
    return this.getPage(id as number)
  }

  /**
   * Change the title and Markdown of a page.
   *
   * `baseRev` is the revision the caller started from. If the page moved on
   * since, nothing is saved, the refused text is kept in the history, and a
   * ConflictError carries the current page. `updateSlug` also moves the address
   * to match the title; the editor sets it when you leave the title field.
   */
  async savePage(
    id: number,
    change: { title?: string; markdown?: string; baseRev: number; updateSlug?: boolean },
    actor: Actor,
  ): Promise<Page> {
    const markdown =
      change.markdown === undefined ? undefined : this.normalizeChecked(change.markdown)
    const title = change.title === undefined ? undefined : cleanTitle(change.title)

    const conflict = await this.sql.begin(async tx => {
      await lockStructure(tx)
      const page = await lockPage(tx, id)
      if (page.rev !== change.baseRev) {
        const changed =
          (markdown !== undefined && markdown !== page.markdown) ||
          (title !== undefined && title !== page.title)
        if (changed) {
          await tx`
            INSERT INTO page_versions (page_id, rev, title, markdown, author, author_kind, action)
            VALUES (${id}, ${page.rev}, ${title ?? page.title}, ${markdown ?? page.markdown},
                    ${actor.name}, ${actor.kind}, 'conflict')
          `
        }
        return true
      }
      await this.write(tx, page, { title, markdown, updateSlug: change.updateSlug }, actor, 'edit')
      return false
    })
    if (conflict) throw new ConflictError(await this.getPage(id))
    return this.getPage(id)
  }

  /** Put an older version back as a new version. Never merged with your typing. */
  async restoreVersion(pageId: number, versionId: number, actor: Actor): Promise<Page> {
    await this.sql.begin(async tx => {
      await lockStructure(tx)
      const page = await lockPage(tx, pageId)
      const [version] = await tx`
        SELECT title, markdown FROM page_versions WHERE id = ${versionId} AND page_id = ${pageId}
      `
      if (!version) throw new NotFoundError(`Page ${pageId} has no version ${versionId}.`)
      await this.write(
        tx,
        page,
        { title: version.title, markdown: version.markdown, updateSlug: true },
        actor,
        'restore',
      )
    })
    return this.getPage(pageId)
  }

  private async write(
    tx: Tx,
    page: Row,
    change: { title: string | undefined; markdown: string | undefined; updateSlug?: boolean },
    actor: Actor,
    action: 'edit' | 'restore',
  ): Promise<void> {
    const title = change.title ?? page.title
    const markdown = change.markdown ?? page.markdown

    if (change.updateSlug) {
      const siblings = await liveChildren(tx, page.space_id, page.parent_id)
      const taken = new Set(siblings.filter(s => s.id !== page.id).map(s => s.slug))
      const slug = uniqueSlug(slugify(title), taken)
      if (slug !== page.slug) {
        await addAlias(tx, await this.pathOf(page.id, tx), { pageId: page.id })
        await tx`UPDATE pages SET slug = ${slug} WHERE id = ${page.id}`
      }
    }

    if (title === page.title && markdown === page.markdown) return
    const rev = page.rev + 1
    await tx`
      UPDATE pages
      SET title = ${title}, markdown = ${markdown}, rev = ${rev}, updated_at = now(),
          updated_by = ${actor.name}, index_after = ${indexAfter(actor)}
      WHERE id = ${page.id}
    `

    if (action === 'edit' && actor.kind === 'human') {
      const merged = await tx`
        UPDATE page_versions SET rev = ${rev}, title = ${title}, markdown = ${markdown}, updated_at = now()
        WHERE id = (SELECT id FROM page_versions WHERE page_id = ${page.id} ORDER BY id DESC LIMIT 1)
          AND author_kind = 'human' AND author = ${actor.name} AND action IN ('create', 'edit')
          AND updated_at > now() - ${MERGE_WINDOW}::interval
        RETURNING id
      `
      if (merged.length) {
        // You ended where you started: a version without a change only clutters the history.
        // Only an edit goes, never the create your first edits merge into. Refused saves never
        // were the page's text, so the version before is the one before them.
        await tx`
          DELETE FROM page_versions v
          WHERE v.id = ${merged[0]!.id} AND v.action = 'edit' AND EXISTS (
            SELECT 1 FROM (
              SELECT title, markdown FROM page_versions
              WHERE page_id = ${page.id} AND id < v.id AND action <> 'conflict'
              ORDER BY id DESC LIMIT 1
            ) before
            WHERE before.title = v.title AND before.markdown = v.markdown
          )
        `
        return
      }
    }
    await tx`
      INSERT INTO page_versions (page_id, rev, title, markdown, author, author_kind, action)
      VALUES (${page.id}, ${rev}, ${title}, ${markdown}, ${actor.name}, ${actor.kind}, ${action})
    `
  }

  /**
   * Move a page, with its subpages, under another parent or to the top of a
   * space, at `position` among its new siblings (default: last).
   */
  async movePage(
    id: number,
    target: { spaceId?: number; parentId: number | null; position?: number },
  ): Promise<Page> {
    await this.sql.begin(async tx => {
      await lockStructure(tx)
      const page = await lockPage(tx, id)
      let spaceId = target.spaceId ?? page.space_id
      if (target.parentId !== null) {
        const [parent] = await tx`
          SELECT space_id FROM pages WHERE id = ${target.parentId} AND deleted_at IS NULL
        `
        if (!parent) throw new NotFoundError(`No page with id ${target.parentId}.`)
        const subtree = await subtreeIds(tx, id)
        if (subtree.includes(target.parentId)) {
          throw new InvalidError('A page cannot move into itself or one of its subpages.')
        }
        spaceId = parent.space_id
      }
      const [space] = await tx`SELECT id FROM spaces WHERE id = ${spaceId}`
      if (!space) throw new NotFoundError(`No space with id ${spaceId}.`)

      const oldPath = await this.pathOf(id, tx)
      const siblings = (await liveChildren(tx, spaceId, target.parentId)).filter(s => s.id !== id)
      const slug = uniqueSlug(page.slug, new Set(siblings.map(s => s.slug)))

      await tx`
        UPDATE pages SET parent_id = ${target.parentId}, space_id = ${spaceId}, slug = ${slug}
        WHERE id = ${id}
      `
      if (spaceId !== page.space_id) {
        await tx`UPDATE pages SET space_id = ${spaceId} WHERE id = ANY(${await subtreeIds(tx, id)})`
      }
      await renumber(
        tx,
        insertAt(
          siblings.map(s => s.id),
          id,
          target.position ?? siblings.length,
        ),
      )
      if ((await this.pathOf(id, tx)) !== oldPath) await addAlias(tx, oldPath, { pageId: id })
    })
    return this.getPage(id)
  }

  /**
   * Set the page's own width, or `null` to follow each reader's setting. Layout, not text: the
   * rev, the history and who changed the page last stay as they were.
   */
  async setPageWidth(id: number, width: PageWidth | null): Promise<Page> {
    const updated = await this.sql`
      UPDATE pages SET width = ${width} WHERE id = ${id} AND deleted_at IS NULL RETURNING id
    `
    if (!updated.length) throw new NotFoundError(`No page with id ${id}.`)
    return this.getPage(id)
  }

  // ── Trash ───────────────────────────────────────────────────────────────

  /** Send a page and its subpages to the trash. Returns how many pages went. */
  async trashPage(id: number): Promise<number> {
    return this.sql.begin(async tx => {
      await lockStructure(tx)
      await lockPage(tx, id)
      const ids = await subtreeIds(tx, id, true)
      await tx`
        UPDATE pages SET deleted_at = now(), trashed_with = ${id}
        WHERE id = ANY(${ids}) AND deleted_at IS NULL
      `
      return ids.length
    }) as Promise<number>
  }

  /**
   * Bring a page back with every subpage that went with it. If its parent is
   * gone, it returns to the top of its space.
   */
  async restorePage(id: number): Promise<Page> {
    await this.sql.begin(async tx => {
      await lockStructure(tx)
      const [page] = await tx`SELECT * FROM pages WHERE id = ${id} FOR UPDATE`
      if (!page?.deleted_at) throw new NotFoundError(`No page with id ${id} in the trash.`)
      if (page.trashed_with !== id) {
        throw new InvalidError('This page went to the trash with a parent page. Restore that one.')
      }
      let parentId: number | null = page.parent_id
      if (parentId !== null) {
        const [parent] =
          await tx`SELECT id FROM pages WHERE id = ${parentId} AND deleted_at IS NULL`
        if (!parent) parentId = null
      }
      const siblings = await liveChildren(tx, page.space_id, parentId)
      const slug = uniqueSlug(page.slug, new Set(siblings.map(s => s.slug)))
      await tx`
        UPDATE pages SET parent_id = ${parentId}, slug = ${slug}, position = ${siblings.length}
        WHERE id = ${id}
      `
      await tx`
        UPDATE pages SET deleted_at = NULL, trashed_with = NULL
        WHERE trashed_with = ${id}
      `
    })
    return this.getPage(id)
  }

  /**
   * Pages deleted on their own in the given spaces, newest first. Their
   * subpages come back with them.
   */
  async listTrash(spaceIds: number[]): Promise<TrashItem[]> {
    const rows = await this.sql`
      SELECT p.id, p.space_id, p.title, p.deleted_at, s.name AS space_name,
             (SELECT count(*)::int FROM pages c WHERE c.trashed_with = p.id AND c.id <> p.id) AS subpages
      FROM pages p JOIN spaces s ON s.id = p.space_id
      WHERE p.deleted_at IS NOT NULL AND p.trashed_with = p.id AND p.space_id = ANY(${spaceIds}::int[])
      ORDER BY p.deleted_at DESC
    `
    return Promise.all(
      rows.map(async row => ({
        id: row.id,
        spaceId: row.space_id,
        title: row.title,
        path: await this.pathOf(row.id),
        spaceName: row.space_name,
        deletedAt: iso(row.deleted_at),
        subpages: row.subpages,
      })),
    )
  }

  /** Delete a page from the trash for good, with its subpages and history. */
  async purgePage(id: number): Promise<void> {
    const deleted = await this.sql`
      DELETE FROM pages WHERE id = ${id} AND deleted_at IS NOT NULL AND trashed_with = id
      RETURNING id
    `
    if (!deleted.length) throw new NotFoundError(`No page with id ${id} in the trash.`)
  }

  /** Deletes for good what is in the trash of the given spaces. */
  async emptyTrash(spaceIds: number[]): Promise<number> {
    const deleted = await this.sql`
      DELETE FROM pages WHERE deleted_at IS NOT NULL AND space_id = ANY(${spaceIds}::int[])
      RETURNING id
    `
    return deleted.length
  }

  // ── History ─────────────────────────────────────────────────────────────

  async listVersions(pageId: number): Promise<VersionSummary[]> {
    const rows = await this.sql`
      SELECT id, page_id, rev, title, author, author_kind, action, created_at, updated_at
      FROM page_versions WHERE page_id = ${pageId} ORDER BY id DESC
    `
    return rows.map(toVersion)
  }

  async getVersion(id: number): Promise<Version> {
    const [row] = await this.sql`SELECT * FROM page_versions WHERE id = ${id}`
    if (!row) throw new NotFoundError(`No version with id ${id}.`)
    return { ...toVersion(row), markdown: row.markdown }
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────

function toSummary(row: Row, path: string): PageSummary {
  return {
    id: row.id,
    spaceId: row.space_id,
    parentId: row.parent_id,
    position: row.position,
    title: row.title,
    slug: row.slug,
    path,
    rev: row.rev,
    updatedAt: iso(row.updated_at),
    updatedBy: row.updated_by,
  }
}

function cleanTitle(title: string): string {
  const clean = title.replace(/\s+/g, ' ').trim()
  if (!clean) throw new InvalidError('A title cannot be empty.')
  if (clean.length > 200) throw new InvalidError('A title can be at most 200 characters.')
  return clean
}

function indexAfter(actor: Actor) {
  return new Date(Date.now() + (actor.kind === 'ai' ? 0 : HUMAN_INDEX_DELAY_MS))
}

/**
 * Structural writes (slugs, parents, positions) take one lock, so two of them
 * can never pick the same slug or interleave a renumbering. A personal wiki
 * has too few writers for this to cost anything.
 */
async function lockStructure(tx: Tx): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(8274121)`
}

async function lockPage(tx: Tx, id: number): Promise<Row> {
  const [page] = await tx`SELECT * FROM pages WHERE id = ${id} AND deleted_at IS NULL FOR UPDATE`
  if (!page) throw new NotFoundError(`No page with id ${id}.`)
  return page
}

async function liveChildren(
  tx: Tx,
  spaceId: number,
  parentId: number | null,
): Promise<Array<{ id: number; slug: string }>> {
  const rows = await tx`
    SELECT id, slug FROM pages
    WHERE space_id = ${spaceId} AND parent_id IS NOT DISTINCT FROM ${parentId} AND deleted_at IS NULL
    ORDER BY position, id
  `
  return rows.map(r => ({ id: r.id as number, slug: r.slug as string }))
}

/** The page and all pages below it, optionally only those not in the trash. */
async function subtreeIds(tx: Tx, id: number, liveOnly = false): Promise<number[]> {
  const rows = await tx`
    WITH RECURSIVE down AS (
      SELECT id FROM pages WHERE id = ${id}
      UNION ALL
      SELECT p.id FROM pages p JOIN down ON p.parent_id = down.id
      WHERE ${!liveOnly} OR p.deleted_at IS NULL
    )
    SELECT id FROM down
  `
  return rows.map(r => r.id as number)
}

function insertAt(ids: number[], id: number, position: number): number[] {
  const rest = ids.filter(other => other !== id)
  const at = Math.max(0, Math.min(Math.trunc(position), rest.length))
  return [...rest.slice(0, at), id, ...rest.slice(at)]
}

async function renumber(tx: Tx, ids: number[]): Promise<void> {
  if (!ids.length) return
  await tx.unsafe(
    `UPDATE pages AS t SET position = o.position - 1
     FROM unnest($1::int[]) WITH ORDINALITY AS o(id, position) WHERE t.id = o.id`,
    [ids],
  )
}

async function addAlias(
  tx: Tx,
  path: string,
  target: { pageId: number } | { spaceId: number },
): Promise<void> {
  const pageId = 'pageId' in target ? target.pageId : null
  const spaceId = 'spaceId' in target ? target.spaceId : null
  await tx`
    INSERT INTO path_aliases (path, page_id, space_id) VALUES (${path}, ${pageId}, ${spaceId})
    ON CONFLICT (path) DO UPDATE
      SET page_id = excluded.page_id, space_id = excluded.space_id, created_at = now()
  `
}
