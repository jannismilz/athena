/**
 * What the command palette lists, and in which order. Pure, so the rules can be tested without
 * a browser: Palette.tsx only loads the data and draws the entries.
 */

import type { PageSummary, SearchHit, Space } from './api.ts'
import type { Command } from './commands.ts'
import type { Theme } from './theme.ts'

/** The server's limit for titles. */
export const NAME_LIMIT = 200
const RECENT = 8
const TITLES = 8
const MATCHED_COMMANDS = 5

export type Entry =
  | {
      kind: 'page'
      key: string
      group: string
      path: string
      title: string
      /** The headings above a text hit, to show where on the page it is. */
      headings: string[]
      snippet?: string
    }
  | { kind: 'command'; key: string; group: string; command: Command }

/** Lower case, without accents: `Über` becomes `uber`. */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

const words = (text: string) =>
  fold(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/** Every typed word starts a word of the title or the keywords: `new sp` finds New space. */
export function matches(command: Command, query: string): boolean {
  const own = words(`${command.title} ${command.keywords ?? ''}`)
  return words(query).every(typed => own.some(word => word.startsWith(typed)))
}

/** `>` asks for commands only; the text after it filters them. */
export function parseQuery(query: string): { commandsOnly: boolean; text: string } {
  const trimmed = query.trim()
  if (trimmed.startsWith('>')) return { commandsOnly: true, text: trimmed.slice(1).trim() }
  return { commandsOnly: false, text: trimmed }
}

const commandEntry = (command: Command, group: string = command.group): Entry => ({
  kind: 'command',
  key: `c:${command.id}`,
  group,
  command,
})

const pageEntry = (page: PageSummary, group: string, snippet?: string): Entry => ({
  kind: 'page',
  key: `t${page.id}`,
  group,
  path: page.path,
  title: page.title,
  headings: [],
  snippet,
})

export function paletteResults({
  query,
  pages,
  hits,
  commands,
  searching,
}: {
  query: string
  /** The pages of every space. */
  pages: PageSummary[]
  /** The text search's results for this query. */
  hits: SearchHit[]
  commands: Command[]
  /** The text search, or the list of pages, has not finished yet. */
  searching: boolean
}): Entry[] {
  const { commandsOnly, text } = parseQuery(query)

  if (commandsOnly) {
    return commands
      .filter(c => (text ? matches(c, text) : !c.onlyWhenMatched))
      .map(c => commandEntry(c))
  }

  if (!text) {
    const recent = [...pages].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return [
      ...recent.slice(0, RECENT).map(p => pageEntry(p, 'Recent')),
      ...commands.filter(c => !c.onlyWhenMatched).map(c => commandEntry(c)),
    ]
  }

  const q = fold(text)
  // A title that starts with the query comes first, then the shorter one.
  const titles = pages
    .filter(p => fold(p.title).includes(q))
    .sort(
      (a, b) =>
        Number(!fold(a.title).startsWith(q)) - Number(!fold(b.title).startsWith(q)) ||
        a.title.length - b.title.length,
    )
    .slice(0, TITLES)
  // A page found by title and by text shows once, with the text's snippet.
  const byPage = new Map<number, SearchHit>()
  for (const hit of hits) if (!byPage.has(hit.pageId)) byPage.set(hit.pageId, hit)
  const shown = new Set(titles.map(p => p.id))
  const seen = new Set<string>()
  const textHits: Entry[] = []
  for (const hit of hits) {
    const key = `h${hit.pageId}-${hit.headings.join('/')}`
    if (shown.has(hit.pageId) || seen.has(key)) continue
    seen.add(key)
    textHits.push({
      kind: 'page',
      key,
      group: 'In the text',
      path: hit.path,
      title: hit.title,
      headings: hit.headings,
      snippet: hit.snippet,
    })
  }

  // Offered only once the search is done, so typing a name and pressing Enter quickly does
  // not create a page that already exists.
  const name = text.slice(0, NAME_LIMIT).trim()
  const create =
    name.length >= 2 && !searching && !pages.some(p => fold(p.title) === fold(name))
      ? commands.flatMap(c => (c.named ? [commandEntry(c.named(name), 'Create')] : []))
      : []

  return [
    ...titles.map(p => pageEntry(p, 'Pages', byPage.get(p.id)?.snippet)),
    ...commands
      .filter(c => matches(c, text))
      .slice(0, MATCHED_COMMANDS)
      .map(c => commandEntry(c)),
    ...textHits,
    ...create,
  ]
}

/** What the commands outside the open page do. The palette passes the real ones. */
export type AppActions = {
  newPage: (target: { spaceId: number; parentId: number | null }, title?: string) => unknown
  newSpace: (name?: string) => unknown
  openSpace: (space: Space) => unknown
  open: (path: '/trash' | '/stats' | '/settings' | '/users') => unknown
  members: (space: Space) => unknown
  renameSpace: (space: Space) => unknown
  deleteSpace: (space: Space) => unknown
  leaveSpace: (space: Space) => unknown
  setTheme: (theme: Theme) => unknown
  logOut: () => unknown
}

/**
 * Every command, in the palette's order, with the open page's own ones in their place. Commands
 * that would change a space you can only read are left out, and those for its owner unless you
 * own it.
 */
export function allCommands({
  spaces,
  space,
  canWrite,
  page,
  pageCommands,
  actions,
  admin = false,
}: {
  spaces: Space[]
  /** The current space: the one the sidebar shows. */
  space: Space | null
  /** You can write in `space`. */
  canWrite: boolean
  /** The open page, if one is. */
  page: PageSummary | null
  pageCommands: Command[]
  actions: AppActions
  /** You are an admin, and get the Users page. */
  admin?: boolean
}): Command[] {
  const create: Command[] = []
  if (space && canWrite) {
    const top = { spaceId: space.id, parentId: null }
    create.push({
      id: 'new-page',
      group: 'Create',
      title: `New page in ${space.name}`,
      keywords: 'create add',
      named: name => ({
        id: 'new-page-named',
        group: 'Create',
        title: `Create page “${name}” in ${space.name}`,
        run: () => actions.newPage(top, name),
      }),
      run: () => actions.newPage(top),
    })
  }
  if (page && canWrite) {
    create.push({
      id: 'new-subpage',
      group: 'Create',
      title: `New subpage of ${page.title}`,
      keywords: 'create add child',
      run: () => actions.newPage({ spaceId: page.spaceId, parentId: page.id }),
    })
  }
  for (const other of spaces) {
    if (other.id === space?.id || other.level !== 'write') continue
    create.push({
      id: `new-page-${other.id}`,
      group: 'Create',
      title: `New page in ${other.name}`,
      keywords: 'create add',
      onlyWhenMatched: true,
      run: () => actions.newPage({ spaceId: other.id, parentId: null }),
    })
  }
  create.push({
    id: 'new-space',
    group: 'Create',
    title: 'New space',
    keywords: 'create add',
    named: name => ({
      id: 'new-space-named',
      group: 'Create',
      title: `Create space “${name}”`,
      run: () => actions.newSpace(name),
    }),
    run: () => actions.newSpace(),
  })

  const goTo: Command[] = [
    ...spaces.map(s => ({
      id: `go-space-${s.id}`,
      group: 'Go to' as const,
      title: s.name,
      keywords: 'go open space',
      run: () => actions.openSpace(s),
    })),
    {
      id: 'go-trash',
      group: 'Go to',
      title: 'Trash',
      keywords: 'go open deleted restore bin',
      run: () => actions.open('/trash'),
    },
    {
      id: 'go-stats',
      group: 'Go to',
      title: 'Statistics',
      keywords: 'go open stats numbers',
      run: () => actions.open('/stats'),
    },
    {
      id: 'go-settings',
      group: 'Go to',
      title: 'Settings',
      keywords: 'go open preferences tokens ai',
      run: () => actions.open('/settings'),
    },
    ...(admin
      ? [
          {
            id: 'go-users',
            group: 'Go to' as const,
            title: 'Users',
            keywords: 'go open people accounts admin password new user',
            run: () => actions.open('/users'),
          },
        ]
      : []),
  ]

  const spaceCommands: Command[] = []
  if (space) {
    spaceCommands.push({
      id: 'space-members',
      group: 'Space',
      title: `Members of “${space.name}”…`,
      keywords: 'space share people users invite access owner',
      run: () => actions.members(space),
    })
  }
  if (space?.owner) {
    spaceCommands.push(
      {
        id: 'rename-space',
        group: 'Space',
        title: `Rename “${space.name}”…`,
        keywords: 'space name',
        run: () => actions.renameSpace(space),
      },
      {
        id: 'delete-space',
        group: 'Space',
        title: `Delete “${space.name}”…`,
        keywords: 'space remove',
        danger: true,
        run: () => actions.deleteSpace(space),
      },
    )
  } else if (space) {
    spaceCommands.push({
      id: 'leave-space',
      group: 'Space',
      title: `Leave “${space.name}”…`,
      keywords: 'space exit quit remove me',
      danger: true,
      run: () => actions.leaveSpace(space),
    })
  }

  const app: Command[] = [
    ...(['system', 'light', 'dark'] as const).map(theme => ({
      id: `theme-${theme}`,
      group: 'App' as const,
      title: `Theme: ${theme[0]!.toUpperCase()}${theme.slice(1)}`,
      keywords: 'appearance mode color',
      run: () => actions.setTheme(theme),
    })),
    {
      id: 'log-out',
      group: 'App',
      title: 'Log out',
      keywords: 'sign out logout exit',
      run: () => actions.logOut(),
    },
  ]

  return [
    ...create,
    ...goTo,
    ...pageCommands.filter(c => canWrite || !c.writes),
    ...spaceCommands,
    ...app,
  ]
}
