import { fileURLToPath } from 'node:url'
import express from 'express'
import {
  createSession,
  deleteSession,
  findSessionUser,
  hashPassword,
  newToken,
  sha256,
  verifyPassword,
} from './auth.js'
import { query } from './db.js'

export const app = express()
app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))))
// Fonts come from npm packages, so the page makes no third-party requests.
for (const name of ['@fontsource/zen-maru-gothic', '@fontsource/klee-one'])
  app.use(
    '/fonts',
    express.static(
      fileURLToPath(new URL(`../node_modules/${name}/files`, import.meta.url)),
    ),
  )
app.use(express.json())

const COOKIE = 'session'
const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production',
}

const readToken = (req) =>
  req.headers.cookie?.match(/(?:^|;\s*)session=([a-f0-9]{64})(?:;|$)/)?.[1]

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

async function logIn(res, user) {
  const maxAge = 30 * 24 * 60 * 60 * 1000
  res.cookie(COOKIE, await createSession(user.id), { ...cookieOptions, maxAge })
  res.json({ username: user.username })
}

function readCredentials(body) {
  const username = String(body?.username ?? '')
    .trim()
    .toLowerCase()
  const password = String(body?.password ?? '')
  return { username, password }
}

app.post('/api/signup', async (req, res) => {
  const { username, password } = readCredentials(req.body)
  if (!/^[a-z0-9_]{3,20}$/.test(username))
    throw new HttpError(
      400,
      'O usuário precisa ter de 3 a 20 caracteres: letras sem acento, números ou _.',
    )
  if (password.length < 8 || password.length > 200)
    throw new HttpError(400, 'A senha precisa ter pelo menos 8 caracteres.')

  const { rows } = await query(
    `INSERT INTO users (username, password_hash) VALUES ($1, $2)
     ON CONFLICT (username) DO NOTHING RETURNING id, username`,
    [username, await hashPassword(password)],
  )
  if (!rows[0]) throw new HttpError(409, 'Esse usuário já existe.')
  await logIn(res, rows[0])
})

app.post('/api/login', async (req, res) => {
  const { username, password } = readCredentials(req.body)
  const { rows } = await query('SELECT * FROM users WHERE username = $1', [
    username,
  ])
  if (!rows[0] || !(await verifyPassword(password, rows[0].password_hash)))
    throw new HttpError(401, 'Usuário ou senha incorretos.')
  await logIn(res, rows[0])
})

app.post('/api/logout', async (req, res) => {
  const token = readToken(req)
  if (token) await deleteSession(token)
  res.clearCookie(COOKIE, cookieOptions).sendStatus(204)
})

// Every route below requires a logged-in user.
app.use('/api', async (req, res, next) => {
  const token = readToken(req)
  req.user = token && (await findSessionUser(token))
  if (!req.user) throw new HttpError(401, 'Entre para continuar.')
  next()
})

app.param('id', (req, res, next, id) =>
  next(
    /^\d{1,9}$/.test(id) ? undefined : new HttpError(404, 'Não encontrado.'),
  ),
)

app.get('/api/me', (req, res) => res.json({ username: req.user.username }))

app.get('/api/people', async (req, res) => {
  const { rows } = await query(
    `SELECT u.username, count(i.id)::int AS items
     FROM connections c
     JOIN users u ON u.id = c.friend_id
     LEFT JOIN items i ON i.owner_id = u.id
     WHERE c.user_id = $1 GROUP BY u.id ORDER BY u.username`,
    [req.user.id],
  )
  res.json(rows)
})

// Finds the user themselves or someone connected to them. Strangers get the
// same answer as unknown names, so nobody can probe who has an account.
async function findVisibleUser(username, viewerId) {
  const { rows } = await query(
    `SELECT id FROM users u WHERE username = $1 AND (id = $2 OR EXISTS (
       SELECT FROM connections WHERE user_id = $2 AND friend_id = u.id))`,
    [username, viewerId],
  )
  if (!rows[0]) throw new HttpError(404, 'Essa pessoa não está na sua lista.')
  return rows[0]
}

app.delete('/api/people/:username', async (req, res) => {
  const friend = await findVisibleUser(req.params.username, req.user.id)
  // Reservations between the two are released, so no item stays blocked.
  await query(
    `WITH removed AS (
       DELETE FROM connections
       WHERE (user_id, friend_id) IN (($1, $2), ($2, $1))
     )
     UPDATE items SET reserved_by = NULL
     WHERE (owner_id, reserved_by) IN (($1, $2), ($2, $1))`,
    [req.user.id, friend.id],
  )
  res.sendStatus(204)
})

