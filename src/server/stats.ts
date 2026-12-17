/**
 * Statistics: v1's dashboard panels, now from one database. What is in the
 * wiki, what the AIs did with it, whether search keeps up, and how much space
 * uploads take.
 */

import { Hono } from 'hono'
import type { Sql } from './db.ts'
import { type Thresholds, thresholdsFor } from './search.ts'
import type { Services } from './services.ts'

const WRITE_TOOLS = [
  'create_space',
  'create_page',
  'edit_page',
  'append_to_page',
  'update_page',
  'move_page',
  'delete_page',
  'restore_page_version',
  'save_conversation',
  'capture_note',
]

const DAY_MS = 86_400_000

export type Bar = { label: string; value: number }
export type QueryRow = { query: string; count: number; lastSeen: string }
export type PageRow = { path: string; title: string; updatedAt: string; words: number }

export type Stats = {
  days: number
  totals: {
    spaces: number
    pages: number
    words: number
    versions: number
    files: number
    fileBytes: number
    databaseBytes: number
  }
  callsPerDay: Array<{ date: string; value: number }>
  byTool: Bar[]
  byActor: Bar[]
  readCalls: number
  writeCalls: number
  pagesPerSpace: Bar[]
  topQueries: QueryRow[]
  poorQueries: QueryRow[]
  stale: PageRow[]
  largest: PageRow[]
  index: {
    pages: number
    indexedPages: number
    pendingPages: number
    chunks: number
    model: string | null
  }
  failures: Array<{ tool: string; error: string; ts: string }>
}

const iso = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : String(value ?? '')

/** Words in the live pages, counted in Postgres so no page text leaves the database. */
const WORDS = `regexp_count(p.markdown, '\\S+')`

