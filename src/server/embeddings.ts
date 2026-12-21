/**
 * Embedding client for the bundled TEI container.
 *
 * No retries here: the indexer backs off on its own, and a search would
 * rather answer with keyword results at once than wait.
 */

import type { Config } from './config.ts'

/** Texts per request. TEI rejects batches above its max-client-batch-size (32 by default). */
const BATCH_SIZE = 32
/** A search waits this long for its query vector before falling back to keywords alone. */
const QUERY_TIMEOUT_MS = 5_000
/** A full batch on a CPU can take a while, especially right after the model loads. */
const BATCH_TIMEOUT_MS = 60_000

export type EmbeddingsOptions = {
  url: string
  model: string
}

export class Embeddings {
  private readonly url: string
  /** e5 models were trained with these prefixes and score noticeably worse without them. */
  private readonly prefixes: boolean

  constructor(private readonly options: EmbeddingsOptions) {
    this.url = options.url.replace(/\/+$/, '')
    this.prefixes = /e5/i.test(options.model)
  }

  get model(): string {
    return this.options.model
  }

  async embedQuery(text: string): Promise<number[]> {
    const [vector] = await this.request([this.prefix('query: ', text)], QUERY_TIMEOUT_MS)
    return vector!
  }

  /** Order matches the input. */
  async embedPassages(texts: string[]): Promise<number[][]> {
    const vectors: number[][] = []
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE).map(text => this.prefix('passage: ', text))
      vectors.push(...(await this.request(batch, BATCH_TIMEOUT_MS)))
    }
    return vectors
  }

  private prefix(prefix: string, text: string): string {
    return this.prefixes ? prefix + text : text
  }

  private async request(texts: string[], timeoutMs: number): Promise<number[][]> {
    const response = await fetch(`${this.url}/embed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ inputs: texts, truncate: true }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`embeddings answered HTTP ${response.status}: ${detail.slice(0, 200)}`)
    }
    const vectors = (await response.json()) as number[][]
    const valid =
      Array.isArray(vectors) &&
      vectors.length === texts.length &&
      vectors.every(v => Array.isArray(v) && v.length > 0 && v.length === vectors[0]!.length)
    if (!valid) throw new Error(`embeddings returned no usable vectors for ${texts.length} texts`)
    return vectors
  }
}

export function embeddingsFor(config: Config): Embeddings {
  return new Embeddings({ url: config.EMBEDDINGS_URL, model: config.EMBEDDINGS_MODEL })
}
