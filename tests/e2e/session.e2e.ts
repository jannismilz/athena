import { expect, test } from '@playwright/test'
import { ADMIN, login } from './helpers.ts'

test('a wrong username or password is refused with one message', async ({ page }) => {
  await page.goto('/login')
  await page.getByLabel('Username').fill('nobody')
  await page.getByLabel('Password').fill(ADMIN.password)
  await page.getByRole('button', { name: /log in/i }).click()
  await expect(page.getByText('Wrong username or password.')).toBeVisible()
  // The name stays, so only the password needs typing again.
  await expect(page.getByLabel('Username')).toHaveValue('nobody')
  await login(page)
})

test('changing the password keeps this browser logged in', async ({ page, browser }) => {
  await login(page, { next: '/settings' })
  await expect(page.getByText(`Logged in as ${ADMIN.username}`)).toBeVisible()

  // A second browser, logged in before the change.
  const other = await browser.newContext()
  const otherPage = await other.newPage()
  await login(otherPage, { next: '/settings' })

  const change = async (current: string, next: string, repeat = next) => {
    await page.getByRole('button', { name: 'Change password' }).click()
    const dialog = page.getByRole('dialog', { name: 'Change password' })
    await dialog.getByLabel('Current password').fill(current)
    await dialog.getByLabel(/^New password, at least/).fill(next)
    await dialog.getByLabel('New password again').fill(repeat)
    await dialog.getByRole('button', { name: 'Change password' }).click()
    return dialog
  }
  const next = 'a different e2e password'

  // Errors stay in the dialog, which stays open.
  let dialog = await change(ADMIN.password, next, 'something else entirely')
  await expect(dialog.getByRole('alert')).toContainText('do not match')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  dialog = await change('not the password', next)
  await expect(dialog.getByRole('alert')).toContainText('current password is wrong')
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  dialog = await change(ADMIN.password, next)
  await expect(dialog).toBeHidden()
  await page.reload()
  await expect(page.getByText(`Logged in as ${ADMIN.username}`)).toBeVisible()
  // The other browser was logged out.
  await otherPage.reload()
  await expect(otherPage).toHaveURL(/\/login/)
  await other.close()

  // Back, for the other tests.
  dialog = await change(next, ADMIN.password)
  await expect(dialog).toBeHidden()
})
