import type { Auth } from './auth.ts'
import type { Config } from './config.ts'
import type { Sql } from './db.ts'
import type { PageService } from './pages.ts'

/** What every part of the server is built from. */
export type Services = {
  config: Config
  sql: Sql
  pages: PageService
  auth: Auth
}
