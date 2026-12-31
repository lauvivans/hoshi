import { hashPassword } from './auth.js'
import { migrate, pool, query } from './db.js'

const PASSWORD = 'presente123'
const people = {
  ana: [
    ['Fone de ouvido sem fio', 'Preto ou branco'],
    ['Livro: Torto Arado', null],
    ['Vaso de cerâmica', 'Médio, para uma jiboia'],
  ],
  bia: [
    ['Kit de aquarela', '24 cores'],
    ['Garrafa térmica 1 L', null],
  ],
  caio: [
    ['Tapete de yoga', 'Mais grosso, 6 mm'],
    ['Jogo de tabuleiro Azul', null],
    ['Meias divertidas', 'Calço 42'],
  ],
}

await migrate()
const ids = {}
for (const [username, items] of Object.entries(people)) {
  const { rows } = await query(
    `INSERT INTO users (username, password_hash) VALUES ($1, $2)
     ON CONFLICT (username) DO NOTHING RETURNING id`,
    [username, await hashPassword(PASSWORD)],
  )
  if (!rows[0]) continue
  ids[username] = rows[0].id
  for (const item of items)
    await query(
      'INSERT INTO items (owner_id, name, note) VALUES ($1, $2, $3)',
      [rows[0].id, ...item],
    )
}
// Ana and Bia start unconnected, so there is an invite left to try out.
await query(
  `INSERT INTO connections (user_id, friend_id)
   SELECT a.id, b.id FROM users a, users b
   WHERE (a.username, b.username) IN
     (('ana', 'caio'), ('caio', 'ana'), ('bia', 'caio'), ('caio', 'bia'))
   ON CONFLICT DO NOTHING`,
)
// One existing reservation, so every status shows up on Caio's list.
if (ids.bia && ids.caio)
  await query(
    `UPDATE items SET reserved_by = $1 WHERE owner_id = $2 AND name = 'Tapete de yoga'`,
    [ids.bia, ids.caio],
  )
console.log(`Demo users: ana, bia, caio (password: ${PASSWORD})`)
await pool.end()
