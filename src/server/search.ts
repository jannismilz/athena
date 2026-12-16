import { Hono } from 'hono'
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

/** Keyword and vector search merged by rank fusion. Placeholder until search lands. */
export async function searchPages(
  _services: Services,
  _query: string,
  _limit = 10,
): Promise<SearchResult> {
  return { hits: [], keywordHits: 0, bestSimilarity: null }
}

/** Mounted under /api, behind the login. */
export function searchRoutes(_services: Services): Hono {
  const app = new Hono()
  app.get('/search', c => c.json([]))
  return app
}
