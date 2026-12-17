import { expect, test } from 'bun:test'
import { recordEvent } from './events.ts'
import { OWNER, PageService } from './pages.ts'
import { thresholdsFor } from './search.ts'
import { collectStats, fillDays } from './stats.ts'
import { testDatabase } from './testing.ts'

const sql = await testDatabase()
const pages = new PageService(sql, { normalize: text => text })

test('statistics describe the wiki, the AI calls and poor searches', async () => {
  const space = await pages.createSpace('Work')
  const parent = await pages.createPage({ spaceId: space.id, title: 'Servers' }, OWNER)
  await pages.createPage(
    { parentId: parent.id, title: 'DNS', markdown: 'one two three four\n' },
    OWNER,
  )
  await sql`INSERT INTO files (name, mime, size, data) VALUES ('a.bin', 'application/octet-stream', 3, '\\x010203')`

  await recordEvent(sql, { actor: 'Claude', tool: 'get_page', pagePath: 'work/servers' })
  await recordEvent(sql, { actor: 'Claude', tool: 'update_page', pagePath: 'work/servers' })
  await recordEvent(sql, {
    actor: 'Cursor',
    tool: 'search_knowledge',
    query: 'vpn',
    keywordHits: 0,
    bestSimilarity: 0.71,
  })
  await recordEvent(sql, {
    actor: 'You',
    tool: 'search',
    query: 'dns',
    keywordHits: 1,
    bestSimilarity: 0.9,
  })
  await recordEvent(sql, { actor: 'Claude', tool: 'get_page', ok: false, error: 'No page' })
  // Found by meaning only: poor below 0.82 with e5, always poor for other models.
  await recordEvent(sql, {
    actor: 'You',
    tool: 'search',
    query: 'tax',
    keywordHits: 0,
    bestSimilarity: 0.81,
  })
  await recordEvent(sql, {
    actor: 'You',
    tool: 'search',
    query: 'boiler',
    keywordHits: 0,
    bestSimilarity: 0.85,
  })

  const stats = await collectStats(sql, thresholdsFor('intfloat/multilingual-e5-small'))
  expect(stats.totals).toMatchObject({ spaces: 1, pages: 2, words: 4, files: 1, fileBytes: 3 })
  expect(stats.byActor).toEqual([
    { label: 'Claude', value: 3 },
    { label: 'Cursor', value: 1 },
  ])
  expect(stats.writeCalls).toBe(1)
  expect(stats.readCalls).toBe(3)
  expect(stats.poorQueries.map(q => q.query).sort()).toEqual(['tax', 'vpn'])
  const otherModel = await collectStats(sql, null)
  expect(otherModel.poorQueries.map(q => q.query).sort()).toEqual(['boiler', 'tax', 'vpn'])
  expect(stats.topQueries).toHaveLength(4)
  expect(stats.largest[0]?.path).toBe('work/servers/dns')
  expect(stats.pagesPerSpace).toEqual([{ label: 'Work', value: 2 }])
  expect(stats.index.pendingPages).toBe(2)
  expect(stats.failures).toHaveLength(1)
  expect(stats.callsPerDay).toHaveLength(30)
  expect(stats.callsPerDay.at(-1)?.value).toBe(4)
})

test('days without calls count as zero', () => {
  const now = Date.parse('2026-12-16T12:00:00Z')
  expect(fillDays([{ date: '2026-12-15', value: 2 }], 3, now)).toEqual([
    { date: '2026-12-14', value: 0 },
    { date: '2026-12-15', value: 2 },
    { date: '2026-12-16', value: 0 },
  ])
})
