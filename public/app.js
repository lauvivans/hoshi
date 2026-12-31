const root = document.querySelector('#app')
let me = null

// Children are appended as text nodes, so user content is never parsed as HTML.
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (value === true) node.setAttribute(key, '')
    else if (value) node.setAttribute(key, value)
  }
  node.append(...children.filter(Boolean))
  return node
}

// Draws a symbol from art.svg. It is decorative, so screen readers skip it.
function art(name, className = 'icon') {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const use = document.createElementNS(ns, 'use')
  svg.setAttribute('class', className)
  svg.setAttribute('aria-hidden', 'true')
  use.setAttribute('href', `art.svg#${name}`)
  svg.append(use)
  return svg
}

function show(...children) {
  root.replaceChildren(...children.filter(Boolean))
}

async function api(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body && { 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  const isJson = res.headers.get('content-type')?.includes('json')
  const data = isJson ? await res.json() : null
  if (res.ok) return data
  const error = new Error(data?.error ?? 'Algo deu errado. Tente de novo.')
  error.status = res.status
  throw error
}

function field(label, name, props = {}) {
  return h('label', {}, label, h('input', { name, ...props }))
}

// Builds a form that disables its button while sending and shows API errors.
function form(submitLabel, fields, onsubmit) {
  const error = h('p', { class: 'error', role: 'alert' })
  const button = h('button', {}, submitLabel)
  const send = async (event) => {
    event.preventDefault()
    error.textContent = ''
    button.disabled = true
    try {
      await onsubmit(Object.fromEntries(new FormData(event.target)))
    } catch (err) {
      error.textContent = err.message
    } finally {
      button.disabled = false
    }
  }
  return h('form', { onsubmit: send }, ...fields, error, button)
}

function showAuth(mode = 'login') {
  const isLogin = mode === 'login'
  const submit = async (data) => {
    me = await api('POST', `/${mode}`, data)
    // Someone who came from an invite link goes on to that invite.
    goTo(location.hash.startsWith(INVITE) ? location.hash : '#/')
  }
  show(
    h('header', { class: 'topbar' }, brand()),
    h(
      'div',
      { class: 'welcome' },
      h(
        'div',
        { class: 'welcome-text' },
        h('h1', {}, 'Pendure o seu desejo'),
        h(
          'p',
          {},
          location.hash.startsWith(INVITE)
            ? 'Você recebeu um convite! Entre ou crie uma conta para aceitar.'
            : 'Eu sou Hoshi. Escreva o que você quer ganhar e veja o que dar para quem você gosta.',
        ),
        form(
          isLogin ? 'Entrar' : 'Criar conta',
          [
            field('Usuário', 'username', {
              required: true,
              autocomplete: 'username',
              autocapitalize: 'none',
            }),
            field('Senha', 'password', {
              type: 'password',
              required: true,
              minlength: isLogin ? null : '8',
              autocomplete: isLogin ? 'current-password' : 'new-password',
            }),
          ],
          submit,
        ),
        h(
          'button',
          {
            class: 'ghost',
            onclick: () => showAuth(isLogin ? 'signup' : 'login'),
          },
          isLogin ? 'Quero criar uma conta' : 'Já tenho conta',
        ),
      ),
      art('hoshi-wish', 'hoshi'),
    ),
  )
}

// Setting the same hash fires no hashchange, so render directly in that case.
function goTo(hash) {
  if (location.hash === hash) return render()
  location.hash = hash
}

// Opens a modal. `build` gets a function that closes it and returns the content.
function openDialog(title, build) {
  const dialog = h(
    'dialog',
    { 'aria-labelledby': 'dialog-title', onclose: () => dialog.remove() },
    h('h1', { id: 'dialog-title' }, title),
    ...build(() => dialog.close()),
  )
  document.body.append(dialog)
  dialog.showModal()
}

function closeButton(label, close, props = {}) {
  return h('button', { class: 'ghost', onclick: close, ...props }, label)
}

function openConfirmDialog(title, text, label, onconfirm) {
  openDialog(title, (close) => [
    form(label, [h('p', {}, text)], async () => {
      await onconfirm()
      close()
    }),
    // Focus starts here, so pressing Enter by accident confirms nothing.
    closeButton('Cancelar', close, { autofocus: true }),
  ])
}

function openErrorDialog(err) {
  openDialog('Não deu certo', (close) => [
    h('p', {}, err.message),
    closeButton('Entendi', close),
  ])
}

const removeItem = (item) =>
  openConfirmDialog(
    'Remover desejo?',
    `"${item.name}" vai sair da sua lista.`,
    'Remover',
    async () => {
      await api('DELETE', `/items/${item.id}`)
      await render()
    },
  )

const removePerson = (username) =>
  openConfirmDialog(
    'Remover pessoa?',
    `Você e ${username} deixam de ver a lista um do outro, e as reservas entre vocês são desfeitas.`,
    'Remover',
    async () => {
      await api('DELETE', `/people/${encodeURIComponent(username)}`)
      goTo(PEOPLE)
    },
  )

async function openInviteDialog(event) {
  const button = event.currentTarget
  button.disabled = true
  try {
    const { token } = await api('POST', '/invites')
    const input = h('input', {
      readonly: true,
      value: `${location.origin}/${INVITE}${token}`,
    })
    const copy = async (event) => {
      const button = event.currentTarget
      input.select()
      try {
        await navigator.clipboard.writeText(input.value)
        button.textContent = 'Link copiado'
      } catch {
        // Browsers block the clipboard outside HTTPS; the link stays selected.
        button.textContent = 'Copie o link selecionado'
      }
    }
    openDialog('Convidar', (close) => [
      h(
        'div',
        { class: 'invite' },
        h(
          'p',
          {},
          'Quem abrir este link e aceitar vai ver a sua lista, e você vai ver a dela. Ele vale por 7 dias e serve para mais de uma pessoa.',
        ),
        h('label', {}, 'Link do convite', input),
        h('button', { onclick: copy, autofocus: true }, 'Copiar link'),
      ),
      closeButton('Fechar', close),
    ])
  } catch (err) {
    openErrorDialog(err)
  } finally {
    button.disabled = false
  }
}

// Runs an item action, then reloads the list so it always matches the server.
async function act(event, method, path) {
  event.target.disabled = true
  try {
    await api(method, path)
  } catch (err) {
    openErrorDialog(err)
  }
  await render()
}

function itemActions(item) {
  const reservation = `/items/${item.id}/reservation`
  if (!item.status) {
    return [
      h(
        'button',
        { class: 'ghost', onclick: () => removeItem(item) },
        'Remover',
      ),
    ]
  }
  if (item.status === 'taken') return [h('span', {}, 'Outra pessoa vai dar')]
  if (item.status === 'mine')
    return [
      h('span', { class: 'stamp' }, 'Você vai dar'),
      h(
        'button',
        {
          class: 'ghost',
          onclick: (event) => act(event, 'DELETE', reservation),
        },
        'Desfazer',
      ),
    ]
  return [
    h(
      'button',
      {
        onclick: (event) => act(event, 'PUT', reservation),
      },
      'Reservar',
    ),
  ]
}

// The strip's color comes from the item's id, so it stays the same on every visit.
function strip(item) {
  return h(
    'li',
    { class: `strip strip-${item.id % 4} ${item.status ?? ''}` },
    h(
      'div',
      { class: 'strip-text' },
      h('h2', {}, item.name),
      item.note && h('p', {}, item.note),
      item.url &&
        h(
          'a',
          { href: item.url, target: '_blank', rel: 'noopener noreferrer' },
          `Ver em ${new URL(item.url).hostname}`,
        ),
    ),
    h('div', { class: 'strip-actions' }, ...itemActions(item)),
  )
}

function openAddDialog() {
  openDialog('Novo desejo', (close) => [
    form(
      'Pendurar',
      [
        field('O que você quer?', 'name', { required: true, maxlength: '120' }),
        field('Observação (opcional)', 'note', { maxlength: '500' }),
        field('Link (opcional)', 'url', { type: 'url' }),
      ],
      async (data) => {
        await api('POST', '/items', data)
        close()
        goTo('#/')
      },
    ),
    closeButton('Cancelar', close),
  ])
}

const PEOPLE = '#/pessoas'
const LIST = '#/lista/'
const INVITE = '#/convite/'

const brand = () => h('span', { class: 'brand' }, art('star'), 'Hoshi')

function topBar(current) {
  const link = (href, label) =>
    h('a', { href, 'aria-current': href === current && 'page' }, label)
  return h(
    'header',
    { class: 'topbar' },
    brand(),
    h(
      'nav',
      { 'aria-label': 'Principal' },
      link('#/', 'Minha lista'),
      link(PEOPLE, 'Pessoas'),
    ),
    h('button', { onclick: logOut }, `Sair (${me.username})`),
  )
}

// Hoshi opens every screen with a comment. Moods: wish, secret, happy, oops.
function hero(mood, title, comment, action) {
  return h(
    'div',
    { class: 'hero' },
    art(`hoshi-${mood}`, 'hoshi'),
    h(
      'div',
      { class: 'hero-text' },
      h('h1', {}, title),
      h('p', { role: mood === 'oops' && 'alert' }, comment),
      action,
    ),
  )
}

async function logOut() {
  await api('POST', '/logout')
  me = null
  showAuth()
}

async function peopleScreen() {
  const people = await api('GET', '/people')
  const person = ({ username, items }) =>
    h(
      'li',
      {},
      h(
        'a',
        { class: 'person', href: LIST + username },
        h(
          'span',
          { class: 'lantern', 'aria-hidden': 'true' },
          art('lantern'),
          h('span', {}, username[0]),
        ),
        h(
          'span',
          { class: 'person-text' },
          h('strong', {}, username),
          items === 1 ? '1 desejo' : `${items} desejos`,
        ),
        art('arrow'),
      ),
    )
  return [
    topBar(PEOPLE),
    hero(
      'happy',
      'Pessoas',
      people.length
        ? 'De quem você quer ver os desejos?'
        : 'Ainda não tem ninguém por aqui. Convide alguém para vocês verem a lista um do outro.',
      h('button', { onclick: openInviteDialog }, 'Convidar'),
    ),
    people.length && h('ul', { class: 'people' }, ...people.map(person)),
  ]
}

function strips(items) {
  return items.length && h('ul', { class: 'strips' }, ...items.map(strip))
}

async function myListScreen() {
  const items = await api('GET', `/lists/${me.username}`)
  return [
    topBar('#/'),
    hero(
      'wish',
      'Minha lista',
      items.length
        ? 'Se alguém reservar um desejo seu, eu guardo segredo.'
        : 'O bambu está vazio. Qual é o seu primeiro desejo?',
      h('button', { onclick: openAddDialog }, 'Novo desejo'),
    ),
    strips(items),
  ]
}

async function friendListScreen(username) {
  const items = await api('GET', `/lists/${encodeURIComponent(username)}`)
  return [
    topBar(PEOPLE),
    hero(
      'secret',
      `Lista de ${username}`,
      items.length
        ? `Reserve o que você vai dar. Não conto nada para ${username}.`
        : `${username} ainda não pendurou nenhum desejo.`,
    ),
    strips(items),
    h(
      'button',
      { class: 'ghost remove-person', onclick: () => removePerson(username) },
      `Remover ${username} das suas pessoas`,
    ),
  ]
}

async function inviteScreen(token) {
  const path = `/invites/${encodeURIComponent(token)}`
  const { username } = await api('GET', path)
  return [
    h('header', { class: 'topbar' }, brand()),
    h(
      'div',
      { class: 'welcome' },
      h(
        'div',
        { class: 'welcome-text' },
        h('h1', {}, 'Chegou um convite'),
        h(
          'p',
          {},
          `${username} quer trocar listas com você. Ao aceitar, vocês passam a ver a lista um do outro.`,
        ),
        form('Aceitar convite', [], async () => {
          await api('POST', `${path}/accept`)
          goTo(LIST + username)
        }),
        h('button', { class: 'ghost', onclick: () => goTo('#/') }, 'Agora não'),
      ),
      art('hoshi-happy', 'hoshi'),
    ),
  ]
}

function loadScreen(hash) {
  if (hash === PEOPLE) return peopleScreen()
  if (hash.startsWith(INVITE)) return inviteScreen(hash.slice(INVITE.length))
  const username = hash.startsWith(LIST) && hash.slice(LIST.length)
  if (username && username !== me.username) return friendListScreen(username)
  return myListScreen()
}

let lastRender = 0
async function render() {
  const current = ++lastRender
  let screen
  try {
    screen = await loadScreen(location.hash)
  } catch (err) {
    if (err.status === 401) return showAuth()
    screen = [topBar(), hero('oops', 'Não deu certo', err.message)]
  }
  // Skip if a newer navigation started, or the user logged out, meanwhile.
  if (current === lastRender && me) show(...screen)
}

window.addEventListener('hashchange', () => {
  if (!me) return showAuth()
  scrollTo(0, 0)
  render()
})

try {
  me = await api('GET', '/me')
  await render()
} catch {
  showAuth()
}
