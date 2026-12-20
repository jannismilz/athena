/**
 * The user dashboard: the first admin creates dana, dana logs in to an empty wiki and changes her
 * password, has no way to the dashboard, and is deleted with her space handed to the admin. The
 * tests build on each other, so they run in order.
 */

import { type Browser, expect, type Page, test } from '@playwright/test'
import { ADMIN, api, login } from './helpers.ts'

test.describe.configure({ mode: 'serial' })

// Unique per run, so a retry does not meet the dana of the try before.
const DANA = { username: `dana-${Date.now().toString(36)}`, password: 'danas-first-password' }
const NEXT_PASSWORD = 'danas-own-new-password'
const spaceName = `Dana space ${Date.now()}`

let admin: Page

async function as(browser: Browser, user: { username: string; password: string }) {
  const context = await browser.newContext()
  const page = await context.newPage()
  await login(page, user)
  return page
}

const row = (page: Page, username: string) =>
  page
    .getByRole('list', { name: 'Users' })
    .getByRole('listitem')
    .filter({ has: page.getByText(new RegExp(`^${username}( \\(you\\))?$`)) })

async function logOut(page: Page) {
  await page.getByRole('link', { name: 'Settings' }).click()
  await page.getByRole('button', { name: 'Log out' }).click()
  await expect(page).toHaveURL(/\/login/)
}

test.beforeAll(async ({ browser }) => {
  admin = await as(browser, ADMIN)
})

test.afterAll(async () => {
  await admin?.context().close()
})

