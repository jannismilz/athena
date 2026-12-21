/**
 * Who is in a space. Every space has one owner, a column on the space, and
 * any number of members who can read, or read and write. The owner has no
 * member row.
 *
 * A user's owner and member rows become the same `Access` value AI logins
 * use, so one guard (GuardedWiki) serves people and AIs.
 */

import type { Access, Level } from '../shared/access.ts'
import type { Sql, TransactionSql } from './db.ts'
import { InvalidError, NotFoundError } from './pages.ts'

export type MemberLevel = Exclude<Level, 'none'>
export type Member = { userId: number; username: string; level: MemberLevel }
export type SpaceMembers = { owner: { userId: number; username: string }; members: Member[] }

/** What a user can reach: write for spaces they own, the member level for the rest. */
export async function accessFor(sql: Sql, userId: number): Promise<Access> {
  const rows = await sql`
    SELECT id AS space_id, 'write' AS level FROM spaces WHERE owner_id = ${userId}
    UNION ALL
    SELECT space_id, level FROM space_members WHERE user_id = ${userId}
  `
  const spaces: Record<string, Level> = {}
  for (const row of rows) spaces[String(row.space_id)] = row.level as Level
  return { default: 'none', spaces }
}

export async function listMembers(sql: Sql, spaceId: number): Promise<SpaceMembers> {
  const [owner] = await sql`
    SELECT u.id, u.username FROM spaces s JOIN users u ON u.id = s.owner_id
    WHERE s.id = ${spaceId}
  `
  if (!owner) throw new NotFoundError(`No space with id ${spaceId}.`)
  const rows = await sql`
    SELECT u.id, u.username, m.level FROM space_members m JOIN users u ON u.id = m.user_id
    WHERE m.space_id = ${spaceId} ORDER BY lower(u.username)
  `
  return {
    owner: { userId: Number(owner.id), username: String(owner.username) },
    members: rows.map(row => ({
      userId: Number(row.id),
      username: String(row.username),
      level: row.level as MemberLevel,
    })),
  }
}

/** Adds a member, or changes their level. */
export async function setMember(
  sql: Sql,
  spaceId: number,
  userId: number,
  level: MemberLevel,
): Promise<void> {
  const [space] = await sql`SELECT owner_id FROM spaces WHERE id = ${spaceId}`
  if (!space) throw new NotFoundError(`No space with id ${spaceId}.`)
  if (space.owner_id === userId) {
    throw new InvalidError('The owner of a space always has write access.')
  }
  const [user] = await sql`SELECT 1 FROM users WHERE id = ${userId}`
  if (!user) throw new NotFoundError(`No user with id ${userId}.`)
  await sql`
    INSERT INTO space_members (space_id, user_id, level) VALUES (${spaceId}, ${userId}, ${level})
    ON CONFLICT (space_id, user_id) DO UPDATE SET level = excluded.level
  `
}

/** Removes a member. The owner cannot leave: they hand the space over first. */
export async function removeMember(sql: Sql, spaceId: number, userId: number): Promise<void> {
  const [space] = await sql`SELECT owner_id FROM spaces WHERE id = ${spaceId}`
  if (!space) throw new NotFoundError(`No space with id ${spaceId}.`)
  if (space.owner_id === userId) {
    throw new InvalidError('The owner cannot leave a space. Hand it over to someone else first.')
  }
  const deleted = await sql`
    DELETE FROM space_members WHERE space_id = ${spaceId} AND user_id = ${userId} RETURNING user_id
  `
  if (!deleted.length) throw new NotFoundError('This user is not a member of the space.')
}

/** Hands a space over. The old owner stays as a member with write access. */
export async function transferSpace(sql: Sql, spaceId: number, toUserId: number): Promise<void> {
  await sql.begin(tx => moveOwner(tx, spaceId, toUserId))
}

/**
 * The work of transferSpace, inside a transaction the caller holds: deleting a
 * user hands over all their spaces and deletes them in one.
 */
export async function moveOwner(
  tx: TransactionSql,
  spaceId: number,
  toUserId: number,
): Promise<void> {
  const [space] = await tx`SELECT owner_id FROM spaces WHERE id = ${spaceId} FOR UPDATE`
  if (!space) throw new NotFoundError(`No space with id ${spaceId}.`)
  if (space.owner_id === toUserId) return
  const [user] = await tx`SELECT 1 FROM users WHERE id = ${toUserId}`
  if (!user) throw new NotFoundError(`No user with id ${toUserId}.`)
  await tx`UPDATE spaces SET owner_id = ${toUserId} WHERE id = ${spaceId}`
  await tx`DELETE FROM space_members WHERE space_id = ${spaceId} AND user_id = ${toUserId}`
  await tx`
    INSERT INTO space_members (space_id, user_id, level) VALUES (${spaceId}, ${space.owner_id}, 'write')
    ON CONFLICT (space_id, user_id) DO UPDATE SET level = 'write'
  `
}
