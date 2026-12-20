/**
 * The people who log in. Nobody registers: the first admin comes from the
 * environment, every other user is created by an admin.
 *
 * Usernames cannot change. The history stores the author as text, so a rename
 * would split one person in two.
 */

import { MIN_PASSWORD_LENGTH } from '../shared/users.ts'
import { MIGRATION_LOCK_ID, type Sql } from './db.ts'
import { type Actor, InvalidError } from './pages.ts'

export type Role = 'admin' | 'member'
export type User = { id: number; username: string; role: Role }
/** A user with what their sessions are signed with. Never sent to the browser. */
export type UserRecord = User & { passwordHash: string }

export { MIN_PASSWORD_LENGTH }

/** No spaces or brackets, so an AI named `Claude (jannis)` can never be taken for a user. */
const USERNAME = /^[a-zA-Z0-9._-]{2,32}$/

export function cleanUsername(raw: string): string {
  const name = raw.trim()
  if (!USERNAME.test(name)) {
    throw new InvalidError(
      'A username has 2 to 32 characters: letters a to z, digits, dot, underscore and hyphen.',
    )
  }
  return name
}

export function checkPassword(raw: string): string {
  if (raw.length < MIN_PASSWORD_LENGTH) {
    throw new InvalidError(`A password needs at least ${MIN_PASSWORD_LENGTH} characters.`)
  }
  return raw
}

/** argon2id, Bun's default. */
export const hashPassword = (password: string): Promise<string> => Bun.password.hash(password)

const toRecord = (row: Record<string, unknown>): UserRecord => ({
  id: Number(row.id),
  username: String(row.username),
  role: row.role as Role,
  passwordHash: String(row.password_hash),
})

/** The one place a person becomes an author in the history. */
export const actorOf = (user: User): Actor => ({ name: user.username, kind: 'human' })

export const publicUser = ({ id, username, role }: User): User => ({ id, username, role })

/** By id, or by username without regard to case. */
export async function findUser(
  sql: Sql,
  by: { id: number } | { username: string },
): Promise<UserRecord | null> {
  const [row] =
    'id' in by
      ? await sql`SELECT id, username, role, password_hash FROM users WHERE id = ${by.id}`
      : await sql`
          SELECT id, username, role, password_hash FROM users
          WHERE lower(username) = lower(${by.username})
        `
  return row ? toRecord(row) : null
}

export async function createUser(
  sql: Sql,
  input: { username: string; password: string; role: Role },
): Promise<User> {
  const username = cleanUsername(input.username)
  const hash = await hashPassword(checkPassword(input.password))
  try {
    const [row] = await sql`
      INSERT INTO users (username, password_hash, role)
      VALUES (${username}, ${hash}, ${input.role})
      RETURNING id, username, role, password_hash
    `
    return publicUser(toRecord(row!))
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      throw new InvalidError(`A user named "${username}" already exists.`)
    }
    throw error
  }
}

/** A new hash also changes the session key, so every session of the user ends. */
export async function setPassword(sql: Sql, userId: number, password: string): Promise<void> {
  const hash = await hashPassword(checkPassword(password))
  const [row] =
    await sql`UPDATE users SET password_hash = ${hash} WHERE id = ${userId} RETURNING id`
  if (!row) throw new InvalidError('No such user.')
}

/**
 * Creates the first admin when there is no user yet. ADMIN_USERNAME and
 * ADMIN_PASSWORD matter only then, and can be removed from the environment after.
 */
export async function ensureFirstAdmin(
  sql: Sql,
  env: { username?: string; password?: string },
): Promise<void> {
  // Quick answer for every start after the first, without taking the lock.
  const [any] = await sql`SELECT 1 FROM users LIMIT 1`
  if (any) return
  // Hashed outside the transaction, so the lock is held only for the insert.
  const username = env.username?.trim() || 'admin'
  if (!env.password) {
    throw new Error(
      'There is no user yet. Set ADMIN_PASSWORD (and optionally ADMIN_USERNAME) to create the first admin.',
    )
  }
  if (env.password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters.`)
  }
  try {
    cleanUsername(username)
  } catch (error) {
    throw new Error(`ADMIN_USERNAME: ${(error as Error).message}`)
  }
  const hash = await hashPassword(env.password)
  // The migration lock: two instances starting together must not both create an admin.
  await sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK_ID})`
    const [taken] = await tx`SELECT 1 FROM users LIMIT 1`
    if (taken) return
    await tx`INSERT INTO users (username, password_hash, role) VALUES (${username}, ${hash}, 'admin')`
  })
}

/** Every user's id and name, for picking the members of a space. */
export async function listUserNames(sql: Sql): Promise<Array<{ id: number; username: string }>> {
  const rows = await sql`SELECT id, username FROM users ORDER BY lower(username)`
  return rows.map(row => ({ id: Number(row.id), username: String(row.username) }))
}