test('the admin creates dana, who logs in to an empty wiki and changes her password', async () => {
  await admin.goto('/')
  await admin.getByRole('link', { name: 'Users', exact: true }).click()
  await expect(admin).toHaveURL(/\/users$/)
  await expect(admin.getByRole('heading', { name: 'Users', level: 1 })).toBeVisible()
  await expect(row(admin, ADMIN.username)).toContainText('Admin')

  await admin.getByRole('button', { name: 'New user' }).click()
  const dialog = admin.getByRole('dialog', { name: 'New user' })
  await expect(dialog.getByLabel('Username')).toBeFocused()
  await expect(dialog.getByLabel('Role')).toHaveValue('member')
  await expect(dialog.getByText(/A username has 2 to 32 characters/)).toBeVisible()
  await expect(dialog.getByText(/At least 12 characters/)).toBeVisible()
  await dialog.getByLabel('Username').fill(DANA.username)
  await dialog.getByLabel('Password', { exact: true }).fill(DANA.password)
  await dialog.getByLabel('Password again').fill('something else entirely')
  await dialog.getByRole('button', { name: 'Create user' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('The passwords do not match.')
  await dialog.getByLabel('Password again').fill(DANA.password)
  await dialog.getByRole('button', { name: 'Create user' }).click()
  await expect(dialog).toBeHidden()
  await expect(row(admin, DANA.username)).toContainText('Member')
  await expect(row(admin, DANA.username)).toContainText('never logged in')

  // A taken name: the server's answer shows in the dialog.
  await admin.getByRole('button', { name: 'New user' }).click()
  await dialog.getByLabel('Username').fill(DANA.username.toUpperCase())
  await dialog.getByLabel('Password', { exact: true }).fill(DANA.password)
  await dialog.getByLabel('Password again').fill(DANA.password)
  await dialog.getByRole('button', { name: 'Create user' }).click()
  await expect(dialog.getByRole('alert')).toContainText('already exists')
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  // The admin logs out, and dana logs in on the same browser.
  await logOut(admin)
  await login(admin, DANA)
  await expect(admin.getByRole('heading', { name: 'Welcome to Athena' })).toBeVisible()
  await expect(admin.getByRole('button', { name: 'New space' })).toBeVisible()

  await admin.getByRole('link', { name: 'Settings' }).click()
  await admin.getByRole('button', { name: 'Change password' }).click()
  const change = admin.getByRole('dialog', { name: 'Change password' })
  await change.getByLabel('Current password').fill(DANA.password)
  await change.getByLabel(/^New password, at least/).fill(NEXT_PASSWORD)
  await change.getByLabel('New password again').fill(NEXT_PASSWORD)
  await change.getByRole('button', { name: 'Change password' }).click()
  await expect(change).toBeHidden()

  await logOut(admin)
  await admin.goto('/login')
  await admin.getByLabel('Username').fill(DANA.username)
  await admin.getByLabel('Password').fill(DANA.password)
  await admin.getByRole('button', { name: /log in/i }).click()
  await expect(admin.getByText('Wrong username or password.')).toBeVisible()
  await login(admin, { ...DANA, password: NEXT_PASSWORD })
  await expect(admin.getByRole('heading', { name: 'Welcome to Athena' })).toBeVisible()
})

test('dana has no Users link, and /users is not found', async () => {
  // Still dana, from the test before.
  await expect(admin.getByRole('link', { name: 'Settings' })).toBeVisible()
  await expect(admin.getByRole('link', { name: 'Users', exact: true })).toHaveCount(0)
  await admin.goto('/users')
  await expect(admin.getByRole('heading', { name: 'Not found' })).toBeVisible()
  const origin = new URL(admin.url()).origin
  const response = await admin.request.get('/api/users', { headers: { origin } })
  expect(response.status()).toBe(403)

  await admin.keyboard.press('Control+k')
  const palette = admin.getByRole('dialog', { name: 'Search or run a command' })
  await admin.keyboard.type('>users')
  await expect(palette.getByRole('option', { name: 'Users', exact: true })).toHaveCount(0)
  await admin.keyboard.press('Escape')
})

test('the admin deletes dana after she made a space, and takes it over', async () => {
  // dana's space, made in the app's own way.
  await api(admin, 'POST', '/spaces', { name: spaceName })
  await logOut(admin)
  await login(admin)

  // The admin cannot see it yet.
  const before = await api<Array<{ name: string }>>(admin, 'GET', '/spaces')
  expect(before.some(s => s.name === spaceName)).toBe(false)

  // From the palette this time.
  await admin.keyboard.press('Control+k')
  await admin.keyboard.type('>users')
  const palette = admin.getByRole('dialog', { name: 'Search or run a command' })
  await expect(palette.locator('[role=option][aria-selected=true]')).toHaveText(/Users/)
  await admin.keyboard.press('Enter')
  await expect(admin).toHaveURL(/\/users$/)
  await expect(row(admin, DANA.username)).toContainText('last login')

  // Your own row cannot be deleted.
  await expect(
    admin.getByRole('button', { name: `Delete ${ADMIN.username}`, exact: true }),
  ).toBeDisabled()

  await admin.getByRole('button', { name: `Delete ${DANA.username}`, exact: true }).click()
  const dialog = admin.getByRole('dialog', { name: `Delete ${DANA.username}?` })
  const taker = dialog.getByLabel(`${DANA.username} owns 1 space. Hand them to:`)
  await expect(taker).toBeVisible()
  const remove = dialog.getByRole('button', { name: 'Delete user' })
  await expect(remove).toBeDisabled()
  await taker.selectOption({ label: `${ADMIN.username} (you)` })
  await expect(remove).toBeEnabled()
  await remove.click()
  await expect(dialog).toBeHidden()
  await expect(row(admin, DANA.username)).toHaveCount(0)

  // The space is the admin's now, in the space menu at once.
  await admin.getByRole('button', { name: 'Switch space' }).click()
  await expect(
    admin.getByRole('menu').getByRole('menuitem', { name: new RegExp(`^${spaceName}`) }),
  ).toBeVisible()
  await admin.keyboard.press('Escape')
  const after = await api<Array<{ name: string; owner: boolean }>>(admin, 'GET', '/spaces')
  expect(after.find(s => s.name === spaceName)?.owner).toBe(true)

  // dana is gone: her password no longer works.
  await logOut(admin)
  await admin.getByLabel('Username').fill(DANA.username)
  await admin.getByLabel('Password').fill(NEXT_PASSWORD)
  await admin.getByRole('button', { name: /log in/i }).click()
  await expect(admin.getByText('Wrong username or password.')).toBeVisible()
})
