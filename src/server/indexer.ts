/**
 * The background worker that keeps the vector index in step with the pages.
 *
 * A page needs indexing while `indexed_rev < rev`. Saving never waits for the
 * embedding service: the worker catches up, at once after an AI write and
 * after a quiet pause for your typing (`index_after`). The chunks are derived
 * data; losing them costs only the time to re-embed.
 */

import { chunkMarkdown, passageText } from './chunks.ts'
import type { Sql } from './db.ts'
import { type Embeddings, embeddingsFor } from './embeddings.ts'
import { errorMessage, log } from './log.ts'
import type { Services } from './services.ts'

/** The model the stored vectors came from. */
export const MODEL_SETTING = 'embedding_model'
/** Pages per pass. A full batch means more may be waiting, so the next pass starts at once. */
const BATCH = 20
const INTERVAL_MS = 2_000
const MAX_BACKOFF_MS = 60_000

/**
 * Vectors from two models cannot be compared, so a model change throws the
 * index away and every page is embedded again. Returns whether it did.
 */
export async function syncModel(sql: Sql, model: string): Promise<boolean> {
  const previous = await sql.begin(async tx => {
    const [row] = await tx`SELECT value FROM settings WHERE key = ${MODEL_SETTING} FOR UPDATE`
    if (row?.value === model) return model
    await tx`DELETE FROM chunks`
    await tx`UPDATE pages SET indexed_rev = 0 WHERE indexed_rev <> 0`
    await tx`
      INSERT INTO settings (key, value) VALUES (${MODEL_SETTING}, ${model})
      ON CONFLICT (key) DO UPDATE SET value = excluded.value
    `
    return (row?.value as string | undefined) ?? null
  })
  if (previous === model) return false
  if (previous) log.warn('embedding model changed, re-indexing every page', { previous, model })
  return true
}

/**
 * Index the pages that are due. Returns how many it indexed. Throws when the
 * embedding service fails, leaving the rest for a later pass.
 */
export async function indexPending(sql: Sql, embeddings: Embeddings): Promise<number> {
  const due = await sql`
    SELECT id, rev, title, markdown FROM pages
    WHERE indexed_rev < rev AND index_after <= now() AND deleted_at IS NULL
    ORDER BY index_after, id
    LIMIT ${BATCH}
  `
  for (const page of due) {
    const chunks = chunkMarkdown(page.markdown, page.title)
    const vectors = await embeddings.embedPassages(chunks.map(passageText)).catch(async error => {
      // A 4xx is about this page's text, not an outage. Move the page to the back
      // of the queue, so one page the service always rejects cannot hold up the others.
      if (/HTTP 4\d\d/.test(errorMessage(error))) {
        await sql`UPDATE pages SET index_after = now() + interval '10 minutes' WHERE id = ${page.id}`
      }
      throw error
    })
    await sql.begin(async tx => {
      // The page may have been purged while it was being embedded.
      const [live] = await tx`SELECT id FROM pages WHERE id = ${page.id} FOR UPDATE`
      if (!live) return
      await tx`DELETE FROM chunks WHERE page_id = ${page.id}`
      if (chunks.length) {
        await tx`
          INSERT INTO chunks ${tx(
            chunks.map((chunk, i) => ({
              page_id: page.id,
              chunk_index: chunk.index,
              headings: chunk.headings,
              content: chunk.content,
              embedding: `[${vectors[i]!.join(',')}]`,
            })),
          )}
        `
      }
      // The rev that was read, not the current one: a page saved meanwhile stays due.
      await tx`UPDATE pages SET indexed_rev = ${page.rev} WHERE id = ${page.id}`
    })
  }
  if (due.length) log.info('indexed pages', { pages: due.length })
  return due.length
}

/** Starts the background indexer. Returns a function that stops it. */
export function startIndexer(services: Services): () => Promise<void> {
  const embeddings = embeddingsFor(services.config)
  let stopped = false
  let wake = () => {}
  let failures = 0
  let modelSynced = false

  const run = async () => {
    while (!stopped) {
      let delay = INTERVAL_MS
      try {
        if (!modelSynced) {
          await syncModel(services.sql, embeddings.model)
          modelSynced = true
        }
        const indexed = await indexPending(services.sql, embeddings)
        if (failures) log.info('indexing resumed')
        failures = 0
        if (indexed === BATCH) delay = 0
      } catch (error) {
        // Saving and keyword search work without the index, so an outage of the
        // embedding service (or the database) only pauses indexing. Logged once
        // per outage, not every retry.
        if (!failures) {
          log.warn('indexing paused, will retry', {
            url: services.config.EMBEDDINGS_URL,
            error: errorMessage(error),
          })
        }
        failures++
        delay = Math.min(INTERVAL_MS * 2 ** failures, MAX_BACKOFF_MS)
      }
      if (delay && !stopped) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, delay)
          wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
      }
    }
  }
  const running = run()

  return async () => {
    stopped = true
    wake()
    await running
  }
}
