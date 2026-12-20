import { expect, type Page } from '@playwright/test'

/** The first admin, as playwright.config.ts creates them. */
export const ADMIN = {
  username: process.env.E2E_USERNAME ?? 'admin',
  password: process.env.E2E_PASSWORD ?? 'e2e-password-1234567',
}

/** Logs in through the real login page, as the first admin unless told otherwise. */
export async function login(
  page: Page,
  { username, password, next }: { username?: string; password?: string; next?: string } = {},
): Promise<void> {
  await page.goto(`/login?next=${encodeURIComponent(next ?? '/')}`)
  await page.getByLabel('Username').fill(username ?? ADMIN.username)
  await page.getByLabel('Password').fill(password ?? ADMIN.password)
  await page.getByRole('button', { name: /log in/i }).click()
  await expect(page).not.toHaveURL(/\/login/)
}

type Page_ = { id: number; path: string; rev: number; markdown: string; title: string }

/** Calls the JSON API with the page's session, like the app does. */
export async function api<T = Page_>(
  page: Page,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  data?: unknown,
): Promise<T> {
  const origin = new URL(page.url()).origin
  const response = await page.request.fetch(`/api${path}`, {
    method,
    data,
    headers: { origin },
  })
  if (!response.ok())
    throw new Error(`${method} ${path}: ${response.status()} ${await response.text()}`)
  return (await response.json()) as T
}

/** A fresh page in a space of its own, opened in the editor. */
export async function openNewPage(page: Page, title: string, markdown = ''): Promise<Page_> {
  const spaces = await api<{ id: number; name: string }[]>(page, 'GET', '/spaces')
  const space =
    spaces.find(s => s.name === 'E2E') ??
    (await api<{ id: number }>(page, 'POST', '/spaces', { name: 'E2E' }))
  const created = await api(page, 'POST', '/pages', { spaceId: space.id, title, markdown })
  await page.goto(`/p/${created.path}`)
  await expect(page.locator('.tiptap')).toBeVisible()
  return created
}
