import { expect, test } from 'bun:test'
import { InvalidError, NotFoundError, PageService } from './pages.ts'
import { accessFor, listMembers, removeMember, setMember, transferSpace } from './spaces.ts'
import { testDatabase, testUser } from './testing.ts'

const sql = await testDatabase()
const pages = new PageService(sql, { normalize: text => text })
const anna = await testUser(sql, 'anna')
const ben = await testUser(sql, 'ben', 'member')
const cara = await testUser(sql, 'cara', 'member')
const dora = await testUser(sql, 'dora', 'member')

const open = await pages.createSpace('Open', anna.id)
const shared = await pages.createSpace('Shared', anna.id)
await setMember(sql, open.id, ben.id, 'read')
await setMember(sql, shared.id, ben.id, 'write')

test('accessFor: write where you own, the member level elsewhere, nothing for a stranger', async () => {
  expect(await accessFor(sql, anna.id)).toEqual({
    default: 'none',
    spaces: { [open.id]: 'write', [shared.id]: 'write' },
  })
  expect(await accessFor(sql, ben.id)).toEqual({
    default: 'none',
    spaces: { [open.id]: 'read', [shared.id]: 'write' },
  })
  expect(await accessFor(sql, cara.id)).toEqual({ default: 'none', spaces: {} })
})

test('setMember changes a level, and refuses the owner and unknown users', async () => {
  const space = await pages.createSpace('Levels', anna.id)
  await setMember(sql, space.id, cara.id, 'read')
  await setMember(sql, space.id, cara.id, 'write')
  expect((await listMembers(sql, space.id)).members).toEqual([
    { userId: cara.id, username: 'cara', level: 'write' },
  ])
  await expect(setMember(sql, space.id, anna.id, 'read')).rejects.toThrow(InvalidError)
  await expect(setMember(sql, space.id, 999_999, 'read')).rejects.toThrow(NotFoundError)
  await expect(setMember(sql, 999_999, cara.id, 'read')).rejects.toThrow(NotFoundError)
})

test('listMembers names the owner and the members', async () => {
  expect(await listMembers(sql, open.id)).toEqual({
    owner: { userId: anna.id, username: 'anna' },
    members: [{ userId: ben.id, username: 'ben', level: 'read' }],
  })
  await expect(listMembers(sql, 999_999)).rejects.toThrow(NotFoundError)
})

test('removeMember takes a member out, never the owner', async () => {
  const space = await pages.createSpace('Leaving', anna.id)
  await setMember(sql, space.id, cara.id, 'read')
  await removeMember(sql, space.id, cara.id)
  expect((await accessFor(sql, cara.id)).spaces[String(space.id)]).toBeUndefined()
  await expect(removeMember(sql, space.id, cara.id)).rejects.toThrow(NotFoundError)
  await expect(removeMember(sql, space.id, anna.id)).rejects.toThrow(InvalidError)
})

test('a transfer leaves the old owner with write access and exactly one owner', async () => {
  const space = await pages.createSpace('Handed over', anna.id)
  await setMember(sql, space.id, dora.id, 'read')
  await transferSpace(sql, space.id, dora.id)

  expect(await listMembers(sql, space.id)).toEqual({
    owner: { userId: dora.id, username: 'dora' },
    members: [{ userId: anna.id, username: 'anna', level: 'write' }],
  })
  expect((await pages.getSpace(space.id)).ownerId).toBe(dora.id)
  expect((await accessFor(sql, dora.id)).spaces[String(space.id)]).toBe('write')
  expect((await accessFor(sql, anna.id)).spaces[String(space.id)]).toBe('write')
  // The new owner has no member row: owner is a column, not a level.
  const rows = await sql`SELECT user_id FROM space_members WHERE space_id = ${space.id}`
  expect(rows.map(r => r.user_id)).toEqual([anna.id])

  // Handing it to the owner changes nothing; to nobody fails.
  await transferSpace(sql, space.id, dora.id)
  expect((await listMembers(sql, space.id)).members).toHaveLength(1)
  await expect(transferSpace(sql, space.id, 999_999)).rejects.toThrow(NotFoundError)
})

test('a user who owns a space cannot be deleted, a member can', async () => {
  const owner = await testUser(sql, 'emil', 'member')
  const member = await testUser(sql, 'fritz', 'member')
  const space = await pages.createSpace('Kept', owner.id)
  await setMember(sql, space.id, member.id, 'write')
  await expect(sql`DELETE FROM users WHERE id = ${owner.id}`).rejects.toThrow()
  await sql`DELETE FROM users WHERE id = ${member.id}`
  expect((await listMembers(sql, space.id)).members).toEqual([])
})
