/**
 * Search: Postgres full text and vector similarity, merged by rank fusion.
 *
 * Keyword search finds names, numbers and exact terms; vector search finds a
 * passage that says the same thing in other words. Their scores cannot be
 * compared, so the two lists are merged by rank (reciprocal rank fusion) and
 * a page found by both rises. Without the embedding service, keyword search
 * still answers.
 */

import { Hono } from 'hono'
import { userWiki } from './access.ts'
import type { Env } from './auth.ts'
import { getSetting, type Sql } from './db.ts'
import { embeddingsFor } from './embeddings.ts'
import { recordEvent } from './events.ts'
import { MODEL_SETTING } from './indexer.ts'
import { errorMessage, log } from './log.ts'
import type { Services } from './services.ts'

export type SearchHit = {
  pageId: number
  path: string
  title: string
  /** Headings above the best matching passage, outermost first. */
  headings: string[]
  snippet: string
  match: 'keyword' | 'semantic' | 'both'
  score: number
}

export type SearchResult = {
  hits: SearchHit[]
  /** For search quality statistics. */
  keywordHits: number
  bestSimilarity: number | null
}

/*
 * Thresholds for multilingual-e5-small, measured with the real model on German
 * and English pages. Its cosine similarities bunch between 0.7 and 0.9: pages
 * that answer a question scored 0.80 to 0.90, the best page for an unrelated
 * question up to 0.81, and pages that did not match 0.76 on average. No single
 * value separates the two, so results are cut in two steps and the statistics
 * use a stricter line than the results do.
 */

export type Thresholds = {
  /** Passages below this never show up as results: clear noise. */
  min: number
  /** Passages further than this below the best one are the tail of the list. */
  margin: number
  /**
   * A search whose best passage stays below this counts as one that found
   * nothing. Strict on purpose: a weak real match listed there costs a glance,
   * a missing page never listed there is never written.
   */
  poor: number
}

const E5: Thresholds = { min: 0.78, margin: 0.05, poor: 0.82 }

/**
 * Thresholds for the configured model. Other models score on other scales, so
 * they get none: every nearest passage takes part, as in v1, and only searches
 * without a keyword hit count as poor.
 */
export function thresholdsFor(model: string): Thresholds | null {
  return /e5/i.test(model) ? E5 : null
}

/** How many of the passages, nearest first, are close enough to show. */
export function closeEnough(similarities: number[], thresholds: Thresholds | null): number {
  const best = similarities[0]
  if (!thresholds || best === undefined) return similarities.length
  const floor = Math.max(thresholds.min, best - thresholds.margin)
  const index = similarities.findIndex(similarity => similarity < floor)
  return index === -1 ? similarities.length : index
}

/** RRF damping constant, the value from Cormack et al. that v1 used. */
const RRF_K = 60
const SNIPPET_CHARS = 300

type Ranked = { pageId: number; title: string; headings: string[]; snippet: string }

/**
 * Only pages in these spaces, filtered inside the SQL: filtering afterwards
 * would return too few hits, and the counts for the statistics would reveal
 * hidden pages. `null` means every space and is only for your own search; an
 * empty list finds nothing.
 */
export type SpaceFilter = number[] | null

const inSpaces = (sql: Sql, spaceIds: SpaceFilter, column = sql`space_id`) =>
  spaceIds ? sql`AND ${column} = ANY(${spaceIds}::int[])` : sql``

