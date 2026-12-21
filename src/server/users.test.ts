import { describe, expect, test } from 'bun:test'
import { Auth } from './auth.ts'
import { InvalidError, PageService } from './pages.ts'
import { accessFor, listMembers, setMember } from './spaces.ts'
import { testDatabase, testUser } from './testing.ts'
import { createToken, listTokens } from './tokens.ts'
import {
  actorOf,
  checkPassword,
  cleanUsername,
  createUser,
  deleteUser,
  ensureFirstAdmin,
  findUser,
  listUsers,
  MIN_PASSWORD_LENGTH,
  setPassword,
  updateUser,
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

/** For the dashboard: its own database, so the count of admins is known. */
const db = await testDatabase()
const pages = new PageService(db, { normalize: text => text })
const auth = await Auth.create(db, { publicUrl: 'https://wiki.example.com', trustProxy: 0 })
const first = await testUser(db, 'first', 'admin')

describe('the dashboard', () => {
  const count = async (query: PromiseLike<readonly unknown[]>) =>
    ((await query)[0] as { n: number }).n

  test('lists every user with their spaces, and never a password hash', async () => {
    const lena = await testUser(db, 'lena', 'member')
    await pages.createSpace('Lenas notes', lena.id)
    await pages.createSpace('Lenas plans', lena.id)
    const users = await listUsers(db)
    const row = users.find(u => u.id === lena.id)!
    expect(row).toMatchObject({
      username: 'lena',
      role: 'member',
      ownedSpaces: 2,
      lastLoginAt: null,
    })
    expect(Date.parse(row.createdAt)).toBeGreaterThan(0)
    expect(users.find(u => u.id === first.id)!.ownedSpaces).toBe(0)
    expect(JSON.stringify(users)).not.toContain('argon2')
    expect(Object.keys(row).sort()).toEqual(
      ['createdAt', 'id', 'lastLoginAt', 'ownedSpaces', 'role', 'username'].sort(),
    )
  })

  test('the last admin cannot be demoted or deleted; with two, one can', async () => {
    const helper = await testUser(db, 'helper', 'member')
    await expect(updateUser(db, first.id, { role: 'member' })).rejects.toThrow(
      'Athena needs at least one admin.',
    )
    await expect(deleteUser(db, first.id, { actingUserId: helper.id })).rejects.toThrow(
      'Athena needs at least one admin.',
    )
    expect((await findUser(db, { id: first.id }))!.role).toBe('admin')

    const second = await updateUser(db, helper.id, { role: 'admin' })
    expect(second.role).toBe('admin')
    expect(await updateUser(db, first.id, { role: 'member' })).toMatchObject({ role: 'member' })
    await expect(updateUser(db, helper.id, { role: 'member' })).rejects.toThrow(InvalidError)
    await updateUser(db, first.id, { role: 'admin' })
    await deleteUser(db, helper.id, { actingUserId: first.id })
    expect(await findUser(db, { id: helper.id })).toBeNull()
  })

  test('two admins demoting each other at once leave one admin', async () => {
    const other = await testUser(db, 'other', 'admin')
    const results = await Promise.allSettled([
      updateUser(db, first.id, { role: 'member' }),
      updateUser(db, other.id, { role: 'member' }),
    ])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(await count(db`SELECT count(*)::int AS n FROM users WHERE role = 'admin'`)).toBe(1)
    // Back as it was: first is the admin, other is gone.
    await updateUser(db, first.id, { role: 'admin' })
    await deleteUser(db, other.id, { actingUserId: first.id })
  })

  test('you cannot delete yourself', async () => {
    await testUser(db, 'spare', 'admin')
    await expect(deleteUser(db, first.id, { actingUserId: first.id })).rejects.toThrow(
      'You cannot delete yourself. Another admin has to.',
    )
  })

  test('an owner is deleted only with someone to take their spaces', async () => {
    const mara = await testUser(db, 'mara', 'member')
    const taker = await testUser(db, 'taker', 'member')
    const one = await pages.createSpace('Mara one', mara.id)
    const two = await pages.createSpace('Mara two', mara.id)
    // Mara reads a space of first's, and taker is already in one of hers.
    const firsts = await pages.createSpace('First shares', first.id)
    await setMember(db, firsts.id, mara.id, 'read')
    await setMember(db, one.id, taker.id, 'read')
    await createToken(db, mara.id, 'Maras Claude')
    await db`
      INSERT INTO oauth_clients (id, user_id, name, metadata, approved_at)
      VALUES ('maras-client', ${mara.id}, 'Claude', '{}'::jsonb, now())
    `

    await expect(deleteUser(db, mara.id, { actingUserId: first.id })).rejects.toThrow(
      'mara owns 2 spaces. Choose who takes them.',
    )
    await expect(
      deleteUser(db, mara.id, { actingUserId: first.id, transferTo: mara.id }),
    ).rejects.toThrow(InvalidError)
    // Nothing changed.
    expect(await findUser(db, { id: mara.id })).not.toBeNull()
    expect((await accessFor(db, mara.id)).spaces).toEqual({
      [one.id]: 'write',
      [two.id]: 'write',
      [firsts.id]: 'read',
    })

    await deleteUser(db, mara.id, { actingUserId: first.id, transferTo: taker.id })
    expect(await findUser(db, { id: mara.id })).toBeNull()
    for (const space of [one, two]) {
      const members = await listMembers(db, space.id)
      expect(members.owner.userId).toBe(taker.id)
      // Neither the row the transfer made for mara, nor taker's old one, is left.
      expect(members.members).toEqual([])
    }
    expect((await listMembers(db, firsts.id)).members).toEqual([])
    expect(await listTokens(db, mara.id)).toEqual([])
    expect(await count(db`SELECT count(*)::int AS n FROM tokens WHERE user_id = ${mara.id}`)).toBe(
      0,
    )
    expect(
      await count(db`SELECT count(*)::int AS n FROM oauth_clients WHERE id = 'maras-client'`),
    ).toBe(0)
    expect(
      await count(db`SELECT count(*)::int AS n FROM space_members WHERE user_id = ${mara.id}`),
    ).toBe(0)
  })

  test("the history still shows a deleted user's name", async () => {
    const nils = await testUser(db, 'nils', 'member')
    const space = await pages.createSpace('Nils space', first.id)
    await setMember(db, space.id, nils.id, 'write')
    const page = await pages.createPage({ spaceId: space.id, title: 'Note' }, actorOf(nils))
    await pages.savePage(page.id, { markdown: 'by nils', baseRev: 1 }, actorOf(nils))
    await deleteUser(db, nils.id, { actingUserId: first.id })
    const versions = await pages.listVersions(page.id)
    expect(versions.length).toBeGreaterThan(0)
    expect(versions.every(v => v.author === 'nils')).toBe(true)
    expect((await pages.getPage(page.id)).updatedBy).toBe('nils')
  })

  test("a new password ends the user's sessions, and deleting them ends the rest", async () => {
    const olga = await testUser(db, 'olga', 'member')
    const session = auth.mintSession(olga)
    expect((await auth.verifySession(session))?.id).toBe(olga.id)
    // A new role alone keeps the session.
    await updateUser(db, olga.id, { role: 'member' })
    expect((await auth.verifySession(session))?.id).toBe(olga.id)

    await updateUser(db, olga.id, { password: 'a brand new password' })
    expect(await auth.verifySession(session)).toBeNull()
    const after = (await findUser(db, { id: olga.id }))!
    expect(await Bun.password.verify('a brand new password', after.passwordHash)).toBe(true)
    await expect(updateUser(db, olga.id, { password: 'short' })).rejects.toThrow(InvalidError)

    const fresh = auth.mintSession(after)
    expect((await auth.verifySession(fresh))?.id).toBe(olga.id)
    await deleteUser(db, olga.id, { actingUserId: first.id })
    expect(await auth.verifySession(fresh)).toBeNull()
  })

  test('a missing user is not found', async () => {
    await expect(updateUser(db, 99_999, { role: 'admin' })).rejects.toThrow(
      'No user with id 99999.',
    )
    await expect(deleteUser(db, 99_999, { actingUserId: first.id })).rejects.toThrow(
      'No user with id 99999.',
    )
  })
})
