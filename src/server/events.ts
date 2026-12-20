/**
 * Activity log: one row per MCP tool call and per search in the app.
 * Best effort: losing a row must never fail the call it describes.
 */

import type { Sql } from './db.ts'
import { errorMessage, log } from './log.ts'

export type EventInput = {
  /** Whose statistics the row counts in. */
  userId: number
  actor: string
  tool: string
  pagePath?: string | null
  query?: string | null
  resultCount?: number | null
  durationMs?: number | null
  ok?: boolean
  error?: string | null
  keywordHits?: number | null
  bestSimilarity?: number | null
}

export async function recordEvent(sql: Sql, event: EventInput): Promise<void> {
  try {
    await sql`
      INSERT INTO events (user_id, actor, tool, page_path, query, result_count, duration_ms, ok, error,
                          keyword_hits, best_similarity)
      VALUES (${event.userId}, ${event.actor}, ${event.tool}, ${event.pagePath ?? null}, ${event.query ?? null},
              ${event.resultCount ?? null}, ${event.durationMs ?? null}, ${event.ok ?? true},
              ${event.error ?? null}, ${event.keywordHits ?? null}, ${event.bestSimilarity ?? null})
    `
  } catch (error) {
    log.warn('event log write failed', { error: errorMessage(error) })
  }
}
