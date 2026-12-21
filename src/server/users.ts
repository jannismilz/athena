/**
 * The people who log in. Nobody registers: the first admin comes from the
 * environment, every other user is created by an admin.
 *
 * Usernames cannot change. The history stores the author as text, so a rename
 * would split one person in two.
 */

import { MIN_PASSWORD_LENGTH, USERNAME_PATTERN, USERNAME_RULE } from '../shared/users.ts'
import { MIGRATION_LOCK_ID, type Sql, type TransactionSql } from './db.ts'
import { type Actor, InvalidError, NotFoundError } from './pages.ts'
import { moveOwner } from './spaces.ts'

export type Role = 'admin' | 'member'
export type User = { id: number; username: string; role: Role }
/** A user with what their sessions are signed with. Never sent to the browser. */
export type UserRecord = User & { passwordHash: string }

export { MIN_PASSWORD_LENGTH }

export function cleanUsername(raw: string): string {
  const name = raw.trim()
  if (!USERNAME_PATTERN.test(name)) throw new InvalidError(USERNAME_RULE)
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
  // ON CONFLICT instead of catching the unique violation, so a taken name is not an ERROR in the
  // Postgres log.
  const [row] = await sql`
    INSERT INTO users (username, password_hash, role)
    VALUES (${username}, ${hash}, ${input.role})
    ON CONFLICT (lower(username)) DO NOTHING
    RETURNING id, username, role, password_hash
  `
  if (!row) throw new InvalidError(`A user named "${username}" already exists.`)
  return publicUser(toRecord(row))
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

// ── The dashboard ───────────────────────────────────────────────────────────

/** A user as the admin's list shows them. */
export type UserRow = User & { createdAt: string; lastLoginAt: string | null; ownedSpaces: number }

const iso = (value: unknown): string => new Date(value as string).toISOString()

/** Every user, without the password hash: the query does not even read it. */
export async function listUsers(sql: Sql): Promise<UserRow[]> {
  const rows = await sql`
    SELECT u.id, u.username, u.role, u.created_at, u.last_login_at,
           (SELECT count(*)::int FROM spaces s WHERE s.owner_id = u.id) AS owned_spaces
    FROM users u ORDER BY lower(u.username)
  `
  return rows.map(row => ({
    id: Number(row.id),
    username: String(row.username),
    role: row.role as Role,
    createdAt: iso(row.created_at),
    lastLoginAt: row.last_login_at ? iso(row.last_login_at) : null,
    ownedSpaces: Number(row.owned_spaces),
  }))
}

const LAST_ADMIN = 'Athena needs at least one admin.'

/**
 * Refuses when taking `userId` out of the admins would leave none. Locks every
 * admin row first, so two admins demoting or deleting each other at the same
 * moment cannot both succeed: the second one waits, then counts again.
 */
async function keepAnAdmin(tx: TransactionSql, userId: number): Promise<void> {
  const admins = await tx`SELECT id FROM users WHERE role = 'admin' FOR UPDATE`
  if (admins.some(a => Number(a.id) === userId) && admins.length <= 1) {
    throw new InvalidError(LAST_ADMIN)
  }
}

/** A new role, a new password, or both. A new password ends the user's sessions. */
export async function updateUser(
  sql: Sql,
  id: number,
  change: { role?: Role; password?: string },
): Promise<User> {
  // Hashed before the transaction, so the admins stay locked only for the update.
  const hash =
    change.password === undefined ? null : await hashPassword(checkPassword(change.password))
  return sql.begin(async tx => {
    if (change.role === 'member') await keepAnAdmin(tx, id)
    const [row] = await tx`
      UPDATE users SET
        role = coalesce(${change.role ?? null}::text, role),
        password_hash = coalesce(${hash}::text, password_hash)
      WHERE id = ${id}
      RETURNING id, username, role, password_hash
    `
    if (!row) throw new NotFoundError(`No user with id ${id}.`)
    return publicUser(toRecord(row))
  })
}

/**
 * Deletes a user. Hands the spaces they own to `transferTo` first, all in one
 * transaction, and fails if they own any and nobody is given. Their memberships,
 * AI logins and statistics go with them; their name stays in the history, which
 * stores it as text.
 */
export async function deleteUser(
  sql: Sql,
  id: number,
  options: { actingUserId: number; transferTo?: number },
): Promise<void> {
  if (id === options.actingUserId) {
    throw new InvalidError('You cannot delete yourself. Another admin has to.')
  }
  await sql.begin(async tx => {
    await keepAnAdmin(tx, id)
    const [user] = await tx`SELECT username FROM users WHERE id = ${id} FOR UPDATE`
    if (!user) throw new NotFoundError(`No user with id ${id}.`)
    const owned = await tx`SELECT id FROM spaces WHERE owner_id = ${id} ORDER BY id FOR UPDATE`
    if (owned.length) {
      const { transferTo } = options
      const spaces = owned.length === 1 ? 'a space' : `${owned.length} spaces`
      if (transferTo === undefined) {
        throw new InvalidError(`${user.username} owns ${spaces}. Choose who takes them.`)
      }
      if (transferTo === id) {
        throw new InvalidError(`${user.username} cannot take their own spaces.`)
      }
      for (const space of owned) await moveOwner(tx, Number(space.id), transferTo)
    }
    // space_members, tokens, oauth_clients (with their tokens) and events follow by cascade.
    await tx`DELETE FROM users WHERE id = ${id}`
  })
}
