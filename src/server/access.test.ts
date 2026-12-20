/**
 * Permissions: the shared rules, reading stored values, and GuardedWiki with
 * every method against every level, on the real page service.
 */

import { beforeAll, describe, expect, spyOn, test } from 'bun:test'
import {
  type Access,
  describeAccess,
  FULL_ACCESS,
  LEVELS,
  type Level,
  levelFor,
} from '../shared/access.ts'
import {
  AccessError,
  ASK_OWNER,
  ASK_TO_ALLOW,
  checkAccess,
  cleanAiName,
  GuardedWiki,
  NO_ACCESS,
  readAccess,
  userWiki,
} from './access.ts'
import { log } from './log.ts'
import {
  type Actor,
  InvalidError,
  NotFoundError,
  type Page,
  PageService,
  type Space,
} from './pages.ts'
import { setMember } from './spaces.ts'
import { ME, testDatabase, testUser } from './testing.ts'

const sql = await testDatabase()
const pages = new PageService(sql, { normalize: text => text })
const AI: Actor = { name: 'Helper', kind: 'ai' }
const owner = await testUser(sql)

/** The guard as the MCP handler opens it for an AI login. */
const asAi = (access: Access) =>
  GuardedWiki.open(pages, {
    access,
    userId: owner.id,
    canCreateSpaces: access.default === 'write',
    ask: ASK_TO_ALLOW,
  })

describe('the rules', () => {
  const access: Access = { default: 'read', spaces: { '1': 'write', '4': 'none' } }

  test('levelFor uses the exception, else the default', () => {
    expect(levelFor(access, 1)).toBe('write')
    expect(levelFor(access, 4)).toBe('none')
    expect(levelFor(access, 2)).toBe('read')
    expect(levelFor(FULL_ACCESS, 99)).toBe('write')
  })

  test('describeAccess names the exceptions that differ from the default', () => {
    const spaces = [
      { id: 1, name: 'Work' },
      { id: 2, name: 'Home' },
      { id: 4, name: 'Private' },
    ]
    expect(describeAccess(FULL_ACCESS, spaces)).toBe('Read and write everywhere')
    expect(describeAccess(access, spaces)).toBe(
      'Read everywhere, except: Work (read and write), Private (no access)',
    )
    // An explicit entry equal to the default is no exception.
    expect(describeAccess({ default: 'none', spaces: { '2': 'none' } }, spaces)).toBe(
      'No access anywhere',
    )
  })

  test('a broken stored value gives no access, never full access, and a warning', () => {
    const warn = spyOn(log, 'warn').mockImplementation(() => {})
    expect(readAccess({ default: 'read', spaces: { '3': 'write' } })).toEqual({
      default: 'read',
      spaces: { '3': 'write' },
    })
    for (const broken of [
      null,
      undefined,
      'write',
      {},
      { default: 'all', spaces: {} },
      { default: 'write' },
      { default: 'write', spaces: { '1': 'admin' } },
      { default: 'write', spaces: { work: 'read' } },
      { default: 'write', spaces: {}, extra: true },
    ]) {
      expect(readAccess(broken)).toEqual(NO_ACCESS)
    }
    expect(warn).toHaveBeenCalledTimes(9)
    warn.mockRestore()
  })

  test('names are cleaned, and never empty or too long', () => {
    expect(cleanAiName('  My   Agent ')).toBe('My Agent')
    expect(() => cleanAiName('   ')).toThrow(InvalidError)
    expect(() => cleanAiName('x'.repeat(61))).toThrow(InvalidError)
  })

  test('checkAccess refuses unknown levels and drops spaces that do not exist', async () => {
    const space = await pages.createSpace('Existing', owner.id)
    expect(
      await checkAccess(sql, { default: 'read', spaces: { [space.id]: 'write', '99999': 'none' } }),
    ).toEqual({ default: 'read', spaces: { [space.id]: 'write' } })
    await expect(checkAccess(sql, { default: 'everything', spaces: {} })).rejects.toThrow(
      InvalidError,
    )
    await expect(checkAccess(sql, { default: 'read' })).rejects.toThrow(InvalidError)
  })
})

