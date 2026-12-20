/**
 * Statistics: v1's dashboard panels, now from one database. What is in the
 * wiki, what the AIs did with it, whether search keeps up, and how much space
 * uploads take.
 *
 * Every user gets their own: content from the spaces they can read, activity
 * from their own searches and AI logins. Sizes of the whole install are for
 * admins only.
 */

import { Hono } from 'hono'
import { userWiki } from './access.ts'
import type { Env } from './auth.ts'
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
export type CallPoint = { date: string; value: number }
export type Bucket = 'day' | 'month'

/** Past this many days, all time is drawn as months: a column per day stops being readable. */
const MAX_DAY_COLUMNS = 366

export type Stats = {
  /** Null for all time. */
  days: number | null
  totals: {
    spaces: number
    pages: number
    words: number
    versions: number
    /** Sizes of the whole install: null unless you are an admin. */
    files: number | null
    fileBytes: number | null
    databaseBytes: number | null
  }
  /** AI calls over the period, in UTC. A month is named by its first day. */
  calls: { bucket: Bucket; points: CallPoint[] }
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

/** Days from the UTC day of `first` to the UTC day of `now`, both included. */
const daySpan = (first: number, now: number) =>
  Math.max(Math.floor(now / DAY_MS) - Math.floor(first / DAY_MS) + 1, 1)

/** Whose statistics: their own events, the pages of the spaces they can read. */
export type StatsScope = { userId: number; spaceIds: number[]; admin: boolean }

export async function collectStats(
  sql: Sql,
  scope: StatsScope,
  thresholds: Thresholds | null,
  days: number | null = 30,
  staleDays = 180,
): Promise<Stats> {
  const { userId, spaceIds } = scope
  // Without thresholds for the model, a search without a keyword hit counts as poor.
  const poor = thresholds?.poor ?? 2
  const now = Date.now()
  // All time starts the chart at the first AI call, so it has no empty start. Every other
  // panel starts at the epoch: the owner's searches from before that call still count.
  let firstCall: number | null = null
  if (days === null) {
    const [row] = await sql`
      SELECT min(ts) AS first FROM events WHERE tool <> 'search' AND user_id = ${userId}
    `
    firstCall = row?.first ? new Date(row.first as string | Date).getTime() : null
  }
  const since = days === null ? new Date(0) : new Date(now - days * DAY_MS)
  const chartDays = days ?? (firstCall === null ? 0 : daySpan(firstCall, now))
  const bucket: Bucket = chartDays > MAX_DAY_COLUMNS ? 'month' : 'day'
  // From a fixed pair, never from the request.
  const unit = bucket === 'month' ? 'month' : 'day'
  const staleBefore = new Date(now - staleDays * DAY_MS)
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
      WHERE p.parent_id IS NULL AND p.deleted_at IS NULL AND p.space_id = ANY(${spaceIds}::int[])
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
    sql.unsafe(
      `SELECT
        (SELECT count(*)::int FROM spaces WHERE id = ANY($1::int[])) AS spaces,
        (SELECT count(*)::int FROM pages p WHERE p.deleted_at IS NULL AND p.space_id = ANY($1::int[])) AS pages,
        (SELECT coalesce(sum(${WORDS}), 0)::bigint FROM pages p
         WHERE p.deleted_at IS NULL AND p.space_id = ANY($1::int[])) AS words,
        (SELECT count(*)::int FROM page_versions v JOIN pages p ON p.id = v.page_id
         WHERE p.space_id = ANY($1::int[])) AS versions
        ${
          scope.admin
            ? `, (SELECT count(*)::int FROM files) AS files,
               (SELECT coalesce(sum(size), 0)::bigint FROM files) AS file_bytes,
               pg_database_size(current_database())::bigint AS database_bytes`
            : ''
        }`,
      [spaceIds],
    ),
    sql`
      SELECT to_char(date_trunc(${unit}, ts AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS date,
             count(*)::int AS n
      FROM events WHERE ts >= ${since} AND tool <> 'search' AND user_id = ${userId}
      GROUP BY 1 ORDER BY 1
    `,
    sql`
      SELECT tool AS label, count(*)::int AS n FROM events
      WHERE ts >= ${since} AND tool <> 'search' AND user_id = ${userId}
      GROUP BY 1 ORDER BY 2 DESC
    `,
    sql`
      SELECT actor AS label, count(*)::int AS n FROM events
      WHERE ts >= ${since} AND tool <> 'search' AND user_id = ${userId}
      GROUP BY 1 ORDER BY 2 DESC
    `,
    sql`
      SELECT s.name AS label, count(p.id)::int AS n
      FROM spaces s LEFT JOIN pages p ON p.space_id = s.id AND p.deleted_at IS NULL
      WHERE s.id = ANY(${spaceIds}::int[])
      GROUP BY s.id, s.name ORDER BY 2 DESC, s.name
    `,
    sql`
      SELECT query, count(*)::int AS n, max(ts) AS last_seen FROM events
      WHERE ts >= ${since} AND coalesce(query, '') <> '' AND user_id = ${userId}
      GROUP BY 1 ORDER BY 2 DESC LIMIT 10
    `,
    // Both methods scored poorly: no keyword hit and no close vector match.
    sql`
      SELECT query, count(*)::int AS n, max(ts) AS last_seen FROM events
      WHERE ts >= ${since} AND coalesce(query, '') <> '' AND ok AND user_id = ${userId}
        AND coalesce(keyword_hits, 0) = 0
        AND coalesce(best_similarity, 0) < ${poor}
      GROUP BY 1 ORDER BY 2 DESC, 3 DESC LIMIT 10
    `,
    sql.unsafe(
      `SELECT p.id, p.title, p.updated_at, ${WORDS} AS words FROM pages p
       WHERE p.deleted_at IS NULL AND p.updated_at < $1 AND p.space_id = ANY($2::int[])
       ORDER BY p.updated_at LIMIT 10`,
      [staleBefore, spaceIds],
    ),
    sql.unsafe(
      `SELECT p.id, p.title, p.updated_at, ${WORDS} AS words FROM pages p
       WHERE p.deleted_at IS NULL AND p.space_id = ANY($1::int[])
       ORDER BY length(p.markdown) DESC LIMIT 10`,
      [spaceIds],
    ),
    sql`
      SELECT count(*)::int AS pages,
             count(*) FILTER (WHERE indexed_rev >= rev)::int AS indexed,
             (SELECT count(*)::int FROM chunks c JOIN pages cp ON cp.id = c.page_id
              WHERE cp.deleted_at IS NULL AND cp.space_id = ANY(${spaceIds}::int[])) AS chunks
      FROM pages WHERE deleted_at IS NULL AND space_id = ANY(${spaceIds}::int[])
    `,
    sql`SELECT value FROM settings WHERE key = 'embedding_model'`,
    sql`
      SELECT tool, coalesce(error, 'unknown') AS error, ts FROM events
      WHERE ts >= ${since} AND NOT ok AND user_id = ${userId} ORDER BY ts DESC LIMIT 10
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

  const points = perDay.map(r => ({ date: String(r.date), value: Number(r.n) }))

  return {
    days,
    totals: {
      spaces: Number(totals?.spaces ?? 0),
      pages: Number(totals?.pages ?? 0),
      words: Number(totals?.words ?? 0),
      versions: Number(totals?.versions ?? 0),
      files: scope.admin ? Number(totals?.files ?? 0) : null,
      fileBytes: scope.admin ? Number(totals?.file_bytes ?? 0) : null,
      databaseBytes: scope.admin ? Number(totals?.database_bytes ?? 0) : null,
    },
    calls: {
      bucket,
      points:
        bucket === 'month' && firstCall !== null
          ? fillMonths(points, firstCall, now)
          : fillDays(points, chartDays, now),
    },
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
export function fillDays(points: CallPoint[], days: number, now = Date.now()): CallPoint[] {
  const known = new Map(points.map(p => [p.date, p.value]))
  return Array.from({ length: days }, (_, i) => {
    const date = new Date(now - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10)
    return { date, value: known.get(date) ?? 0 }
  })
}

/** Every month from the one of `first` to the current one, named by its first day, in UTC. */
export function fillMonths(points: CallPoint[], first: number, now = Date.now()): CallPoint[] {
  const known = new Map(points.map(p => [p.date, p.value]))
  const start = new Date(Math.min(first, now))
  const end = new Date(now)
  const count =
    (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    end.getUTCMonth() -
    start.getUTCMonth() +
    1
  return Array.from({ length: count }, (_, i) => {
    // Date.UTC rolls month 12 over into the next year, and day 1 never overflows.
    const date = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1))
      .toISOString()
      .slice(0, 10)
    return { date, value: known.get(date) ?? 0 }
  })
}

/** Mounted under /api, behind the login. */
export function statsRoutes(services: Services): Hono<Env> {
  const app = new Hono<Env>()
  app.get('/stats', async c => {
    const raw = c.req.query('days')
    const days = raw === 'all' ? null : Math.min(Math.max(Number(raw ?? 30) || 30, 1), 365)
    const thresholds = thresholdsFor(services.config.EMBEDDINGS_MODEL)
    const { user } = c.var
    const wiki = await userWiki(services.sql, services.pages, user.id)
    const scope = { userId: user.id, spaceIds: wiki.readable, admin: user.role === 'admin' }
    return c.json(await collectStats(services.sql, scope, thresholds, days))
  })
  return app
}
