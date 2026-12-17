import { expect, test } from '@playwright/test'
import { api, login, openNewPage } from './helpers.ts'

test.beforeEach(async ({ page }) => {
  await login(page)
})

test('only a known language is colored, and opening the page changes nothing', async ({ page }) => {
  const created = await openNewPage(
    page,
    'Code colors',
    '```ts\nconst a = 1\n```\n\n```\nconst b = 2\n```\n\n```zig\nconst c = 3\n```\n',
  )
  const blocks = page.locator('.code-block')
  await expect(blocks).toHaveCount(3)
  await expect(blocks.locator('.code-block-language')).toHaveText([
    'TypeScript',
    'Plain text',
    'zig',
  ])
  await expect(blocks.nth(0).locator('.hljs-keyword').first()).toHaveText('const')
  await expect(blocks.nth(1).locator('[class^="hljs-"]')).toHaveCount(0)
  await expect(blocks.nth(2).locator('[class^="hljs-"]')).toHaveCount(0)

  await page.waitForTimeout(2000)
  const stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.rev).toBe(created.rev)
})

test('choosing a language saves it in the fence', async ({ page }) => {
  const created = await openNewPage(page, 'Code language', '```ts\nconst a = 1\n```\n')
  const picker = page.locator('.code-block-language')
  const filter = page.getByRole('combobox', { name: 'Language' })

  // Escape closes the list and puts the cursor back into the code.
  await picker.click()
  await expect(filter).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(filter).toHaveCount(0)
  await expect(page.locator('.tiptap')).toBeFocused()

  // `py` finds Python by its value as well as `pyth` by its label.
  await picker.click()
  await filter.fill('py')
  await expect(page.getByRole('option').first()).toHaveText('Python')
  await page.keyboard.press('Enter')
  await expect(picker).toHaveText('Python')
  await expect(page.locator('.tiptap')).toBeFocused()
  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  let stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toBe('```python\nconst a = 1\n```\n')

  await page.reload()
  await expect(picker).toHaveText('Python')

  // A language the list does not have is offered as typed.
  await picker.click()
  await filter.fill('zig')
  await expect(page.getByRole('option')).toHaveText(['Use "zig"'])
  await page.getByRole('option', { name: 'Use "zig"' }).click()
  await expect(picker).toHaveText('zig')
  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toBe('```zig\nconst a = 1\n```\n')
})

test('changing the language keeps the rest of the info string', async ({ page }) => {
  const created = await openNewPage(
    page,
    'Code info string',
    '```ts title="a.ts"\nlet x = 1\n```\n',
  )
  await page.locator('.code-block-language').click()
  await page.getByRole('combobox', { name: 'Language' }).fill('rust')
  await page.getByRole('option', { name: 'Rust' }).click()
  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  let stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toBe('```rust title="a.ts"\nlet x = 1\n```\n')

  // Plain text clears it all: a fence has no other words without a language.
  await page.locator('.code-block-language').click()
  await page.getByRole('option', { name: 'Plain text' }).click()
  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toBe('```\nlet x = 1\n```\n')
})

test('typing in a block saves the code alone, and Copy copies only the code', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const created = await openNewPage(page, 'Code typing', '```ts\nconst a = 1\n```\n')
  await page.locator('.code-block code').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('const b = 2')
  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  const stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toBe('```ts\nconst a = 1\nconst b = 2\n```\n')

  await page.getByRole('button', { name: 'Copy', exact: true }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('const a = 1\nconst b = 2')
})
