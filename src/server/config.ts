/**
 * Environment configuration, validated once at boot. Anything wrong stops the
 * process with a readable list instead of failing on the first request.
 */

import { z } from 'zod'

const schema = z.object({
  PUBLIC_URL: z
    .string()
    .url()
    .transform(value => new URL(value).origin),
  // Only read while there is no user, to create the first admin. Not required,
  // since a running install no longer needs them. Checked by ensureFirstAdmin.
  ADMIN_USERNAME: z.string().default('admin'),
  ADMIN_PASSWORD: z.string().optional(),
  DATABASE_URL: z.string().min(1),
  EMBEDDINGS_URL: z.string().default('http://tei:80'),
  EMBEDDINGS_MODEL: z.string().default('intfloat/multilingual-e5-small'),
  // How many reverse proxies sit in front. With 1, the client address is the
  // last X-Forwarded-For entry, which the proxy wrote and a client cannot forge.
  // Left out, it follows PUBLIC_URL: Athena does not speak TLS itself, so https
  // means one proxy, and http means none.
  TRUST_PROXY: z.coerce.number().int().min(0).optional(),
  PORT: z.coerce.number().int().positive().default(3000),
  TZ: z.string().default('UTC'),
})

export type Config = z.infer<typeof schema> & { TRUST_PROXY: number }

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''))
  const result = schema.safeParse(present)
  if (result.success) {
    const behindProxy = result.data.PUBLIC_URL.startsWith('https://') ? 1 : 0
    return { ...result.data, TRUST_PROXY: result.data.TRUST_PROXY ?? behindProxy }
  }
  const lines = result.error.issues.map(issue => `  ${issue.path.join('.')}: ${issue.message}`)
  throw new Error(`Invalid configuration:\n${lines.join('\n')}`)
}
