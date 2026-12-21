import { expect, type Page, test } from '@playwright/test'
import { api, login, openNewPage } from './helpers.ts'

test.beforeEach(async ({ page }) => {
  await login(page)
})

const palette = (page: Page) => page.getByRole('dialog', { name: 'Search or run a command' })

/** Ctrl+K, then the query, typed as a person would. */
async function openPalette(page: Page, query = ''): Promise<void> {
  await page.keyboard.press('Control+k')
  const input = palette(page).getByRole('combobox', { name: 'Search or run a command' })
  await expect(input).toBeFocused()
  if (query) await page.keyboard.type(query)
}

const selected = (page: Page) => palette(page).locator('[role=option][aria-selected=true]')

test('Ctrl+K, a title and Enter open the page', async ({ page }) => {
  const title = `Findable ${Date.now()}`
  const created = await openNewPage(page, title)
  await page.goto('/settings')

  await openPalette(page, title.toLowerCase())
  await expect(selected(page)).toContainText(title)
  await page.keyboard.press('Enter')
  await expect(palette(page)).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/p/${created.path}$`))
  await expect(page.getByLabel('Title')).toHaveValue(title)
})

test('a new name creates a page in the current space, with the cursor in the text', async ({
  page,
}) => {
  await openNewPage(page, 'Palette start')
  const name = `Palette new ${Date.now()}`

  await openPalette(page, name)
  // Offered last, once the search is done: Create page, then Create space.
  const create = palette(page).getByRole('option', { name: `Create page “${name}” in E2E` })
  await expect(create).toBeVisible({ timeout: 10_000 })
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await expect(create).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')

  await expect(page.getByLabel('Title')).toHaveValue(name)
  await expect(page.locator('.tiptap')).toBeFocused()
  await expect(page.locator('.tree-link', { hasText: name })).toBeVisible()
  const spaces = await api<{ id: number; name: string }[]>(page, 'GET', '/spaces')
  const e2e = spaces.find(s => s.name === 'E2E')!
  const pages = await api<{ title: string }[]>(page, 'GET', `/spaces/${e2e.id}/pages`)
  expect(pages.map(p => p.title)).toContain(name)
})

test('New space with a name creates the space and opens it', async ({ page }) => {
  await page.goto('/settings')
  const name = `Garden ${Date.now()}`

  await openPalette(page, name)
  const create = palette(page).getByRole('option', { name: `Create space “${name}”` })
  await expect(create).toBeVisible({ timeout: 10_000 })
  // The last entry, one up from the first.
  await page.keyboard.press('ArrowUp')
  await expect(create).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')

  await expect(page).toHaveURL(new RegExp(`/p/garden-${name.split(' ')[1]}$`))
  await expect(page.locator('.space-name')).toHaveText(name)
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible()
})

test('the page menu lists the same page commands as the palette', async ({ page }) => {
  await openNewPage(page, 'Menu list')
  await page.getByRole('button', { name: 'Page actions' }).click()
  const menu = [
    'History',
    'Export PDF',
    'Export Markdown',
    'Copy as Markdown',
    'Full width',
    'Move…',
    'Move to trash',
  ]
  await expect(page.getByRole('menuitem')).toHaveText(menu)
  await page.keyboard.press('Escape')

  await openPalette(page)
  const options = palette(page).getByRole('option')
  const texts = await options.allTextContents()
  const start = texts.indexOf('History')
  expect(texts.slice(start, start + menu.length)).toEqual(menu)
  // The group headings are not options.
  await expect(palette(page).getByRole('presentation').first()).toHaveText('Recent')
})

test('Copy as Markdown, Move… and Move to trash work from the palette', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const title = `Palette actions ${Date.now()}`
  await openNewPage(page, title, 'Some **bold** text.\n')

  await openPalette(page, '>copy')
  await expect(selected(page)).toHaveText('Copy as Markdown')
  await page.keyboard.press('Enter')
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('Some **bold** text.\n')

  await openPalette(page, '>move')
  await expect(selected(page)).toHaveText('Move…')
  await page.keyboard.press('Enter')
  const move = page.getByRole('dialog', { name: 'Move page' })
  await expect(move).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(move).toHaveCount(0)

  await openPalette(page, '>move to trash')
  await expect(selected(page)).toHaveText('Move to trash')
  await expect(selected(page)).toHaveClass(/danger/)
  await page.keyboard.press('Enter')
  const ask = page.getByRole('dialog', { name: 'Move to trash?' })
  // The dialog starts on Cancel; the action is one Tab away.
  await expect(ask.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(ask.getByRole('button', { name: 'Move to trash' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/p\/e2e$/)
  const trash = await api<{ title: string }[]>(page, 'GET', '/trash')
  expect(trash.map(t => t.title)).toContain(title)
})

test('History right after typing shows the typed text', async ({ page }) => {
  await openNewPage(page, 'Typed then viewed', 'Start.\n')
  await page.locator('.tiptap').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Fresh words.')

  await openPalette(page, '>hist')
  await expect(selected(page)).toHaveText('History')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\?view=history$/)
  await expect(page.locator('.history-diff')).toContainText('Start. Fresh words.')
})

test('a new subpage is created under the open page', async ({ page }) => {
  const parent = await openNewPage(page, `Parent ${Date.now()}`)
  await openPalette(page, '>subpage')
  await expect(selected(page)).toHaveText(`New subpage of ${parent.title}`)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/p/${parent.path}/untitled`))
  // Unnamed, so the title is selected to type over.
  await expect(page.getByRole('textbox', { name: 'Title' })).toBeFocused()
})

