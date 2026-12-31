// Supabase Auth needs an email, so each username maps to an address in a domain
// that can't exist. No email is ever sent. The database reads the username back
// from this address (supabase/migrations).
const EMAIL_DOMAIN = '@users.hoshi.invalid'

// Keys are Supabase error codes, or names raised by the database.
const MESSAGES = {
  invalid_credentials: 'Usuário ou senha incorretos.',
  user_already_exists: 'Esse usuário já existe.',
  weak_password: 'A senha precisa ter pelo menos 8 caracteres.',
  over_request_rate_limit: 'Muitas tentativas. Espere alguns minutos.',
  person_not_found: 'Essa pessoa não está na sua lista.',
  item_unavailable: 'Esse item não está disponível para reserva.',
  invite_not_found: 'Esse convite não existe ou já expirou.',
  own_invite: 'Esse convite é seu. Envie o link para quem você quer convidar.',
  items_name_check: 'Dê um nome de até 120 caracteres ao item.',
  items_note_check: 'A observação pode ter até 500 caracteres.',
  items_url_check: 'O link precisa começar com http:// ou https://.',
}
const GENERIC_MESSAGE = 'Algo deu errado. Tente de novo.'

function toError({ code = '', message = '' }) {
  const key = Object.keys(MESSAGES).find(
    (key) => code === key || message.includes(key),
  )
  if (!key) console.error(code, message)
  const error = new Error(MESSAGES[key] ?? GENERIC_MESSAGE)
  // No session (42501: permission denied) or an expired one (PGRST30x).
  error.loggedOut = code === '42501' || code.startsWith('PGRST30')
  return error
}

async function run(request) {
  const { data, error } = await request
  if (error) throw toError(error)
  return data
}

const normalize = (username) => username.trim().toLowerCase()
const toUsername = (session) =>
  session ? session.user.email.replace(EMAIL_DOMAIN, '') : null

export function createApi(client) {
  const { auth } = client
  const rpc = (name, params) => run(client.rpc(name, params))

  return {
    async signUp({ username, password }) {
      const name = normalize(username)
      if (!/^[a-z0-9_]{3,20}$/.test(name))
        throw new Error(
          'O usuário precisa ter de 3 a 20 caracteres: letras sem acento, números ou _.',
        )
      const { session } = await run(
        auth.signUp({ email: name + EMAIL_DOMAIN, password }),
      )
      if (!session) {
        console.error('Turn off "Confirm email" in the Supabase Auth settings.')
        throw new Error(GENERIC_MESSAGE)
      }
      return toUsername(session)
    },
    async logIn({ username, password }) {
      const email = normalize(username) + EMAIL_DOMAIN
      const { session } = await run(
        auth.signInWithPassword({ email, password }),
      )
      return toUsername(session)
    },
    // Only this device: other devices stay logged in.
    logOut: () => run(auth.signOut({ scope: 'local' })),
    currentUser: async () => toUsername((await run(auth.getSession())).session),

    people: () => rpc('list_people'),
    removePerson: (username) => rpc('remove_person', { p_username: username }),
    createInvite: () => rpc('create_invite'),
    // Both return the username of who sent the invite.
    getInvite: (token) => rpc('get_invite', { p_token: token }),
    acceptInvite: (token) => rpc('accept_invite', { p_token: token }),

    list: (username) => rpc('get_list', { p_username: username }),
    addItem({ name, note, url }) {
      const item = {
        name: name.trim(),
        note: note?.trim() || null,
        url: url?.trim() || null,
      }
      return run(client.from('items').insert(item))
    },
    removeItem: (id) => run(client.from('items').delete().eq('id', id)),
    reserve: (id) => rpc('reserve_item', { p_item: id }),
    release: (id) => rpc('release_item', { p_item: id }),
  }
}
