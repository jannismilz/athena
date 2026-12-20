import { describe, expect, test } from 'bun:test'
import type { PageSummary, SearchHit, Space } from './api.ts'
import type { Command } from './commands.ts'
import { type AppActions, allCommands, type Entry, matches, paletteResults } from './palette.ts'

const work: Space = {
  id: 1,
  name: 'Work',
  slug: 'work',
  position: 0,
  ownerId: 1,
  level: 'write',
  owner: true,
}
const home: Space = { ...work, id: 2, name: 'Home', slug: 'home', position: 1 }
/** Someone else's space you can only read. */
const shared: Space = {
  id: 3,
  name: 'Shared',
  slug: 'shared',
  position: 2,
  ownerId: 2,
  level: 'read',
  owner: false,
}

let nextId = 1
function page(title: string, updatedAt = '2026-01-01T00:00:00Z', spaceId = 1): PageSummary {
  const id = nextId++
  return {
    id,
    spaceId,
    parentId: null,
    position: id,
    title,
    slug: title.toLowerCase(),
    path: `work/${title.toLowerCase()}`,
    rev: 1,
    updatedAt,
    updatedBy: 'You',
  }
}

function hit(of: PageSummary, snippet = 'found text', headings: string[] = []): SearchHit {
  return {
    pageId: of.id,
    path: of.path,
    title: of.title,
    headings,
    snippet,
    match: 'keyword',
    score: 1,
  }
}

const noop = () => {}
const actions: AppActions = {
  newPage: noop,
  newSpace: noop,
  openSpace: noop,
  open: noop,
  members: noop,
  renameSpace: noop,
  deleteSpace: noop,
  leaveSpace: noop,
  setTheme: noop,
  logOut: noop,
}

const history: Command = { id: 'history', group: 'This page', title: 'History', run: noop }
const exportPdf: Command = {
  id: 'export-pdf',
  group: 'This page',
  title: 'Export PDF',
  keywords: 'print',
  run: noop,
}

function commands(space: Space | null = work, spaces: Space[] = [work, home]): Command[] {
  return allCommands({
    spaces,
    space,
    canWrite: space?.level === 'write',
    page: null,
    pageCommands: [history, exportPdf],
    actions,
  })
}

const titles = (entries: Entry[]) =>
  entries.map(e => (e.kind === 'page' ? e.title : e.command.title))

function results(
  query: string,
  options: { pages?: PageSummary[]; hits?: SearchHit[]; searching?: boolean; cmds?: Command[] },
) {
  return paletteResults({
    query,
    pages: options.pages ?? [],
    hits: options.hits ?? [],
    commands: options.cmds ?? commands(),
    searching: options.searching ?? false,
  })
}

