import { readFile } from 'node:fs/promises'
import { type Download, expect, type Locator, test } from '@playwright/test'
import { api, login, openNewPage } from './helpers.ts'

test.beforeEach(async ({ page }) => {
  await login(page)
})

test('an edit is saved and still there after a reload', async ({ page }) => {
  const created = await openNewPage(page, 'Reload test', 'First line.\n')

  await page.locator('.tiptap').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Typed in the browser.')
  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })

  await page.reload()
  await expect(page.locator('.tiptap')).toContainText('Typed in the browser.')
  const stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toBe('First line.\n\nTyped in the browser.\n')
})

test('a title change saves and moves the address', async ({ page }) => {
  const created = await openNewPage(page, `Old name ${Date.now()}`)
  const name = `New name ${Date.now()}`
  await page.getByLabel('Title').fill(name)
  await page.locator('.tiptap').click()
  await expect(page).toHaveURL(new RegExp(`/p/e2e/new-name-${name.split(' ')[2]}$`))
  await expect(page.locator('.tree-link', { hasText: name })).toBeVisible()
  // The old address still leads to the page, and the address bar shows the new one.
  await page.goto(`/p/${created.path}`)
  await expect(page.getByLabel('Title')).toHaveValue(name)
  await expect(page).toHaveURL(/new-name-\d+$/)
})

test('an AI write during typing offers Keep mine and Load theirs', async ({ page }) => {
  const created = await openNewPage(page, 'Conflict test', 'Shared start.\n')

  await page.locator('.tiptap').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' My words.')
  // The editor saves a second after the last key, so this write lands first.
  await api(page, 'PUT', `/pages/${created.id}`, {
    markdown: 'Shared start. Their words.\n',
    baseRev: created.rev,
  })

  const keepMine = page.getByRole('button', { name: 'Keep mine', exact: true })
  await expect(keepMine).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole('button', { name: 'Load theirs', exact: true })).toBeVisible()
  await expect(page.locator('.status')).toHaveText('Not saved')

  await keepMine.click()
  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  const stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toBe('Shared start. My words.\n')

  // Theirs stays in the history, and so does the refused save.
  const versions = await api<{ action: string }[]>(page, 'GET', `/pages/${created.id}/versions`)
  expect(versions.map(v => v.action)).toContain('conflict')

  // Keep mine is compared with their text, not with the refused save of the same words.
  await page.goto(`/p/${created.path}?view=history`)
  const diff = page.locator('.history-diff')
  await expect(diff.locator('.line.add')).toContainText(['Shared start. My words.'])
  await expect(diff.locator('.line.del')).toContainText(['Shared start. Their words.'])
  await expect(diff).not.toContainText('No changes to the text.')
})

test('Load theirs replaces the text on screen', async ({ page }) => {
  const created = await openNewPage(page, 'Load theirs test', 'Start.\n')

  await page.locator('.tiptap').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Mine.')
  await api(page, 'PUT', `/pages/${created.id}`, { markdown: 'Rewritten.\n', baseRev: created.rev })

  await page.getByRole('button', { name: 'Load theirs', exact: true }).click({ timeout: 10_000 })
  await expect(page.locator('.tiptap')).toHaveText('Rewritten.')
  await expect(page.locator('.status')).toHaveText('Saved')
})

test('the print view renders in the light theme and opens the print dialog', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('athena.theme', 'dark')
    ;(window as unknown as { printed: boolean }).printed = false
    window.print = () => {
      ;(window as unknown as { printed: boolean }).printed = true
    }
  })
  const created = await openNewPage(
    page,
    'Print test',
    '# Heading\n\nSome text.\n\n```ts\nconst a = 1\n```\n',
  )
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

  await page.goto(`/p/${created.path}?view=print`)
  await expect(page.locator('.print-title')).toHaveText('Print test')
  await expect(page.locator('.print-page h1')).toHaveText(['Print test', 'Heading'])
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  const colors = await page.evaluate(() => ({
    background: getComputedStyle(document.querySelector('.print')!).backgroundColor,
    text: getComputedStyle(document.querySelector('.print-page p')!).color,
  }))
  expect(colors.background).toBe('rgb(255, 255, 255)')
  expect(colors.text).toBe('rgb(20, 23, 21)')
  // Code is highlighted as in the editor, with nothing to click.
  await expect(page.locator('.print-page .hljs-keyword')).toHaveText('const')
  await expect(page.locator('.print-page .code-block-language')).toHaveText('TypeScript')
  await expect(page.locator('.print-page .code-block button')).toHaveCount(0)
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { printed: boolean }).printed))
    .toBe(true)
})

