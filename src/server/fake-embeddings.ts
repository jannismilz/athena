/**
 * A stand-in for TEI in tests and CI: deterministic vectors without a model.
 *
 * Each word is hashed into one of 64 dimensions, so texts sharing words are
 * similar. A few synonym groups share a dimension, so a test can find a page
 * by meaning without sharing a word with it. `failing` simulates TEI down.
 *
 * Run it on its own with `bun src/server/fake-embeddings.ts` (PORT to choose the port).
 */

const DIMENSIONS = 64

/** Words that mean the same thing land in the same dimension. */
const SYNONYMS: Record<string, string> = {
  automobile: 'car',
  vehicle: 'car',
  auto: 'car',
  physician: 'doctor',
  medic: 'doctor',
  arzt: 'doctor',
  feline: 'cat',
  kitten: 'cat',
  katze: 'cat',
}

export function fakeVector(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0)
  const words = text
    .replace(/^(query|passage): /, '')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
  for (const word of words ?? []) {
    const canonical = SYNONYMS[word] ?? word
    vector[Number(Bun.hash(canonical) % BigInt(DIMENSIONS))]! += 1
  }
  const norm = Math.hypot(...vector)
  // An empty text still needs a valid vector; pgvector cannot take cosine of all zeros.
  if (!norm) return vector.map((_, i) => (i === 0 ? 1 : 0))
  return vector.map(v => v / norm)
}

export type FakeEmbeddings = {
  url: string
  /** Every text received, as sent, prefixes included. */
  received: string[]
  /** While true, every request fails with 503. */
  failing: boolean
  stop: () => Promise<void>
}

export function startFakeEmbeddings(port = 0): FakeEmbeddings {
  const fake: FakeEmbeddings = {
    url: '',
    received: [],
    failing: false,
    stop: async () => {
      await server.stop(true)
    },
  }
  const server = Bun.serve({
    port,
    hostname: '127.0.0.1',
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (request.method !== 'POST' || (path !== '/embed' && path !== '/v1/embeddings')) {
        return new Response('not found', { status: 404 })
      }
      if (fake.failing) return new Response('model not loaded', { status: 503 })
      const body = (await request.json()) as { inputs?: string[]; input?: string[] }
      const texts = body.inputs ?? body.input ?? []
      fake.received.push(...texts)
      const vectors = texts.map(fakeVector)
      if (path === '/embed') return Response.json(vectors)
      return Response.json({ data: vectors.map((embedding, index) => ({ index, embedding })) })
    },
  })
  fake.url = `http://127.0.0.1:${server.port}`
  return fake
}

if (import.meta.main) {
  const fake = startFakeEmbeddings(Number(process.env.PORT ?? 8080))
  console.log(`fake embeddings listening on ${fake.url}`)
}
