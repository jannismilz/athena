import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { loadConfig } from './config.ts'
import { getSetting, setSetting } from './db.ts'
import { Embeddings } from './embeddings.ts'
import { startFakeEmbeddings } from './fake-embeddings.ts'
import { indexPending, MODEL_SETTING, startIndexer, syncModel } from './indexer.ts'
import { type Actor, OWNER, PageService, type Space } from './pages.ts'
import type { Services } from './services.ts'
import { testDatabase } from './testing.ts'

const CLAUDE: Actor = { name: 'Claude', kind: 'ai' }
const MODEL = 'intfloat/multilingual-e5-small'

const sql = await testDatabase()
const pages = new PageService(sql, { normalize: s => s })
const fake = startFakeEmbeddings()
const embeddings = new Embeddings({ url: fake.url, model: MODEL, provider: 'tei' })
let space: Space

afterAll(() => fake.stop())
beforeAll(async () => {
  space = await pages.createSpace('Notes')
})
beforeEach(async () => {
  fake.failing = false
  fake.received.length = 0
  // Settle whatever earlier tests left due.
  await indexPending(sql, embeddings)
})

const chunksOf = (pageId: number) =>
  sql`SELECT chunk_index, headings, content FROM chunks WHERE page_id = ${pageId} ORDER BY chunk_index`
const revs = async (pageId: number) =>
  (await sql`SELECT rev, indexed_rev FROM pages WHERE id = ${pageId}`)[0]!

describe('indexPending', () => {
  test('indexes an AI write at once', async () => {
    const page = await pages.createPage(
      { spaceId: space.id, title: 'Garage', markdown: 'Intro.\n## Car\nThe car is red.' },
      CLAUDE,
    )
    expect(await indexPending(sql, embeddings)).toBe(1)
    expect(await chunksOf(page.id)).toEqual([
      { chunk_index: 0, headings: ['Garage'], content: 'Intro.' },
      { chunk_index: 1, headings: ['Garage', 'Car'], content: 'The car is red.' },
    ] as never)
    expect(await revs(page.id)).toEqual({ rev: 1, indexed_rev: 1 } as never)
    expect(fake.received).toEqual([
      'passage: Garage\n\nIntro.',
      'passage: Garage > Car\n\nThe car is red.',
    ])
  })

  test('waits for index_after, then indexes your edit', async () => {
    const page = await pages.createPage(
      { spaceId: space.id, title: 'Draft', markdown: 'one' },
      OWNER,
    )
    expect(await indexPending(sql, embeddings)).toBe(0)
    await sql`UPDATE pages SET index_after = now() - interval '1 second' WHERE id = ${page.id}`
    expect(await indexPending(sql, embeddings)).toBe(1)
    expect((await chunksOf(page.id)).map(c => c.content)).toEqual(['one'])
  })

  test('re-indexes after an edit, replacing the old chunks', async () => {
    const page = await pages.createPage(
      { spaceId: space.id, title: 'Edited', markdown: 'old\n## A\na\n## B\nb' },
      CLAUDE,
    )
    await indexPending(sql, embeddings)
    expect(await chunksOf(page.id)).toHaveLength(3)
    await pages.savePage(page.id, { markdown: 'new text', baseRev: 1 }, CLAUDE)
    expect(await revs(page.id)).toEqual({ rev: 2, indexed_rev: 1 } as never)
    await indexPending(sql, embeddings)
    expect((await chunksOf(page.id)).map(c => c.content)).toEqual(['new text'])
    expect(await revs(page.id)).toEqual({ rev: 2, indexed_rev: 2 } as never)
  })

  test('skips trashed pages and keeps their chunks for a restore', async () => {
    const page = await pages.createPage({ spaceId: space.id, title: 'Bin', markdown: 'x' }, CLAUDE)
    await indexPending(sql, embeddings)
    await pages.trashPage(page.id)
    await sql`UPDATE pages SET rev = rev + 1 WHERE id = ${page.id}`
    expect(await indexPending(sql, embeddings)).toBe(0)
    expect(await chunksOf(page.id)).toHaveLength(1)
    await pages.restorePage(page.id)
    expect(await indexPending(sql, embeddings)).toBe(1)
  })

  test('a failing embedding service leaves the page due', async () => {
    const page = await pages.createPage({ spaceId: space.id, title: 'Down', markdown: 'x' }, CLAUDE)
    fake.failing = true
    expect(indexPending(sql, embeddings)).rejects.toThrow(/503/)
    expect(await revs(page.id)).toEqual({ rev: 1, indexed_rev: 0 } as never)
    fake.failing = false
    expect(await indexPending(sql, embeddings)).toBe(1)
  })
})

describe('syncModel', () => {
  test('a model change drops every chunk and re-indexes every page', async () => {
    const page = await pages.createPage(
      { spaceId: space.id, title: 'Model', markdown: 'x' },
      CLAUDE,
    )
    expect(await syncModel(sql, MODEL)).toBe(true)
    expect(await syncModel(sql, MODEL)).toBe(false)
    await indexPending(sql, embeddings)
    expect(await chunksOf(page.id)).toHaveLength(1)

    expect(await syncModel(sql, 'other-model')).toBe(true)
    expect(await getSetting(sql, MODEL_SETTING)).toBe('other-model')
    expect((await sql`SELECT count(*)::int AS n FROM chunks`)[0]!.n).toBe(0)
    expect(await revs(page.id)).toEqual({ rev: 1, indexed_rev: 0 } as never)
    await setSetting(sql, MODEL_SETTING, MODEL)
  })
})

describe('startIndexer', () => {
  const services = {
    config: loadConfig({
      PUBLIC_URL: 'http://localhost:3000',
      WIKI_PASSWORD: 'correct horse battery staple',
      DATABASE_URL: 'postgres://unused',
      EMBEDDINGS_URL: fake.url,
      EMBEDDINGS_MODEL: MODEL,
    }),
    sql,
    pages,
    auth: undefined as never,
  } satisfies Services

  const until = async (check: () => Promise<boolean>, ms: number) => {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      if (await check()) return true
      await Bun.sleep(100)
    }
    return false
  }

  test('indexes in the background and stops cleanly', async () => {
    const stop = startIndexer(services)
    const page = await pages.createPage({ spaceId: space.id, title: 'Bg', markdown: 'x' }, CLAUDE)
    expect(await until(async () => (await revs(page.id)).indexed_rev === 1, 5000)).toBe(true)
    await stop()
  })

  test('survives the embedding service being down and catches up later', async () => {
    fake.failing = true
    const page = await pages.createPage({ spaceId: space.id, title: 'Out', markdown: 'x' }, CLAUDE)
    // The first pass runs at once and fails.
    const stop = startIndexer(services)
    await Bun.sleep(500)
    expect((await revs(page.id)).indexed_rev).toBe(0)
    fake.failing = false
    expect(await until(async () => (await revs(page.id)).indexed_rev === 1, 8000)).toBe(true)
    await stop()
  }, 10_000)
})
