/**
 * Test databases. Each test file gets its own fresh database on the Postgres
 * named by TEST_DATABASE_URL, so files can run in parallel. Call it with a
 * top-level await, so the cleanup hook belongs to the file.
 */

import { afterAll } from 'bun:test'
import { connect, migrate, type Sql } from './db.ts'
import type { Actor } from './pages.ts'
import { createUser, findUser, type Role, type UserRecord } from './users.ts'

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://athena:test@127.0.0.1:55432/athena_test'

export async function testDatabase(): Promise<Sql> {
  const name = `athena_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
  const admin = connect(TEST_DATABASE_URL, 1)
  await admin.unsafe(`CREATE DATABASE ${name}`)
  const url = new URL(TEST_DATABASE_URL)
  url.pathname = `/${name}`
  const sql = connect(url.href, 5)
  await migrate(sql)
  afterAll(async () => {
    await sql.end({ timeout: 1 })
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    await admin.end({ timeout: 1 })
  })
  return sql
}

/** A person as the history shows them, for tests that write pages directly. */
export const ME: Actor = { name: 'admin', kind: 'human' }

export const TEST_PASSWORD = 'correct horse battery staple'

/** Creates a user with TEST_PASSWORD, ready to mint a session for. */
export async function testUser(
  sql: Sql,
  username = 'admin',
  role: Role = 'admin',
): Promise<UserRecord> {
  const user = await createUser(sql, { username, password: TEST_PASSWORD, role })
  return (await findUser(sql, { id: user.id }))!
}
