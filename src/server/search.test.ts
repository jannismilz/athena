import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import type { Env } from './auth.ts'
import { loadConfig } from './config.ts'
import { embeddingsFor } from './embeddings.ts'
import { startFakeEmbeddings } from './fake-embeddings.ts'
import { indexPending, syncModel } from './indexer.ts'
import { type Actor, PageService, type Space } from './pages.ts'
import { closeEnough, indexStatus, searchPages, searchRoutes, thresholdsFor } from './search.ts'
import type { Services } from './services.ts'
import { ME, testDatabase, testUser } from './testing.ts'

const CLAUDE: Actor = { name: 'Claude', kind: 'ai' }

const sql = await testDatabase()
const pages = new PageService(sql, { normalize: s => s })
const owner = await testUser(sql)
const fake = startFakeEmbeddings()
const services = {
  config: loadConfig({
    PUBLIC_URL: 'http://localhost:3000',
    DATABASE_URL: 'postgres://unused',
    EMBEDDINGS_URL: fake.url,
    // The fake scores on its own scale, so the e5 thresholds must not apply.
    EMBEDDINGS_MODEL: 'test/fake-embeddings',
  }),
  sql,
  pages,
  auth: undefined as never,
} satisfies Services
const embeddings = embeddingsFor(services.config)
const index = () => indexPending(sql, embeddings)
const search = (query: string, limit = 10) => searchPages(services, query, limit)

let space: Space
let garage: number
let clinic: number
let kubernetes: number

afterAll(() => fake.stop())
beforeAll(async () => {
  await syncModel(sql, embeddings.model)
  space = await pages.createSpace('Home', owner.id)
  const parent = await pages.createPage({ spaceId: space.id, title: 'Places' }, CLAUDE)
  garage = (
    await pages.createPage(
      {
        parentId: parent.id,
        title: 'Garage',
        markdown: 'Tools and shelves.\n## Parking\nThe car stays here in winter.',
      },
      CLAUDE,
    )
  ).id
  clinic = (
    await pages.createPage(
      {
        spaceId: space.id,
        title: 'Clinic',
        markdown: 'The doctor sees patients on Monday. Bring the insurance card.',
      },
      CLAUDE,
    )
  ).id
  kubernetes = (
    await pages.createPage(
      {
        spaceId: space.id,
        title: 'Kubernetes',
        markdown: 'Cluster notes. The car park app runs in the default namespace.',
      },
      CLAUDE,
    )
  ).id
  await index()
})
beforeEach(() => {
  fake.failing = false
})

describe('searchPages', () => {
  test('finds by keyword, with a path and a snippet', async () => {
    const { hits, keywordHits } = await search('insurance')
    expect(keywordHits).toBe(1)
    expect(hits[0]).toMatchObject({ pageId: clinic, path: 'home/clinic', match: 'both' })
    expect(hits[0]!.snippet).toContain('insurance card')
  })

  test('finds a word from its beginning', async () => {
    const { hits } = await search('kuber')
    expect(hits[0]).toMatchObject({ pageId: kubernetes, match: 'both' })
  })

  test('while search by meaning is down, a question in plain language still finds pages', async () => {
    fake.failing = true
    const { hits, keywordHits } = await search('when does the doctor see patients')
    expect(hits[0]).toMatchObject({ pageId: clinic, match: 'keyword' })
    // No page has every word, so it counts as a poor search in the statistics.
    expect(keywordHits).toBe(0)
  })

  test('finds by meaning without a shared word', async () => {
    const { hits, keywordHits, bestSimilarity } = await search('automobile')
    expect(keywordHits).toBe(0)
    expect(bestSimilarity).toBeGreaterThan(0)
    expect(hits[0]).toMatchObject({
      pageId: garage,
      path: 'home/places/garage',
      match: 'semantic',
      headings: ['Parking'],
      snippet: 'The car stays here in winter.',
    })
  })

  test('a page found both ways ranks above one found one way', async () => {
    // Both pages mention the car; only the garage page says "winter".
    const { hits } = await search('car winter')
    expect(hits[0]).toMatchObject({ pageId: garage, match: 'both' })
    const scores = hits.map(h => h.score)
    expect(scores).toEqual(scores.toSorted((a, b) => b - a))
  })

  test('works with keywords alone while the embedding service is down', async () => {
    fake.failing = true
    const result = await search('insurance')
    expect(result.bestSimilarity).toBeNull()
    expect(result.hits.map(h => [h.pageId, h.match])).toEqual([[clinic, 'keyword']])
    expect(await search('automobile')).toEqual({ hits: [], keywordHits: 0, bestSimilarity: null })
  })

  test('leaves trashed pages out and brings them back on restore', async () => {
    const page = await pages.createPage(
      { spaceId: space.id, title: 'Bin', markdown: 'A feline sleeps here.' },
      CLAUDE,
    )
    await index()
    expect((await search('kitten')).hits.map(h => h.pageId)).toContain(page.id)
    await pages.trashPage(page.id)
    expect((await search('feline')).hits.map(h => h.pageId)).not.toContain(page.id)
    expect((await search('kitten')).hits.map(h => h.pageId)).not.toContain(page.id)
    await pages.restorePage(page.id)
    expect((await search('kitten')).hits.map(h => h.pageId)).toContain(page.id)
  })

  test('your edit is searchable by meaning once you pause', async () => {
    const page = await pages.createPage({ spaceId: space.id, title: 'Diary', markdown: '' }, ME)
    await pages.savePage(page.id, { markdown: 'Saw the physician today.', baseRev: 1 }, ME)
    // Keyword search sees the edit at once; the indexer waits for the pause.
    expect((await search('physician')).hits[0]?.pageId).toBe(page.id)
    await index()
    expect((await search('medic')).hits.map(h => h.pageId)).not.toContain(page.id)
    // The indexer runs every 2 s and the pause is 10 s, so this is what it sees within 15 s.
    await sql`UPDATE pages SET index_after = now() WHERE id = ${page.id}`
    await index()
    const { hits } = await search('medic')
    expect(hits.find(h => h.pageId === page.id)?.match).toBe('semantic')
  })

  test('an empty query finds nothing and the limit holds', async () => {
    expect(await search('  ')).toEqual({ hits: [], keywordHits: 0, bestSimilarity: null })
    expect((await search('the', 1)).hits).toHaveLength(1)
  })
})