describe('paletteResults', () => {
  test('an empty query shows the recent pages, then the commands', () => {
    const pages = Array.from({ length: 10 }, (_, i) =>
      page(`Page ${i}`, `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00Z`),
    )
    const entries = results('', { pages })
    const pageEntries = entries.filter(e => e.kind === 'page')
    expect(pageEntries.map(e => e.title)).toEqual([
      'Page 9',
      'Page 8',
      'Page 7',
      'Page 6',
      'Page 5',
      'Page 4',
      'Page 3',
      'Page 2',
    ])
    expect(entries.slice(0, 8).every(e => e.kind === 'page')).toBe(true)
    expect(entries.slice(8).every(e => e.kind === 'command')).toBe(true)
    expect(titles(entries)).toContain('New page in Work')
    expect(titles(entries)).toContain('History')
    // Other spaces' New page waits until the query asks for it.
    expect(titles(entries)).not.toContain('New page in Home')
  })

  test('the commands keep their groups in order', () => {
    const groups = results('', {})
      .filter(e => e.kind === 'command')
      .map(e => e.group)
    const order = [...new Set(groups)]
    expect(order).toEqual(['Create', 'Go to', 'This page', 'Space', 'App'])
  })

  test('> shows only commands, and >hist finds History', () => {
    const pages = [page('History of DNS')]
    const all = results('>', { pages })
    expect(all.length).toBeGreaterThan(5)
    expect(all.every(e => e.kind === 'command')).toBe(true)

    const found = results('>hist', { pages, hits: [hit(pages[0]!)] })
    expect(titles(found)).toEqual(['History'])
    expect(titles(results('> hist', { pages }))).toEqual(['History'])
  })

  test('commands match when every word starts a word of the title or keywords', () => {
    const cmds = commands()
    const find = (q: string) => cmds.filter(c => matches(c, q)).map(c => c.title)
    expect(find('new sp')).toEqual(['New space'])
    expect(find('pdf')).toEqual(['Export PDF'])
    expect(find('print')).toEqual(['Export PDF'])
    expect(find('ace')).toEqual([])
  })

  test('uber finds a command with Über in its title', () => {
    const uber: Command = { id: 'u', group: 'App', title: 'Über Athena', run: noop }
    expect(titles(results('uber', { cmds: [uber] }))).toContain('Über Athena')
    expect(titles(results('>UBER', { cmds: [uber] }))).toEqual(['Über Athena'])
  })

  test('the New page of another space shows when the query matches', () => {
    expect(titles(results('new page home', {}))).toContain('New page in Home')
  })

  test('at most five matching commands follow the page titles', () => {
    const pages = [page('Theme ideas')]
    const entries = results('t', { pages })
    expect(entries[0]).toMatchObject({ kind: 'page', title: 'Theme ideas' })
    expect(entries.filter(e => e.kind === 'command').length).toBeLessThanOrEqual(5)
  })

  test('a title that starts with the query comes before one that contains it', () => {
    const pages = [page('Old DNS notes'), page('DNS setup'), page('DNS')]
    const entries = results('dns', { pages })
    expect(titles(entries).slice(0, 3)).toEqual(['DNS', 'DNS setup', 'Old DNS notes'])
  })

  test('a page found by title and by text shows once, with the snippet', () => {
    const dns = page('DNS setup')
    const other = page('Network')
    const entries = results('dns', {
      pages: [dns, other],
      hits: [hit(dns, 'the dns server'), hit(other, 'dns too', ['Resolvers'])],
    })
    const found = entries.filter(e => e.kind === 'page')
    expect(found.map(e => e.title)).toEqual(['DNS setup', 'Network'])
    expect(found[0]).toMatchObject({ snippet: 'the dns server', group: 'Pages' })
    expect(found[1]).toMatchObject({ headings: ['Resolvers'], group: 'In the text' })
  })

  test('text hits come after the commands, and the create entries last', () => {
    const net = page('Network')
    const entries = results('settings', { pages: [net], hits: [hit(net)] })
    expect(entries.map(e => e.group)).toEqual(['Go to', 'In the text', 'Create', 'Create'])
    expect(titles(entries).slice(-2)).toEqual([
      'Create page “settings” in Work',
      'Create space “settings”',
    ])
  })

  test('no create entry while searching, with one character, or when the title exists', () => {
    const creates = (entries: Entry[]) => titles(entries).filter(t => t.startsWith('Create '))
    expect(creates(results('Garden', { searching: true }))).toEqual([])
    expect(creates(results('G', {}))).toEqual([])
    expect(creates(results('dns setup', { pages: [page('DNS Setup')] }))).toEqual([])
    expect(creates(results('Garden', {}))).toEqual([
      'Create page “Garden” in Work',
      'Create space “Garden”',
    ])
    // Not with >, which never searches the text.
    expect(creates(results('>Garden', {}))).toEqual([])
  })

  test('the name is trimmed and cut at 200 characters', () => {
    const long = 'a'.repeat(250)
    const named = results(`  ${long}  `, {}).find(
      e => e.kind === 'command' && e.command.id === 'new-space-named',
    )
    expect(named?.kind === 'command' && named.command.title).toBe(
      `Create space “${'a'.repeat(200)}”`,
    )
  })

  test('with no spaces at all, New space is offered and New page is not', () => {
    const cmds = commands(null, [])
    const empty = titles(results('', { cmds }))
    expect(empty).toContain('New space')
    expect(empty.some(t => t.startsWith('New page'))).toBe(false)
    const typed = titles(results('Notes', { cmds }))
    expect(typed).toContain('Create space “Notes”')
    expect(typed.some(t => t.startsWith('Create page'))).toBe(false)
  })

  test('keys are unique', () => {
    const dns = page('DNS')
    const entries = results('dns', {
      pages: [dns],
      hits: [hit(dns), hit(page('Other'), 'a'), hit(page('Other 2'), 'b')],
    })
    expect(new Set(entries.map(e => e.key)).size).toBe(entries.length)
  })
})

