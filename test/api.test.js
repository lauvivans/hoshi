// Runs the app's API layer against a real local Supabase (npm run db).
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import { createClient } from '@supabase/supabase-js'
import pg from 'pg'
import { createApi } from '../src/api.js'

const {
  VITE_SUPABASE_URL: url,
  VITE_SUPABASE_PUBLISHABLE_KEY: key,
  TEST_DB_URL,
} = process.env
// The cleanup below deletes users, so never point it at a hosted project.
assert.match(TEST_DB_URL ?? '', /@(127\.0\.0\.1|localhost):/)
assert.match(url ?? '', /^http:\/\/(127\.0\.0\.1|localhost):/)

const db = new pg.Pool({ connectionString: TEST_DB_URL })
const names = ['owner', 'friend', 'other', 'stranger'].map(
  (role) => `${role}_${randomBytes(4).toString('hex')}`,
)
const [ownerName, friendName, otherName, strangerName] = names
const newClient = () =>
  createClient(url, key, { auth: { persistSession: false } })
const clients = names.map(newClient)
const [owner, friend, other, stranger] = clients.map(createApi)

const NOT_FOUND = /não está na sua lista/
const UNAVAILABLE = /não está disponível/

async function addItem(api, username, item) {
  await api.addItem(item)
  return (await api.list(username))[0]
}

before(async () => {
  for (const [i, api] of [owner, friend, other, stranger].entries())
    assert.equal(
      await api.signUp({ username: names[i], password: 'long-enough' }),
      names[i],
    )
  // One link works for several people.
  const token = await owner.createInvite()
  assert.equal(await friend.getInvite(token), ownerName)
  for (const guest of [friend, other])
    assert.equal(await guest.acceptInvite(token), ownerName)
})

after(async () => {
  await db.query('DELETE FROM auth.users WHERE email LIKE ANY($1)', [
    names.map((name) => `${name}@%`),
  ])
  await db.end()
})

test('reservations stay hidden from the owner and exclusive among visitors', async () => {
  const item = await addItem(owner, ownerName, { name: ' Book ', note: ' ' })
  assert.equal(item.name, 'Book')
  assert.equal(item.note, null)
  await assert.rejects(owner.reserve(item.id), UNAVAILABLE)

  const attempts = await Promise.allSettled([
    friend.reserve(item.id),
    other.reserve(item.id),
  ])
  assert.deepEqual(attempts.map((a) => a.status).sort(), [
    'fulfilled',
    'rejected',
  ])
  const [winner, loser] =
    attempts[0].status === 'fulfilled' ? [friend, other] : [other, friend]
  const status = async (api) => (await api.list(ownerName))[0].status
  assert.equal(await status(winner), 'mine')
  assert.equal(await status(loser), 'taken')
  assert.deepEqual((await owner.list(ownerName))[0], item)
  assert.equal(item.status, null)

  await loser.release(item.id)
  assert.equal(await status(winner), 'mine')
  await winner.release(item.id)
  assert.equal(await status(loser), 'free')
})

test('the tables are closed to direct access', async () => {
  const [client, friendClient] = clients
  for (const table of ['profiles', 'connections', 'invites', 'reservations']) {
    const { error } = await client.from(table).select()
    assert.equal(error?.code, '42501', table)
  }
  await addItem(owner, ownerName, { name: 'Chair' })
  // Friends read lists through get_list only, which hides who reserved.
  assert.deepEqual((await friendClient.from('items').select()).data, [])
  const update = await client.from('items').update({ name: 'X' }).gt('id', 0)
  assert.equal(update.error?.code, '42501')
  const { data } = await friendClient.auth.getUser()
  const forged = await client
    .from('items')
    .insert({ name: 'X', owner_id: data.user.id })
  assert.equal(forged.error?.code, '42501')
})

test('only the owner can delete an item', async () => {
  const item = await addItem(owner, ownerName, { name: 'Mug' })
  await friend.removeItem(item.id)
  assert.equal((await owner.list(ownerName))[0].id, item.id)
  await owner.removeItem(item.id)
  assert.notEqual((await owner.list(ownerName))[0]?.id, item.id)
})

test('people only see and reserve from lists they are connected to', async () => {
  const item = await addItem(owner, ownerName, { name: 'Lamp' })
  assert.deepEqual(await stranger.people(), [])
  await assert.rejects(stranger.list(ownerName), NOT_FOUND)
  await assert.rejects(stranger.reserve(item.id), UNAVAILABLE)
  // Friends of the same person are not connected to each other.
  await assert.rejects(friend.list(otherName), NOT_FOUND)
  assert.deepEqual(
    (await owner.people()).map((p) => p.username),
    [friendName, otherName].sort(),
  )
})

test('rejects unknown, expired and own invites', async () => {
  const token = await owner.createInvite()
  await assert.rejects(owner.acceptInvite(token), /convite é seu/)
  await assert.rejects(stranger.acceptInvite('nope'), /já expirou/)
  await db.query(
    `UPDATE public.invites SET expires_at = now() WHERE user_id =
       (SELECT id FROM public.profiles WHERE username = $1)`,
    [ownerName],
  )
  await assert.rejects(stranger.acceptInvite(token), /já expirou/)
})

test('removing a person cuts access both ways and frees reservations', async () => {
  await other.acceptInvite(await stranger.createInvite())
  const item = await addItem(stranger, strangerName, { name: 'Pen' })
  await other.reserve(item.id)

  await stranger.removePerson(otherName)
  await assert.rejects(other.list(strangerName), NOT_FOUND)
  await assert.rejects(stranger.list(otherName), NOT_FOUND)
  const { rows } = await db.query(
    'SELECT FROM public.reservations WHERE item_id = $1',
    [item.id],
  )
  assert.equal(rows.length, 0)
})

test('rejects unsafe links, bad sign-ups, bad logins and anonymous access', async () => {
  const link = { name: 'X', url: 'javascript:alert(1)' }
  await assert.rejects(owner.addItem(link), /http/)

  const visitor = newClient()
  const api = createApi(visitor)
  const password = 'long-enough'
  await assert.rejects(api.people(), { loggedOut: true })
  await assert.rejects(
    api.signUp({ username: ownerName, password }),
    /já existe/,
  )
  await assert.rejects(api.signUp({ username: 'a b', password }), /3 a 20/)
  await assert.rejects(
    api.signUp({
      username: `new_${ownerName}`.slice(0, 20),
      password: 'short',
    }),
    /8 caracteres/,
  )
  // Calling Auth directly must not get around the username rules.
  const direct = await visitor.auth.signUp({ email: 'a@example.com', password })
  assert.ok(direct.error)
  await assert.rejects(
    api.logIn({ username: ownerName, password: 'wrong-password' }),
    /incorretos/,
  )
  assert.equal(await api.logIn({ username: ownerName, password }), ownerName)
})