test('Export Markdown downloads the page as on screen, from the menu and the palette', async ({
  page,
}) => {
  const target = await openNewPage(page, `Export target ${Date.now()}`)
  const created = await openNewPage(
    page,
    'Export test',
    `## Steps\n\n- One\n- Two\n\nSee [the target](/p/${target.path}).\n`,
  )
  const slug = created.path.split('/').at(-1)
  const origin = new URL(page.url()).origin

  await page.locator('.tiptap').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Unsaved')
  await expect(page.locator('.status')).not.toHaveText('Saved')

  const read = async (download: Download) => {
    expect(download.suggestedFilename()).toBe(`${slug}.md`)
    return readFile((await download.path())!, 'utf8')
  }

  await page.getByRole('button', { name: 'Page actions' }).click()
  const fromMenu = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: 'Export Markdown' }).click()
  const text = await read(await fromMenu)
  expect(text).toBe(
    `# Export test\n\n## Steps\n\n- One\n- Two\n\nSee [the target](${origin}/p/${target.path}). Unsaved\n`,
  )

  await page.keyboard.press('Control+k')
  await page.keyboard.type('>export markdown')
  const fromPalette = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  expect(await read(await fromPalette)).toBe(text)
})

test('a click on a page in the tree shows its subpages, and only the arrow hides them', async ({
  page,
}) => {
  const n = Date.now()
  const start = await openNewPage(page, `Tree start ${n}`)
  const { spaceId } = await api<{ spaceId: number }>(page, 'GET', `/pages/${start.id}`)
  const shelf = await api(page, 'POST', '/pages', { spaceId, title: `Shelf ${n}` })
  await api(page, 'POST', '/pages', { spaceId, parentId: shelf.id, title: `Book ${n}` })
  await page.evaluate(() => localStorage.removeItem('athena.expanded'))
  await page.goto(`/p/${start.path}`)

  const parent = page.locator('.tree-link', { hasText: `Shelf ${n}` })
  const child = page.locator('.tree-link', { hasText: `Book ${n}` })
  await expect(parent).toBeVisible()
  await expect(child).toBeHidden()

  await parent.click()
  await expect(page).toHaveURL(new RegExp(`/p/${shelf.path}$`))
  await expect(child).toBeVisible()

  // The arrow collapses, and saving the open page does not undo that.
  await page.getByRole('button', { name: `Collapse Shelf ${n}` }).click()
  await expect(child).toBeHidden()
  await expect(page).toHaveURL(new RegExp(`/p/${shelf.path}$`))
  await page.getByLabel('Title').fill(`Shelf ${n} renamed`)
  await page.locator('.tiptap').click()
  await expect(page).toHaveURL(/renamed$/)
  await expect(parent).toHaveText(`Shelf ${n} renamed`)
  await expect(child).toBeHidden()

  await parent.click()
  await expect(child).toBeVisible()
})

