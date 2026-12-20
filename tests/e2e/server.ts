/**
 * Starts Athena for the browser tests on an empty database (see playwright.config.ts), with the
 * first admin and the users of USERS. They are created here, before the server answers, so tests
 * other than users.e2e.ts need not go through the user dashboard first.
 */

import postgres from 'postgres'
import { connect, migrate } from '../../src/server/db.ts'
import { createUser, ensureFirstAdmin } from '../../src/server/users.ts'
import { USERS } from './users.ts'

const url = new URL(process.env.DATABASE_URL ?? '')
const name = url.pathname.slice(1)
if (!/^[a-z0-9_]*(e2e|test)[a-z0-9_]*$/.test(name)) {
  throw new Error(`Refusing to reset "${name}": the test database name must contain e2e or test.`)
}

const adminUrl = new URL(url)
adminUrl.pathname = '/postgres'
const admin = postgres(adminUrl.toString(), { onnotice: () => {} })
await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
await admin.unsafe(`CREATE DATABASE "${name}"`)
await admin.end()

// The admin first: ensureFirstAdmin only acts on an empty users table.
const sql = connect(url.toString(), 1)
await migrate(sql)
await ensureFirstAdmin(sql, {
  username: process.env.ADMIN_USERNAME,
  password: process.env.ADMIN_PASSWORD,
})
for (const user of Object.values(USERS)) await createUser(sql, { ...user, role: 'member' })
await sql.end()

await import('../../src/server/main.ts')
