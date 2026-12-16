import type { Services } from './services.ts'

/** Starts the background indexer. Returns a function that stops it. */
export function startIndexer(_services: Services): () => Promise<void> {
  return async () => {}
}