describe('GuardedWiki', () => {
  /** One space per level, each with a page that has a subpage and two versions. */
  const spaces = {} as Record<Level, Space>
  const pagesIn = {} as Record<Level, Page>
  /** Where moves land: a writable space with a page. */
  let target: Space
  let targetPage: Page
  let access: Access

  const open = () => asAi(access)
  const fresh = (page: Page) => pages.getPage(page.id)

  beforeAll(async () => {
    access = { default: 'write', spaces: {} }
    for (const level of LEVELS) {
      const space = await pages.createSpace(`Level ${level}`, owner.id)
      spaces[level] = space
      access.spaces[String(space.id)] = level
      const page = await pages.createPage(
        { spaceId: space.id, title: 'Notes', markdown: 'one' },
        ME,
      )
      await pages.createPage({ parentId: page.id, title: 'Child' }, ME)
      pagesIn[level] = await pages.savePage(page.id, { markdown: 'two', baseRev: 1 }, AI)
    }
    target = await pages.createSpace('Target', owner.id)
    targetPage = await pages.createPage({ spaceId: target.id, title: 'Shelf' }, ME)
  })

  /** What each level should give for a read and for a write. */
  const expectRead = async (level: Level, run: () => Promise<unknown>) => {
    if (level === 'none') await expect(run()).rejects.toThrow(NotFoundError)
    else await expect(run()).resolves.toBeDefined()
  }
  const expectWrite = async (level: Level, run: () => Promise<unknown>) => {
    if (level === 'write') return expect(run()).resolves.toBeDefined()
    await expect(run()).rejects.toThrow(level === 'none' ? NotFoundError : AccessError)
  }

  test('the three properties come from the spaces that exist', async () => {
    const wiki = await open()
    expect(wiki.readable).toContain(spaces.read.id)
    expect(wiki.readable).toContain(spaces.write.id)
    expect(wiki.readable).not.toContain(spaces.none.id)
    expect(wiki.canWriteSomewhere).toBe(true)
    expect(wiki.canCreateSpaces).toBe(true)

    const reader = await asAi({ default: 'read', spaces: {} })
    expect(reader.canWriteSomewhere).toBe(false)
    expect(reader.canCreateSpaces).toBe(false)
    const oneSpace = await asAi({
      default: 'none',
      spaces: { [spaces.write.id]: 'write' },
    })
    expect(oneSpace.readable).toEqual([spaces.write.id])
    expect(oneSpace.canWriteSomewhere).toBe(true)
    expect(oneSpace.canCreateSpaces).toBe(false)
  })

  test('listSpaces and listPages leave out what cannot be read', async () => {
    const wiki = await open()
    const listed = (await wiki.listSpaces()).map(s => s.id)
    expect(listed).toContain(spaces.read.id)
    expect(listed).not.toContain(spaces.none.id)
    const paths = (await wiki.listPages()).map(p => p.path)
    expect(paths).toContain('level-read/notes')
    expect(paths).toContain('level-write/notes/child')
    expect(paths.some(p => p.startsWith('level-none/'))).toBe(false)
  })

  test('resolve hides spaces and pages by path, old path, URL and id', async () => {
    const wiki = await open()
    for (const level of LEVELS) {
      const page = pagesIn[level]
      const inputs = [
        page.path,
        `/p/${page.path}`,
        `https://wiki.example.com/p/${page.path}`,
        String(page.id),
        spaces[level].slug,
      ]
      for (const input of inputs) {
        const found = await wiki.resolve(input)
        if (level === 'none') expect(found).toBeNull()
        else expect(found).not.toBeNull()
      }
    }
    // An old address of a hidden page is as unknown as a missing one.
    const hidden = await pages.createPage({ spaceId: spaces.none.id, title: 'Before' }, ME)
    await pages.savePage(hidden.id, { title: 'After', baseRev: 1, updateSlug: true }, ME)
    expect(await pages.resolve('level-none/before')).not.toBeNull()
    expect(await wiki.resolve('level-none/before')).toBeNull()
    // A visible address that leads to a page moved into a hidden space.
    const moving = await pages.createPage({ spaceId: spaces.write.id, title: 'Leaving' }, ME)
    await pages.movePage(moving.id, { spaceId: spaces.none.id, parentId: null })
    expect(await wiki.resolve('level-write/leaving')).toBeNull()
  })

  test('listVersions', async () => {
    const wiki = await open()
    for (const level of LEVELS) await expectRead(level, () => wiki.listVersions(pagesIn[level]))
  })

  test('createPage, in a space and under a parent', async () => {
    const wiki = await open()
    for (const level of LEVELS) {
      await expectWrite(level, () =>
        wiki.createPage({ spaceId: spaces[level].id, title: `Top ${level}` }, AI),
      )
      await expectWrite(level, () =>
        wiki.createPage({ parentId: pagesIn[level].id, title: `Below ${level}` }, AI),
      )
    }
  })

  test('savePage checks where the page is now, not the object it was given', async () => {
    const wiki = await open()
    for (const level of LEVELS) {
      const page = await fresh(pagesIn[level])
      await expectWrite(level, () =>
        wiki.savePage(page, { markdown: `saved ${level}`, baseRev: page.rev }, AI),
      )
    }
    // Seen in a writable space, moved to a read-only one since.
    const page = await pages.createPage({ spaceId: spaces.write.id, title: 'Stale' }, ME)
    await pages.movePage(page.id, { spaceId: spaces.read.id, parentId: null })
    await expect(wiki.savePage(page, { markdown: 'x', baseRev: 1 }, AI)).rejects.toThrow(
      AccessError,
    )
    expect((await pages.getPage(page.id)).markdown).toBe('')
  })

  test('restoreVersion', async () => {
    const wiki = await open()
    for (const level of LEVELS) {
      const [first] = (await pages.listVersions(pagesIn[level].id)).slice(-1)
      await expectWrite(level, () => wiki.restoreVersion(pagesIn[level], first!.id, AI))
    }
  })

  test('movePage needs write access on both sides', async () => {
    const wiki = await open()
    for (const level of LEVELS) {
      // Out of a space of this level, into the writable target.
      const out = await pages.createPage({ spaceId: spaces[level].id, title: 'Out' }, ME)
      await expectWrite(level, () => wiki.movePage(out, { spaceId: target.id, parentId: null }))
      // Into a space of this level, from the writable target, at the top and under a page.
      const into = await pages.createPage({ spaceId: target.id, title: `In ${level}` }, ME)
      await expectWrite(level, () =>
        wiki.movePage(into, { spaceId: spaces[level].id, parentId: null }),
      )
      const under = await pages.createPage({ parentId: targetPage.id, title: 'Under' }, ME)
      await expectWrite(level, () => wiki.movePage(under, { parentId: pagesIn[level].id }))
      // What was refused stayed where it was.
      if (level !== 'write') {
        expect((await pages.getPage(out.id)).spaceId).toBe(spaces[level].id)
        expect((await pages.getPage(into.id)).spaceId).toBe(target.id)
        expect((await pages.getPage(under.id)).parentId).toBe(targetPage.id)
      }
    }
  })

  test('trashPage', async () => {
    const wiki = await open()
    for (const level of LEVELS) {
      const page = await pages.createPage({ spaceId: spaces[level].id, title: 'Bin' }, ME)
      await expectWrite(level, () => wiki.trashPage(page))
      expect((await pages.getPage(page.id, { trashed: true })).deletedAt !== null).toBe(
        level === 'write',
      )
    }
  })

  test('createSpace needs the default Read and write, and new spaces follow the default', async () => {
    for (const level of LEVELS) {
      const wiki = await asAi({ default: level, spaces: {} })
      await expectWrite(level === 'write' ? 'write' : 'read', () =>
        wiki.createSpace(`Made by ${level}`),
      )
    }
    const reader = await asAi({ default: 'read', spaces: {} })
    const later = await pages.createSpace('Later', owner.id)
    expect(await reader.resolve('later')).not.toBeNull()
    await expect(reader.createPage({ spaceId: later.id, title: 'X' }, AI)).rejects.toThrow(
      AccessError,
    )
    const blind = await asAi({ default: 'none', spaces: {} })
    expect(await blind.resolve('later')).toBeNull()
  })

  test('ensureSpace returns, refuses or creates, and never makes a second one', async () => {
    for (const level of LEVELS) {
      const name = `Shared ${level}`
      const existing = await pages.createSpace(name, owner.id)
      const wiki = await asAi({
        default: 'write',
        spaces: { [existing.id]: level },
      })
      if (level === 'write') expect((await wiki.ensureSpace(name)).id).toBe(existing.id)
      else await expect(wiki.ensureSpace(name)).rejects.toThrow(AccessError)
    }
    const slugs = (await pages.listSpaces()).map(s => s.slug)
    expect(slugs.filter(slug => slug.startsWith('shared-'))).toHaveLength(3)

    for (const level of LEVELS) {
      const wiki = await asAi({ default: level, spaces: {} })
      await expectWrite(level === 'write' ? 'write' : 'read', () =>
        wiki.ensureSpace(`Fresh ${level}`),
      )
    }
  })

  test('a read-only message says what to do next', async () => {
    const wiki = await open()
    const error = await wiki.trashPage(pagesIn.read).catch(e => e)
    expect(error).toBeInstanceOf(AccessError)
    expect(error.message).toBe(
      'You can read "Level read", but not change it. The owner can allow it in Athena under ' +
        'Settings → AI access.',
    )
  })

  test('getPage, getVersion, getSpace and listPages of one space', async () => {
    const wiki = await open()
    for (const level of LEVELS) {
      const [version] = await pages.listVersions(pagesIn[level].id)
      await expectRead(level, () => wiki.getPage(pagesIn[level].id))
      await expectRead(level, () => wiki.getVersion(version!.id))
      await expectRead(level, () => wiki.getSpace(spaces[level].id))
      await expectRead(level, () => wiki.listPages(spaces[level].id))
    }
    // Hidden reads like missing, with the same message.
    const message = (run: () => Promise<unknown>) => run().catch(e => e.message)
    const [hiddenVersion] = await pages.listVersions(pagesIn.none.id)
    expect(await message(() => wiki.getPage(pagesIn.none.id))).toBe(
      `No page with id ${pagesIn.none.id}.`,
    )
    expect(await message(() => wiki.getVersion(hiddenVersion!.id))).toBe(
      `No version with id ${hiddenVersion!.id}.`,
    )
    expect(await message(() => wiki.getVersion(99_999_999))).toBe('No version with id 99999999.')
    expect(await message(() => wiki.listPages(spaces.none.id))).toBe(
      `No space with id ${spaces.none.id}.`,
    )
    expect(await message(() => wiki.listPages(99_999))).toBe('No space with id 99999.')
    const paths = (await wiki.listPages(spaces.read.id)).map(p => p.path)
    expect(paths).toContain('level-read/notes/child')
    expect(paths.every(path => path.startsWith('level-read/'))).toBe(true)
  })

  test('createPage and movePage keep the position the browser sends', async () => {
    const wiki = await open()
    const first = await wiki.createPage({ spaceId: target.id, title: 'First', position: 0 }, AI)
    expect(first.position).toBe(0)
    const moved = await wiki.movePage(first, { spaceId: target.id, parentId: null, position: 1 })
    expect(moved.position).toBe(1)
  })

  test('the trash lists what can be read, and restores and purges what can be written', async () => {
    const wiki = await open()
    const binned = {} as Record<Level, Page>
    for (const level of LEVELS) {
      binned[level] = await pages.createPage({ spaceId: spaces[level].id, title: 'Binned' }, ME)
      await pages.trashPage(binned[level].id)
    }
    const listed = (await wiki.listTrash()).map(item => item.id)
    expect(listed).toContain(binned.read.id)
    expect(listed).toContain(binned.write.id)
    expect(listed).not.toContain(binned.none.id)

    for (const level of LEVELS) await expectWrite(level, () => wiki.restorePage(binned[level].id))
    await pages.trashPage(binned.write.id)
    for (const level of LEVELS) {
      await expectWrite(level, () => wiki.purgePage(binned[level].id).then(() => true))
    }
    expect(await wiki.purgePage(binned.none.id).catch(e => e.message)).toBe(
      `No page with id ${binned.none.id} in the trash.`,
    )
    // Still in the trash where it could not be touched.
    expect((await pages.getPage(binned.read.id, { trashed: true })).deletedAt).not.toBeNull()
  })

  test('emptyTrash empties only the spaces that can be written', async () => {
    const wiki = await open()
    const binned = {} as Record<Level, Page>
    for (const level of LEVELS) {
      binned[level] = await pages.createPage({ spaceId: spaces[level].id, title: 'Emptied' }, ME)
      await pages.trashPage(binned[level].id)
    }
    expect(await wiki.emptyTrash()).toBeGreaterThan(0)
    const left = async (level: Level) =>
      pages.getPage(binned[level].id, { trashed: true }).then(
        () => true,
        () => false,
      )
    expect(await left('write')).toBe(false)
    expect(await left('read')).toBe(true)
    expect(await left('none')).toBe(true)
  })
})

