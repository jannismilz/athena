import { expect, test } from '@playwright/test'
import { api, login } from './helpers.ts'

test.beforeEach(async ({ page }) => {
  await login(page, { next: '/settings' })
})

type Token = {
  id: number
  name: string
  access: { default: string; spaces: Record<string, string> }
}

test('a token with Read as the default and one exception, edited after a reload', async ({
  page,
}) => {
  const stamp = Date.now()
  const work = await api<{ id: number }>(page, 'POST', '/spaces', { name: `Work ${stamp}` })
  const secret = await api<{ id: number }>(page, 'POST', '/spaces', { name: `Private ${stamp}` })
  await page.reload()
  const level = (name: string) => page.locator('.space-level', { hasText: name }).locator('select')

  await page.getByRole('button', { name: 'New token' }).click()
  const dialog = page.getByRole('dialog', { name: 'New token' })
  await dialog.getByLabel(/^Name/).fill(`Reader ${stamp}`)
  await dialog.getByLabel('Access to all spaces').selectOption('read')
  await expect(level(`Private ${stamp}`).locator('option').first()).toHaveText('Default (Read)')
  await level(`Private ${stamp}`).selectOption('none')
  await expect(dialog).toContainText(`Read everywhere, except: Private ${stamp} (no access).`)
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.locator('.secret')).toContainText(`Reader ${stamp}`)

  await page.reload()
  const row = page.locator('.list-row', { hasText: `Reader ${stamp}` })
  await expect(row).toContainText(`Read everywhere, except: Private ${stamp} (no access)`)

  await row.getByRole('button', { name: `Edit Reader ${stamp}` }).click()
  const edit = page.getByRole('dialog', { name: `Edit Reader ${stamp}` })
  await expect(edit.getByLabel('Access to all spaces')).toHaveValue('read')
  await expect(level(`Private ${stamp}`)).toHaveValue('none')
  await edit.getByLabel(/^Name/).fill(`Librarian ${stamp}`)
  await expect(edit).toContainText('Older changes keep the name they were made with.')
  await level(`Work ${stamp}`).selectOption('write')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit).toBeHidden()

  const renamed = page.locator('.list-row', { hasText: `Librarian ${stamp}` })
  await expect(renamed).toContainText(
    `Read everywhere, except: Work ${stamp} (read and write), Private ${stamp} (no access)`,
  )
  const tokens = await api<Token[]>(page, 'GET', '/ai/tokens')
  expect(tokens.find(t => t.name === `Librarian ${stamp}`)?.access).toEqual({
    default: 'read',
    spaces: { [work.id]: 'write', [secret.id]: 'none' },
  })
})

test('an error stays in the dialog, which stays open', async ({ page }) => {
  const name = `Taken ${Date.now()}`
  await api(page, 'POST', '/ai/tokens', { name })
  await page.getByRole('button', { name: 'New token' }).click()
  const dialog = page.getByRole('dialog', { name: 'New token' })
  await dialog.getByLabel(/^Name/).fill(name)
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog.getByRole('alert')).toContainText('You already have a token named')
  await expect(dialog).toBeVisible()
})

test('connecting an AI: name and access with the keyboard only', async ({ page }) => {
  const origin = new URL(page.url()).origin
  // A loopback address, as desktop clients use: the browser lands back on the test server.
  const callback = `${origin}/oauth-test-callback`
  const registered = await page.request.post('/register', {
    data: {
      client_name: 'Keyboard Bot',
      redirect_uris: [callback],
      token_endpoint_auth_method: 'none',
    },
  })
  const { client_id } = (await registered.json()) as { client_id: string }
  const params = new URLSearchParams({
    response_type: 'code',
    client_id,
    redirect_uri: callback,
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    state: 'k',
  })
  await page.goto(`${origin}/authorize?${params}`)

  // The name has the focus.
  await page.keyboard.press('Control+A')
  await page.keyboard.type('Keyboard Bot')
  await page.keyboard.press('Tab')
  await page.keyboard.type('Read')
  await expect(page.locator('select[name=default]')).toHaveValue('read')
  // Enter in the name field presses Allow, the first button.
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/oauth-test-callback\?code=/)

  await page.goto(`${origin}/settings`)
  const clients = await api<Token[]>(page, 'GET', '/ai/clients')
  expect(clients.find(c => c.name === 'Keyboard Bot')?.access).toEqual({
    default: 'read',
    spaces: {},
  })
})
