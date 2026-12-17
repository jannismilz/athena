import { beforeAll, describe, expect, test } from 'bun:test'
import type { Sql } from './db.ts'
import {
  type Actor,
  ConflictError,
  InvalidError,
  MAX_MARKDOWN_CHARS,
  NotFoundError,
  OWNER,
  PageService,
  type Space,
} from './pages.ts'
import { testDatabase } from './testing.ts'

const CLAUDE: Actor = { name: 'Claude', kind: 'ai' }

const sql: Sql = await testDatabase()
const pages = new PageService(sql, { normalize: text => text.replace(/^\* /gm, '- ') })
let work: Space

beforeAll(async () => {
  work = await pages.createSpace('Work')
})

describe('spaces', () => {
  test('slugs come from names and stay unique', async () => {
    const a = await pages.createSpace('Größe & Gewicht')
    const b = await pages.createSpace('Größe & Gewicht')
    expect(a.slug).toBe('groesse-gewicht')
    expect(b.slug).toBe('groesse-gewicht-2')
  })

  test('only an empty space can be deleted', async () => {
    const space = await pages.createSpace('Temp')
    const page = await pages.createPage({ spaceId: space.id, title: 'A' }, OWNER)
    expect(pages.deleteSpace(space.id)).rejects.toBeInstanceOf(InvalidError)
    await pages.trashPage(page.id)
    expect(pages.deleteSpace(space.id)).rejects.toThrow(/trash/)
    await pages.purgePage(page.id)
    await pages.deleteSpace(space.id)
    expect(pages.getSpace(space.id)).rejects.toBeInstanceOf(NotFoundError)
  })

  test('a renamed space keeps its old address', async () => {
    const space = await pages.createSpace('Home Lab')
    const page = await pages.createPage({ spaceId: space.id, title: 'Router' }, OWNER)
    await pages.updateSpace(space.id, { name: 'Lab' })
    const found = await pages.resolve('home-lab/router')
    expect(found?.kind === 'page' && found.page.id).toBe(page.id)
    expect(found?.redirect).toBe('lab/router')
    expect((await pages.resolve('home-lab'))?.redirect).toBe('lab')
  })
})

describe('addresses', () => {
  test('siblings with the same title get numbered slugs', async () => {
    const a = await pages.createPage({ spaceId: work.id, title: 'DNS' }, OWNER)
    const b = await pages.createPage({ spaceId: work.id, title: 'DNS' }, OWNER)
    expect(a.path).toBe('work/dns')
    expect(b.path).toBe('work/dns-2')
  })

  test('paths resolve in every form an AI might send', async () => {
    const servers = await pages.createPage({ spaceId: work.id, title: 'Servers' }, OWNER)
    const mail = await pages.createPage({ parentId: servers.id, title: 'Mail' }, OWNER)
    expect(mail.path).toBe('work/servers/mail')
    for (const input of [
      'work/servers/mail',
      '/p/work/servers/mail',
      'https://wiki.example.com/p/work/servers/mail?view=print',
      String(mail.id),
    ]) {
      const found = await pages.resolve(input)
      expect(found?.kind === 'page' && found.page.id).toBe(mail.id)
      expect(found?.redirect).toBeUndefined()
    }
    expect(await pages.resolve('work/servers/nope')).toBeNull()
  })

  test('a rename moves the address only when asked, and old addresses redirect with subpages', async () => {
    const parent = await pages.createPage({ spaceId: work.id, title: 'Network' }, OWNER)
    const child = await pages.createPage({ parentId: parent.id, title: 'VLANs' }, OWNER)

    const typed = await pages.savePage(parent.id, { title: 'Networking', baseRev: 1 }, OWNER)
    expect(typed.path).toBe('work/network')

    const left = await pages.savePage(
      parent.id,
      { baseRev: typed.rev, title: 'Networking', updateSlug: true },
      OWNER,
    )
    expect(left.path).toBe('work/networking')
    expect(left.rev).toBe(typed.rev)

    const old = await pages.resolve('work/network/vlans')
    expect(old?.kind === 'page' && old.page.id).toBe(child.id)
    expect(old?.redirect).toBe('work/networking/vlans')
  })

  test('a new page that takes an old address wins', async () => {
    const page = await pages.createPage({ spaceId: work.id, title: 'Backup' }, OWNER)
    await pages.savePage(page.id, { title: 'Backups', baseRev: 1, updateSlug: true }, OWNER)
    const taker = await pages.createPage({ spaceId: work.id, title: 'Backup' }, OWNER)
    const found = await pages.resolve('work/backup')
    expect(found?.kind === 'page' && found.page.id).toBe(taker.id)
    expect(found?.redirect).toBeUndefined()
  })

  test('moves keep old addresses and refuse cycles', async () => {
    const a = await pages.createPage({ spaceId: work.id, title: 'Move A' }, OWNER)
    const b = await pages.createPage({ parentId: a.id, title: 'Move B' }, OWNER)
    expect(pages.movePage(a.id, { parentId: b.id })).rejects.toBeInstanceOf(InvalidError)

    const other = await pages.createSpace('Other')
    const moved = await pages.movePage(a.id, { spaceId: other.id, parentId: null })
    expect(moved.path).toBe('other/move-a')
    expect((await pages.getPage(b.id)).spaceId).toBe(other.id)
    expect((await pages.resolve('work/move-a/move-b'))?.redirect).toBe('other/move-a/move-b')
  })

  test('moving reorders siblings', async () => {
    const space = await pages.createSpace('Order')
    const [x, y, z] = [
      await pages.createPage({ spaceId: space.id, title: 'X' }, OWNER),
      await pages.createPage({ spaceId: space.id, title: 'Y' }, OWNER),
      await pages.createPage({ spaceId: space.id, title: 'Z' }, OWNER),
    ]
    await pages.movePage(z!.id, { parentId: null, position: 0 })
    expect((await pages.listPages(space.id)).map(p => p.title)).toEqual(['Z', 'X', 'Y'])
    await pages.movePage(x!.id, { parentId: y!.id })
    const list = await pages.listPages(space.id)
    expect(list.map(p => p.path)).toEqual(['order/z', 'order/y', 'order/y/x'])
  })
})

