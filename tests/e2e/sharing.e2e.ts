/**
 * Sharing a space, and reading one without writing. anna, ben and carl are created by
 * tests/e2e/server.ts. The tests build on each other, so they run in order.
 */

import { type Browser, expect, type Page, test } from '@playwright/test'
import { api, login } from './helpers.ts'
import { USERS } from './users.ts'

test.describe.configure({ mode: 'serial' })

type Space = { id: number; name: string; slug: string; owner: boolean; level: string }
type Member = { userId: number; username: string; level: string }

const spaceName = `Team ${Date.now()}`
let space: Space
let pageId = 0
let pagePath = ''
let anna: Page
let ben: Page

/** A browser of its own for a user, logged in. */
async function as(browser: Browser, user: { username: string; password: string }) {
  const context = await browser.newContext()
  const page = await context.newPage()
  await login(page, user)
  return page
}

const palette = (page: Page) => page.getByRole('dialog', { name: 'Search or run a command' })
const members = (page: Page) => page.getByRole('dialog', { name: `Members of ${spaceName}` })

async function command(page: Page, query: string): Promise<void> {
  await page.keyboard.press('Control+k')
  await expect(palette(page).getByRole('combobox')).toBeFocused()
  await page.keyboard.type(`>${query}`)
  await expect(palette(page).locator('[role=option][aria-selected=true]')).toBeVisible()
  await page.keyboard.press('Enter')
}

async function spaceMenu(page: Page) {
  await page.getByRole('button', { name: 'Switch space' }).click()
  return page.getByRole('menu')
}

test.beforeAll(async ({ browser }) => {
  anna = await as(browser, USERS.anna)
  ben = await as(browser, USERS.ben)
})

test.afterAll(async () => {
  await anna?.context().close()
  await ben?.context().close()
})

test('anna creates a space and adds ben as a reader, from the keyboard', async () => {
  space = await api<Space>(anna, 'POST', '/spaces', { name: spaceName })
  const created = await api(anna, 'POST', '/pages', {
    spaceId: space.id,
    title: 'Plan',
    markdown: 'The first line.',
  })
  pageId = created.id
  pagePath = created.path
  await anna.goto(`/p/${pagePath}`)
  await expect(anna.locator('.tiptap')).toBeVisible()

  await command(anna, 'members')
  const dialog = members(anna)
  await expect(dialog.getByRole('listitem').filter({ hasText: 'anna' })).toContainText('Owner')
  // The first control has the focus: pick ben by typing, keep Read, and add.
  const who = dialog.getByRole('combobox', { name: 'User to add' })
  await expect(who).toBeFocused()
  await anna.keyboard.type('ben')
  await expect(who.locator('option:checked')).toHaveText('ben')
  await expect(dialog.getByRole('combobox', { name: 'Level of the new member' })).toHaveValue(
    'read',
  )
  await anna.keyboard.press('Tab')
  await anna.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: 'Add' })).toBeFocused()
  await anna.keyboard.press('Enter')
  await expect(dialog.getByRole('combobox', { name: 'Level of ben' })).toHaveValue('read')
  await anna.keyboard.press('Escape')
  await expect(dialog).toBeHidden()

  await ben.reload()
  const menu = await spaceMenu(ben)
  await expect(menu.getByRole('menuitem', { name: new RegExp(`^${spaceName}`) })).toBeVisible()
  await ben.keyboard.press('Escape')
})