test('renaming the current space moves the address', async ({ page }) => {
  const name = `Old shed ${Date.now()}`
  const space = await api<{ slug: string }>(page, 'POST', '/spaces', { name })
  await page.goto(`/p/${space.slug}`)
  await expect(page.locator('.space-name')).toHaveText(name)

  await openPalette(page, '>rename')
  await expect(selected(page)).toHaveText(`Rename “${name}”…`)
  await page.keyboard.press('Enter')
  const ask = page.getByRole('dialog', { name: 'Rename space' })
  await expect(ask.getByRole('textbox')).toBeFocused()
  await page.keyboard.type(`Renamed ${name}`)
  await page.keyboard.press('Enter')
  await expect(page.locator('.space-name')).toHaveText(`Renamed ${name}`)
  await expect(page).toHaveURL(/\/p\/renamed-old-shed-\d+$/)

  // Empty, so it can be deleted, after the confirmation.
  await openPalette(page, '>delete old shed')
  await expect(selected(page)).toHaveText(`Delete “Renamed ${name}”…`)
  await page.keyboard.press('Enter')
  const confirm = page.getByRole('dialog', { name: `Delete “Renamed ${name}”?` })
  await expect(confirm).toBeVisible()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(page.locator('.notice')).toHaveText('Space deleted')
  const spaces = await api<{ name: string }[]>(page, 'GET', '/spaces')
  expect(spaces.map(s => s.name)).not.toContain(`Renamed ${name}`)
})

test("New page in another space opens it there, in that space's tree", async ({ page }) => {
  const name = `Annex ${Date.now()}`
  const other = await api<{ slug: string }>(page, 'POST', '/spaces', { name })
  await openNewPage(page, 'Somewhere else')

  await openPalette(page, `>new page ${name}`)
  await expect(selected(page)).toHaveText(`New page in ${name}`)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/p/${other.slug}/untitled$`))
  await expect(page.locator('.space-name')).toHaveText(name)
  await expect(page.locator('.tree-link', { hasText: 'Untitled' })).toBeVisible()
})

test('the theme changes from the palette, and Settings shows it', async ({ page }) => {
  await page.goto('/settings')
  await expect(page.getByRole('radio', { name: 'System' })).toHaveAttribute('aria-checked', 'true')

  await openPalette(page, '>theme dark')
  await page.keyboard.press('Enter')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true')

  await openPalette(page, '>theme sys')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('radio', { name: 'System' })).toHaveAttribute('aria-checked', 'true')
})

test('Go to opens a place, and Log out ends the session', async ({ page }) => {
  await page.goto('/settings')
  await openPalette(page, 'statis')
  await expect(selected(page)).toHaveText('Statistics')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/stats$/)

  await openPalette(page, '>log out')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/login/)
})

test('Ctrl+K does nothing during a confirmation', async ({ page }) => {
  await openNewPage(page, 'Confirm open')
  await page.getByRole('button', { name: 'Page actions' }).click()
  await page.getByRole('menuitem', { name: 'Move to trash' }).click()
  const ask = page.getByRole('dialog', { name: 'Move to trash?' })
  await expect(ask).toBeVisible()

  await page.keyboard.press('Control+k')
  await expect(palette(page)).toHaveCount(0)
  await expect(ask).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(ask).toHaveCount(0)

  // Afterwards it opens again, and Ctrl+K closes it.
  await openPalette(page)
  await page.keyboard.press('Control+k')
  await expect(palette(page)).toHaveCount(0)
})