describe('saving', () => {
  test('writes are normalized', async () => {
    const page = await pages.createPage(
      { spaceId: work.id, title: 'List', markdown: '* a\n* b\n' },
      CLAUDE,
    )
    expect(page.markdown).toBe('- a\n- b\n')
  })

  test('a page has a size limit, and nesting too deep is refused', async () => {
    const page = await pages.createPage({ spaceId: work.id, title: 'Big' }, OWNER)
    const big = 'x'.repeat(MAX_MARKDOWN_CHARS + 1)
    expect(pages.savePage(page.id, { markdown: big, baseRev: 1 }, OWNER)).rejects.toBeInstanceOf(
      InvalidError,
    )
    const deep = new PageService(sql, {
      normalize: () => {
        throw new RangeError('Maximum call stack size exceeded')
      },
    })
    expect(deep.savePage(page.id, { markdown: '>', baseRev: 1 }, OWNER)).rejects.toThrow(/nested/)
  })

  test('a save from an old revision is refused and kept in the history', async () => {
    const page = await pages.createPage({ spaceId: work.id, title: 'Conflict' }, OWNER)
    const ai = await pages.savePage(page.id, { markdown: 'theirs\n', baseRev: page.rev }, CLAUDE)
    expect(ai.rev).toBe(2)

    const attempt = pages.savePage(page.id, { markdown: 'mine\n', baseRev: page.rev }, OWNER)
    expect(attempt).rejects.toBeInstanceOf(ConflictError)
    const error = (await attempt.catch(e => e)) as ConflictError
    expect(error.current.markdown).toBe('theirs\n')
    expect((await pages.getPage(page.id)).markdown).toBe('theirs\n')

    const versions = await pages.listVersions(page.id)
    expect(versions[0]?.action).toBe('conflict')
    expect((await pages.getVersion(versions[0]!.id)).markdown).toBe('mine\n')

    // Keep mine: save again from the current revision.
    const kept = await pages.savePage(page.id, { markdown: 'mine\n', baseRev: ai.rev }, OWNER)
    expect(kept.markdown).toBe('mine\n')
  })

  test('an unchanged save changes nothing', async () => {
    const page = await pages.createPage({ spaceId: work.id, title: 'Same', markdown: 'x\n' }, OWNER)
    const saved = await pages.savePage(page.id, { markdown: 'x\n', baseRev: 1 }, OWNER)
    expect(saved.rev).toBe(1)
    expect(await pages.listVersions(page.id)).toHaveLength(1)
  })

  test('your edits merge into one version until a 10 minute gap', async () => {
    const page = await pages.createPage({ spaceId: work.id, title: 'Typing' }, OWNER)
    let rev = page.rev
    for (const text of ['a', 'ab', 'abc']) {
      rev = (await pages.savePage(page.id, { markdown: `${text}\n`, baseRev: rev }, OWNER)).rev
    }
    let versions = await pages.listVersions(page.id)
    expect(versions).toHaveLength(1)
    expect((await pages.getVersion(versions[0]!.id)).markdown).toBe('abc\n')
    expect(versions[0]!.rev).toBe(rev)

    await sql`UPDATE page_versions SET updated_at = now() - interval '11 minutes' WHERE page_id = ${page.id}`
    rev = (await pages.savePage(page.id, { markdown: 'abcd\n', baseRev: rev }, OWNER)).rev
    versions = await pages.listVersions(page.id)
    expect(versions).toHaveLength(2)
  })

  test('every AI write is its own version, and your next edit starts a new one', async () => {
    const page = await pages.createPage({ spaceId: work.id, title: 'Mixed' }, OWNER)
    let rev = (await pages.savePage(page.id, { markdown: '1\n', baseRev: 1 }, CLAUDE)).rev
    rev = (await pages.savePage(page.id, { markdown: '2\n', baseRev: rev }, CLAUDE)).rev
    rev = (await pages.savePage(page.id, { markdown: '3\n', baseRev: rev }, OWNER)).rev
    const versions = await pages.listVersions(page.id)
    expect(versions.map(v => `${v.author}:${v.action}`)).toEqual([
      'You:edit',
      'Claude:edit',
      'Claude:edit',
      'You:create',
    ])
  })

  describe('edits that cancel out leave no version', () => {
    const history = async (pageId: number) =>
      (await pages.listVersions(pageId)).map(v => `${v.author}:${v.action}`)

    test('adding and removing text after an AI created the page', async () => {
      const page = await pages.createPage(
        { spaceId: work.id, title: 'Undo', markdown: 'base\n' },
        CLAUDE,
      )
      let rev = (await pages.savePage(page.id, { markdown: 'base x\n', baseRev: 1 }, OWNER)).rev
      rev = (await pages.savePage(page.id, { markdown: 'base\n', baseRev: rev }, OWNER)).rev
      expect(rev).toBe(3)
      expect(await history(page.id)).toEqual(['Claude:create'])
    })

    test('changing the title and back', async () => {
      const page = await pages.createPage({ spaceId: work.id, title: 'Name' }, CLAUDE)
      let rev = (await pages.savePage(page.id, { title: 'Renamed', baseRev: 1 }, OWNER)).rev
      rev = (await pages.savePage(page.id, { title: 'Name', baseRev: rev }, OWNER)).rev
      expect(rev).toBe(3)
      expect(await history(page.id)).toEqual(['Claude:create'])
    })

    test('your own new page, edited and emptied again, keeps its create version', async () => {
      const page = await pages.createPage({ spaceId: work.id, title: 'Mine' }, OWNER)
      let rev = (await pages.savePage(page.id, { markdown: 'x\n', baseRev: 1 }, OWNER)).rev
      rev = (await pages.savePage(page.id, { markdown: '', baseRev: rev }, OWNER)).rev
      const versions = await pages.listVersions(page.id)
      expect(versions.map(v => v.action)).toEqual(['create'])
      expect((await pages.getVersion(versions[0]!.id)).markdown).toBe('')
      expect(versions[0]!.rev).toBe(rev)
    })

    test("after an AI's edit, the AI's version stays the newest", async () => {
      const page = await pages.createPage({ spaceId: work.id, title: 'After AI' }, OWNER)
      let rev = (await pages.savePage(page.id, { markdown: 'ai\n', baseRev: 1 }, CLAUDE)).rev
      rev = (await pages.savePage(page.id, { markdown: 'ai me\n', baseRev: rev }, OWNER)).rev
      await pages.savePage(page.id, { markdown: 'ai\n', baseRev: rev }, OWNER)
      expect(await history(page.id)).toEqual(['Claude:edit', 'You:create'])
    })

    test('after a dropped version, your next edit is recorded again', async () => {
      const page = await pages.createPage(
        { spaceId: work.id, title: 'Again', markdown: 'a\n' },
        CLAUDE,
      )
      let rev = (await pages.savePage(page.id, { markdown: 'ab\n', baseRev: 1 }, OWNER)).rev
      rev = (await pages.savePage(page.id, { markdown: 'a\n', baseRev: rev }, OWNER)).rev
      rev = (await pages.savePage(page.id, { markdown: 'ac\n', baseRev: rev }, OWNER)).rev
      const versions = await pages.listVersions(page.id)
      expect(versions.map(v => `${v.author}:${v.action}`)).toEqual(['You:edit', 'Claude:create'])
      expect((await pages.getVersion(versions[0]!.id)).markdown).toBe('ac\n')
      expect(versions[0]!.rev).toBe(rev)
    })

    test('a conflict followed by Keep mine keeps both records', async () => {
      const page = await pages.createPage({ spaceId: work.id, title: 'Keep' }, OWNER)
      const ai = await pages.savePage(page.id, { markdown: 'theirs\n', baseRev: 1 }, CLAUDE)
      await expect(
        pages.savePage(page.id, { markdown: 'mine\n', baseRev: 1 }, OWNER),
      ).rejects.toBeInstanceOf(ConflictError)
      await pages.savePage(page.id, { markdown: 'mine\n', baseRev: ai.rev }, OWNER)
      expect(await history(page.id)).toEqual([
        'You:edit',
        'You:conflict',
        'Claude:edit',
        'You:create',
      ])
    })

    test('an AI that adds and removes text leaves both versions', async () => {
      const page = await pages.createPage(
        { spaceId: work.id, title: 'AI undo', markdown: 'a\n' },
        CLAUDE,
      )
      const rev = (await pages.savePage(page.id, { markdown: 'ab\n', baseRev: 1 }, CLAUDE)).rev
      await pages.savePage(page.id, { markdown: 'a\n', baseRev: rev }, CLAUDE)
      expect(await history(page.id)).toEqual(['Claude:edit', 'Claude:edit', 'Claude:create'])
    })
  })

  test('restoring a version adds a new version', async () => {
    const page = await pages.createPage(
      { spaceId: work.id, title: 'Restore', markdown: 'old\n' },
      OWNER,
    )
    const first = (await pages.listVersions(page.id))[0]!
    const changed = await pages.savePage(page.id, { markdown: 'new\n', baseRev: 1 }, CLAUDE)
    const restored = await pages.restoreVersion(page.id, first.id, CLAUDE)
    expect(restored.markdown).toBe('old\n')
    expect(restored.rev).toBe(changed.rev + 1)
    expect((await pages.listVersions(page.id))[0]?.action).toBe('restore')
  })

  test('saves mark the page for indexing, later for your typing than for an AI', async () => {
    const page = await pages.createPage({ spaceId: work.id, title: 'Index' }, CLAUDE)
    const [ai] = await sql`SELECT index_after <= now() AS due FROM pages WHERE id = ${page.id}`
    expect(ai?.due).toBe(true)
    await pages.savePage(page.id, { markdown: 'typed\n', baseRev: 1 }, OWNER)
    const [human] =
      await sql`SELECT index_after > now() AS waiting, indexed_rev < rev AS stale FROM pages WHERE id = ${page.id}`
    expect(human).toEqual({ waiting: true, stale: true })
  })
})

