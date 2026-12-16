/** Starts Athena for the browser tests on an empty database (see playwright.config.ts). */

import postgres from 'postgres'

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

await import('../../src/server/main.ts')
