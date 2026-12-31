import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import { app } from '../src/app.js'
import { migrate, pool, query } from '../src/db.js'

const names = ['owner', 'friend', 'other', 'stranger'].map(
  (role) => `${role}_${randomBytes(4).toString('hex')}`,
)
let server
let owner, friend, other, stranger

async function signUp(username) {
  const base = `http://127.0.0.1:${server.address().port}/api`
  let cookie = ''
  const call = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', cookie },
      body: body && JSON.stringify(body),
    })
    cookie ||= res.headers.get('set-cookie')?.split(';')[0] ?? ''
    const text = await res.text()
    const isJson = res.headers.get('content-type')?.includes('json')
    return { status: res.status, data: isJson ? JSON.parse(text) : text }
  }
  const { status } = await call('POST', '/signup', {
    username,
    password: 'long-enough',
  })
  assert.equal(status, 200)
  return call
}

before(async () => {
  await migrate()
  server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  ;[owner, friend, other, stranger] = await Promise.all(names.map(signUp))
  // One link works for several people.
  const { data } = await owner('POST', '/invites')
  for (const guest of [friend, other])
    assert.equal(
      (await guest('POST', `/invites/${data.token}/accept`)).status,
      200,
    )
})

after(async () => {
  await query('DELETE FROM users WHERE username = ANY($1)', [names])
  server.close()
  await pool.end()
})

test('reservations stay hidden from the owner and exclusive among visitors', async () => {
  const { data: item } = await owner('POST', '/items', {
    name: 'Book',
  })
  const reservation = `/items/${item.id}/reservation`
  const list = `/lists/${names[0]}`

  assert.equal((await owner('PUT', reservation)).status, 409)

  const attempts = await Promise.all([
    friend('PUT', reservation),
    other('PUT', reservation),
  ])
  assert.deepEqual(attempts.map((a) => a.status).sort(), [204, 409])

  const [winner, loser] =
    attempts[0].status === 204 ? [friend, other] : [other, friend]
  assert.equal((await winner('GET', list)).data[0].status, 'mine')
  assert.equal((await loser('GET', list)).data[0].status, 'taken')
  assert.deepEqual((await owner('GET', list)).data, [item])

  await loser('DELETE', reservation)
  assert.equal((await winner('GET', list)).data[0].status, 'mine')
  await winner('DELETE', reservation)
  assert.equal((await loser('GET', list)).data[0].status, 'free')
})

test('only the owner can delete an item', async () => {
  const { data: item } = await owner('POST', '/items', { name: 'Mug' })
  assert.equal((await friend('DELETE', `/items/${item.id}`)).status, 404)
  assert.equal((await owner('DELETE', `/items/${item.id}`)).status, 204)
})

test('rejects unsafe links, bad ids and anonymous access', async () => {
  const add = (body) => owner('POST', '/items', { name: 'X', ...body })
  assert.equal((await add({ url: 'javascript:alert(1)' })).status, 400)
  assert.equal((await owner('DELETE', '/items/abc')).status, 404)

  const { port } = server.address()
  const res = await fetch(`http://127.0.0.1:${port}/api/people`)
  assert.equal(res.status, 401)
})

test('people only see and reserve from lists they are connected to', async () => {
  const { data: item } = await owner('POST', '/items', { name: 'Lamp' })
  const list = `/lists/${names[0]}`

  assert.deepEqual((await stranger('GET', '/people')).data, [])
  assert.equal((await stranger('GET', list)).status, 404)
  assert.equal(
    (await stranger('PUT', `/items/${item.id}/reservation`)).status,
    409,
  )
  // Friends of the same person are not connected to each other.
  assert.equal((await friend('GET', `/lists/${names[2]}`)).status, 404)
  assert.deepEqual(
    (await owner('GET', '/people')).data.map((p) => p.username).sort(),
    [names[1], names[2]].sort(),
  )
})

test('rejects unknown, expired and own invites', async () => {
  const accept = (user, token) => user('POST', `/invites/${token}/accept`)
  const { data } = await owner('POST', '/invites')
  assert.equal((await accept(owner, data.token)).status, 400)
  assert.equal((await accept(stranger, 'nope')).status, 404)

  await query(
    `UPDATE invites SET expires_at = now()
     WHERE user_id = (SELECT id FROM users WHERE username = $1)`,
    [names[0]],
  )
  assert.equal((await accept(stranger, data.token)).status, 404)
})

test('removing a person cuts access both ways and frees reservations', async () => {
  const { data: invite } = await stranger('POST', '/invites')
  await other('POST', `/invites/${invite.token}/accept`)
  const { data: item } = await stranger('POST', '/items', { name: 'Pen' })
  const reservation = `/items/${item.id}/reservation`
  assert.equal((await other('PUT', reservation)).status, 204)

  assert.equal((await stranger('DELETE', `/people/${names[2]}`)).status, 204)
  assert.equal((await other('GET', `/lists/${names[3]}`)).status, 404)
  assert.equal((await stranger('GET', `/lists/${names[2]}`)).status, 404)
  const { rows } = await query('SELECT reserved_by FROM items WHERE id = $1', [
    item.id,
  ])
  assert.equal(rows[0].reserved_by, null)
})
