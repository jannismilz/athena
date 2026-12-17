import { expect, test } from '@playwright/test'
import { api, login, openNewPage } from './helpers.ts'

test.beforeEach(async ({ page }) => {
  await login(page)
})

test('the slash menu inserts it, and it lists the headings', async ({ page }) => {
  const created = await openNewPage(page, 'ToC insert', '# Alpha\n\n## Beta\n\nText.\n')

  await page.getByText('Text.').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/contents')
  await expect(page.getByRole('option', { name: /Table of contents/ })).toBeVisible()
  await page.keyboard.press('Enter')

  const toc = page.getByRole('navigation', { name: 'Table of contents' })
  await expect(toc.getByRole('button')).toHaveText(['Alpha', 'Beta'])
  // Beta sits one level deeper.
  const indents = await toc
    .locator('li')
    .evaluateAll(items => items.map(item => getComputedStyle(item).paddingLeft))
  expect(indents[0]).toBe('0px')
  expect(Number.parseFloat(indents[1] ?? '0')).toBeGreaterThan(0)

  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  const stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toBe('# Alpha\n\n## Beta\n\nText.\n\n[TOC]\n')

  // A heading added below shows up too.
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('## Gamma')
  await expect(toc.getByRole('button')).toHaveText(['Alpha', 'Beta', 'Gamma'])
})

test('it follows a renamed heading and undo, and the stored marker stays', async ({ page }) => {
  const markdown = '[TOC]\n\n# Alpha\n\nText.\n\n## Beta\n\nMore.\n'
  const created = await openNewPage(page, 'ToC rename', markdown)
  const toc = page.getByRole('navigation', { name: 'Table of contents' })
  await expect(toc.getByRole('button')).toHaveText(['Alpha', 'Beta'])

  // Opening the page creates no version.
  await page.waitForTimeout(1500)
  expect((await api(page, 'GET', `/pages/${created.id}`)).rev).toBe(created.rev)

  await page.locator('.tiptap h1').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' renamed')
  await expect(toc.getByRole('button')).toHaveText(['Alpha renamed', 'Beta'])

  // Only the heading's line changed.
  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  const stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toBe(markdown.replace('# Alpha', '# Alpha renamed'))

  await page.keyboard.press('Control+z')
  await expect(toc.getByRole('button')).toHaveText(['Alpha', 'Beta'])

  // Deleting a heading takes it out of the list.
  await page.locator('.tiptap h2').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Shift+Home')
  await page.keyboard.press('Backspace')
  await expect(toc.getByRole('button')).toHaveText(['Alpha'])
})

test('a click scrolls to the heading', async ({ page }) => {
  const filler = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n')
  await openNewPage(page, 'ToC scroll', `[TOC]\n\n${filler}\n\n## Far away\n\nEnd.\n`)
  const heading = page.locator('.tiptap h2')
  await expect(heading).not.toBeInViewport()
  await page
    .getByRole('navigation', { name: 'Table of contents' })
    .getByRole('button', { name: 'Far away' })
    .click()
  await expect(heading).toBeInViewport()
})

test('without headings it says so, and Backspace selects and deletes it', async ({ page }) => {
  const created = await openNewPage(page, 'ToC delete', '[TOC]\n\nx\n')
  const toc = page.locator('.toc')
  await expect(toc).toHaveText('Headings you add show up here.')
  // The page starts with the block, so the editor selects it on load. That does not show.
  const outline = () => toc.evaluate(element => getComputedStyle(element).outlineStyle)
  expect(await outline()).toBe('none')

  await page.getByText('x', { exact: true }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Backspace')
  await expect(page.locator('.node-tableOfContents.ProseMirror-selectednode')).toBeVisible()
  expect(await outline()).toBe('solid')

  await page.keyboard.press('Backspace')
  await expect(toc).toHaveCount(0)
  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  expect((await api(page, 'GET', `/pages/${created.id}`)).markdown).toBe('')
})

test('the slash menu does not offer it in a table cell, list or quote', async ({ page }) => {
  await openNewPage(
    page,
    'ToC places',
    '| a | b |\n| --- | --- |\n| c | d |\n\n- item\n\n> quote\n',
  )
  const option = page.getByRole('option', { name: /Table of contents/ })
  const menu = page.getByRole('listbox', { name: 'Insert block' })

  for (const text of ['d', 'item', 'quote']) {
    await page.getByText(text, { exact: true }).click()
    await page.keyboard.press('End')
    await page.keyboard.type(' /')
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('option', { name: /Code block/ })).toBeVisible()
    await expect(option).toHaveCount(0)
    await page.keyboard.press('Escape')
  }
})

test('the print view shows the entries as text', async ({ page }) => {
  await page.addInitScript(() => {
    window.print = () => {}
  })
  const created = await openNewPage(page, 'ToC print', '[TOC]\n\n# One\n\n## Two\n\nText.\n')
  await page.goto(`/p/${created.path}?view=print`)
  const toc = page.locator('.print-page .toc')
  await expect(toc.locator('li')).toHaveText(['One', 'Two'])
  await expect(toc.locator('button')).toHaveCount(0)

  // Without headings there is nothing to print.
  const empty = await openNewPage(page, 'ToC print empty', '[TOC]\n\nText.\n')
  await page.goto(`/p/${empty.path}?view=print`)
  await expect(page.locator('.print-page p')).toHaveText('Text.')
  await expect(page.locator('.print-page .toc')).toBeHidden()
})
