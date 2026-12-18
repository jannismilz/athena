import { expect, test } from 'bun:test'
import { expected } from './tokens.ts'

test('the token blocks in the app, the website and the server pages match design/tokens.json', async () => {
  for (const { file, before, after } of await expected()) {
    // On failure: run `bun run tokens`.
    expect(before === after, `${file} is out of date`).toBe(true)
  }
})
