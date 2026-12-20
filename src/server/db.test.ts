import { expect, test } from 'bun:test'
import { DROP_EMPTY_EDITS, type Sql } from './db.ts'
import { testDatabase, testUser } from './testing.ts'

const sql: Sql = await testDatabase()

test('003_drop_empty_edits removes only edits that changed nothing', async () => {
  const owner = await testUser(sql)
  const [space] = await sql`
    INSERT INTO spaces (name, slug, owner_id) VALUES ('S', 's', ${owner.id}) RETURNING id
  `
  const page = async (slug: string) =>
    (
      await sql`
        INSERT INTO pages (space_id, title, slug) VALUES (${space!.id}, ${slug}, ${slug}) RETURNING id
      `
    )[0]!.id as number

  // Each row: action, author kind, title, markdown, and whether it survives.
  type Row = [string, 'human' | 'ai', string, string, boolean]
  const history: Record<string, Row[]> = {
    // Several no-op edits in a row, then a real one.
    a: [
      ['create', 'ai', 'A', 'base\n', true],
      ['edit', 'human', 'A', 'base\n', false],
      ['edit', 'human', 'A', 'base\n', false],
      ['edit', 'human', 'A', 'more\n', true],
    ],
    // Keep mine after a conflict changed "theirs" to "mine", and a title-only change.
    b: [
      ['create', 'human', 'B', '', true],
      ['edit', 'ai', 'B', 'theirs\n', true],
      ['conflict', 'human', 'B', 'mine\n', true],
      ['edit', 'human', 'B', 'mine\n', true],
      ['edit', 'human', 'B2', 'mine\n', true],
      ['restore', 'human', 'B2', 'mine\n', true],
      ['edit', 'human', 'B2', 'mine\n', false],
    ],
  }

  const expected: number[] = []
  for (const [slug, rows] of Object.entries(history)) {
    const pageId = await page(slug)
    for (const [i, [action, kind, title, markdown, survives]] of rows.entries()) {
      const [row] = await sql`
        INSERT INTO page_versions (page_id, rev, title, markdown, author, author_kind, action)
        VALUES (${pageId}, ${i + 1}, ${title}, ${markdown}, 'x', ${kind}, ${action})
        RETURNING id
      `
      if (survives) expected.push(Number(row!.id))
    }
  }

  await sql.unsafe(DROP_EMPTY_EDITS)
  const left = await sql`SELECT id FROM page_versions ORDER BY id`
  expect(left.map(r => Number(r.id))).toEqual(expected)
})
