import { expect, test } from 'bun:test'
import { recordEvent } from './events.ts'
import { PageService } from './pages.ts'
import { thresholdsFor } from './search.ts'
import { collectStats, fillDays, fillMonths, type StatsScope } from './stats.ts'
import { ME, testDatabase, testUser } from './testing.ts'

const sql = await testDatabase()
const { id: userId } = await testUser(sql)
const pages = new PageService(sql, { normalize: text => text })

/** The statistics of the admin, who owns every space in these tests. */
const mine = async (): Promise<StatsScope> => ({
  userId,
  spaceIds: (await pages.listSpaces()).map(s => s.id),
  admin: true,
})

test('statistics describe the wiki, the AI calls and poor searches', async () => {
  const space = await pages.createSpace('Work', userId)
  const parent = await pages.createPage({ spaceId: space.id, title: 'Servers' }, ME)
  await pages.createPage(
    { parentId: parent.id, title: 'DNS', markdown: 'one two three four\n' },
    ME,
  )
  await sql`INSERT INTO files (name, mime, size, data) VALUES ('a.bin', 'application/octet-stream', 3, '\\x010203')`

  await recordEvent(sql, { userId, actor: 'Claude', tool: 'get_page', pagePath: 'work/servers' })
  await recordEvent(sql, { userId, actor: 'Claude', tool: 'update_page', pagePath: 'work/servers' })
  await recordEvent(sql, {
    userId,
    actor: 'Cursor',
    tool: 'search_knowledge',
    query: 'vpn',
    keywordHits: 0,
    bestSimilarity: 0.71,
  })
  await recordEvent(sql, {
    userId,
    actor: 'admin',
    tool: 'search',
    query: 'dns',
    keywordHits: 1,
    bestSimilarity: 0.9,
  })
  await recordEvent(sql, { userId, actor: 'Claude', tool: 'get_page', ok: false, error: 'No page' })
  // Found by meaning only: poor below 0.82 with e5, always poor for other models.
  await recordEvent(sql, {
    userId,
    actor: 'admin',
    tool: 'search',
    query: 'tax',
    keywordHits: 0,
    bestSimilarity: 0.81,
  })
  await recordEvent(sql, {
    userId,
    actor: 'admin',
    tool: 'search',
    query: 'boiler',
    keywordHits: 0,
    bestSimilarity: 0.85,
  })

  const stats = await collectStats(
    sql,
    await mine(),
    thresholdsFor('intfloat/multilingual-e5-small'),
  )
  expect(stats.totals).toMatchObject({ spaces: 1, pages: 2, words: 4, files: 1, fileBytes: 3 })
  expect(stats.byActor).toEqual([
    { label: 'Claude', value: 3 },
    { label: 'Cursor', value: 1 },
  ])
  expect(stats.writeCalls).toBe(1)
  expect(stats.readCalls).toBe(3)
  expect(stats.poorQueries.map(q => q.query).sort()).toEqual(['tax', 'vpn'])
  const otherModel = await collectStats(sql, await mine(), null)
  expect(otherModel.poorQueries.map(q => q.query).sort()).toEqual(['boiler', 'tax', 'vpn'])
  expect(stats.topQueries).toHaveLength(4)
  expect(stats.largest[0]?.path).toBe('work/servers/dns')
  expect(stats.pagesPerSpace).toEqual([{ label: 'Work', value: 2 }])
  expect(stats.index.pendingPages).toBe(2)
  expect(stats.failures).toHaveLength(1)
  expect(stats.calls.bucket).toBe('day')
  expect(stats.calls.points).toHaveLength(30)
  expect(stats.calls.points.at(-1)?.value).toBe(4)
})

const DAY_MS = 86_400_000

