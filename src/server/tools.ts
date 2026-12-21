/**
 * The MCP tools: what an AI can read and change in the wiki.
 *
 * Every tool goes through the page service, like the browser app, so
 * conflicts, history, old addresses and the trash behave the same for an AI
 * as for you. They reach it only through the login's GuardedWiki, so no tool
 * can skip a permission check. The author is the login's name, fixed before
 * any tool runs.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { AccessError, type GuardedWiki } from './access.ts'
import type { Config } from './config.ts'
import type { Sql } from './db.ts'
import { type EventInput, recordEvent } from './events.ts'
import { errorMessage, log } from './log.ts'
import { type Actor, ConflictError, InvalidError, NotFoundError, type Page } from './pages.ts'
import { indexStatus, type SearchResult } from './search.ts'
import { appendToSection, headingTree } from './sections.ts'
import { slugify } from './slug.ts'

export const INSTRUCTIONS = `Athena is a wiki you can read and write for your user. You reach what they
can reach, or less if they limited you. They and the people they share spaces
with read what you write, and every change you make is kept in the page history
under your name.

Structure: spaces (such as "work") contain pages, and pages contain subpages. A
page's path is the space slug followed by the page slugs, such as
work/servers/dns. Tools also accept a /p/... address, a full URL or a page id,
and old paths of moved or renamed pages keep working.

Working order:
  1. search_knowledge to find pages, or list_spaces and list_pages to browse
  2. get_page_structure for the outline of a long page, get_page for its text
  3. answer, or write

Search is only for finding pages. Load a page with get_page before quoting or
editing it.

Writing:
  - edit_page replaces one exact passage. Prefer it for corrections.
  - append_to_page adds text under a heading and leaves the rest untouched.
    Prefer it for adding facts.
  - update_page replaces a whole page and needs the rev from get_page, so you
    cannot overwrite changes you have not seen. On a conflict, read the page
    again and redo your change on the current text.
  - create_page needs a parent: a space slug or a page path. The path comes
    from the title, and titles may contain any characters.
  - rename_space renames a space your user owns. Its paths change with it, and
    the old ones keep working.
  - save_conversation files a summary of this conversation. capture_note drops
    an unsorted note into the Inbox for your user to file later.
  - delete_page moves a page and its subpages to the trash. Someone with write
    access to the space can restore it in the app; you cannot.
  - A code block in the language mermaid (\`\`\`mermaid) is shown as a diagram:
    flowcharts, sequence diagrams, Gantt charts and the other Mermaid types.
  - [TOC] on a line of its own shows a table of contents that updates itself.
    Never write one by hand.

Write plain Markdown. Do not add signatures or provenance notes: the history
records who changed what and when.`

/**
 * The instructions, with a section on what this login may do when it cannot
 * do everything: because its user limited it, or because the user can only
 * read some spaces. Spaces it cannot read are never named.
 */
export function instructionsFor(wiki: GuardedWiki): string {
  const writable = wiki.spacesBy('write')
  const readOnly = wiki.spacesBy('read')
  if (!readOnly.length && wiki.canCreateSpaces) return INSTRUCTIONS
  const names = (spaces: Array<{ name: string }>) => spaces.map(s => `"${s.name}"`).join(', ')
  const lines = ['Your access is limited:']
  if (writable.length) lines.push(`  - You can read and write in: ${names(writable)}.`)
  if (readOnly.length) lines.push(`  - You can only read: ${names(readOnly)}.`)
  if (!wiki.canWriteSomewhere)
    lines.push('  - You cannot change anything; the writing tools are off.')
  else if (!wiki.canCreateSpaces) lines.push('  - You cannot create spaces.')
  lines.push(
    'If a task needs more, tell your user: they can change what you may do in',
    'Athena under Settings → AI access.',
  )
  return `${INSTRUCTIONS}\n\n${lines.join('\n')}`
}

/**
 * What the tools work with. There is no page service here to call by mistake:
 * pages are reached through `wiki`, and `search` is bound to what it can read.
 */
