import { afterAll, beforeEach, expect, test } from 'bun:test'
import { Embeddings } from './embeddings.ts'
import { fakeVector, startFakeEmbeddings } from './fake-embeddings.ts'

const fake = startFakeEmbeddings()
afterAll(() => fake.stop())
beforeEach(() => {
  fake.received.length = 0
  fake.failing = false
})

test('e5 models get query and passage prefixes', async () => {
  const e5 = new Embeddings({
    url: fake.url,
    model: 'intfloat/multilingual-e5-small',
    provider: 'tei',
  })
  const query = await e5.embedQuery('where is the car')
  await e5.embedPassages(['The car is in the garage.'])
  expect(fake.received).toEqual(['query: where is the car', 'passage: The car is in the garage.'])
  expect(query).toEqual(fakeVector('where is the car'))
})

test('other models get the text as is', async () => {
  const other = new Embeddings({ url: fake.url, model: 'BAAI/bge-m3', provider: 'tei' })
  await other.embedQuery('hello')
  expect(fake.received).toEqual(['hello'])
})

test('passages go in batches and come back in order', async () => {
  const client = new Embeddings({ url: `${fake.url}/`, model: 'x', provider: 'openai' })
  const texts = Array.from({ length: 70 }, (_, i) => `text number ${i}`)
  const vectors = await client.embedPassages(texts)
  expect(vectors).toHaveLength(70)
  expect(vectors[69]).toEqual(fakeVector('text number 69'))
  expect(fake.received).toEqual(texts)
})

test('a failing service throws', async () => {
  fake.failing = true
  const client = new Embeddings({ url: fake.url, model: 'x', provider: 'tei' })
  expect(client.embedQuery('x')).rejects.toThrow(/503/)
})