test('ben can read the page but has nothing that writes', async () => {
  await ben.goto(`/p/${pagePath}`)
  const text = ben.locator('.tiptap')
  await expect(text).toHaveText('The first line.')
  await expect(text).toHaveAttribute('contenteditable', 'false')
  await expect(ben.getByRole('heading', { name: 'Plan', level: 1 })).toBeVisible()
  await expect(ben.getByRole('textbox', { name: 'Title' })).toHaveCount(0)
  await expect(ben.getByText('Read only', { exact: true })).toBeVisible()

  await text.click()
  await ben.keyboard.type('changed by ben')
  await expect(text).toHaveText('The first line.')

  await expect(ben.getByRole('button', { name: 'New page' })).toHaveCount(0)
  await expect(ben.getByRole('button', { name: /^Add a subpage/ })).toHaveCount(0)
  await expect(ben.locator('.tree-row[draggable=true]')).toHaveCount(0)

  await ben.getByRole('button', { name: 'Page actions' }).click()
  const actions = ben.getByRole('menu')
  await expect(actions.getByRole('menuitem', { name: 'Export Markdown' })).toBeVisible()
  await expect(actions.getByRole('menuitem', { name: 'Move…' })).toHaveCount(0)
  await expect(actions.getByRole('menuitem', { name: 'Move to trash' })).toHaveCount(0)
  await actions.getByRole('menuitem', { name: 'History' }).click()
  await expect(ben).toHaveURL(/view=history/)
  await expect(ben.getByRole('heading', { name: 'History' })).toBeVisible()
  await expect(ben.getByRole('button', { name: 'Restore this version' })).toHaveCount(0)

  // The owner's items are not in the space menu, Leave is.
  const menu = await spaceMenu(ben)
  await expect(menu.getByRole('menuitem', { name: `Leave “${spaceName}”…` })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: /^Rename/ })).toHaveCount(0)
  await expect(menu.getByRole('menuitem', { name: /^Delete/ })).toHaveCount(0)
  await menu.getByRole('menuitem', { name: 'Members', exact: true }).click()
  // For a member the dialog is a plain list.
  const dialog = members(ben)
  await expect(dialog.getByRole('listitem').filter({ hasText: 'ben' })).toContainText('Read')
  await expect(dialog.getByRole('combobox')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: /Remove|Make owner|Add/ })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Close' }).click()

  // In the trash, the pages of a space ben can only read have no buttons.
  const old = await api(anna, 'POST', '/pages', { spaceId: space.id, title: 'Old notes' })
  await api<unknown>(anna, 'DELETE', `/pages/${old.id}`)
  await ben.goto('/trash')
  const row = ben.locator('.list-row', { hasText: 'Old notes' })
  await expect(row).toBeVisible()
  await expect(row.getByRole('button')).toHaveCount(0)
  await expect(ben.getByRole('button', { name: 'Empty trash' })).toHaveCount(0)

  // Not offering the control is a convenience: the server refuses anyway.
  const response = await ben.request.fetch(`/api/pages/${pageId}`, {
    method: 'PUT',
    data: { markdown: 'Written past the app.', baseRev: 1 },
    headers: { origin: new URL(ben.url()).origin },
  })
  expect(response.status()).toBe(403)
})

test('anna lets ben write, and the history names both', async () => {
  await anna.goto(`/p/${pagePath}`)
  await (await spaceMenu(anna)).getByRole('menuitem', { name: 'Members', exact: true }).click()
  const dialog = members(anna)
  await dialog.getByRole('combobox', { name: 'Level of ben' }).selectOption('write')
  await expect(dialog.getByRole('combobox', { name: 'Level of ben' })).toHaveValue('write')
  await dialog.getByRole('button', { name: 'Close' }).click()

  await ben.goto(`/p/${pagePath}`)
  await expect(ben.getByRole('textbox', { name: 'Title' })).toHaveValue('Plan')
  const text = ben.locator('.tiptap')
  await expect(text).toHaveAttribute('contenteditable', 'true')
  await text.click()
  await ben.keyboard.press('End')
  await ben.keyboard.type(' Added by ben.')
  await expect(ben.locator('.status')).toHaveText('Saved', { timeout: 10_000 })
  await expect(ben.getByRole('button', { name: 'New page' })).toBeVisible()

  await anna.goto(`/p/${pagePath}?view=history`)
  const authors = anna.locator('.history-list .who')
  await expect(authors.filter({ hasText: /^ben$/ })).toHaveCount(1)
  await expect(authors.filter({ hasText: /^anna$/ })).toHaveCount(1)
})

