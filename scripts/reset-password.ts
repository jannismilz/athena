/**
 * Gives a user a new random password, for an admin who is locked out:
 *
 *   bun run reset-password <username>
 *   docker compose exec wiki bun run reset-password admin
 *
 * Prints the password once. Every session of the user ends with it.
 */

import { randomBytes } from 'node:crypto'
import { connect } from '../src/server/db.ts'
import { findUser, setPassword } from '../src/server/users.ts'

const username = process.argv[2]
const url = process.env.DATABASE_URL
if (!username || !url) {
  console.error('Usage: DATABASE_URL=… bun run reset-password <username>')
  process.exit(2)
}

const sql = connect(url, 1)
try {
  const user = await findUser(sql, { username })
  if (!user) {
    console.error(`There is no user named "${username}".`)
    process.exitCode = 1
  } else {
    // 15 random bytes are exactly 20 characters of base64url: 120 bits.
    const password = randomBytes(15).toString('base64url')
    await setPassword(sql, user.id, password)
    console.log(`The new password of ${user.username}: ${password}`)
    console.log('Log in with it and change it under Settings → Session.')
  }
} finally {
  await sql.end({ timeout: 5 })
}