/** `recordEvent` always uses now, so old events go in with their own timestamp. */
async function eventAt(ago: number, tool = 'get_page', actor = 'Claude', query?: string) {
  const ts = new Date(Date.now() - ago)
  await sql`INSERT INTO events (ts, user_id, actor, tool, query) VALUES (${ts}, ${userId}, ${actor}, ${tool}, ${query ?? null})`
}

test('all time without any AI calls has no points', async () => {
  await sql`DELETE FROM events`
  const stats = await collectStats(sql, await mine(), null, null)
  expect(stats.days).toBeNull()
  expect(stats.calls).toEqual({ bucket: 'day', points: [] })
  expect(stats.byTool).toEqual([])
})

test('all time starts at the first AI call', async () => {
  await sql`DELETE FROM events`
  await eventAt(10 * DAY_MS)
  await eventAt(0)
  const stats = await collectStats(sql, await mine(), null, null)
  expect(stats.calls.bucket).toBe('day')
  expect(stats.calls.points).toHaveLength(11)
  expect(stats.calls.points[0]?.value).toBe(1)
  expect(stats.calls.points.at(-1)?.value).toBe(1)
})

test('all time over years counts months, and the periods agree on old calls', async () => {
  await sql`DELETE FROM events`
  await eventAt(3 * 365 * DAY_MS, 'get_page', 'Old client')
  await eventAt(400 * DAY_MS, 'update_page')
  await eventAt(DAY_MS)
  await eventAt(0)
  // The user searched before any AI did.
  await eventAt(4 * 365 * DAY_MS, 'search', 'admin', 'boiler')

  const all = await collectStats(sql, await mine(), null, null)
  expect(all.calls.bucket).toBe('month')
  expect(all.calls.points.length).toBeGreaterThanOrEqual(36)
  expect(all.calls.points.length).toBeLessThanOrEqual(38)
  expect(all.calls.points.every(p => p.date.endsWith('-01'))).toBe(true)
  expect(all.calls.points.some(p => p.value === 0)).toBe(true)
  expect(all.calls.points.reduce((sum, p) => sum + p.value, 0)).toBe(4)
  expect(all.calls.points[0]?.value).toBe(1)
  expect(all.byActor).toEqual([
    { label: 'Claude', value: 3 },
    { label: 'Old client', value: 1 },
  ])
  expect(all.writeCalls).toBe(1)
  expect(all.topQueries.map(q => q.query)).toEqual(['boiler'])

  const year = await collectStats(sql, await mine(), null, 365)
  expect(year.days).toBe(365)
  expect(year.calls.bucket).toBe('day')
  expect(year.calls.points).toHaveLength(365)
  expect(year.byActor).toEqual([{ label: 'Claude', value: 2 }])
  expect(year.byTool).toEqual([{ label: 'get_page', value: 2 }])
  expect(year.topQueries).toEqual([])
})

test('days without calls count as zero', () => {
  const now = Date.parse('2026-12-16T12:00:00Z')
  expect(fillDays([{ date: '2026-12-15', value: 2 }], 3, now)).toEqual([
    { date: '2026-12-14', value: 0 },
    { date: '2026-12-15', value: 2 },
    { date: '2026-12-16', value: 0 },
  ])
})

test('months are filled from the first to the current one', () => {
  const first = Date.parse('2025-11-30T23:00:00Z')
  const now = Date.parse('2026-03-31T12:00:00Z')
  expect(fillMonths([{ date: '2026-01-01', value: 5 }], first, now)).toEqual([
    { date: '2025-11-01', value: 0 },
    { date: '2025-12-01', value: 0 },
    { date: '2026-01-01', value: 5 },
    { date: '2026-02-01', value: 0 },
    { date: '2026-03-01', value: 0 },
  ])
  // From the 31st across February: adding a month to a date would skip it.
  const months = fillMonths([], Date.parse('2025-12-31T10:00:00Z'), now).map(p => p.date)
  expect(months).toEqual(['2025-12-01', '2026-01-01', '2026-02-01', '2026-03-01'])
})
