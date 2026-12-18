import { expect, type Page, test } from '@playwright/test'
import { api, login, openNewPage } from './helpers.ts'

test.beforeEach(async ({ page }) => {
  await login(page)
})

const FLOWCHART = '```mermaid\nflowchart LR\n  A[Start] --> B[End]\n```\n'

/** Every JavaScript file the page requests, by file name. */
function scripts(page: Page): string[] {
  const names: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname.endsWith('.js')) names.push(url.pathname.split('/').pop()!)
  })
  return names
}

test('a flowchart is drawn as an image, and opening the page changes nothing', async ({ page }) => {
  const created = await openNewPage(page, 'Diagram shown', `Intro\n\n${FLOWCHART}`)
  const image = page.locator('.diagram img')
  await expect(image).toBeVisible()
  await expect
    .poll(() => image.evaluate(img => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0)
  await expect(image).toHaveAttribute('src', /^data:image\/svg\+xml;/)
  await expect(image).toHaveAttribute('alt', /^Diagram: flowchart\. flowchart LR/)
  // The source is in the page for ProseMirror, but not shown.
  await expect(page.locator('.diagram-block pre')).toBeHidden()
  await expect(page.locator('.diagram-block')).toHaveAttribute('aria-busy', 'false')

  await page.waitForTimeout(2000)
  const stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.rev).toBe(created.rev)
})

test('a click opens the source with a live preview, and the edit is saved', async ({ page }) => {
  const created = await openNewPage(page, 'Diagram edit', FLOWCHART)
  const image = page.locator('.diagram img')
  await expect(image).toBeVisible()
  const before = await image.getAttribute('src')

  await image.click()
  const source = page.locator('.diagram-block pre')
  await expect(source).toBeVisible()
  await expect(page.locator('.diagram-block .code-block-language')).toHaveText('Mermaid')
  // The click put the cursor at the start of the source.
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  await page.keyboard.type(' --> C[More]')
  await expect.poll(() => image.getAttribute('src')).not.toBe(before)

  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  const stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toBe('```mermaid\nflowchart LR\n  A[Start] --> B[End] --> C[More]\n```\n')

  // Escape leaves the source.
  await page.keyboard.press('Escape')
  await expect(source).toBeHidden()
  await expect(image).toBeVisible()
  await expect(page.locator('.tiptap')).toBeFocused()
})

test('keys right after the click land in the source, even when frames come late', async ({
  page,
}) => {
  // A busy machine draws frames late. Nothing between the click and the first key may wait
  // for one: the editor once took the focus a frame after the click, and the keys went to the
  // page instead.
  await page.addInitScript(() => {
    const frame = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = callback => {
      const id = frame(() => {})
      setTimeout(() => frame(callback), 500)
      return id
    }
  })
  const created = await openNewPage(page, 'Diagram click and type', FLOWCHART)
  await expect(page.locator('.diagram img')).toBeVisible()

  await page.locator('.diagram img').click()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  await page.keyboard.type(' --> C')
  await page.keyboard.press('Escape')

  await expect(page.locator('.diagram-block.editing')).toHaveCount(0)
  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  const stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toContain('```mermaid\nflowchart LR\n  A[Start] --> B[End] --> C\n```\n')
})

test('the keyboard moves into the source, and Done leaves it', async ({ page }) => {
  await openNewPage(page, 'Diagram keys', `Above\n\n${FLOWCHART}\nBelow\n`)
  const source = page.locator('.diagram-block pre')
  await expect(page.locator('.diagram img')).toBeVisible()
  await page.getByText('Above').click()
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowDown')
  await expect(source).toBeVisible()
  // Up again leaves it, and Left from the paragraph below enters it at its end.
  await page.keyboard.press('ArrowUp')
  await expect(source).toBeHidden()
  await page.getByText('Below').click()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowLeft')
  await expect(source).toBeVisible()
  await page.keyboard.type('X')
  await expect(page.locator('.diagram-block code')).toContainText('B[End]X')
  await page.keyboard.press('Backspace')

  await page.getByRole('button', { name: 'Done' }).click()
  await expect(source).toBeHidden()
  // The cursor is in the paragraph after the diagram.
  await page.keyboard.type('!')
  await expect(page.locator('.tiptap p').last()).toHaveText('!Below')
})

test('a syntax error shows the message and the source, and the page still saves', async ({
  page,
}) => {
  const created = await openNewPage(page, 'Diagram error', FLOWCHART)
  const image = page.locator('.diagram img')
  await expect(image).toBeVisible()
  await image.click()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  await page.keyboard.type(' -->')

  await expect(page.locator('.diagram-error')).toBeVisible()
  await expect(page.locator('.diagram-block pre')).toBeVisible()
  // The last good drawing stays, dimmed.
  await expect(page.locator('.diagram-image.stale img')).toBeVisible()

  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  const stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toContain('A[Start] --> B[End] -->\n')

  // A fresh view of the broken diagram shows its source with the message.
  await page.reload()
  await expect(page.locator('.diagram-error')).toBeVisible()
})

test('two diagrams on one page both appear', async ({ page }) => {
  const created = await openNewPage(
    page,
    'Two diagrams',
    `${FLOWCHART}\n\`\`\`mermaid\nsequenceDiagram\n  Alice->>Bob: Hello\n\`\`\`\n`,
  )
  const images = page.locator('.diagram img')
  await expect(images).toHaveCount(2)
  await expect(images.nth(0)).toHaveAttribute('alt', /^Diagram: flowchart/)
  await expect(images.nth(1)).toHaveAttribute('alt', /^Diagram: sequence/)

  // Leaving the first does not open the second: a paragraph goes between them.
  await images.nth(0).click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.diagram-block.editing')).toHaveCount(0)
  await page.keyboard.type('Between')
  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  const stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toContain('```\n\nBetween\n\n```mermaid\nsequenceDiagram')
})

