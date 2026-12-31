import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto'
import { promisify } from 'node:util'
import { query } from './db.js'

const scrypt = promisify(scryptCallback)
export const newToken = () => randomBytes(32).toString('hex')
export const sha256 = (value) =>
  createHash('sha256').update(value).digest('hex')

export async function hashPassword(password) {
  const salt = randomBytes(16)
  const key = await scrypt(password, salt, 64)
  return `${salt.toString('hex')}:${key.toString('hex')}`
}

export async function verifyPassword(password, stored) {
  const [salt, key] = stored.split(':').map((part) => Buffer.from(part, 'hex'))
  return timingSafeEqual(await scrypt(password, salt, 64), key)
}

// Only the token's hash is stored, so a database leak does not expose sessions.
export async function createSession(userId) {
  const token = newToken()
  await query('INSERT INTO sessions (token_hash, user_id) VALUES ($1, $2)', [
    sha256(token),
    userId,
  ])
  return token
}

export async function findSessionUser(token) {
  const { rows } = await query(
    `SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(token)],
  )
  return rows[0]
}

export const deleteSession = (token) =>
  query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)])
