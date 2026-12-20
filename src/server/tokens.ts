/**
 * Named tokens: long-lived bearer secrets for AI clients that cannot do OAuth,
 * such as Cursor. A token belongs to the user who made it, and its name and
 * that user's are the author in the page history: `Cursor (jannis)`.
 *
 * Only a hash is stored. The secret is random, so plain SHA-256 is enough:
 * there is nothing to guess that a slow hash would protect.
 */

import { createHash, randomBytes } from 'node:crypto'
import { type Access, FULL_ACCESS } from '../shared/access.ts'
import { checkAccess, cleanAiName, readAccess } from './access.ts'
import type { Sql } from './db.ts'
import { InvalidError, NotFoundError } from './pages.ts'
import { accessFor } from './spaces.ts'
import type { Role, User } from './users.ts'

export type NamedToken = {
  id: number
  name: string
  access: Access
  createdAt: string
  lastUsedAt: string | null
}

/**
 * A login as /mcp reads it on every request: its name, the access its user set
 * for it, and the user, who bounds what it can do.
 */
export type AiLogin = { name: string; access: Access; user: User }

/** The user of a login, from the columns a query joined in as user_id, username and role. */
export const loginUser = (row: Record<string, unknown>): User => ({
  id: Number(row.user_id),
  username: String(row.username),
  role: row.role as Role,
})

/** Prefixed, so a leaked secret is recognisable in logs and secret scanners. */
const PREFIX = 'athena_'

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
}

export function randomSecret(): string {
  return randomBytes(32).toString('base64url')
}

const iso = (value: unknown): string | null =>
  value ? new Date(String(value)).toISOString() : null

const toToken = (row: Record<string, unknown>): NamedToken => ({
  id: Number(row.id),
  name: String(row.name),
  access: readAccess(row.access),
  createdAt: iso(row.created_at)!,
  lastUsedAt: iso(row.last_used_at),
})

/** The user's own tokens. */
export async function listTokens(sql: Sql, userId: number): Promise<NamedToken[]> {
  const rows = await sql`
    SELECT id, name, access, created_at, last_used_at FROM tokens
    WHERE user_id = ${userId} ORDER BY id
  `
  return rows.map(toToken)
}

const taken = (name: string) => new InvalidError(`You already have a token named "${name}".`)

/**
 * Returns the secret once. It cannot be shown again. Without `access`: full
 * access, which means everything the user can do. Names are unique per user.
 */
export async function createToken(
  sql: Sql,
  userId: number,
  rawName: string,
  rawAccess?: unknown,
): Promise<NamedToken & { token: string }> {
  const name = cleanAiName(rawName)
  const access =
    rawAccess === undefined ? FULL_ACCESS : checkAccess(rawAccess, await accessFor(sql, userId))
  const token = PREFIX + randomSecret()
  const [row] = await sql`
    INSERT INTO tokens (user_id, name, hash, access)
    VALUES (${userId}, ${name}, ${hashSecret(token)}, ${sql.json(access)})
    ON CONFLICT (user_id, name) DO NOTHING
    RETURNING id, name, access, created_at, last_used_at
  `
  if (!row) throw taken(name)
  return { ...toToken(row), token }
}

/**
 * Rename one of the user's tokens or change its access. Older changes keep
 * the name they were made with. Another user's token is not found.
 */
export async function updateToken(
  sql: Sql,
  userId: number,
  id: number,
  change: { name?: unknown; access?: unknown },
): Promise<NamedToken> {
  const name = change.name === undefined ? undefined : cleanAiName(String(change.name))
  const access =
    change.access === undefined
      ? undefined
      : checkAccess(change.access, await accessFor(sql, userId))
  const [clash] =
    name === undefined
      ? []
      : await sql`SELECT 1 FROM tokens WHERE user_id = ${userId} AND name = ${name} AND id <> ${id}`
  if (clash) throw taken(name!)
  try {
    const [row] = await sql`
      UPDATE tokens SET name = coalesce(${name ?? null}, name),
                        access = coalesce(${access ? sql.json(access) : null}::jsonb, access)
      WHERE id = ${id} AND user_id = ${userId}
      RETURNING id, name, access, created_at, last_used_at
    `
    if (!row) throw new NotFoundError(`No token with id ${id}.`)
    return toToken(row)
  } catch (error) {
    // Two renames at once: the unique index decides.
    if ((error as { code?: string }).code === '23505') throw taken(name!)
    throw error
  }
}

/** Deletes one of the user's tokens. Another user's token is not found. */
export async function deleteToken(sql: Sql, userId: number, id: number): Promise<void> {
  const deleted =
    await sql`DELETE FROM tokens WHERE id = ${id} AND user_id = ${userId} RETURNING id`
  if (!deleted.length) throw new NotFoundError(`No token with id ${id}.`)
}

/** The token's name, access and user if the secret is valid, else null. */
export async function verifyToken(sql: Sql, secret: string): Promise<AiLogin | null> {
  if (!secret.startsWith(PREFIX)) return null
  const [row] = await sql`
    SELECT t.id, t.name, t.access, t.last_used_at, t.user_id, u.username, u.role
    FROM tokens t JOIN users u ON u.id = t.user_id
    WHERE t.hash = ${hashSecret(secret)}
  `
  if (!row) return null
  await touch(sql, 'tokens', row.id, row.last_used_at)
  return { name: String(row.name), access: readAccess(row.access), user: loginUser(row) }
}

/**
 * Note when a login was last used, at most once a minute, so a busy AI does
 * not turn every read into a write.
 */
export async function touch(
  sql: Sql,
  table: 'tokens' | 'oauth_clients',
  id: number | string,
  lastUsedAt: unknown,
): Promise<void> {
  if (lastUsedAt && Date.now() - new Date(String(lastUsedAt)).getTime() < 60_000) return
  await sql.unsafe(`UPDATE ${table} SET last_used_at = now() WHERE id = $1`, [id])
}