// An invite works for anyone who has the link until it expires.
app.post('/api/invites', async (req, res) => {
  const token = newToken()
  await query('INSERT INTO invites (token_hash, user_id) VALUES ($1, $2)', [
    sha256(token),
    req.user.id,
  ])
  res.status(201).json({ token })
})

async function findInviter(token, userId) {
  const { rows } = await query(
    `SELECT u.id, u.username FROM invites i JOIN users u ON u.id = i.user_id
     WHERE i.token_hash = $1 AND i.expires_at > now()`,
    [sha256(token)],
  )
  if (!rows[0])
    throw new HttpError(404, 'Esse convite não existe ou já expirou.')
  if (rows[0].id === userId)
    throw new HttpError(
      400,
      'Esse convite é seu. Envie o link para quem você quer convidar.',
    )
  return rows[0]
}

app.get('/api/invites/:token', async (req, res) => {
  const { username } = await findInviter(req.params.token, req.user.id)
  res.json({ username })
})

app.post('/api/invites/:token/accept', async (req, res) => {
  const { id, username } = await findInviter(req.params.token, req.user.id)
  await query(
    `INSERT INTO connections (user_id, friend_id) VALUES ($1, $2), ($2, $1)
     ON CONFLICT DO NOTHING`,
    [req.user.id, id],
  )
  res.json({ username })
})

app.get('/api/lists/:username', async (req, res) => {
  const owner = await findVisibleUser(req.params.username, req.user.id)

  const { rows } = await query(
    `SELECT id, name, note, url, reserved_by FROM items
     WHERE owner_id = $1 ORDER BY created_at DESC, id DESC`,
    [owner.id],
  )
  const isOwner = owner.id === req.user.id
  // The owner never learns about reservations, and visitors never learn whose they are.
  const items = rows.map(({ reserved_by, ...item }) => {
    if (isOwner) return item
    if (reserved_by === null) return { ...item, status: 'free' }
    return { ...item, status: reserved_by === req.user.id ? 'mine' : 'taken' }
  })
  res.json(items)
})

function parseItem(body) {
  const text = (value) => String(value ?? '').trim() || null
  const item = {
    name: text(body?.name),
    note: text(body?.note),
    url: text(body?.url),
  }
  if (!item.name || item.name.length > 120)
    throw new HttpError(400, 'Dê um nome de até 120 caracteres ao item.')
  if (item.note?.length > 500)
    throw new HttpError(400, 'A observação pode ter até 500 caracteres.')
  // Restricting the protocol keeps javascript: links out of other people's pages.
  if (item.url && !/^https?:$/.test(URL.parse(item.url)?.protocol))
    throw new HttpError(400, 'O link precisa começar com http:// ou https://.')
  return item
}

app.post('/api/items', async (req, res) => {
  const { name, note, url } = parseItem(req.body)
  const { rows } = await query(
    `INSERT INTO items (owner_id, name, note, url)
     VALUES ($1, $2, $3, $4) RETURNING id, name, note, url`,
    [req.user.id, name, note, url],
  )
  res.status(201).json(rows[0])
})

app.delete('/api/items/:id', async (req, res) => {
  const { rowCount } = await query(
    'DELETE FROM items WHERE id = $1 AND owner_id = $2',
    [req.params.id, req.user.id],
  )
  if (!rowCount) throw new HttpError(404, 'Item não encontrado.')
  res.sendStatus(204)
})

app.put('/api/items/:id/reservation', async (req, res) => {
  // One conditional UPDATE, so two people can't reserve the same item at once.
  const { rowCount } = await query(
    `UPDATE items SET reserved_by = $2
     WHERE id = $1 AND reserved_by IS NULL AND EXISTS (
       SELECT FROM connections WHERE user_id = $2 AND friend_id = owner_id)`,
    [req.params.id, req.user.id],
  )
  if (!rowCount)
    throw new HttpError(409, 'Esse item não está disponível para reserva.')
  res.sendStatus(204)
})

app.delete('/api/items/:id/reservation', async (req, res) => {
  await query(
    'UPDATE items SET reserved_by = NULL WHERE id = $1 AND reserved_by = $2',
    [req.params.id, req.user.id],
  )
  res.sendStatus(204)
})

app.use('/api', () => {
  throw new HttpError(404, 'Não encontrado.')
})

// Express identifies error handlers by their four parameters.
// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
  const status = error.status ?? 500
  if (status >= 500) console.error(error)
  const known = error instanceof HttpError
  res
    .status(status)
    .json({ error: known ? error.message : 'Algo deu errado. Tente de novo.' })
})
