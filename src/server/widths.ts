/**
 * How wide each user reads pages, kept with their account so it follows them to every browser:
 * a default for every page. Nobody else sees it.
 */

import type { Sql } from './db.ts'
import type { PageWidth } from './pages.ts'

export type Widths = { default: PageWidth }

export async function getWidths(sql: Sql, userId: number): Promise<Widths> {
  const [row] = await sql`SELECT page_width FROM users WHERE id = ${userId}`
  return { default: row?.page_width === 'full' ? 'full' : 'normal' }
}

export async function setDefaultWidth(sql: Sql, userId: number, width: PageWidth): Promise<void> {
  await sql`UPDATE users SET page_width = ${width} WHERE id = ${userId}`
}