describe('trash', () => {
  test('a page goes to the trash with its subpages and comes back with them', async () => {
    const root = await pages.createPage({ spaceId: work.id, title: 'Projects' }, OWNER)
    const child = await pages.createPage({ parentId: root.id, title: 'Alpha' }, OWNER)
    const grandchild = await pages.createPage({ parentId: child.id, title: 'Notes' }, OWNER)

    expect(await pages.trashPage(root.id)).toBe(3)
    expect(pages.getPage(grandchild.id)).rejects.toBeInstanceOf(NotFoundError)
    expect(await pages.resolve('work/projects')).toBeNull()

    const trash = await pages.listTrash()
    const item = trash.find(t => t.id === root.id)
    expect(item?.subpages).toBe(2)
    expect(trash.some(t => t.id === child.id)).toBe(false)
    expect(pages.restorePage(child.id)).rejects.toBeInstanceOf(InvalidError)

    await pages.restorePage(root.id)
    expect((await pages.getPage(grandchild.id)).path).toBe('work/projects/alpha/notes')
  })

  test('a page whose parent is gone returns to the top of its space', async () => {
    const parent = await pages.createPage({ spaceId: work.id, title: 'Parent' }, OWNER)
    const child = await pages.createPage({ parentId: parent.id, title: 'Orphan' }, OWNER)
    await pages.trashPage(child.id)
    await pages.trashPage(parent.id)
    const restored = await pages.restorePage(child.id)
    expect(restored.parentId).toBeNull()
    expect(restored.path).toBe('work/orphan')
  })

  test('a restored page whose address was taken gets a new slug', async () => {
    const page = await pages.createPage({ spaceId: work.id, title: 'Taken' }, OWNER)
    await pages.trashPage(page.id)
    await pages.createPage({ spaceId: work.id, title: 'Taken' }, OWNER)
    expect((await pages.restorePage(page.id)).path).toBe('work/taken-2')
  })

  test('purging deletes the page, its subpages and history for good', async () => {
    const page = await pages.createPage({ spaceId: work.id, title: 'Gone' }, OWNER)
    const child = await pages.createPage({ parentId: page.id, title: 'Also gone' }, OWNER)
    expect(pages.purgePage(page.id)).rejects.toBeInstanceOf(NotFoundError)
    await pages.trashPage(page.id)
    await pages.purgePage(page.id)
    expect(pages.getPage(child.id, { trashed: true })).rejects.toBeInstanceOf(NotFoundError)
    expect(await pages.listVersions(page.id)).toHaveLength(0)
  })
})