test('switching to dark draws the diagram again', async ({ page }) => {
  await openNewPage(page, 'Diagram theme', FLOWCHART)
  const image = page.locator('.diagram img')
  await expect(image).toBeVisible()
  const light = await image.getAttribute('src')
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark'
  })
  await expect.poll(() => image.getAttribute('src')).not.toBe(light)
})

test('a hostile diagram runs nothing and loads nothing', async ({ page }) => {
  const dialogs: string[] = []
  page.on('dialog', dialog => {
    dialogs.push(dialog.message())
    void dialog.dismiss()
  })
  const foreign: string[] = []
  page.on('request', request => {
    const url = request.url()
    if (!url.startsWith('http://localhost') && !url.startsWith('data:')) foreign.push(url)
  })
  await openNewPage(
    page,
    'Hostile diagram',
    [
      '```mermaid',
      '%%{init: {"securityLevel": "loose"}}%%',
      'flowchart LR',
      '  A["<img src=x onerror=alert(1)>"] --> B["<img src=https://example.com/x.png>"]',
      '  click A "javascript:alert(1)"',
      '  click B call alert(2)',
      '```',
      '',
    ].join('\n'),
  )
  const image = page.locator('.diagram img')
  await expect(image).toBeVisible()
  await image.click()
  await page.getByRole('button', { name: 'Done' }).click()
  await page.waitForTimeout(1000)

  expect(dialogs).toEqual([])
  expect(foreign).toEqual([])
  // Only the editor's own images: none from the diagram's labels.
  await expect(page.locator('.tiptap img')).toHaveCount(1)
  // The SVG lives only inside the image's data URL.
  expect(await page.locator('svg[id^="diagram-"], [id^="diagram-"]').count()).toBe(0)
  expect(await page.locator('.diagram svg').count()).toBe(0)
})

test('a page without diagrams loads no diagram code', async ({ page }) => {
  const loaded = scripts(page)
  await openNewPage(page, 'No diagrams', '```ts\nconst a = 1\n```\n')
  await expect(page.locator('.hljs-keyword')).toBeVisible()
  await page.waitForTimeout(1000)
  // Mermaid comes in chunks of its own; the app itself is one file, plus the theme script.
  const extra = () => loaded.filter(name => !name.startsWith('index-') && name !== 'theme.js')
  expect(extra()).toEqual([])

  await page.goto('/')
  await openNewPage(page, 'With a diagram', FLOWCHART)
  await expect(page.locator('.diagram img')).toBeVisible()
  expect(extra().length).toBeGreaterThan(0)
})

test('the slash menu inserts a diagram with its source open', async ({ page }) => {
  const created = await openNewPage(page, 'Diagram slash')
  await page.locator('.tiptap').click()
  await page.keyboard.type('/diagram')
  await expect(page.getByRole('option', { name: /Diagram/ })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.locator('.diagram-block pre')).toBeVisible()
  await expect(page.locator('.diagram img')).toBeVisible()
  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  const stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toBe('```mermaid\nflowchart LR\n  A[Start] --> B[End]\n```\n')
})

test('choosing another language turns a diagram back into code', async ({ page }) => {
  const created = await openNewPage(page, 'Diagram language', FLOWCHART)
  await page.locator('.diagram img').click()
  await page.locator('.code-block-language').click()
  await page.getByRole('combobox', { name: 'Language' }).fill('plain')
  await page.keyboard.press('Enter')
  await expect(page.locator('.diagram')).toHaveCount(0)
  await expect(page.locator('.code-block-language')).toHaveText('Plain text')
  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  let stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toBe('```\nflowchart LR\n  A[Start] --> B[End]\n```\n')

  await page.locator('.code-block-language').click()
  await page.getByRole('combobox', { name: 'Language' }).fill('mermaid')
  await page.keyboard.press('Enter')
  await expect(page.locator('.diagram img')).toBeVisible()
  await expect(page.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  stored = await api(page, 'GET', `/pages/${created.id}`)
  expect(stored.markdown).toBe(FLOWCHART)
})

test('Enlarge opens the diagram in a dialog', async ({ page }) => {
  await openNewPage(page, 'Diagram enlarge', FLOWCHART)
  await page.locator('.diagram img').hover()
  await page.getByRole('button', { name: 'Enlarge', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Diagram' })
  await expect(dialog.locator('img')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  // Enlarging is not editing.
  await expect(page.locator('.diagram-block pre')).toBeHidden()
})

test('the print view prints only once the diagram is drawn', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { printedWith: number | null }
    w.printedWith = null
    window.print = () => {
      const img = document.querySelector<HTMLImageElement>('.diagram img')
      w.printedWith = img?.complete ? img.naturalWidth : 0
    }
  })
  const created = await openNewPage(page, 'Diagram print', FLOWCHART)
  await page.goto(`/p/${created.path}?view=print`)
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { printedWith: number | null }).printedWith),
    )
    .toBeGreaterThan(0)
  await expect(page.locator('.print-page .diagram-block pre')).toBeHidden()
  await expect(page.locator('.print-page .diagram button')).toHaveCount(0)
})