/** Keyword and vector search merged by rank fusion. */
export async function searchPages(
  services: Services,
  query: string,
  limit = 10,
  spaceIds: SpaceFilter = null,
): Promise<SearchResult> {
  const text = query.trim()
  const size = Math.min(Math.max(Math.trunc(limit) || 10, 1), 50)
  if (!text) return { hits: [], keywordHits: 0, bestSimilarity: null }

  const [strict, semantic] = await Promise.all([
    keywordSearch(services.sql, text, size, false, spaceIds),
    vectorSearch(services, text, size, spaceIds).catch(error => {
      log.warn('semantic search unavailable, keyword results only', {
        error: errorMessage(error),
      })
      return null
    }),
  ])
  // Questions in plain language rarely contain every word of a page. Search by
  // meaning answers those; while it is down, pages matching any word rank
  // instead. Only the strict matches count as keyword hits for the statistics.
  const keyword =
    !semantic && !strict.ranked.length
      ? { ...(await keywordSearch(services.sql, text, size, true, spaceIds)), total: 0 }
      : strict

  const fused = new Map<number, { score: number; keyword?: Ranked; semantic?: Ranked }>()
  const add = (list: Ranked[], kind: 'keyword' | 'semantic') =>
    list.forEach((hit, i) => {
      const entry = fused.get(hit.pageId) ?? { score: 0 }
      entry.score += 1 / (RRF_K + i + 1)
      entry[kind] = hit
      fused.set(hit.pageId, entry)
    })
  add(keyword.ranked, 'keyword')
  add(semantic?.ranked ?? [], 'semantic')

  const top = [...fused.values()].sort((a, b) => b.score - a.score).slice(0, size)
  const paths = await pathsOf(
    services.sql,
    top.map(e => (e.semantic ?? e.keyword)!.pageId),
  )
  const hits = top.map(({ score, keyword: k, semantic: s }): SearchHit => {
    // The passage carries headings, so it describes the hit better than a headline.
    const best = (s ?? k)!
    return {
      pageId: best.pageId,
      path: paths.get(best.pageId) ?? '',
      title: best.title,
      headings: best.headings,
      snippet: best.snippet,
      match: k && s ? 'both' : k ? 'keyword' : 'semantic',
      score,
    }
  })
  return { hits, keywordHits: keyword.total, bestSimilarity: semantic?.bestSimilarity ?? null }
}

async function keywordSearch(
  sql: Sql,
  text: string,
  size: number,
  anyWord: boolean,
  spaceIds: SpaceFilter,
): Promise<{ ranked: Ranked[]; total: number }> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu)
  if (!words) return { ranked: [], total: 0 }
  // Prefixes find a word while it is still being typed (`kube` finds `kubernetes`).
  // Skipped when the query uses websearch syntax, whose meaning they would blur.
  const operators = /"|(^|\s)-|\bor\b/i.test(text)
  const prefixes = (join: '&' | '|') => words.map(w => `${w}:*`).join(` ${join} `)
  const rows = await sql`
    WITH q AS (
      SELECT ${
        operators
          ? sql`websearch_to_tsquery('simple', ${text})`
          : anyWord
            ? sql`to_tsquery('simple', ${prefixes('|')})`
            : sql`websearch_to_tsquery('simple', ${text}) || to_tsquery('simple', ${prefixes('&')})`
      } AS query
    )
    SELECT id, title, count(*) OVER () AS total,
           ts_headline('simple', markdown, q.query,
             'MaxWords=40, MinWords=15, MaxFragments=2, FragmentDelimiter=" … ", StartSel="", StopSel=""'
           ) AS snippet
    FROM pages, q
    WHERE deleted_at IS NULL AND search @@ q.query ${inSpaces(sql, spaceIds)}
    ORDER BY ts_rank(search, q.query) DESC, updated_at DESC
    LIMIT ${size}
  `
  return {
    ranked: rows.map(row => ({
      pageId: row.id,
      title: row.title,
      headings: [],
      snippet: clip(row.snippet),
    })),
    total: Number(rows[0]?.total ?? 0),
  }
}

