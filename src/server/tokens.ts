/**
 * Named tokens: long-lived bearer secrets for AI clients that cannot do OAuth,
 * such as Cursor. The token's name is the author in the page history.
 *
 * Only a hash is stored. The secret is random, so plain SHA-256 is enough:
 * there is nothing to guess that a slow hash would protect.
 */

import { createHash, randomBytes } from 'node:crypto'
import { type Access, FULL_ACCESS } from '../shared/access.ts'
import { checkAccess, cleanAiName, readAccess } from './access.ts'
import type { Sql } from './db.ts'
import { InvalidError, NotFoundError } from './pages.ts'

export type NamedToken = {
  id: number
  name: string
  access: Access
  createdAt: string
  lastUsedAt: string | null
}

/** The name and access of a login, as /mcp reads them on every request. */
export type AiLogin = { name: string; access: Access }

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

export async function listTokens(sql: Sql): Promise<NamedToken[]> {
  const rows = await sql`SELECT id, name, access, created_at, last_used_at FROM tokens ORDER BY id`
  return rows.map(toToken)
}

const taken = (name: string) => new InvalidError(`A token named "${name}" already exists.`)

/** Returns the secret once. It cannot be shown again. Without `access`: full access. */
export async function createToken(
  sql: Sql,
  rawName: string,
  rawAccess?: unknown,
): Promise<NamedToken & { token: string }> {
  const name = cleanAiName(rawName)
  const access = rawAccess === undefined ? FULL_ACCESS : await checkAccess(sql, rawAccess)
  const token = PREFIX + randomSecret()
  const [row] = await sql`
    INSERT INTO tokens (name, hash, access)
    VALUES (${name}, ${hashSecret(token)}, ${sql.json(access)})
    ON CONFLICT (name) DO NOTHING
    RETURNING id, name, access, created_at, last_used_at
  `
  if (!row) throw taken(name)
  return { ...toToken(row), token }
}

/** Rename a token or change its access. Older changes keep the name they were made with. */
export async function updateToken(
  sql: Sql,
  id: number,
  change: { name?: unknown; access?: unknown },
): Promise<NamedToken> {
  const name = change.name === undefined ? undefined : cleanAiName(String(change.name))
  const access = change.access === undefined ? undefined : await checkAccess(sql, change.access)
  const [clash] =
    name === undefined ? [] : await sql`SELECT 1 FROM tokens WHERE name = ${name} AND id <> ${id}`
  if (clash) throw taken(name!)
  try {
    const [row] = await sql`
      UPDATE tokens SET name = coalesce(${name ?? null}, name),
                        access = coalesce(${access ? sql.json(access) : null}::jsonb, access)
      WHERE id = ${id}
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

export async function deleteToken(sql: Sql, id: number): Promise<void> {
  const deleted = await sql`DELETE FROM tokens WHERE id = ${id} RETURNING id`
  if (!deleted.length) throw new NotFoundError(`No token with id ${id}.`)
}

/** The token's name and access if the secret is valid, else null. */
export async function verifyToken(sql: Sql, secret: string): Promise<AiLogin | null> {
  if (!secret.startsWith(PREFIX)) return null
  const [row] =
    await sql`SELECT id, name, access, last_used_at FROM tokens WHERE hash = ${hashSecret(secret)}`
  if (!row) return null
  await touch(sql, 'tokens', row.id, row.last_used_at)
  return { name: String(row.name), access: readAccess(row.access) }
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