test("Full width is each user's own for a page, beside the save status, and wins over their default", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const text = '## First\n\nSome text.\n\n## Second\n\nMore text.\n'
  const other = await openNewPage(page, 'Width other', text)
  const created = await openNewPage(page, 'Width test', text)
  // A width shows before it is saved, so a click is followed until its save has answered: going
  // to another page right after it would drop the save.
  const saved = async (control: Locator) => {
    const answer = control
      .page()
      .waitForResponse(
        response =>
          response.request().method() === 'PUT' &&
          /\/width(s\/default)?$/.test(new URL(response.url()).pathname),
      )
    await control.click()
    await answer
  }
  // The default is the account's: a second try starts from Normal too.
  await api<unknown>(page, 'PUT', '/widths/default', { width: 'normal' })
  await page.reload()
  await expect(page.locator('.tiptap')).toBeVisible()
  const body = page.locator('.page-body')
  const column = page.locator('.page-column')
  const outline = page.getByRole('navigation', { name: 'Outline' })
  const button = page.locator('.page-bar').getByRole('button', { name: 'Full width' })
  await expect(outline).toBeVisible()
  const normal = (await column.boundingBox())!.width

  await expect(button).toHaveAttribute('aria-pressed', 'false')
  await saved(button)
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  await expect(body).toHaveAttribute('data-width', 'full')
  await expect.poll(async () => (await column.boundingBox())!.width).toBeGreaterThan(normal + 200)
  await expect(outline).toBeVisible()
  // The text ends where the outline's column begins.
  const columnBox = (await column.boundingBox())!
  expect(columnBox.x + columnBox.width).toBeLessThanOrEqual((await outline.boundingBox())!.x)
  // Layout, not text: the page is not saved again.
  await expect(page.locator('.page-bar .status')).toHaveText('Saved')

  // Kept with your account: a reload, and another browser of yours, open it wide.
  await page.reload()
  await expect(page.locator('.tiptap')).toBeVisible()
  await expect(body).toHaveAttribute('data-width', 'full')
  expect((await column.boundingBox())!.width).toBeGreaterThan(normal + 200)
  const fresh = await page
    .context()
    .browser()!
    .newContext({
      storageState: await page.context().storageState(),
    })
  const elsewhere = await fresh.newPage()
  await elsewhere.goto(`/p/${created.path}`)
  await expect(elsewhere.locator('.page-body')).toHaveAttribute('data-width', 'full')
  await fresh.close()

  // Someone who only reads the space has a width of their own, and yours stays.
  // A second try of this test finds the first one's reader still there, so each has its own.
  const username = `wren${test.info().retry}${test.info().repeatEachIndex}`
  const reader = await api<{ id: number }>(page, 'POST', '/users', {
    username,
    password: 'wren-password-1234567',
    role: 'member',
  })
  const { spaceId } = await api<{ spaceId: number }>(page, 'GET', `/pages/${created.id}`)
  await api<unknown>(page, 'PUT', `/spaces/${spaceId}/members/${reader.id}`, { level: 'read' })
  const wrens = await page.context().browser()!.newContext()
  const wren = await wrens.newPage()
  await login(wren, { username, password: 'wren-password-1234567' })
  await wren.goto(`/p/${created.path}`)
  await expect(wren.getByText('Read only', { exact: true })).toBeVisible()
  await expect(wren.locator('.page-body')).toHaveAttribute('data-width', 'normal')
  await saved(wren.locator('.page-bar').getByRole('button', { name: 'Full width' }))
  await expect(wren.locator('.page-body')).toHaveAttribute('data-width', 'full')
  await saved(wren.locator('.page-bar').getByRole('button', { name: 'Full width' }))
  await expect(wren.locator('.page-body')).toHaveAttribute('data-width', 'normal')
  await wren.reload()
  await expect(wren.locator('.tiptap')).toBeVisible()
  await expect(wren.locator('.page-body')).toHaveAttribute('data-width', 'normal')
  await wrens.close()
  await page.reload()
  await expect(page.locator('.tiptap')).toBeVisible()
  await expect(body).toHaveAttribute('data-width', 'full')

  // Only this page: the other one keeps the setting, Normal.
  await page.goto(`/p/${other.path}`)
  await expect(page.locator('.tiptap')).toBeVisible()
  await expect(body).toHaveAttribute('data-width', 'normal')
  expect((await column.boundingBox())!.width).toBe(normal)

  // The setting widens the pages without a width of their own, in every browser you use.
  await page.goto('/settings')
  const setting = page.getByRole('radiogroup', { name: 'Page width' })
  await saved(setting.getByRole('radio', { name: 'Full' }))
  await page.goto(`/p/${other.path}`)
  await expect(body).toHaveAttribute('data-width', 'full')
  const another = await page
    .context()
    .browser()!
    .newContext({
      storageState: await page.context().storageState(),
    })
  const there = await another.newPage()
  await there.goto('/settings')
  await expect(
    there.getByRole('radiogroup', { name: 'Page width' }).getByRole('radio', { name: 'Full' }),
  ).toHaveAttribute('aria-checked', 'true')
  await another.close()

  // A page set to Normal stays normal under Full, from the menu too.
  await page.goto(`/p/${created.path}`)
  await expect(page.locator('.tiptap')).toBeVisible()
  await page.getByRole('button', { name: 'Page actions' }).click()
  await saved(page.getByRole('menuitem', { name: 'Normal width' }))
  await expect(body).toHaveAttribute('data-width', 'normal')
  await expect(button).toHaveAttribute('aria-pressed', 'false')
  await page.reload()
  await expect(page.locator('.tiptap')).toBeVisible()
  await expect(body).toHaveAttribute('data-width', 'normal')
  expect((await column.boundingBox())!.width).toBe(normal)

  // The default is the account's: the tests after this one start from Normal.
  await page.goto('/settings')
  await saved(setting.getByRole('radio', { name: 'Normal' }))
  await expect(setting.getByRole('radio', { name: 'Normal' })).toHaveAttribute(
    'aria-checked',
    'true',
  )
})

test('the compact sidebar shows its bottom links as icons with a tooltip', async ({ page }) => {
  await page.goto('/settings')
  const foot = page.locator('.sidebar-foot')
  const setting = page.getByRole('radiogroup', { name: 'Sidebar' })
  await expect(foot).toHaveText('TrashStatisticsSettingsUsers')

  await setting.getByRole('radio', { name: 'Compact' }).click()
  await expect(foot).toHaveText('')
  for (const name of ['Trash', 'Statistics', 'Settings', 'Users']) {
    await expect(foot.getByRole('link', { name })).toHaveAttribute('title', name)
  }

  // Kept in the browser, and the icons are still links.
  await page.reload()
  await expect(foot).toHaveText('')
  await foot.getByRole('link', { name: 'Trash' }).click()
  await expect(page).toHaveURL(/\/trash$/)

  await foot.getByRole('link', { name: 'Settings' }).click()
  await setting.getByRole('radio', { name: 'Normal' }).click()
  await expect(foot).toHaveText('TrashStatisticsSettingsUsers')
})

test('on a phone the bar with the drawer stays at the top, the page bar under it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 })
  const text = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n')
  await openNewPage(page, 'Phone scroll', `${text}\n`)
  const mobileBar = page.locator('.mobile-bar')
  const pageBar = page.locator('.page-bar')

  await page.evaluate(() => window.scrollTo(0, 600))
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(600)
  const bar = (await mobileBar.boundingBox())!
  expect(bar.y).toBe(0)
  expect((await pageBar.boundingBox())!.y).toBe(bar.height)

  await page.getByRole('button', { name: 'Open sidebar' }).click()
  await expect(page.locator('.app')).toHaveClass(/sidebar-open/)
})