describe('a person', () => {
  test('sees only what they own or are a member of, and owns what they create', async () => {
    const anna = await testUser(sql, 'anna', 'member')
    const ben = await testUser(sql, 'ben', 'member')
    const annas = await userWiki(sql, pages, anna.id)
    const space = await annas.createSpace('Annas')
    expect(space.ownerId).toBe(anna.id)
    // Writable for the rest of the request that created it.
    const page = await annas.createPage({ spaceId: space.id, title: 'Plan' }, ME)

    const stranger = await userWiki(sql, pages, ben.id)
    expect(await stranger.listSpaces()).toEqual([])
    expect(await stranger.resolve(page.path)).toBeNull()
    expect(stranger.readable).toEqual([])

    await setMember(sql, space.id, ben.id, 'read')
    const reader = await userWiki(sql, pages, ben.id)
    expect((await reader.listSpaces()).map(s => s.id)).toEqual([space.id])
    expect(reader.writable).toEqual([])
    expect(reader.canCreateSpaces).toBe(true)
    const error = await reader
      .savePage(page, { markdown: 'x', baseRev: page.rev }, ME)
      .catch(e => e)
    expect(error).toBeInstanceOf(AccessError)
    expect(error.message).toBe(`You can read "Annas", but not change it. ${ASK_OWNER}`)

    const own = await reader.createSpace('Bens')
    expect(own.ownerId).toBe(ben.id)
    await reader.createPage({ spaceId: own.id, title: 'Mine' }, ME)
    expect(reader.writable).toEqual([own.id])
    expect(await (await userWiki(sql, pages, anna.id)).resolve('bens')).toBeNull()
  })
})
