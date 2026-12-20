/** Boots Athena: configuration, database, indexer and the HTTP server. */

import { normalize } from '../shared/markdown.ts'
import { buildApp } from './app.ts'
import { Auth } from './auth.ts'
import { loadConfig } from './config.ts'
import { connect, migrate } from './db.ts'
import { startIndexer } from './indexer.ts'
import { errorMessage, log } from './log.ts'
import { PageService } from './pages.ts'
import { ensureFirstAdmin } from './users.ts'

let config: ReturnType<typeof loadConfig>
try {
  config = loadConfig()
} catch (error) {
  console.error(errorMessage(error))
  process.exit(1)
}

const sql = connect(config.DATABASE_URL)

// Postgres may still be starting when the container comes up.
for (let attempt = 1; ; attempt++) {
  try {
    const ran = await migrate(sql)
    if (ran.length) log.info('migrated', { migrations: ran })
    break
  } catch (error) {
    if (attempt >= 30) throw error
    log.warn('database not ready, retrying', { error: errorMessage(error) })
    await Bun.sleep(2000)
  }
}

try {
  await ensureFirstAdmin(sql, { username: config.ADMIN_USERNAME, password: config.ADMIN_PASSWORD })
} catch (error) {
  console.error(errorMessage(error))
  await sql.end({ timeout: 5 })
  process.exit(1)
}

const pages = new PageService(sql, { normalize })
const auth = await Auth.create(sql, {
  publicUrl: config.PUBLIC_URL,
  trustProxy: config.TRUST_PROXY,
})
const services = { config, sql, pages, auth }
const app = buildApp(services)
const stopIndexer = startIndexer(services)

const server = Bun.serve({
  port: config.PORT,
  fetch: app.fetch,
  // Uploads are limited to 25 MB; the rest is multipart overhead.
  maxRequestBodySize: 26 * 1024 * 1024,
})
log.info('listening', { port: server.port, publicUrl: config.PUBLIC_URL })

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    log.info('shutting down', { signal })
    await server.stop()
    await stopIndexer()
    await sql.end({ timeout: 5 })
    process.exit(0)
  })
}
