/**
 * Uploads, kept in Postgres so one dump holds everything. Moving them to S3
 * later only means changing this file.
 */

import type { Sql } from './db.ts'
import { InvalidError, NotFoundError } from './pages.ts'

export const MAX_FILE_BYTES = 25 * 1024 * 1024

export type StoredFile = { id: string; name: string; mime: string; size: number; url: string }

/**
 * Image types that may display inline, detected from the bytes rather than
 * trusted from the upload. SVG is left out on purpose: it can carry script.
 */
export function sniffImage(data: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...data.subarray(from, to))
  if (data[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png'
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (ascii(0, 4) === 'GIF8') return 'image/gif'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  if (ascii(4, 12) === 'ftypavif') return 'image/avif'
  return null
}

function cleanName(name: string): string {
  const base = name
    .split(/[\\/]/)
    .pop()
    ?.replace(/[\u0000-\u001f"]/g, '')
    .trim()
  return (base || 'file').slice(0, 200)
}

export function fileUrl(id: string, name: string): string {
  return `/files/${id}/${encodeURIComponent(name)}`
}

export async function saveFile(
  sql: Sql,
  input: { name: string; data: Uint8Array },
): Promise<StoredFile> {
  if (input.data.byteLength > MAX_FILE_BYTES) throw new InvalidError('Files can be at most 25 MB.')
  const name = cleanName(input.name)
  const mime = sniffImage(input.data) ?? 'application/octet-stream'
  const [row] = await sql`
    INSERT INTO files (name, mime, size, data)
    VALUES (${name}, ${mime}, ${input.data.byteLength}, ${Buffer.from(input.data)})
    RETURNING id
  `
  const id = String(row!.id)
  return { id, name, mime, size: input.data.byteLength, url: fileUrl(id, name) }
}

/** The response for `/files/:id`. Anything that is not a known image downloads. */
export async function fileResponse(sql: Sql, id: string): Promise<Response> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundError('No such file.')
  const [row] = await sql`SELECT name, mime, data FROM files WHERE id = ${id}`
  if (!row) throw new NotFoundError('No such file.')
  const inline = row.mime !== 'application/octet-stream'
  const name = encodeURIComponent(row.name)
  return new Response(new Uint8Array(row.data as Buffer), {
    headers: {
      'content-type': row.mime,
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${name}`,
      'cache-control': 'private, max-age=31536000, immutable',
      'content-security-policy': "default-src 'none'; sandbox",
      'x-content-type-options': 'nosniff',
    },
  })
}
