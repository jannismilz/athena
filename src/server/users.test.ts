import { describe, expect, test } from 'bun:test'
import { InvalidError } from './pages.ts'
import { testDatabase } from './testing.ts'
import {
  checkPassword,
  cleanUsername,
  createUser,
  ensureFirstAdmin,
  findUser,
  MIN_PASSWORD_LENGTH,
  setPassword,
} from './users.ts'

const sql = await testDatabase()
/** For the first admin: the database above gets users of its own. */
const empty = await testDatabase()
const PASSWORD = 'a long enough password'

describe('rules', () => {
  test('usernames are 2 to 32 letters, digits, dots, underscores and hyphens', () => {
    expect(cleanUsername('  anna.m_2-b ')).toBe('anna.m_2-b')
    expect(cleanUsername('Jo')).toBe('Jo')
    expect(cleanUsername('x'.repeat(32))).toBe('x'.repeat(32))
    for (const bad of ['a', 'x'.repeat(33), 'anna m', 'Claude (anna)', 'jörg', 'a/b', '']) {
      expect(() => cleanUsername(bad)).toThrow(InvalidError)
    }
  })

  test(`passwords need ${MIN_PASSWORD_LENGTH} characters`, () => {
    expect(MIN_PASSWORD_LENGTH).toBe(12)
    expect(checkPassword('x'.repeat(12))).toBe('x'.repeat(12))
    expect(() => checkPassword('x'.repeat(11))).toThrow(/at least 12/)
  })
})

describe('users', () => {
  test('a taken name is refused in any case', async () => {
    const anna = await createUser(sql, { username: 'Anna', password: PASSWORD, role: 'member' })
    expect(anna).toEqual({ id: anna.id, username: 'Anna', role: 'member' })
    await expect(
      createUser(sql, { username: 'anna', password: PASSWORD, role: 'admin' }),
    ).rejects.toThrow('A user named "anna" already exists.')
    await expect(
      createUser(sql, { username: 'ben', password: 'short', role: 'admin' }),
    ).rejects.toThrow(InvalidError)
    expect((await findUser(sql, { username: 'ANNA' }))?.id).toBe(anna.id)
  })

  test('the password is stored as an argon2id hash and can be changed', async () => {
    const ben = await createUser(sql, { username: 'ben', password: PASSWORD, role: 'member' })
    const before = (await findUser(sql, { id: ben.id }))!
    expect(before.passwordHash).toStartWith('$argon2id$')
    expect(await Bun.password.verify(PASSWORD, before.passwordHash)).toBe(true)
    await setPassword(sql, ben.id, 'the next long password')
    const after = (await findUser(sql, { id: ben.id }))!
    expect(await Bun.password.verify('the next long password', after.passwordHash)).toBe(true)
    await expect(setPassword(sql, ben.id, 'short')).rejects.toThrow(InvalidError)
  })
})

describe('ensureFirstAdmin', () => {
  test('fails without a password or with one that is too short', async () => {
    await expect(ensureFirstAdmin(empty, {})).rejects.toThrow(/ADMIN_PASSWORD/)
    await expect(ensureFirstAdmin(empty, { password: 'too short' })).rejects.toThrow(
      'ADMIN_PASSWORD must be at least 12 characters.',
    )
    await expect(ensureFirstAdmin(empty, { username: 'a b', password: PASSWORD })).rejects.toThrow(
      /ADMIN_USERNAME/,
    )
    const [row] = await empty`SELECT count(*)::int AS n FROM users`
    expect(row!.n).toBe(0)
  })

  test('creates the admin once, named admin by default', async () => {
    await Promise.all([
      ensureFirstAdmin(empty, { password: PASSWORD }),
      ensureFirstAdmin(empty, { password: PASSWORD }),
    ])
    const users = await empty`SELECT username, role FROM users`
    expect(users.map(u => ({ ...u }))).toEqual([{ username: 'admin', role: 'admin' }])
  })

  test('does nothing once a user exists, even without a password', async () => {
    await ensureFirstAdmin(empty, { username: 'other', password: 'another long password' })
    await ensureFirstAdmin(empty, {})
    const [row] = await empty`SELECT count(*)::int AS n FROM users`
    expect(row!.n).toBe(1)
  })
})