export async function collectStats(
  sql: Sql,
  thresholds: Thresholds | null,
  days = 30,
  staleDays = 180,
): Promise<Stats> {
  // Without thresholds for the model, a search without a keyword hit counts as poor.
  const poor = thresholds?.poor ?? 2
  const since = new Date(Date.now() - days * DAY_MS)
  const staleBefore = new Date(Date.now() - staleDays * DAY_MS)
  const pageRow = (r: Record<string, unknown>): PageRow => ({
    path: String(r.path),
    title: String(r.title),
    updatedAt: iso(r.updated_at),
    words: Number(r.words ?? 0),
  })

  // Paths, built once for the page lists below.
  const paths = sql`
    WITH RECURSIVE tree AS (
      SELECT p.id, s.slug || '/' || p.slug AS path
      FROM pages p JOIN spaces s ON s.id = p.space_id
      WHERE p.parent_id IS NULL AND p.deleted_at IS NULL
      UNION ALL
      SELECT c.id, tree.path || '/' || c.slug
      FROM pages c JOIN tree ON c.parent_id = tree.id
      WHERE c.deleted_at IS NULL
    )
    SELECT id, path FROM tree
  `

  const [
    [totals],
    perDay,
    byTool,
    byActor,
    perSpace,
    topQueries,
    poorQueries,
    stale,
    largest,
    [index],
    [model],
    failures,
    pathRows,
  ] = await Promise.all([
    sql.unsafe(`
      SELECT
        (SELECT count(*)::int FROM spaces) AS spaces,
        (SELECT count(*)::int FROM pages WHERE deleted_at IS NULL) AS pages,
        (SELECT coalesce(sum(${WORDS}), 0)::bigint FROM pages p WHERE p.deleted_at IS NULL) AS words,
        (SELECT count(*)::int FROM page_versions) AS versions,
        (SELECT count(*)::int FROM files) AS files,
        (SELECT coalesce(sum(size), 0)::bigint FROM files) AS file_bytes,
        pg_database_size(current_database())::bigint AS database_bytes
    `),
    sql`
      SELECT to_char(date_trunc('day', ts), 'YYYY-MM-DD') AS date, count(*)::int AS n
      FROM events WHERE ts >= ${since} AND tool <> 'search' GROUP BY 1 ORDER BY 1
    `,
    sql`
      SELECT tool AS label, count(*)::int AS n FROM events
      WHERE ts >= ${since} AND tool <> 'search' GROUP BY 1 ORDER BY 2 DESC
    `,
    sql`
      SELECT actor AS label, count(*)::int AS n FROM events
      WHERE ts >= ${since} AND tool <> 'search' GROUP BY 1 ORDER BY 2 DESC
    `,
    sql`
      SELECT s.name AS label, count(p.id)::int AS n
      FROM spaces s LEFT JOIN pages p ON p.space_id = s.id AND p.deleted_at IS NULL
      GROUP BY s.id, s.name ORDER BY 2 DESC, s.name
    `,
    sql`
      SELECT query, count(*)::int AS n, max(ts) AS last_seen FROM events
      WHERE ts >= ${since} AND coalesce(query, '') <> '' GROUP BY 1 ORDER BY 2 DESC LIMIT 10
    `,
    // Both methods scored poorly: no keyword hit and no close vector match.
    sql`
      SELECT query, count(*)::int AS n, max(ts) AS last_seen FROM events
      WHERE ts >= ${since} AND coalesce(query, '') <> '' AND ok
        AND coalesce(keyword_hits, 0) = 0
        AND coalesce(best_similarity, 0) < ${poor}
      GROUP BY 1 ORDER BY 2 DESC, 3 DESC LIMIT 10
    `,
    sql.unsafe(
      `SELECT p.id, p.title, p.updated_at, ${WORDS} AS words FROM pages p
       WHERE p.deleted_at IS NULL AND p.updated_at < $1 ORDER BY p.updated_at LIMIT 10`,
      [staleBefore],
    ),
    sql.unsafe(
      `SELECT p.id, p.title, p.updated_at, ${WORDS} AS words FROM pages p
       WHERE p.deleted_at IS NULL ORDER BY length(p.markdown) DESC LIMIT 10`,
    ),
    sql`
      SELECT count(*)::int AS pages,
             count(*) FILTER (WHERE indexed_rev >= rev)::int AS indexed,
             (SELECT count(*)::int FROM chunks) AS chunks
      FROM pages WHERE deleted_at IS NULL
    `,
    sql`SELECT value FROM settings WHERE key = 'embedding_model'`,
    sql`
      SELECT tool, coalesce(error, 'unknown') AS error, ts FROM events
      WHERE ts >= ${since} AND NOT ok ORDER BY ts DESC LIMIT 10
    `,
    paths,
  ])

  const pathOf = new Map(pathRows.map(r => [r.id as number, String(r.path)]))
  const withPath = (rows: Array<Record<string, unknown>>) =>
    rows.map(r => pageRow({ ...r, path: pathOf.get(r.id as number) ?? '' }))
  const bars = (rows: Array<Record<string, unknown>>): Bar[] =>
    rows.map(r => ({ label: String(r.label), value: Number(r.n) }))
  const queries = (rows: Array<Record<string, unknown>>): QueryRow[] =>
    rows.map(r => ({ query: String(r.query), count: Number(r.n), lastSeen: iso(r.last_seen) }))

  const tools = bars(byTool)
  const writeCalls = tools
    .filter(t => WRITE_TOOLS.includes(t.label))
    .reduce((sum, t) => sum + t.value, 0)
  const total = tools.reduce((sum, t) => sum + t.value, 0)

  return {
    days,
    totals: {
      spaces: Number(totals?.spaces ?? 0),
      pages: Number(totals?.pages ?? 0),
      words: Number(totals?.words ?? 0),
      versions: Number(totals?.versions ?? 0),
      files: Number(totals?.files ?? 0),
      fileBytes: Number(totals?.file_bytes ?? 0),
      databaseBytes: Number(totals?.database_bytes ?? 0),
    },
    callsPerDay: fillDays(
      perDay.map(r => ({ date: String(r.date), value: Number(r.n) })),
      days,
    ),
    byTool: tools,
    byActor: bars(byActor),
    readCalls: total - writeCalls,
    writeCalls,
    pagesPerSpace: bars(perSpace),
    topQueries: queries(topQueries),
    poorQueries: queries(poorQueries),
    stale: withPath(stale),
    largest: withPath(largest),
    index: {
      pages: Number(index?.pages ?? 0),
      indexedPages: Number(index?.indexed ?? 0),
      pendingPages: Number(index?.pages ?? 0) - Number(index?.indexed ?? 0),
      chunks: Number(index?.chunks ?? 0),
      model: model ? String(model.value) : null,
    },
    failures: failures.map(r => ({ tool: String(r.tool), error: String(r.error), ts: iso(r.ts) })),
  }
}

/** A day without calls is a real zero, not a missing point. */
export function fillDays(
  points: Array<{ date: string; value: number }>,
  days: number,
  now = Date.now(),
): Array<{ date: string; value: number }> {
  const known = new Map(points.map(p => [p.date, p.value]))
  return Array.from({ length: days }, (_, i) => {
    const date = new Date(now - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10)
    return { date, value: known.get(date) ?? 0 }
  })
}

/** Mounted under /api, behind the login. */
export function statsRoutes(services: Services): Hono {
  const app = new Hono()
  app.get('/stats', async c => {
    const days = Math.min(Math.max(Number(c.req.query('days') ?? 30) || 30, 1), 365)
    const thresholds = thresholdsFor(services.config.EMBEDDINGS_MODEL)
    return c.json(await collectStats(services.sql, thresholds, days))
  })
  return app
}