async function vectorSearch(
  services: Services,
  text: string,
  size: number,
  spaceIds: SpaceFilter,
): Promise<{ ranked: Ranked[]; bestSimilarity: number | null }> {
  const vector = `[${(await embeddingsFor(services.config).embedQuery(text)).join(',')}]`
  // Exact scan, no ANN index: a personal wiki has a few thousand chunks at most.
  // More chunks than pages are fetched, since one page often has several near the top.
  const rows = await services.sql`
    SELECT c.page_id, p.title, c.headings, c.content,
           1 - (c.embedding <=> ${vector}::vector) AS similarity
    FROM chunks c JOIN pages p ON p.id = c.page_id
    WHERE p.deleted_at IS NULL ${inSpaces(services.sql, spaceIds, services.sql`p.space_id`)}
    ORDER BY c.embedding <=> ${vector}::vector
    LIMIT ${size * 4}
  `
  // Nearest neighbours always exist, however unrelated. v1 merged them all in.
  const similarities = rows.map(row => Number(row.similarity))
  const close = rows.slice(
    0,
    closeEnough(similarities, thresholdsFor(services.config.EMBEDDINGS_MODEL)),
  )
  const ranked: Ranked[] = []
  const seen = new Set<number>()
  for (const row of close) {
    if (seen.has(row.page_id) || ranked.length >= size) continue
    seen.add(row.page_id)
    ranked.push({
      pageId: row.page_id,
      title: row.title,
      // The first entry is the page title, already in `title`.
      headings: (row.headings as string[]).slice(1),
      snippet: clip(row.content),
    })
  }
  return { ranked, bestSimilarity: similarities[0] ?? null }
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= SNIPPET_CHARS ? flat : `${flat.slice(0, SNIPPET_CHARS - 1)}…`
}

/** Paths of live pages: space slug and every ancestor's slug. */
async function pathsOf(sql: Sql, ids: number[]): Promise<Map<number, string>> {
  if (!ids.length) return new Map()
  const rows = await sql`
    WITH RECURSIVE up AS (
      SELECT id AS page_id, parent_id, space_id, slug::text AS path
      FROM pages WHERE id = ANY(${ids}::int[])
      UNION ALL
      SELECT up.page_id, p.parent_id, up.space_id, p.slug || '/' || up.path
      FROM up JOIN pages p ON p.id = up.parent_id
    )
    SELECT up.page_id, s.slug || '/' || up.path AS path
    FROM up JOIN spaces s ON s.id = up.space_id
    WHERE up.parent_id IS NULL
  `
  return new Map(rows.map(row => [row.page_id as number, row.path as string]))
}

export type IndexStatus = {
  pages: number
  indexedPages: number
  pendingPages: number
  chunks: number
  /** The model the index was built with, null before the indexer first ran. */
  model: string | null
}

/** Live pages only: trashed pages keep their chunks but are not searched. */
export async function indexStatus(sql: Sql, spaceIds: SpaceFilter = null): Promise<IndexStatus> {
  const [row] = await sql`
    SELECT count(*)::int AS pages,
           count(*) FILTER (WHERE indexed_rev >= rev)::int AS indexed,
           (SELECT count(*)::int FROM chunks c JOIN pages p ON p.id = c.page_id
            WHERE p.deleted_at IS NULL ${inSpaces(sql, spaceIds, sql`p.space_id`)}) AS chunks
    FROM pages WHERE deleted_at IS NULL ${inSpaces(sql, spaceIds)}
  `
  const pages = Number(row?.pages ?? 0)
  const indexedPages = Number(row?.indexed ?? 0)
  return {
    pages,
    indexedPages,
    pendingPages: pages - indexedPages,
    chunks: Number(row?.chunks ?? 0),
    model: await getSetting(sql, MODEL_SETTING),
  }
}

/** Mounted under /api, behind the login. */
export function searchRoutes(services: Services): Hono<Env> {
  const app = new Hono<Env>()
  app.get('/search', async c => {
    const query = (c.req.query('q') ?? '').trim()
    if (!query) return c.json([])
    const started = performance.now()
    // Only the spaces you can read. Without any, nothing is found.
    const wiki = await userWiki(services.sql, services.pages, c.var.user.id)
    const result = await searchPages(
      services,
      query,
      Number(c.req.query('limit') ?? 10),
      wiki.readable,
    )
    await recordEvent(services.sql, {
      userId: c.var.user.id,
      actor: c.var.user.username,
      tool: 'search',
      query,
      resultCount: result.hits.length,
      durationMs: Math.round(performance.now() - started),
      keywordHits: result.keywordHits,
      bestSimilarity: result.bestSimilarity,
    })
    return c.json(result.hits)
  })
  return app
}
