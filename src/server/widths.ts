/**
 * How wide each user reads pages, kept with their account so it follows them to every browser:
 * a default for every page, and a width of their own for single pages. Nobody else sees either.
 */

import type { Sql } from './db.ts'

/** How wide a page's text is: the reading column, or all the room beside the outline. */
export type PageWidth = 'normal' | 'full'

/** `pages` holds only the pages you gave a width of their own, by page id. */
export type Widths = { default: PageWidth; pages: Record<number, PageWidth> }

/** Pages in the trash keep their width, but are left out until they come back. */
export async function getWidths(sql: Sql, userId: number): Promise<Widths> {
  const [user] = await sql`SELECT page_width FROM users WHERE id = ${userId}`
  const rows = await sql`
    SELECT w.page_id, w.width FROM page_widths w JOIN pages p ON p.id = w.page_id
    WHERE w.user_id = ${userId} AND p.deleted_at IS NULL
  `
  return {
    default: user?.page_width === 'full' ? 'full' : 'normal',
    pages: Object.fromEntries(rows.map(r => [r.page_id as number, r.width as PageWidth])),
  }
}

export async function setDefaultWidth(sql: Sql, userId: number, width: PageWidth): Promise<void> {
  await sql`UPDATE users SET page_width = ${width} WHERE id = ${userId}`
}

/**
 * Your width for one page, or `null` to follow your default again. Layout, not text: the page's
 * rev, history and author stay as they were. The caller checks that you can read the page.
 */
export async function setPageWidth(
  sql: Sql,
  userId: number,
  pageId: number,
  width: PageWidth | null,
): Promise<void> {
  if (width === null) {
    await sql`DELETE FROM page_widths WHERE user_id = ${userId} AND page_id = ${pageId}`
    return
  }
  await sql`
    INSERT INTO page_widths (user_id, page_id, width) VALUES (${userId}, ${pageId}, ${width})
    ON CONFLICT (user_id, page_id) DO UPDATE SET width = excluded.width
  `
}
