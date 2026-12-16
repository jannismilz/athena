/**
 * Named tokens: long-lived bearer secrets for AI clients that cannot do OAuth,
 * such as Cursor. The token's name is the author in the page history.
 *
 * Only a hash is stored. The secret is random, so plain SHA-256 is enough:
 * there is nothing to guess that a slow hash would protect.
 */

import { createHash, randomBytes } from 'node:crypto'
import type { Sql } from './db.ts'
import { InvalidError, NotFoundError, OWNER } from './pages.ts'

export type NamedToken = {
  id: number
  name: string
  createdAt: string
  lastUsedAt: string | null
}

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
  createdAt: iso(row.created_at)!,
  lastUsedAt: iso(row.last_used_at),
})

export async function listTokens(sql: Sql): Promise<NamedToken[]> {
  const rows = await sql`SELECT id, name, created_at, last_used_at FROM tokens ORDER BY id`
  return rows.map(toToken)
}

/** Returns the secret once. It cannot be shown again. */
export async function createToken(
  sql: Sql,
  rawName: string,
): Promise<NamedToken & { token: string }> {
  const name = rawName.replace(/\s+/g, ' ').trim()
  if (!name) throw new InvalidError('A token needs a name, such as Cursor.')
  if (name.length > 60) throw new InvalidError('A token name can be at most 60 characters.')
  // The history must never show an AI as you.
  if (name.toLowerCase() === OWNER.name.toLowerCase())
    throw new InvalidError(`"${name}" is reserved for you.`)
  const token = PREFIX + randomSecret()
  const [row] = await sql`
    INSERT INTO tokens (name, hash) VALUES (${name}, ${hashSecret(token)})
    ON CONFLICT (name) DO NOTHING
    RETURNING id, name, created_at, last_used_at
  `
  if (!row) throw new InvalidError(`A token named "${name}" already exists.`)
  return { ...toToken(row), token }
}

export async function deleteToken(sql: Sql, id: number): Promise<void> {
  const deleted = await sql`DELETE FROM tokens WHERE id = ${id} RETURNING id`
  if (!deleted.length) throw new NotFoundError(`No token with id ${id}.`)
}

/** The token's name if the secret is valid, else null. */
export async function verifyToken(sql: Sql, secret: string): Promise<string | null> {
  if (!secret.startsWith(PREFIX)) return null
  const [row] =
    await sql`SELECT id, name, last_used_at FROM tokens WHERE hash = ${hashSecret(secret)}`
  if (!row) return null
  await touch(sql, 'tokens', row.id, row.last_used_at)
  return String(row.name)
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