test('ben leaves the space and it is gone for him', async () => {
  await ben.goto(`/p/${pagePath}`)
  await (await spaceMenu(ben)).getByRole('menuitem', { name: `Leave “${spaceName}”…` }).click()
  await ben
    .getByRole('dialog', { name: `Leave “${spaceName}”?` })
    .getByRole('button', {
      name: 'Leave space',
    })
    .click()
  await expect(ben.locator('.notice')).toHaveText(`You left “${spaceName}”`)
  await expect(ben).not.toHaveURL(new RegExp(`/p/${space.slug}`))

  const menu = await spaceMenu(ben)
  await expect(menu.getByRole('menuitem', { name: new RegExp(`^${spaceName}`) })).toHaveCount(0)
  await ben.keyboard.press('Escape')
  await ben.goto(`/p/${pagePath}`)
  await expect(ben.getByRole('heading', { name: 'Not found' })).toBeVisible()
})

test('anna hands the space over to ben', async () => {
  const names = await api<{ id: number; username: string }[]>(anna, 'GET', '/users/names')
  const benId = names.find(u => u.username === 'ben')!.id
  await api<unknown>(anna, 'PUT', `/spaces/${space.id}/members/${benId}`, { level: 'read' })

  await anna.goto(`/p/${pagePath}`)
  await (await spaceMenu(anna)).getByRole('menuitem', { name: 'Members', exact: true }).click()
  const dialog = members(anna)
  await dialog.getByRole('button', { name: 'Make ben the owner' }).click()
  const ask = anna.getByRole('dialog', { name: 'Make ben the owner?' })
  await expect(ask).toContainText('ben can then manage this space. You keep write access.')
  await ask.getByRole('button', { name: 'Make owner' }).click()
  // anna now sees the plain list, with ben on top.
  await expect(dialog.getByRole('listitem').first()).toContainText('ben')
  await expect(dialog.getByRole('listitem').first()).toContainText('Owner')
  await expect(dialog.getByRole('listitem').filter({ hasText: 'anna' })).toContainText(
    'Read and write',
  )
  await expect(dialog.getByRole('combobox')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Close' }).click()

  let menu = await spaceMenu(anna)
  await expect(menu.getByRole('menuitem', { name: /^Rename/ })).toHaveCount(0)
  await expect(menu.getByRole('menuitem', { name: `Leave “${spaceName}”…` })).toBeVisible()
  await anna.keyboard.press('Escape')
  // She kept write access.
  await expect(anna.getByRole('textbox', { name: 'Title' })).toHaveValue('Plan')

  await ben.goto(`/p/${pagePath}`)
  menu = await spaceMenu(ben)
  await expect(menu.getByRole('menuitem', { name: `Rename “${spaceName}”…` })).toBeVisible()
  await ben.keyboard.press('Escape')
  const owned = await api<Space[]>(ben, 'GET', '/spaces')
  expect(owned.find(s => s.id === space.id)?.owner).toBe(true)
  const list = await api<{ members: Member[] }>(ben, 'GET', `/spaces/${space.id}/members`)
  expect(list.members.map(m => [m.username, m.level])).toEqual([['anna', 'write']])
})

test('a user without spaces gets the start page and can create one', async ({ browser }) => {
  const carl = await as(browser, USERS.carl)
  // Should a retry find the space of the first try, it goes again.
  for (const own of await api<Space[]>(carl, 'GET', '/spaces')) {
    await api<unknown>(carl, 'DELETE', `/spaces/${own.id}`)
  }
  await carl.goto('/')
  await expect(carl.getByText('You are not in a space yet.')).toBeVisible()
  await carl.getByRole('button', { name: 'New space' }).click()
  const ask = carl.getByRole('dialog', { name: 'New space' })
  await ask.getByRole('textbox').fill('Carl’s notes')
  await ask.getByRole('button', { name: 'Create' }).click()
  await expect(carl.locator('.space-name')).toHaveText('Carl’s notes')
  await expect(carl.getByRole('button', { name: 'New page' }).first()).toBeVisible()
  await carl.context().close()
})
