import { expect, type Page, test } from '@playwright/test'
import { api, login, openNewPage } from './helpers.ts'

test.beforeEach(async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await login(page)
})

/** Puts plain text on the clipboard, as a text editor or a chat's Copy button does. */
async function copyText(page: Page, text: string) {
  await page.evaluate(value => navigator.clipboard.writeText(value), text)
}

async function stored(page: Page, id: number) {
  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  return (await api(page, 'GET', `/pages/${id}`)).markdown
}

test('pasted Markdown becomes headings, lists and marks', async ({ page }) => {
  const created = await openNewPage(page, 'Paste blocks')
  await page.locator('.tiptap').click()
  const markdown = '## Plan\n\n- **first** step\n- [docs](https://example.com)\n\n1. one\n2. two\n'
  await copyText(page, markdown)
  await page.keyboard.press('ControlOrMeta+V')

  await expect(page.locator('.tiptap h2')).toHaveText('Plan')
  await expect(page.locator('.tiptap ul strong')).toHaveText('first')
  await expect(page.locator('.tiptap ol li')).toHaveCount(2)
  expect(await stored(page, created.id)).toBe(markdown)
})

test('pasted inline Markdown stays in the paragraph it is pasted into', async ({ page }) => {
  const created = await openNewPage(page, 'Paste inline', 'Hello there\n')
  await page.locator('.tiptap p').click()
  await page.keyboard.press('End')
  for (let i = 0; i < ' there'.length; i += 1) await page.keyboard.press('ArrowLeft')
  await copyText(page, ' **big** `code`')
  await page.keyboard.press('ControlOrMeta+V')

  await expect(page.locator('.tiptap p')).toHaveCount(1)
  expect(await stored(page, created.id)).toBe('Hello **big** `code` there\n')
})

test('in a code block, and with Ctrl+Shift+V, the text is pasted as it is', async ({ page }) => {
  const created = await openNewPage(page, 'Paste literal', '```\nx\n```\n\nEnd\n')
  await page.locator('.code-block code').click()
  await page.keyboard.press('End')
  await copyText(page, ' **not bold**')
  await page.keyboard.press('ControlOrMeta+V')

  await page.locator('.tiptap p').click()
  await page.keyboard.press('End')
  await copyText(page, ' # not a heading')
  await page.keyboard.press('ControlOrMeta+Shift+V')

  await expect(page.locator('.tiptap strong')).toHaveCount(0)
  expect(await stored(page, created.id)).toBe('```\nx **not bold**\n```\n\nEnd # not a heading\n')
})