test('GET /search answers hits and records the search', async () => {
  const user = owner
  const app = new Hono<Env>()
  app.use(async (c, next) => {
    c.set('user', user)
    await next()
  })
  app.route('/', searchRoutes(services))
  const response = await app.request('/search?q=insurance&limit=5')
  const hits = await response.json()
  expect(hits[0].pageId).toBe(clinic)
  const [event] = await sql`SELECT * FROM events WHERE tool = 'search' ORDER BY id DESC LIMIT 1`
  expect(event).toMatchObject({
    user_id: user.id,
    actor: 'admin',
    query: 'insurance',
    result_count: hits.length,
    keyword_hits: 1,
  })
  expect(event!.best_similarity).toBeGreaterThan(0)
})

test('indexStatus counts live pages, pending pages and chunks', async () => {
  const before = await indexStatus(sql)
  await pages.createPage({ spaceId: space.id, title: 'Pending', markdown: 'later' }, ME)
  const after = await indexStatus(sql)
  expect(after).toMatchObject({
    pages: before.pages + 1,
    pendingPages: before.pendingPages + 1,
    indexedPages: before.indexedPages,
    model: 'test/fake-embeddings',
  })
  expect(after.chunks).toBeGreaterThan(0)
})

test('e5 results keep only passages close to the best one, other models keep all', () => {
  const e5 = thresholdsFor('intfloat/multilingual-e5-small')
  // A real match well ahead of the rest.
  expect(closeEnough([0.88, 0.8, 0.79], e5)).toBe(1)
  // Two close matches, then noise below the floor.
  expect(closeEnough([0.83, 0.81, 0.77], e5)).toBe(2)
  // Nothing close at all.
  expect(closeEnough([0.76, 0.75], e5)).toBe(0)
  expect(closeEnough([0.3, 0.1], thresholdsFor('nomic-embed-text'))).toBe(2)
  expect(closeEnough([], e5)).toBe(0)
})

describe('the space filter', () => {
  let shown: Space
  let hidden: Space
  let shownIds: number[]

  beforeAll(async () => {
    shown = await pages.createSpace('Shown', owner.id)
    hidden = await pages.createSpace('Hidden', owner.id)
    // The hidden pages match better: the word in the title and three times in the text.
    for (let i = 0; i < 6; i++) {
      await pages.createPage(
        { spaceId: hidden.id, title: `Lantern ${i}`, markdown: 'lantern lantern lantern' },
        CLAUDE,
      )
    }
    shownIds = []
    for (let i = 0; i < 3; i++) {
      const page = await pages.createPage(
        { spaceId: shown.id, title: `Shelf ${i}`, markdown: `A lantern stands here, ${i}.` },
        CLAUDE,
      )
      shownIds.push(page.id)
    }
    await index()
  })

  test('one space: the limit is still filled when better hits are hidden', async () => {
    const result = await searchPages(services, 'lantern', 3, [shown.id])
    expect(result.hits.map(hit => hit.pageId).toSorted()).toEqual(shownIds.toSorted())
    expect(result.keywordHits).toBe(3)
    const all = await searchPages(services, 'lantern', 3)
    expect(all.hits.every(hit => hit.path.startsWith('hidden/'))).toBe(true)
  })

  test('by meaning too', async () => {
    const result = await searchPages(services, 'lantern', 10, [shown.id])
    expect(result.hits.every(hit => hit.path.startsWith('shown/'))).toBe(true)
    expect(result.hits.some(hit => hit.match !== 'keyword')).toBe(true)
  })

  test('an empty list finds nothing, null finds everything', async () => {
    expect(await searchPages(services, 'lantern', 10, [])).toEqual({
      hits: [],
      keywordHits: 0,
      bestSimilarity: null,
    })
    fake.failing = true
    expect((await searchPages(services, 'lantern', 10, [])).hits).toEqual([])
    fake.failing = false
    // Without a filter: all nine by keyword, and other pages near by meaning.
    expect((await searchPages(services, 'lantern', 20, null)).keywordHits).toBe(9)
  })

  test('indexStatus counts only the spaces given', async () => {
    const status = await indexStatus(sql, [shown.id])
    expect(status).toMatchObject({ pages: 3, indexedPages: 3, pendingPages: 0 })
    expect(status.chunks).toBeGreaterThanOrEqual(3)
    expect(await indexStatus(sql, [])).toMatchObject({ pages: 0, chunks: 0 })
  })
})