describe('allCommands', () => {
  test('an open page adds New subpage', () => {
    const dns = page('DNS')
    const cmds = allCommands({
      spaces: [work],
      space: work,
      canWrite: true,
      page: dns,
      pageCommands: [],
      actions,
    })
    expect(cmds.map(c => c.title)).toContain('New subpage of DNS')
  })

  test('a space you can only read offers nothing that writes, and Leave instead of Rename', () => {
    const dns = page('DNS', undefined, shared.id)
    const move: Command = {
      id: 'move',
      group: 'This page',
      title: 'Move…',
      writes: true,
      run: noop,
    }
    const titles = allCommands({
      spaces: [work, shared],
      space: shared,
      canWrite: false,
      page: dns,
      pageCommands: [history, move],
      actions,
    }).map(c => c.title)
    expect(titles).not.toContain('New page in Shared')
    expect(titles).not.toContain('New subpage of DNS')
    expect(titles).not.toContain('Move…')
    expect(titles).not.toContain('Rename “Shared”…')
    expect(titles).not.toContain('Delete “Shared”…')
    expect(titles).toContain('History')
    expect(titles).toContain('Members of “Shared”…')
    expect(titles).toContain('Leave “Shared”…')
    // Writable spaces elsewhere still take new pages, and anyone can create a space.
    expect(titles).toContain('New page in Work')
    expect(titles).toContain('New space')
  })

  test('another space you can only read is not offered for a new page', () => {
    const titles = commands(work, [work, shared]).map(c => c.title)
    expect(titles).not.toContain('New page in Shared')
    expect(titles).toContain('Rename “Work”…')
    expect(titles).not.toContain('Leave “Work”…')
  })

  test('a member who can write gets new pages but not the owner’s commands', () => {
    const team: Space = { ...shared, level: 'write' }
    const titles = commands(team, [team]).map(c => c.title)
    expect(titles).toContain('New page in Shared')
    expect(titles).not.toContain('Rename “Shared”…')
    expect(titles).toContain('Leave “Shared”…')
  })

  test('the named commands run with the name', () => {
    const calls: unknown[] = []
    const cmds = allCommands({
      spaces: [work],
      space: work,
      canWrite: true,
      page: null,
      pageCommands: [],
      actions: {
        ...actions,
        newPage: (target, title) => calls.push(['page', target, title]),
        newSpace: name => calls.push(['space', name]),
      },
    })
    for (const c of cmds) if (c.named) c.named('DNS').run()
    expect(calls).toEqual([
      ['page', { spaceId: 1, parentId: null }, 'DNS'],
      ['space', 'DNS'],
    ])
  })

  test('only an admin gets Users', () => {
    const opened: unknown[] = []
    const args = {
      spaces: [work],
      space: work,
      canWrite: true,
      page: null,
      pageCommands: [],
      actions: { ...actions, open: (path: string) => opened.push(path) },
    }
    expect(allCommands(args).map(c => c.title)).not.toContain('Users')
    const users = allCommands({ ...args, admin: true }).find(c => c.id === 'go-users')!
    expect(users.title).toBe('Users')
    expect(matches(users, 'new user')).toBe(true)
    users.run()
    expect(opened).toEqual(['/users'])
  })
})