export type ToolContext = {
  config: Config
  sql: Sql
  search: (query: string, limit: number) => Promise<SearchResult>
  wiki: GuardedWiki
  actor: Actor
  /** The user whose statistics the calls count in. */
  userId: number
}

/** What a tool adds to its activity log row. */
type EventDetail = Pick<
  EventInput,
  'pagePath' | 'query' | 'resultCount' | 'keywordHits' | 'bestSimilarity'
>

const pathArg = z
  .string()
  .min(1)
  .describe('Page path such as work/servers/dns. A /p/... address, URL or page id also works.')

const READ = { readOnlyHint: true, openWorldHint: false }
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
const OVERWRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false }

export function registerTools(
  server: McpServer,
  { config, sql, search, wiki, actor, userId }: ToolContext,
): void {
  /**
   * Register one tool. Handlers return plain data and may throw; this turns
   * the result into JSON text, an error into a tool error the AI can read and
   * act on, and records exactly one activity log row per call.
   */
  function tool<S extends z.ZodRawShape>(
    name: string,
    config: {
      title: string
      description: string
      inputSchema: S
      annotations: Record<string, boolean>
    },
    run: (args: z.infer<z.ZodObject<S>>, event: EventDetail) => Promise<unknown>,
  ): void {
    // A login that cannot write anywhere is not offered the writing tools. Only a
    // convenience: GuardedWiki is what refuses.
    if (!config.annotations.readOnlyHint && !wiki.canWriteSomewhere) return
    server.registerTool(name, config, (async (args: z.infer<z.ZodObject<S>>) => {
      const started = performance.now()
      const event: EventDetail = {}
      const path = (args as { path?: unknown }).path
      if (typeof path === 'string') event.pagePath = path
      const finish = (ok: boolean, error?: string) =>
        recordEvent(sql, {
          userId,
          actor: actor.name,
          tool: name,
          ...event,
          durationMs: Math.round(performance.now() - started),
          ok,
          error: error ?? null,
        })
      try {
        const result = await run(args, event)
        if (event.resultCount === undefined && Array.isArray(result)) {
          event.resultCount = result.length
        }
        await finish(true)
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
      } catch (error) {
        // An unexpected error may carry database details, which are for the log only.
        const expected = isExpected(error)
        const message = expected ? explain(error) : 'Something went wrong on the server.'
        if (!expected) log.error('tool failed', { tool: name, error: errorMessage(error) })
        await finish(false, message)
        return { content: [{ type: 'text', text: message }], isError: true }
      }
    }) as never)
  }

  // ── Lookups ─────────────────────────────────────────────────────────────

  async function findPage(input: string): Promise<Page> {
    const found = await wiki.resolve(input)
    if (found?.kind === 'page') return found.page
    if (found?.kind === 'space') {
      throw new InvalidError(
        `"${input}" is a space, not a page. list_pages with space "${found.space.slug}" shows its pages.`,
      )
    }
    throw new NotFoundError(`No page at "${input}". Find it with search_knowledge or list_pages.`)
  }

  /** A space slug or a page path, as the place for a new or moved page. */
  async function findParent(input: string): Promise<{ spaceId: number; parentId: number | null }> {
    const found = await wiki.resolve(input)
    if (found?.kind === 'space') return { spaceId: found.space.id, parentId: null }
    if (found?.kind === 'page') return { spaceId: found.page.spaceId, parentId: found.page.id }
    throw new NotFoundError(
      `No space or page at "${input}". list_spaces shows the spaces, create_space makes one.`,
    )
  }

  const written = (page: Page) => ({
    id: page.id,
    path: page.path,
    title: page.title,
    rev: page.rev,
    url: `${config.PUBLIC_URL}/p/${page.path}`,
  })

  // ── Reading ─────────────────────────────────────────────────────────────

  tool(
    'search_knowledge',
    {
      title: 'Search the wiki',
      description:
        'Search the wiki by keyword and by meaning, merged into one ranked list. Each hit has ' +
        'the page path, the headings above the matching passage and a snippet. Load the page ' +
        'with get_page before answering from it.',
      inputSchema: {
        query: z.string().min(1).describe('What to look for, in words or as a question'),
        limit: z.number().int().min(1).max(20).default(8).describe('Maximum hits'),
      },
      annotations: READ,
    },
    async ({ query, limit }, event) => {
      event.query = query
      const result = await search(query.trim(), limit)
      event.resultCount = result.hits.length
      event.keywordHits = result.keywordHits
      event.bestSimilarity = result.bestSimilarity
      return result.hits.map(hit => ({
        path: hit.path,
        title: hit.title,
        headings: hit.headings,
        snippet: hit.snippet,
        match: hit.match,
      }))
    },
  )

  tool(
    'list_spaces',
    {
      title: 'List spaces',
      description: 'The spaces of the wiki, the top level of its tree, with their page counts.',
      inputSchema: {},
      annotations: READ,
    },
    async () => {
      const [spaces, all] = await Promise.all([wiki.listSpaces(), wiki.listPages()])
      return spaces.map(space => ({
        name: space.name,
        slug: space.slug,
        pages: all.filter(page => page.spaceId === space.id).length,
      }))
    },
  )

  tool(
    'list_pages',
    {
      title: 'List pages',
      description:
        'Pages in tree order with path, title, rev and last change. Give a space slug for one ' +
        'space, or a page path for the pages below it. Without it, lists the whole wiki.',
      inputSchema: {
        space: z.string().optional().describe('Space slug or page path, such as work'),
      },
      annotations: READ,
    },
    async ({ space }, event) => {
      let list = await wiki.listPages()
      if (space) {
        event.pagePath = space
        const found = await wiki.resolve(space)
        if (found?.kind === 'space') list = list.filter(p => p.spaceId === found.space.id)
        else if (found?.kind === 'page')
          list = list.filter(p => p.path.startsWith(`${found.page.path}/`))
        else
          throw new NotFoundError(`No space or page at "${space}". list_spaces shows the spaces.`)
      }
      return list.map(p => ({
        path: p.path,
        title: p.title,
        rev: p.rev,
        updatedAt: p.updatedAt,
        updatedBy: p.updatedBy,
      }))
    },
  )

  tool(
    'get_page',
    {
      title: 'Read a page',
      description:
        'The full Markdown of a page with its rev. This is the authoritative text. Pass the rev ' +
        'to update_page if you replace the page.',
      inputSchema: { path: pathArg },
      annotations: READ,
    },
    async ({ path }, event) => {
      const page = await findPage(path)
      event.pagePath = page.path
      return {
        id: page.id,
        path: page.path,
        title: page.title,
        rev: page.rev,
        markdown: page.markdown,
        updatedAt: page.updatedAt,
        updatedBy: page.updatedBy,
      }
    },
  )

  tool(
    'get_page_structure',
    {
      title: 'Outline a page',
      description:
        'The headings of a page and its length, without the text. Use it to find where new ' +
        'content belongs before loading or editing a long page.',
      inputSchema: { path: pathArg },
      annotations: READ,
    },
    async ({ path }, event) => {
      const page = await findPage(path)
      event.pagePath = page.path
      return {
        id: page.id,
        path: page.path,
        title: page.title,
        rev: page.rev,
        characters: page.markdown.length,
        headings: headingTree(page.markdown),
      }
    },
  )

  tool(
    'get_page_history',
    {
      title: 'Page history',
      description:
        'Versions of a page, newest first, with who made each one (you, or an AI by name) and ' +
        'when. restore_page_version brings an old version back.',
      inputSchema: { path: pathArg },
      annotations: READ,
    },
    async ({ path }, event) => {
      const page = await findPage(path)
      event.pagePath = page.path
      const versions = await wiki.listVersions(page)
      event.resultCount = versions.length
      return {
        path: page.path,
        rev: page.rev,
        versions: versions.slice(0, 50).map(v => ({
          versionId: v.id,
          rev: v.rev,
          title: v.title,
          author: v.author,
          authorKind: v.authorKind,
          action: v.action,
          createdAt: v.createdAt,
          updatedAt: v.updatedAt,
        })),
        ...(versions.length > 50 ? { olderVersionsNotShown: versions.length - 50 } : {}),
      }
    },
  )

  tool(
    'get_wiki_stats',
    {
      title: 'Wiki statistics',
      description:
        'Size and shape of the wiki: pages per space, the largest pages, pages not changed for ' +
        'a long time and the state of the search index. Useful for finding what is missing or stale.',
      inputSchema: {
        stale_days: z
          .number()
          .int()
          .min(1)
          .default(180)
          .describe('A page unchanged for this many days counts as stale'),
      },
      annotations: READ,
    },
    async ({ stale_days }) => {
      const [spaces, all, sizes, [trash], index] = await Promise.all([
        wiki.listSpaces(),
        wiki.listPages(),
        sql`
          SELECT id, length(markdown)::int AS characters FROM pages
          WHERE deleted_at IS NULL AND space_id = ANY(${wiki.readable}::int[])
          ORDER BY characters DESC LIMIT 10
        `,
        sql`
          SELECT count(*)::int AS pages FROM pages
          WHERE deleted_at IS NOT NULL AND trashed_with = id
            AND space_id = ANY(${wiki.readable}::int[])
        `,
        indexStatus(sql, wiki.readable),
      ])
      const byId = new Map(all.map(page => [page.id, page]))
      const cutoff = Date.now() - stale_days * 86_400_000
      return {
        pages: all.length,
        spaces: spaces.map(space => ({
          slug: space.slug,
          name: space.name,
          pages: all.filter(page => page.spaceId === space.id).length,
        })),
        largestPages: sizes.map(row => ({
          path: byId.get(row.id)?.path,
          characters: row.characters,
        })),
        staleDays: stale_days,
        stalePages: all
          .filter(page => Date.parse(page.updatedAt) < cutoff)
          .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt))
          .slice(0, 20)
          .map(page => ({ path: page.path, updatedAt: page.updatedAt, updatedBy: page.updatedBy })),
        pagesInTrash: trash!.pages,
        searchIndex: index,
      }
    },
  )

  // ── Writing ─────────────────────────────────────────────────────────────

  if (wiki.canCreateSpaces)
    tool(
      'create_space',
      {
        title: 'Create a space',
        description:
          'Create a space, a new top-level area of the wiki. Check list_spaces first: most ' +
          'content belongs in an existing space.',
        inputSchema: { name: z.string().min(1).describe('Name, such as Home Lab') },
        annotations: WRITE,
      },
      async ({ name }, event) => {
        const space = await wiki.createSpace(name)
        event.pagePath = space.slug
        return { name: space.name, slug: space.slug }
      },
    )

  tool(
    'rename_space',
    {
      title: 'Rename a space',
      description:
        'Give a space a new name. Its slug follows the name, so paths in it change; the old ' +
        'ones keep working. Only for spaces your user owns.',
      inputSchema: {
        space: z.string().min(1).describe('Space slug, such as work'),
        name: z.string().min(1).describe('New name, such as Home Lab'),
      },
      annotations: WRITE,
    },
    async ({ space, name }, event) => {
      const found = await wiki.resolve(space)
      if (found?.kind !== 'space') {
        throw new NotFoundError(`No space at "${space}". list_spaces shows the spaces.`)
      }
      const renamed = await wiki.renameSpace(found.space.id, name)
      event.pagePath = renamed.slug
      return { name: renamed.name, slug: renamed.slug, previousSlug: found.space.slug }
    },
  )

  tool(
    'create_page',
    {
      title: 'Create a page',
      description:
        'Create a page under a space or under another page. The path comes from the title, ' +
        'so "DNS Setup" under work/servers becomes work/servers/dns-setup.',
      inputSchema: {
        parent: z.string().min(1).describe('Space slug (work) or page path (work/servers)'),
        title: z.string().min(1).describe('Title; may contain any characters'),
        content: z.string().describe('Markdown body, without the title as a heading'),
      },
      annotations: WRITE,
    },
    async ({ parent, title, content }, event) => {
      const place = await findParent(parent)
      const page = await wiki.createPage({ ...place, title, markdown: content }, actor)
      event.pagePath = page.path
      return written(page)
    },
  )

  tool(
    'edit_page',
    {
      title: 'Edit a passage',
      description:
        'Replace one exact passage of a page. old_text must appear exactly once in the current ' +
        'Markdown from get_page, including whitespace and Markdown syntax; add surrounding ' +
        'words if it appears more than once. Use an empty new_text to delete the passage.',
      inputSchema: {
        path: pathArg,
        old_text: z.string().min(1).describe('The exact text to replace'),
        new_text: z.string().describe('What replaces it'),
      },
      annotations: WRITE,
    },
    async ({ path, old_text, new_text }, event) => {
      const page = await findPage(path)
      event.pagePath = page.path
      const count = page.markdown.split(old_text).length - 1
      if (count === 0) {
        throw new InvalidError(
          `old_text was not found in ${page.path}. It must match the current Markdown exactly; ` +
            'read the page again with get_page.',
        )
      }
      if (count > 1) {
        throw new InvalidError(
          `old_text appears ${count} times in ${page.path}. Include more surrounding text so it ` +
            'matches exactly one place.',
        )
      }
      const at = page.markdown.indexOf(old_text)
      const markdown =
        page.markdown.slice(0, at) + new_text + page.markdown.slice(at + old_text.length)
      return written(await save(page, { markdown }))
    },
  )

  tool(
    'append_to_page',
    {
      title: 'Append to a page',
      description:
        'Add Markdown at the end of the section under a heading, creating the heading at the ' +
        'end of the page if it does not exist. The rest of the page stays untouched, so prefer ' +
        'this to update_page for adding information.',
      inputSchema: {
        path: pathArg,
        heading: z.string().min(1).describe('Heading text, such as Configuration'),
        content: z.string().min(1).describe('Markdown to add'),
        level: z.number().int().min(1).max(6).default(2).describe('Level if the heading is new'),
      },
      annotations: WRITE,
    },
    async ({ path, heading, content, level }, event) => {
      const page = await findPage(path)
      event.pagePath = page.path
      const result = appendToSection(page.markdown, heading, content, level)
      return {
        ...written(await save(page, { markdown: result.markdown })),
        createdHeading: result.createdHeading,
      }
    },
  )

  tool(
    'update_page',
    {
      title: 'Replace a page',
      description:
        'Replace the whole Markdown of a page, and optionally its title (a new title also ' +
        'changes the path; the old one keeps working). Needs the rev from get_page: if the page ' +
        'changed since, nothing is saved. For smaller changes use edit_page or append_to_page.',
      inputSchema: {
        path: pathArg,
        content: z.string().describe('The complete new Markdown'),
        rev: z.number().int().describe('The rev from get_page that this content is based on'),
        title: z.string().min(1).optional().describe('New title, if it should change'),
      },
      annotations: OVERWRITE,
    },
    async ({ path, content, rev, title }, event) => {
      const page = await findPage(path)
      event.pagePath = page.path
      return written(await save(page, { markdown: content, title }, rev))
    },
  )

  tool(
    'move_page',
    {
      title: 'Move or rename a page',
      description:
        'Move a page with its subpages under another page or to the top of a space, and ' +
        'optionally give it a new title. Old paths keep working.',
      inputSchema: {
        path: pathArg,
        new_parent: z.string().min(1).describe('Space slug or page path to move it under'),
        title: z.string().min(1).optional().describe('New title, if it should change'),
      },
      annotations: WRITE,
    },
    async ({ path, new_parent, title }, event) => {
      const page = await findPage(path)
      const place = await findParent(new_parent)
      let moved = await wiki.movePage(page, place)
      if (title !== undefined) moved = await save(moved, { title })
      event.pagePath = moved.path
      return { ...written(moved), previousPath: page.path }
    },
  )

  tool(
    'delete_page',
    {
      title: 'Delete a page',
      description:
        'Move a page and its subpages to the trash. Someone with write access to the space can ' +
        'restore it in the app; you cannot undo this yourself.',
      inputSchema: { path: pathArg },
      annotations: OVERWRITE,
    },
    async ({ path }, event) => {
      const page = await findPage(path)
      event.pagePath = page.path
      const count = await wiki.trashPage(page)
      return {
        path: page.path,
        trashedPages: count,
        note: 'In the trash. Someone with write access to the space can restore it in the app.',
      }
    },
  )

  tool(
    'restore_page_version',
    {
      title: 'Restore an old version',
      description:
        'Make an older version of a page current again, as a new version; nothing is lost. ' +
        'Version ids come from get_page_history.',
      inputSchema: {
        path: pathArg,
        version_id: z.number().int().describe('versionId from get_page_history'),
      },
      annotations: WRITE,
    },
    async ({ path, version_id }, event) => {
      const page = await findPage(path)
      const restored = await wiki.restoreVersion(page, version_id, actor)
      event.pagePath = restored.path
      return written(restored)
    },
  )

  tool(
    'save_conversation',
    {
      title: 'Save this conversation',
      description:
        'File this conversation in the Conversations space, in a folder for the current month. ' +
        'Write a summary worth reading later, with decisions and open questions, not a raw ' +
        'transcript.',
      inputSchema: {
        title: z.string().min(1).describe('What the conversation was about'),
        content: z.string().min(1).describe('Markdown summary'),
      },
      annotations: WRITE,
    },
    async ({ title, content }, event) => {
      const space = await wiki.ensureSpace('Conversations')
      const month = currentMonth(config.TZ)
      const found = await wiki.resolve(`${space.slug}/${slugify(month)}`)
      const folder =
        found?.kind === 'page' && found.page.spaceId === space.id && !found.redirect
          ? found.page
          : await wiki.createPage({ spaceId: space.id, title: month }, actor)
      const page = await wiki.createPage({ parentId: folder.id, title, markdown: content }, actor)
      event.pagePath = page.path
      return written(page)
    },
  )

  tool(
    'capture_note',
    {
      title: 'Capture a note',
      description:
        'Drop a note into the Inbox space for your user to file later. Use it when the right ' +
        'place for something is not clear yet.',
      inputSchema: {
        title: z.string().min(1).describe('Short title'),
        content: z.string().min(1).describe('Markdown body'),
      },
      annotations: WRITE,
    },
    async ({ title, content }, event) => {
      const space = await wiki.ensureSpace('Inbox')
      const page = await wiki.createPage({ spaceId: space.id, title, markdown: content }, actor)
      event.pagePath = page.path
      return written(page)
    },
  )

  /**
   * Save based on the rev the caller read. For edit_page and append_to_page
   * that is the rev just loaded, so a change in between is caught, not lost.
   */
  async function save(
    page: Page,
    change: { markdown?: string; title?: string },
    baseRev = page.rev,
  ): Promise<Page> {
    try {
      return await wiki.savePage(
        page,
        { ...change, baseRev, updateSlug: change.title !== undefined },
        actor,
      )
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error
      const current = error.current
      throw new InvalidError(
        `Nothing was saved: ${current.path} is at rev ${current.rev} (last changed by ` +
          `${current.updatedBy}), not rev ${baseRev}. Read it again with get_page and redo ` +
          'your change on the current text.',
      )
    }
  }
}

/** `2026-12` in the wiki's time zone, the folder name for saved conversations. */
function currentMonth(timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now)
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}`
}

function isExpected(error: unknown): boolean {
  return (
    error instanceof NotFoundError ||
    error instanceof InvalidError ||
    error instanceof AccessError ||
    error instanceof ConflictError ||
    (error instanceof Error && error.name === 'NormalizeError')
  )
}

function explain(error: unknown): string {
  if (error instanceof Error && error.name === 'NormalizeError') {
    return `The Markdown was not saved: ${error.message}`
  }
  return errorMessage(error)
}
