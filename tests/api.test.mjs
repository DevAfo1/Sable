// Offline integration test for the Sable Worker API.
//
// The real Worker (worker.js + routes/* + lib/*) runs against an in-memory
// SQLite database through a tiny D1 shim, and the upstream model provider is
// replaced by a stub that records the prompt it was sent. That lets us check
// references, edit/delete, bookmarks, tags, transcript, pin/archive,
// soft-delete + undo/restore, purging, and cross-user ownership without a
// network connection or API keys.
//
// Run with: node tests/api.test.mjs

import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker.js'
import { makeZip, findCentral, docxFixture, xlsxFixture, pptxFixture } from './office-fixtures.mjs'
import { migrateDatabase } from '../lib/db.js'
import { encryptToken, decryptToken, PROVIDER_KEYS } from '../lib/integrations.js'

/* -------------------------------- D1 shim -------------------------------- */

class D1Statement {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params }

  bind(...params) {
    return new D1Statement(this.db, this.sql, params.map((value) => {
      if (value === undefined) return null
      if (typeof value === 'boolean') return value ? 1 : 0
      return value
    }))
  }

  async all() {
    return { results: this.db.prepare(this.sql).all(...this.params), success: true, meta: {} }
  }

  async first(column) {
    const row = this.db.prepare(this.sql).get(...this.params)
    if (row === undefined || row === null) return null
    return column ? (row[column] ?? null) : row
  }

  async run() {
    const info = this.db.prepare(this.sql).run(...this.params)
    return { success: true, results: [], meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } }
  }
}

function createD1() {
  const raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  return {
    raw,
    prepare: (sql) => new D1Statement(raw, sql),
    async batch(statements) {
      raw.exec('BEGIN')
      try {
        const out = []
        for (const statement of statements) {
          const returnsRows = /^\s*(SELECT|PRAGMA|WITH)\b/i.test(statement.sql) || /\bRETURNING\b/i.test(statement.sql)
          out.push(returnsRows ? await statement.all() : await statement.run())
        }
        raw.exec('COMMIT')
        return out
      } catch (error) {
        raw.exec('ROLLBACK')
        throw error
      }
    },
    async exec(sql) { raw.exec(sql); return { count: 1, duration: 0 } },
  }
}

/* ----------------------------- Worker harness ---------------------------- */

const ORIGIN = 'https://sable.test'
const d1 = createD1()
const env = {
  DB: d1,
  OPENAI_API_KEY: 'test-key-replaced-by-stub',
  RESEND_API_KEY: 'test-resend-key',
  EMAIL_FROM: 'Sable <no-reply@sable.test>',
}
const PASSWORD = 'Quiet meadow lantern 45!'

const upstream = []
// Extra per-URL responders for OAuth and provider API calls. The first entry
// whose `urlPart` appears in the request URL answers; when none match, the
// default OpenAI-style SSE reply below is used (so model tests are unchanged).
const stubs = []
function stubReply(urlPart, reply) { stubs.push({ urlPart, reply }) }
function clearStubs() { stubs.length = 0 }

let replyText = 'Stub provider reply: the cap stays at £2,400.'
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init = {}) => {
  const urlStr = String(url)
  const rawBody = typeof init.body === 'string' ? init.body : null
  let body = null
  if (rawBody) { try { body = JSON.parse(rawBody) } catch { body = null } }
  upstream.push({ url: urlStr, method: init.method || 'GET', headers: init.headers, body, rawBody })
  const hit = stubs.find((entry) => urlStr.includes(entry.urlPart))
  if (hit) {
    const spec = typeof hit.reply === 'function' ? hit.reply({ url: urlStr, init, rawBody }) : hit.reply
    if (spec instanceof Response) return spec
    const status = spec?.status ?? 200
    const text = spec?.body === undefined ? '' : (typeof spec.body === 'string' ? spec.body : JSON.stringify(spec.body))
    return new Response(status === 204 ? null : text, { status, headers: { 'Content-Type': spec?.contentType || 'application/json' } })
  }
  const encoder = new TextEncoder()
  const first = replyText.slice(0, 12)
  const rest = replyText.slice(12)
  const chunks = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: first } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: rest } }] })}\n\n`,
    'data: [DONE]\n\n',
  ]
  return new Response(new ReadableStream({
    start(controller) { for (const chunk of chunks) controller.enqueue(encoder.encode(chunk)); controller.close() },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

async function call(method, path, { body, cookie, ip, withEnv } = {}) {
  const headers = { Origin: ORIGIN }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (cookie) headers.Cookie = cookie
  if (ip) headers['CF-Connecting-IP'] = ip
  const request = new Request(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const response = await worker.fetch(request, withEnv || env, { waitUntil() {} })
  const text = await response.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = null }
  return { status: response.status, headers: response.headers, data, text }
}

function parseSse(text) {
  return text.split('\n\n').filter((block) => block.trim()).map((block) => {
    const lines = block.split('\n')
    const event = lines.find((line) => line.startsWith('event:'))?.slice(6).trim()
    const raw = lines.find((line) => line.startsWith('data:'))?.slice(5).trim()
    return { event, data: raw ? JSON.parse(raw) : null }
  })
}

function cookieFrom(response) {
  const header = response.headers.get('set-cookie') || ''
  return header.split(';')[0]
}

const MAIL_URL = 'https://api.resend.com/emails'

/** Every email the stubbed Resend endpoint received for one address, oldest first. */
function emailsTo(address) {
  return upstream.filter((item) => item.url === MAIL_URL && item.body?.to?.includes(address))
}

/** Pull the one-time token out of the most recent email of a given kind sent to an address. */
function tokenFromLastEmail(address, page) {
  const text = emailsTo(address).at(-1)?.body?.text || ''
  const match = text.match(new RegExp(`${page.replace(/\//g, '\\/')}\\?token=([A-Za-z0-9_%-]+)`))
  return match ? decodeURIComponent(match[1]) : null
}

function registration(displayName, email, password = PASSWORD, ip) {
  return call('POST', '/api/auth/register', {
    ip,
    body: { displayName, email, password, ageConfirmed: true, acceptTerms: true },
  })
}

/** Register, follow the emailed confirmation link, and return the signed-in session. */
async function register(displayName, email, { ip } = {}) {
  const response = await registration(displayName, email, PASSWORD, ip)
  assert.equal(response.status, 202, `register ${email}: ${response.text}`)
  assert.equal(response.headers.get('set-cookie'), null, 'registration does not sign in before confirmation')
  const token = tokenFromLastEmail(email, '/verify-email')
  assert.ok(token, `a confirmation email was sent to ${email}`)
  const verified = await call('POST', '/api/auth/verify-email', { ip, body: { token } })
  assert.equal(verified.status, 200, `verify ${email}: ${verified.text}`)
  return { cookie: cookieFrom(verified), user: verified.data.user, email, token }
}

let seedClock = Date.UTC(2026, 11, 1, 10, 0, 0)
async function seedMessage(conversationId, userId, role, content, extra = {}) {
  const id = extra.id || crypto.randomUUID()
  const createdAt = extra.createdAt ?? (seedClock += 1000)
  await d1.prepare(
    'INSERT INTO messages (id, conversation_id, user_id, role, content, status, model, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(id, conversationId, userId, role, content, extra.status || 'complete', role === 'assistant' ? 'openai:gpt-4o-mini' : null, null, createdAt).run()
  return { id, createdAt }
}

/* --------------------------------- Tests --------------------------------- */

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`ok   ${name}`)
  } catch (error) {
    results.push({ name, ok: false })
    console.log(`FAIL ${name}\n     ${String(error?.stack || error).split('\n').slice(0, 6).join('\n     ')}`)
  }
}

const alice = await register('Alice Example', 'alice@example.test')
const bob = await register('Bob Example', 'bob@example.test')

let convA = null
let convA2 = null
let convB = null
let m1 = null
let m2 = null
let m3 = null
let m4 = null

const EXACT_ONE = 'Set the launch date to 14 March. Code name: "Quiet Harbor". Budget cap: £2,400 — do NOT exceed it.'
const EXACT_TWO = 'Noted: 14 March, Quiet Harbor, cap £2,400.'
const EXACT_THREE = 'Also draft the invite list — keep it under 40 people.'
const EXACT_FOUR = 'Here is a first draft of the invite list for the launch.'

await test('schema migration adds conversation and message columns', async () => {
  const conv = await d1.prepare('PRAGMA table_info(conversations)').all()
  const msg = await d1.prepare('PRAGMA table_info(messages)').all()
  const convCols = conv.results.map((row) => row.name)
  const msgCols = msg.results.map((row) => row.name)
  for (const col of ['pinned', 'archived', 'deleted_at']) assert.ok(convCols.includes(col), `conversations.${col}`)
  for (const col of ['deleted_at', 'edited_at']) assert.ok(msgCols.includes(col), `messages.${col}`)
  for (const table of ['message_references', 'message_bookmarks', 'message_tags']) {
    const row = await d1.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").bind(table).first()
    assert.ok(row, `table ${table} exists`)
  }
})

await test('create conversations on the code surface; unknown surfaces rejected', async () => {
  const bad = await call('POST', '/api/conversations', { cookie: alice.cookie, body: { surface: 'terminal' } })
  assert.equal(bad.status, 400)
  const created = await call('POST', '/api/conversations', { cookie: alice.cookie, body: { surface: 'code' } })
  assert.equal(created.status, 201, created.text)
  assert.equal(created.data.conversation.surface, 'code')
  assert.equal(created.data.conversation.pinned, false)
  assert.equal(created.data.conversation.archived, false)
  convA = created.data.conversation.id
  convA2 = (await call('POST', '/api/conversations', { cookie: alice.cookie, body: { surface: 'chat' } })).data.conversation.id
  convB = (await call('POST', '/api/conversations', { cookie: bob.cookie, body: { surface: 'buffy' } })).data.conversation.id
  assert.ok(convA && convA2 && convB)
})

await test('history with seeded messages loads with gesture metadata defaults', async () => {
  m1 = await seedMessage(convA, alice.user.id, 'user', EXACT_ONE)
  m2 = await seedMessage(convA, alice.user.id, 'assistant', EXACT_TWO)
  m3 = await seedMessage(convA, alice.user.id, 'user', EXACT_THREE)
  m4 = await seedMessage(convA, alice.user.id, 'assistant', EXACT_FOUR)
  const res = await call('GET', `/api/conversations/${convA}`, { cookie: alice.cookie })
  assert.equal(res.status, 200)
  assert.equal(res.data.messages.length, 4)
  assert.deepEqual(res.data.messages.map((message) => message.id), [m1.id, m2.id, m3.id, m4.id])
  for (const message of res.data.messages) {
    assert.equal(message.bookmarked, false)
    assert.deepEqual(message.tags, [])
    assert.equal(message.deleted, undefined)
    assert.equal(message.editedAt, null)
  }
})

await test('no provider configured: send is refused with a clear code and nothing is saved', async () => {
  const key = env.OPENAI_API_KEY
  delete env.OPENAI_API_KEY
  const before = upstream.length
  const res = await call('POST', `/api/conversations/${convA}/messages`, { cookie: alice.cookie, body: { content: 'Hello?' } })
  env.OPENAI_API_KEY = key
  assert.equal(res.status, 409)
  assert.equal(res.data.code, 'provider_not_configured')
  assert.equal(upstream.length, before)
  const history = await call('GET', `/api/conversations/${convA}`, { cookie: alice.cookie })
  assert.equal(history.data.messages.length, 4)
})

await test('edit: own user message updates content + editedAt; AI replies and other users are refused', async () => {
  const edited = await call('PATCH', `/api/messages/${m1.id}`, { cookie: alice.cookie, body: { content: EXACT_ONE + ' (confirmed)' } })
  assert.equal(edited.status, 200, edited.text)
  assert.equal(edited.data.message.content, EXACT_ONE + ' (confirmed)')
  assert.ok(edited.data.message.editedAt > 0)

  const assistant = await call('PATCH', `/api/messages/${m2.id}`, { cookie: alice.cookie, body: { content: 'rewrite history' } })
  assert.equal(assistant.status, 403)

  const foreign = await call('PATCH', `/api/messages/${m1.id}`, { cookie: bob.cookie, body: { content: 'hijacked' } })
  assert.equal(foreign.status, 404)

  const empty = await call('PATCH', `/api/messages/${m1.id}`, { cookie: alice.cookie, body: { content: '   ' } })
  assert.equal(empty.status, 400)

  // Put the original text back so the reference assertions below read naturally.
  const restored = await call('PATCH', `/api/messages/${m1.id}`, { cookie: alice.cookie, body: { content: EXACT_ONE } })
  assert.equal(restored.data.message.content, EXACT_ONE)
  assert.ok(restored.data.message.editedAt > 0)
})

await test('bookmarks toggle and are idempotent; bookmarks from another user do nothing', async () => {
  const on = await call('POST', `/api/messages/${m1.id}/bookmark`, { cookie: alice.cookie, body: { bookmarked: true } })
  assert.equal(on.status, 200)
  assert.equal(on.data.bookmarked, true)
  await call('POST', `/api/messages/${m1.id}/bookmark`, { cookie: alice.cookie, body: { bookmarked: true } })
  const count = await d1.prepare('SELECT COUNT(*) AS n FROM message_bookmarks WHERE message_id = ?').bind(m1.id).first()
  assert.equal(count.n, 1)

  const foreign = await call('POST', `/api/messages/${m1.id}/bookmark`, { cookie: bob.cookie, body: { bookmarked: false } })
  assert.equal(foreign.status, 404)

  const bad = await call('POST', `/api/messages/${m1.id}/bookmark`, { cookie: alice.cookie, body: { bookmarked: 'yes' } })
  assert.equal(bad.status, 400)

  const loaded = await call('GET', `/api/conversations/${convA}`, { cookie: alice.cookie })
  assert.equal(loaded.data.messages.find((message) => message.id === m1.id).bookmarked, true)
  assert.equal(loaded.data.messages.find((message) => message.id === m2.id).bookmarked, false)
})

await test('tags: normalised, de-duplicated, capped at 8 and replace the previous list', async () => {
  const res = await call('POST', `/api/messages/${m1.id}/tags`, { cookie: alice.cookie, body: { tags: ['#Launch', 'launch', '  budget  ', '', 'plan'] } })
  assert.equal(res.status, 200, res.text)
  assert.deepEqual(res.data.tags, ['Launch', 'budget', 'plan'])

  const many = Array.from({ length: 12 }, (_, index) => `tag-${index + 1}`)
  const capped = await call('POST', `/api/messages/${m1.id}/tags`, { cookie: alice.cookie, body: { tags: many } })
  assert.equal(capped.data.tags.length, 8)

  const replaced = await call('POST', `/api/messages/${m1.id}/tags`, { cookie: alice.cookie, body: { tags: ['launch', 'cap'] } })
  assert.deepEqual(replaced.data.tags, ['launch', 'cap'])
  const rows = await d1.prepare('SELECT tag FROM message_tags WHERE message_id = ? ORDER BY created_at, rowid').bind(m1.id).all()
  assert.deepEqual(rows.results.map((row) => row.tag), ['launch', 'cap'])

  const foreign = await call('POST', `/api/messages/${m1.id}/tags`, { cookie: bob.cookie, body: { tags: ['nope'] } })
  assert.equal(foreign.status, 404)
  const bad = await call('POST', `/api/messages/${m1.id}/tags`, { cookie: alice.cookie, body: { tags: 'launch' } })
  assert.equal(bad.status, 400)
})

let sentUserMessageId = null
let sentAssistantMessageId = null

await test('send with two references: exact content, context and order reach the provider', async () => {
  const before = upstream.length
  const question = 'What exactly did I say about the budget cap, and how many people can come to the launch?'
  const res = await call('POST', `/api/conversations/${convA}/messages`, {
    cookie: alice.cookie,
    body: { content: question, model: 'auto', references: [m1.id, m3.id] },
  })
  assert.equal(res.status, 200, res.text)
  assert.equal(upstream.length, before + 1, 'exactly one provider request')

  const events = parseSse(res.text)
  const meta = events.find((event) => event.event === 'meta')?.data
  const done = events.find((event) => event.event === 'done')?.data
  assert.ok(meta?.userMessageId)
  assert.ok(done?.assistantMessageId)
  assert.equal(done.status, 'complete')
  assert.equal(done.error, null)
  assert.equal(events.filter((event) => event.event === 'delta').map((event) => event.data.text).join(''), replyText)
  sentUserMessageId = meta.userMessageId
  sentAssistantMessageId = done.assistantMessageId

  const payload = upstream.at(-1).body
  assert.equal(payload.stream, true)
  assert.equal(payload.messages[0].role, 'system')
  assert.ok(payload.messages[0].content.includes('Sable Code'), 'code surface brief')
  const current = payload.messages.at(-1)
  assert.equal(current.role, 'user')
  assert.ok(current.content.startsWith(question), 'user turn starts with the question')
  assert.ok(current.content.includes('explicitly referenced'), 'reference intro present')
  assert.ok(current.content.includes(`<referenced_message id="${m1.id}" role="user" author="Alice Example"`), 'first reference block')
  assert.ok(current.content.includes(`<referenced_message id="${m3.id}" role="user" author="Alice Example"`), 'second reference block')
  assert.ok(current.content.includes(EXACT_ONE), 'exact wording of the first reference')
  assert.ok(current.content.includes(EXACT_THREE), 'exact wording of the second reference')
  assert.ok(current.content.indexOf(m1.id) < current.content.indexOf(m3.id), 'references keep the order the user attached them')
  assert.ok(current.content.includes('Immediately after') && current.content.includes(EXACT_TWO), 'context after the first reference')
  assert.ok(current.content.includes('Immediately before'), 'context before the second reference')
  // The referenced messages are also part of older history; they must be labelled twice, not invented.
  assert.ok(payload.messages.length >= 2)
})

await test('sent message and reply are stored with a reference snapshot and reference rows', async () => {
  const res = await call('GET', `/api/conversations/${convA}`, { cookie: alice.cookie })
  const messages = res.data.messages
  const sent = messages.find((message) => message.id === sentUserMessageId)
  const reply = messages.find((message) => message.id === sentAssistantMessageId)
  assert.ok(sent && reply)
  assert.equal(sent.role, 'user')
  assert.equal(reply.content, replyText)
  assert.equal(reply.status, 'complete')
  assert.deepEqual(sent.meta.references.map((ref) => ref.id), [m1.id, m3.id])
  for (const ref of sent.meta.references) {
    assert.ok(ref.excerpt.length > 0)
    assert.equal(ref.author, 'Alice Example')
    assert.ok(ref.createdAt > 0)
  }
  assert.ok(sent.meta.references[0].excerpt.startsWith('Set the launch date to 14 March.'))
  const rows = await d1.prepare('SELECT message_id, referenced_message_id FROM message_references WHERE user_id = ? ORDER BY rowid').bind(alice.user.id).all()
  assert.deepEqual(rows.results.map((row) => [row.message_id, row.referenced_message_id]), [[sentUserMessageId, m1.id], [sentUserMessageId, m3.id]])
  assert.equal(res.data.conversation.title.startsWith('What exactly did I say about the budget cap'), true, 'title derived from the first message')
})

await test('a follow-up without explicit references still works and appends to history', async () => {
  const res = await call('POST', `/api/conversations/${convA}/messages`, { cookie: alice.cookie, body: { content: 'Thanks. Summarise that in one line.', model: 'auto' } })
  assert.equal(res.status, 200)
  const payload = upstream.at(-1).body
  const roles = payload.messages.map((message) => message.role)
  assert.deepEqual(roles.slice(0, 2), ['system', 'user'])
  assert.ok(payload.messages.some((message) => message.role === 'assistant' && message.content === replyText), 'previous reply is history')
  assert.ok(!payload.messages.at(-1).content.includes('explicitly referenced'), 'no reference intro without references')
})

await test('referencing more than five messages or malformed ids is rejected before any provider call', async () => {
  const before = upstream.length
  const six = Array.from({ length: 6 }, (_, index) => `msg-${index}`)
  const tooMany = await call('POST', `/api/conversations/${convA}/messages`, { cookie: alice.cookie, body: { content: 'hi', references: six } })
  assert.equal(tooMany.status, 400)
  const malformed = await call('POST', `/api/conversations/${convA}/messages`, { cookie: alice.cookie, body: { content: 'hi', references: [42] } })
  assert.equal(malformed.status, 400)
  const notList = await call('POST', `/api/conversations/${convA}/messages`, { cookie: alice.cookie, body: { content: 'hi', references: m1.id } })
  assert.equal(notList.status, 400)
  assert.equal(upstream.length, before)
})

await test('delete message: tombstoned, content cleared, tags/bookmarks removed, edit refused', async () => {
  const res = await call('DELETE', `/api/messages/${m3.id}`, { cookie: alice.cookie })
  assert.equal(res.status, 200)
  const row = await d1.prepare('SELECT * FROM messages WHERE id = ?').bind(m3.id).first()
  assert.equal(row.content, '')
  assert.equal(row.status, 'deleted')
  assert.ok(row.deleted_at > 0)

  const loaded = await call('GET', `/api/conversations/${convA}`, { cookie: alice.cookie })
  const tomb = loaded.data.messages.find((message) => message.id === m3.id)
  assert.equal(tomb.deleted, true)
  assert.equal(tomb.content, undefined)
  assert.equal(loaded.data.messages.length, 8, 'tombstone row stays in the list for references')

  const edit = await call('PATCH', `/api/messages/${m3.id}`, { cookie: alice.cookie, body: { content: 'back from the dead' } })
  assert.equal(edit.status, 409)
  const bookmark = await call('POST', `/api/messages/${m3.id}/bookmark`, { cookie: alice.cookie, body: { bookmarked: true } })
  assert.equal(bookmark.status, 409)
  const tag = await call('POST', `/api/messages/${m3.id}/tags`, { cookie: alice.cookie, body: { tags: ['x'] } })
  assert.equal(tag.status, 409)

  const foreign = await call('DELETE', `/api/messages/${m1.id}`, { cookie: bob.cookie })
  assert.equal(foreign.status, 404)
})

await test('referencing a deleted or missing message fails with 409 and names what is unavailable', async () => {
  const before = upstream.length
  const deleted = await call('POST', `/api/conversations/${convA}/messages`, { cookie: alice.cookie, body: { content: 'Quote it again', references: [m1.id, m3.id] } })
  assert.equal(deleted.status, 409)
  assert.equal(deleted.data.code, 'reference_unavailable')
  assert.deepEqual(deleted.data.missing, [{ id: m3.id, reason: 'deleted' }])

  const missing = await call('POST', `/api/conversations/${convA}/messages`, { cookie: alice.cookie, body: { content: 'Quote it again', references: ['no-such-message'] } })
  assert.equal(missing.status, 409)
  assert.deepEqual(missing.data.missing, [{ id: 'no-such-message', reason: 'not_found' }])

  // The snapshot on the earlier sent message still lists the now-deleted reference so the UI can flag it.
  const loaded = await call('GET', `/api/conversations/${convA}`, { cookie: alice.cookie })
  const sent = loaded.data.messages.find((message) => message.id === sentUserMessageId)
  assert.deepEqual(sent.meta.references.map((ref) => ref.id), [m1.id, m3.id])
  assert.equal(upstream.length, before, 'no provider call was made')
})

await test('references are scoped to the same user and the same conversation', async () => {
  const bobMessage = await seedMessage(convB, bob.user.id, 'user', 'Bob private note: the password is not in this message.')
  const otherConv = await seedMessage(convA2, alice.user.id, 'user', 'Alice note in a different conversation.')

  const crossUser = await call('POST', `/api/conversations/${convA}/messages`, { cookie: alice.cookie, body: { content: 'quote bob', references: [bobMessage.id] } })
  assert.equal(crossUser.status, 409)
  assert.deepEqual(crossUser.data.missing, [{ id: bobMessage.id, reason: 'not_found' }])

  const crossConversation = await call('POST', `/api/conversations/${convA}/messages`, { cookie: alice.cookie, body: { content: 'quote other', references: [otherConv.id] } })
  assert.equal(crossConversation.status, 409)
  assert.deepEqual(crossConversation.data.missing, [{ id: otherConv.id, reason: 'not_found' }])

  // Bob cannot read, rename, delete, restore or export Alice's conversation, nor read her messages.
  for (const [method, path, body] of [
    ['GET', `/api/conversations/${convA}`],
    ['GET', `/api/conversations/${convA}/transcript`],
    ['PATCH', `/api/conversations/${convA}`, { title: 'Bob was here' }],
    ['DELETE', `/api/conversations/${convA}`],
    ['POST', `/api/conversations/${convA}/restore`],
    ['POST', `/api/conversations/${convA}/messages`, { content: 'inject' }],
    ['POST', `/api/messages/${m1.id}/bookmark`, { bookmarked: true }],
    ['DELETE', `/api/messages/${m1.id}`],
  ]) {
    const res = await call(method, path, { cookie: bob.cookie, body })
    assert.equal(res.status, 404, `${method} ${path} should be 404 for another user (got ${res.status})`)
  }
  // Bob's own list never mentions Alice's conversations.
  const list = await call('GET', '/api/conversations', { cookie: bob.cookie })
  assert.deepEqual(list.data.conversations.map((item) => item.id), [convB])
})

await test('transcript export contains the title, every live message, edit/delete state and reference notes', async () => {
  const res = await call('GET', `/api/conversations/${convA}/transcript`, { cookie: alice.cookie })
  assert.equal(res.status, 200)
  assert.equal(res.data.id, convA)
  const text = res.data.transcript
  assert.ok(text.startsWith(res.data.title))
  assert.ok(text.includes(EXACT_ONE))
  // The deleted message is no longer exported as a message of its own. Its words
  // survive only inside the reply note of the message that quoted it before it was deleted.
  assert.ok(!text.split('\n').includes(EXACT_THREE), 'deleted message is not exported as a message')
  const headers = text.split('\n').filter((line) => line.startsWith('Alice Example · ') || line.startsWith('Sable Code · '))
  assert.equal(headers.length, res.data.messageCount, 'one author header per live message, none for the tombstone')
  assert.ok(text.includes('Thanks. Summarise that in one line.'))
  assert.ok(text.includes('↪ In reply to Alice Example'))
  assert.ok(text.includes('· edited'), 'edited marker on the edited message')
  assert.ok(text.includes(replyText))
  assert.equal(res.data.messageCount, 7, 'live messages: m1, m2, m4, sent user, reply, follow-up and its reply')
})

await test('pin, archive, rename and list ordering', async () => {
  const title = 'Launch budget and invite list'
  const renamed = await call('PATCH', `/api/conversations/${convA}`, { cookie: alice.cookie, body: { title: `  ${title}  ` } })
  assert.equal(renamed.status, 200)
  assert.equal(renamed.data.conversation.title, title)

  const blank = await call('PATCH', `/api/conversations/${convA}`, { cookie: alice.cookie, body: { title: '   ' } })
  assert.equal(blank.status, 400)

  // Sending a message to convA2 makes it the most recently updated conversation
  // for Alice; pinning convA then moves convA above it.
  const fresher = await call('POST', `/api/conversations/${convA2}/messages`, { cookie: alice.cookie, body: { content: 'Newest note in the second conversation.', model: 'auto' } })
  assert.equal(fresher.status, 200, fresher.text)
  await call('PATCH', `/api/conversations/${convA2}`, { cookie: alice.cookie, body: { title: 'Second conversation' } })
  let list = await call('GET', '/api/conversations', { cookie: alice.cookie })
  assert.equal(list.data.conversations[0].id, convA2, 'most recent first before pinning')

  const pinned = await call('PATCH', `/api/conversations/${convA}`, { cookie: alice.cookie, body: { pinned: true } })
  assert.equal(pinned.data.conversation.pinned, true)
  list = await call('GET', '/api/conversations', { cookie: alice.cookie })
  assert.equal(list.data.conversations[0].id, convA, 'pinned conversation comes first')
  assert.equal(list.data.conversations[0].pinned, true)
  const item = list.data.conversations[0]
  assert.equal(item.messageCount, 7)
  assert.ok(item.snippet.includes('Thanks. Summarise'), 'snippet is the latest user message')

  const archived = await call('PATCH', `/api/conversations/${convA}`, { cookie: alice.cookie, body: { archived: true } })
  assert.equal(archived.data.conversation.archived, true)
  assert.equal(archived.data.conversation.pinned, false, 'archiving clears the pin')
  list = await call('GET', '/api/conversations', { cookie: alice.cookie })
  assert.equal(list.data.conversations.find((entry) => entry.id === convA).archived, true)

  // Sending a message brings an archived conversation back into the active list.
  const revived = await call('POST', `/api/conversations/${convA}/messages`, { cookie: alice.cookie, body: { content: 'One more thing while archived.', model: 'auto' } })
  assert.equal(revived.status, 200, revived.text)
  const reloaded = await call('GET', `/api/conversations/${convA}`, { cookie: alice.cookie })
  assert.equal(reloaded.data.conversation.archived, false)
  assert.equal(reloaded.data.conversation.title, title, 'an existing title is kept')
})

let deletedAt = 0
await test('soft delete hides the conversation; restore within the grace period brings everything back', async () => {
  const before = upstream.length
  const removed = await call('DELETE', `/api/conversations/${convA}`, { cookie: alice.cookie })
  assert.equal(removed.status, 200)
  assert.equal(removed.data.ok, true)
  assert.ok(removed.data.undoUntil - removed.data.deletedAt >= 9 * 60 * 1000, 'ten minute undo window')
  deletedAt = removed.data.deletedAt

  let list = await call('GET', '/api/conversations', { cookie: alice.cookie })
  assert.equal(list.data.conversations.some((entry) => entry.id === convA), false)
  const gone = await call('GET', `/api/conversations/${convA}`, { cookie: alice.cookie })
  assert.equal(gone.status, 404)
  const sendGone = await call('POST', `/api/conversations/${convA}/messages`, { cookie: alice.cookie, body: { content: 'still there?' } })
  assert.equal(sendGone.status, 404)
  assert.equal(upstream.length, before)

  const restored = await call('POST', `/api/conversations/${convA}/restore`, { cookie: alice.cookie })
  assert.equal(restored.status, 200, restored.text)
  assert.equal(restored.data.conversation.id, convA)
  assert.equal(restored.data.conversation.archived, false)
  const back = await call('GET', `/api/conversations/${convA}`, { cookie: alice.cookie })
  assert.equal(back.status, 200)
  assert.equal(back.data.messages.length, 10, 'all live messages plus tombstones are intact')
  assert.equal(back.data.conversation.title, 'Launch budget and invite list')
  list = await call('GET', '/api/conversations', { cookie: alice.cookie })
  assert.ok(list.data.conversations.some((entry) => entry.id === convA))
})

await test('restore is refused after the grace period; purge removes messages and gesture tables', async () => {
  const removed = await call('DELETE', `/api/conversations/${convA}`, { cookie: alice.cookie })
  assert.equal(removed.status, 200)
  // Pretend the undo window has passed.
  await d1.prepare('UPDATE conversations SET deleted_at = ? WHERE id = ?').bind(deletedAt - 11 * 60 * 1000, convA).run()
  const late = await call('POST', `/api/conversations/${convA}/restore`, { cookie: alice.cookie })
  assert.equal(late.status, 410)

  // Listing conversations lazily purges anything past the window.
  const list = await call('GET', '/api/conversations', { cookie: alice.cookie })
  assert.equal(list.data.conversations.some((entry) => entry.id === convA), false)
  for (const [table, column] of [['messages', 'conversation_id'], ['message_references', 'conversation_id'], ['message_tags', 'conversation_id'], ['message_bookmarks', 'conversation_id'], ['conversations', 'id']]) {
    const row = await d1.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).bind(convA).first()
    assert.equal(row.n, 0, `${table} rows purged`)
  }
  // The other conversation still works.
  const other = await call('GET', `/api/conversations/${convA2}`, { cookie: alice.cookie })
  assert.equal(other.status, 200)
  assert.equal(other.data.messages.length, 3, 'seeded note + one exchange in the untouched conversation')
})

await test('projects: link, counts, overview, duplicate, archive, delete and ownership', async () => {
  const created = await call('POST', '/api/projects', { cookie: alice.cookie, body: { name: 'Launch', description: 'Everything for the March launch.' } })
  assert.equal(created.status, 201, created.text)
  const projectId = created.data.project.id

  const linked = await call('PATCH', `/api/conversations/${convA2}`, { cookie: alice.cookie, body: { projectId } })
  assert.equal(linked.status, 200, linked.text)
  assert.equal(linked.data.conversation.projectId, projectId)
  const badLink = await call('PATCH', `/api/conversations/${convA2}`, { cookie: alice.cookie, body: { projectId: 'no-such-project' } })
  assert.equal(badLink.status, 404)

  const list = await call('GET', '/api/projects', { cookie: alice.cookie })
  assert.equal(list.status, 200)
  assert.equal(list.data.projects.length, 1)
  assert.equal(list.data.projects[0].conversationCount, 1)
  assert.equal(list.data.projects[0].name, 'Launch')

  const detail = await call('GET', `/api/projects/${projectId}`, { cookie: alice.cookie })
  assert.equal(detail.status, 200, detail.text)
  assert.equal(detail.data.project.conversationCount, 1)
  assert.equal(detail.data.conversations.length, 1)
  assert.equal(detail.data.conversations[0].id, convA2)
  assert.equal(detail.data.conversations[0].surface, 'chat')
  assert.equal(detail.data.conversations[0].messageCount, 3)

  // The soft-deleted conversation was purged above, so it is not counted or copied anywhere.
  const overview = await call('GET', '/api/overview', { cookie: alice.cookie })
  assert.equal(overview.status, 200, overview.text)
  assert.equal(overview.data.overview.projects, 1)
  assert.equal(overview.data.overview.conversations, 1)
  assert.equal(overview.data.overview.assistantMessages, 1)
  assert.ok(overview.data.overview.providerCalls >= 4, 'usage events recorded for each provider call')

  const duplicated = await call('POST', `/api/projects/${projectId}/duplicate`, { cookie: alice.cookie })
  assert.equal(duplicated.status, 201, duplicated.text)
  assert.equal(duplicated.data.copiedConversations, 1)
  assert.equal(duplicated.data.copiedMessages, 3)
  assert.equal(duplicated.data.project.name, 'Launch (copy)')
  const copyDetail = await call('GET', `/api/projects/${duplicated.data.project.id}`, { cookie: alice.cookie })
  assert.equal(copyDetail.data.conversations.length, 1)
  assert.equal(copyDetail.data.conversations[0].messageCount, 3)
  assert.notEqual(copyDetail.data.conversations[0].id, convA2)

  const archivedProject = await call('PATCH', `/api/projects/${projectId}`, { cookie: alice.cookie, body: { status: 'archived' } })
  assert.equal(archivedProject.status, 200)
  assert.equal(archivedProject.data.project.status, 'archived')
  const badStatus = await call('PATCH', `/api/projects/${projectId}`, { cookie: alice.cookie, body: { status: 'deleted' } })
  assert.equal(badStatus.status, 400)

  // Bob cannot see, rename, duplicate or delete Alice's project.
  for (const [method, path, body] of [
    ['GET', `/api/projects/${projectId}`],
    ['PATCH', `/api/projects/${projectId}`, { name: 'Bob was here' }],
    ['POST', `/api/projects/${projectId}/duplicate`],
    ['DELETE', `/api/projects/${projectId}`],
  ]) {
    const res = await call(method, path, { cookie: bob.cookie, body })
    assert.equal(res.status, 404, `${method} ${path} should be 404 for another user (got ${res.status})`)
  }

  const removed = await call('DELETE', `/api/projects/${projectId}`, { cookie: alice.cookie })
  assert.equal(removed.status, 200)
  assert.equal((await call('GET', `/api/projects/${projectId}`, { cookie: alice.cookie })).status, 404)
  // Conversations survive their project being deleted, just without the link.
  const orphan = await call('GET', `/api/conversations/${convA2}`, { cookie: alice.cookie })
  assert.equal(orphan.status, 200)
  assert.equal(orphan.data.conversation.projectId, null)
  assert.equal(orphan.data.messages.length, 3)
})

await test('unauthenticated and cross-site requests are blocked', async () => {
  const anonymous = await call('GET', '/api/conversations')
  assert.equal(anonymous.status, 401)

  const request = new Request(`${ORIGIN}/api/conversations`, { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json', Cookie: alice.cookie }, body: '{}' })
  const response = await worker.fetch(request, env, { waitUntil() {} })
  assert.equal(response.status, 403)

  const site = new Request(`${ORIGIN}/api/conversations`, { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json', Cookie: alice.cookie }, body: '{}' })
  const siteResponse = await worker.fetch(site, env, { waitUntil() {} })
  assert.equal(siteResponse.status, 403)
})

await test('security headers cover HTML pages, assets and API responses; unknown paths return a real 404', async () => {
  const page = '<!doctype html><html><head><title>t</title></head><body>ok</body></html>'
  const assets = {
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (path === '/' || path === '/index.html' || path === '/docs/') return new Response(page, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      if (path === '/404.html') return new Response(page, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      return new Response('missing', { status: 404 })
    },
  }
  const htmlEnv = { ...env, ASSETS: assets }

  const home = await worker.fetch(new Request(`${ORIGIN}/`, { headers: { Accept: 'text/html' } }), htmlEnv, { waitUntil() {} })
  assert.equal(home.status, 200)
  assert.equal(home.headers.get('strict-transport-security'), 'max-age=31536000')
  assert.equal(home.headers.get('cross-origin-opener-policy'), 'same-origin')
  assert.equal(home.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(home.headers.get('x-frame-options'), 'DENY')
  const csp = home.headers.get('content-security-policy') || ''
  for (const directive of ["default-src 'self'", "script-src 'self' blob:;", "style-src 'self'", "connect-src 'self'", "frame-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "worker-src 'self'", "object-src 'none'"]) {
    assert.ok(csp.includes(directive), `CSP includes ${directive}`)
  }
  // The workbench runs draft code by importing a blob module inside a same-origin
  // worker (blob: for scripts only), and the Sites builder frames same-origin
  // previews only (frame-src 'self'). Sable's own pages never allow eval or inline.
  assert.ok(!csp.includes('unsafe-eval'), 'CSP never allows eval')
  assert.ok(!csp.includes('unsafe-inline'), 'CSP never allows inline scripts or styles')
  assert.ok(!/frame-src[^;]*blob:/.test(csp), 'frames are same-origin only, never blob:')
  // blob: is allowed in exactly two places: draft modules in the workbench
  // (script-src) and object URLs for video/audio the user picks from their own
  // device in the clip editor (media-src). Nothing else may load from blob:.
  assert.equal(csp.split('blob:').length - 1, 2, 'blob: appears in exactly two directives')
  assert.match(csp, /script-src[^;]*blob:/, 'blob: is allowed for workbench scripts')
  assert.match(csp, /media-src 'self' blob:;/, 'blob: is allowed for media so the clip editor can play device files')
  assert.ok(!/connect-src[^;]*blob:/.test(csp), 'fetch/XHR stay same-origin only')
  assert.ok(csp.includes("worker-src 'self'") && !/worker-src[^;]*blob:/.test(csp), 'workers are same-origin only')

  const trailing = await worker.fetch(new Request(`${ORIGIN}/docs/`), htmlEnv, { waitUntil() {} })
  assert.equal(trailing.status, 200, 'trailing-slash route serves the SPA')

  const missing = await worker.fetch(new Request(`${ORIGIN}/nope`), htmlEnv, { waitUntil() {} })
  assert.equal(missing.status, 404, 'unknown path returns HTTP 404')
  assert.ok((await missing.text()).includes('<!doctype html>'), 'unknown path still shows the custom 404 page')

  const api = await worker.fetch(new Request(`${ORIGIN}/api/auth/session`), env, { waitUntil() {} })
  assert.equal(api.status, 200)
  assert.equal(api.headers.get('strict-transport-security'), 'max-age=31536000')
  assert.equal(api.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.equal(api.headers.get('cache-control'), 'no-store')
})

await test('sign-up replies identically for new and existing addresses and changes nothing for an existing account', async () => {
  const before = upstream.length
  const fresh = await registration('Dave Example', 'dave@example.test', PASSWORD, 'ip-dave')
  const existing = await registration('Someone Else', 'alice@example.test', 'Another quiet meadow 77!', 'ip-alice-dup')
  assert.equal(fresh.status, 202)
  assert.equal(existing.status, 202)
  assert.equal(existing.text, fresh.text, 'existing and new addresses get byte-identical replies')
  assert.equal(existing.headers.get('set-cookie'), null)
  assert.deepEqual(Object.keys(existing.data).sort(), Object.keys(fresh.data).sort())

  // Exactly one email each: dave gets a confirmation link, alice is told she already has an account.
  const sent = upstream.slice(before).filter((item) => item.url === MAIL_URL)
  assert.equal(sent.length, 2, 'one email per sign-up attempt')
  const toDave = sent.find((item) => item.body.to.includes('dave@example.test'))
  const toAlice = sent.find((item) => item.body.to.includes('alice@example.test'))
  assert.match(toDave.body.text, /\/verify-email\?token=/)
  assert.match(toAlice.body.subject, /already|tried to sign up/i)
  assert.ok(!/\/verify-email\?token=/.test(toAlice.body.text), 'the existing account is not sent a verification link')

  // Alice's original password still works, the one typed into the duplicate sign-up does not.
  assert.equal((await call('POST', '/api/auth/login', { ip: 'ip-alice-dup', body: { email: 'alice@example.test', password: 'Another quiet meadow 77!' } })).status, 401)
  const stillWorks = await call('POST', '/api/auth/login', { ip: 'ip-alice-dup', body: { email: 'alice@example.test', password: PASSWORD } })
  assert.equal(stillWorks.status, 200, 'the existing account keeps its password')
  assert.equal(stillWorks.data.user.displayName, 'Alice Example', 'the existing display name is unchanged')

  // Dave is not signed in until he opens the link.
  assert.equal((await call('POST', '/api/auth/login', { ip: 'ip-dave', body: { email: 'dave@example.test', password: PASSWORD } })).status, 403)
  const daveToken = tokenFromLastEmail('dave@example.test', '/verify-email')
  const daveVerified = await call('POST', '/api/auth/verify-email', { ip: 'ip-dave', body: { token: daveToken } })
  assert.equal(daveVerified.status, 200)
  assert.equal(daveVerified.data.user.email, 'dave@example.test')
  assert.equal((await call('POST', '/api/auth/verify-email', { ip: 'ip-dave', body: { token: daveToken } })).status, 400, 'a confirmation link works once')
})

await test('an unconfirmed sign-up is replaced by a later attempt and its old link stops working', async () => {
  const first = await registration('Erin First', 'erin@example.test', PASSWORD, 'ip-erin-1')
  assert.equal(first.status, 202)
  const firstToken = tokenFromLastEmail('erin@example.test', '/verify-email')
  const second = await registration('Erin Second', 'erin@example.test', 'Second quiet meadow 88!', 'ip-erin-2')
  assert.equal(second.status, 202)
  assert.equal(second.text, first.text)
  const secondToken = tokenFromLastEmail('erin@example.test', '/verify-email')
  assert.notEqual(secondToken, firstToken)

  assert.equal((await call('POST', '/api/auth/verify-email', { ip: 'ip-erin-1', body: { token: firstToken } })).status, 400, 'the superseded link is rejected')
  assert.equal((await call('POST', '/api/auth/verify-email', { ip: 'ip-erin-2', body: { token: secondToken } })).status, 200)
  assert.equal((await call('POST', '/api/auth/login', { ip: 'ip-erin-2', body: { email: 'erin@example.test', password: PASSWORD } })).status, 401, 'the first password is gone')
  const login = await call('POST', '/api/auth/login', { ip: 'ip-erin-2', body: { email: 'erin@example.test', password: 'Second quiet meadow 88!' } })
  assert.equal(login.status, 200)
  assert.equal(login.data.user.displayName, 'Erin Second')
})

await test('sign-in says "unconfirmed" only after the correct password, and expired links are refused', async () => {
  const unconfirmed = await registration('Frank Example', 'frank@example.test', PASSWORD, 'ip-frank')
  assert.equal(unconfirmed.status, 202)
  const wrong = await call('POST', '/api/auth/login', { ip: 'ip-frank', body: { email: 'frank@example.test', password: 'Not the right phrase 11!' } })
  assert.equal(wrong.status, 401, 'a wrong password never reveals account state')
  const right = await call('POST', '/api/auth/login', { ip: 'ip-frank', body: { email: 'frank@example.test', password: PASSWORD } })
  assert.equal(right.status, 403)
  assert.equal(right.data.code, 'email_unverified')
  assert.equal(right.headers.get('set-cookie'), null, 'no session before confirmation')

  const token = tokenFromLastEmail('frank@example.test', '/verify-email')
  const id = await d1.prepare('SELECT id FROM email_tokens WHERE purpose = ?').bind('verify').all()
    .then(({ results }) => results.map((row) => row.id))
  assert.ok(id.length > 0)
  await d1.prepare('UPDATE email_tokens SET expires_at = ? WHERE purpose = ?').bind(Date.now() - 1000, 'verify').run()
  const expired = await call('POST', '/api/auth/verify-email', { ip: 'ip-frank', body: { token } })
  assert.equal(expired.status, 400, 'an expired link is refused')
  assert.equal(expired.data.code, 'token_invalid')
  assert.equal((await call('POST', '/api/auth/login', { ip: 'ip-frank', body: { email: 'frank@example.test', password: PASSWORD } })).status, 403, 'the account stays unconfirmed')

  // A fresh link still works afterwards.
  const resend = await call('POST', '/api/auth/resend-verification', { ip: 'ip-frank', body: { email: 'frank@example.test' } })
  assert.equal(resend.status, 202)
  const freshToken = tokenFromLastEmail('frank@example.test', '/verify-email')
  assert.notEqual(freshToken, token)
  assert.equal((await call('POST', '/api/auth/verify-email', { ip: 'ip-frank', body: { token: freshToken } })).status, 200)
})

await test('resend-verification replies identically for unknown, unconfirmed and confirmed addresses', async () => {
  const unknown = await call('POST', '/api/auth/resend-verification', { ip: 'ip-resend-a', body: { email: 'nobody-here@example.test' } })
  const confirmed = await call('POST', '/api/auth/resend-verification', { ip: 'ip-resend-b', body: { email: 'dave@example.test' } })
  assert.equal(unknown.status, 202)
  assert.equal(confirmed.status, 202)
  assert.equal(unknown.text, confirmed.text, 'the reply reveals nothing about the address')
  assert.equal(emailsTo('nobody-here@example.test').length, 0, 'nothing is sent to an unknown address')
  assert.equal(emailsTo('dave@example.test').length, 2, 'the confirmed account is told someone asked')
})

await test('email links: a deletion link cannot confirm an email, and a password change cancels a pending deletion', async () => {
  const heidi = await register('Heidi Example', 'heidi@example.test', { ip: 'ip-heidi' })
  const request = await call('POST', '/api/auth/account/delete-request', { ip: 'ip-heidi', cookie: heidi.cookie, body: { password: PASSWORD } })
  assert.equal(request.status, 202, request.text)
  const deleteToken = tokenFromLastEmail('heidi@example.test', '/confirm-deletion')
  assert.ok(deleteToken, 'the deletion email carries a link')

  const crossPurpose = await call('POST', '/api/auth/verify-email', { ip: 'ip-heidi', body: { token: deleteToken } })
  assert.equal(crossPurpose.status, 400, 'a deletion token is not accepted as an email-confirmation token')

  const changed = await call('POST', '/api/auth/password', { ip: 'ip-heidi', cookie: heidi.cookie, body: { currentPassword: PASSWORD, newPassword: 'Brand new quiet meadow 99!' } })
  assert.equal(changed.status, 200, changed.text)
  const newCookie = cookieFrom(changed)
  const afterChange = await call('POST', '/api/auth/account/confirm-deletion', { ip: 'ip-heidi', body: { token: deleteToken } })
  assert.equal(afterChange.status, 400, 'the pending deletion link was cancelled by the password change')
  assert.equal((await call('GET', '/api/auth/session', { cookie: newCookie })).data.user.email, 'heidi@example.test', 'the account still exists')

  // A token requested with the new password works, but only through the confirm endpoint.
  const fresh = await call('POST', '/api/auth/account/delete-request', { ip: 'ip-heidi', cookie: newCookie, body: { password: 'Brand new quiet meadow 99!' } })
  assert.equal(fresh.status, 202)
  const freshToken = tokenFromLastEmail('heidi@example.test', '/confirm-deletion')
  assert.equal((await call('POST', '/api/auth/account/confirm-deletion', { ip: 'ip-heidi', body: { token: freshToken } })).status, 200)
  assert.equal((await call('POST', '/api/auth/account/confirm-deletion', { ip: 'ip-heidi', body: { token: freshToken } })).status, 400, 'a deletion link works once')
})

await test('account deletion needs the emailed link: the request alone deletes nothing', async () => {
  const carol = await register('Carol Example', 'carol@example.test', { ip: 'ip-carol' })
  const id = carol.user.id
  assert.equal((await call('PATCH', '/api/preferences', { ip: 'ip-carol', cookie: carol.cookie, body: { theme: 'dark' } })).status, 200)
  const project = await call('POST', '/api/projects', { ip: 'ip-carol', cookie: carol.cookie, body: { name: 'Carol project' } })
  assert.equal(project.status, 201)
  const conv = await call('POST', '/api/conversations', { ip: 'ip-carol', cookie: carol.cookie, body: { surface: 'chat', title: 'Carol thread' } })
  assert.equal(conv.status, 201)
  await seedMessage(conv.data.conversation.id, id, 'user', 'Carol private note')
  // A connected integration and a pending OAuth attempt must go with the account too.
  await d1.prepare(
    `INSERT INTO integrations (id, user_id, provider, account, scopes, access_enc, refresh_enc, expires_at, connected_at, last_used_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind('integration-carol', id, 'gmail', 'carol@gmail.example', 'gmail.readonly', 'v1.Y2Fyb2w.Y2Fyb2w', null, null, Date.now(), null).run()
  await d1.prepare('INSERT INTO integration_states (id, user_id, provider, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, ?, NULL)')
    .bind('state-carol', id, 'github', Date.now(), Date.now() + 600_000).run()
  // A saved Code workbench draft must be deleted with the account too.
  await d1.prepare('INSERT INTO code_drafts (user_id, content, updated_at) VALUES (?, ?, ?)').bind(id, 'console.log(1)', Date.now()).run()
  // A published site (and its public link) must go with the account as well.
  await d1.prepare(
    `INSERT INTO sites (id, user_id, name, html, css, js, template, slug, published_at, published_name, published_html, published_css, published_js, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind('site-carol', id, 'Carol site', '<h1>Carol</h1>', 'body{}', '', 'blank', 'carolsite1234', Date.now(), 'Carol site', '<h1>Carol</h1>', 'body{}', '', Date.now(), Date.now()).run()

  const counters = () => d1.prepare("SELECT COUNT(*) AS n FROM rate_limits WHERE key LIKE '%:' || ?").bind(id).first()
  const usersRow = () => d1.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').bind(id).first()
  assert.ok((await counters()).n >= 2, 'per-user rate-limit counters exist before deletion')

  const wrong = await call('POST', '/api/auth/account/delete-request', { ip: 'ip-carol', cookie: carol.cookie, body: { password: 'not the password at all' } })
  assert.equal(wrong.status, 400, 'the deletion request needs the right password')
  assert.equal(emailsTo('carol@example.test').filter((item) => /delete/i.test(item.body.subject)).length, 0, 'no link is emailed for a wrong password')

  const requested = await call('POST', '/api/auth/account/delete-request', { ip: 'ip-carol', cookie: carol.cookie, body: { password: PASSWORD } })
  assert.equal(requested.status, 202, requested.text)
  assert.equal(requested.data.expiresInMinutes, 30)
  const deleteToken = tokenFromLastEmail('carol@example.test', '/confirm-deletion')
  assert.ok(deleteToken)

  // Nothing is gone yet: the account, its data and its session are intact.
  assert.equal((await usersRow()).n, 1, 'requesting deletion does not delete the account')
  assert.equal((await call('GET', '/api/conversations', { ip: 'ip-carol', cookie: carol.cookie })).status, 200, 'the session still works before confirmation')
  assert.equal((await d1.prepare('SELECT COUNT(*) AS n FROM messages WHERE user_id = ?').bind(id).first()).n, 1)

  assert.equal((await call('POST', '/api/auth/account/confirm-deletion', { ip: 'ip-carol', body: { token: 'not-a-real-token-but-long-enough' } })).status, 400)
  assert.equal((await usersRow()).n, 1, 'an invalid token deletes nothing')

  const removed = await call('POST', '/api/auth/account/confirm-deletion', { ip: 'ip-carol', body: { token: deleteToken } })
  assert.equal(removed.status, 200, removed.text)
  assert.equal(removed.data.email, 'carol@example.test')
  assert.match(removed.headers.get('set-cookie') || '', /sable_session=;.*Max-Age=0/)

  for (const table of ['users', 'sessions', 'user_preferences', 'projects', 'conversations', 'messages', 'usage_events', 'audit_logs', 'message_references', 'message_bookmarks', 'message_tags', 'email_tokens', 'integrations', 'integration_states', 'code_drafts', 'sites']) {
    const column = table === 'users' ? 'id' : 'user_id'
    const row = await d1.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).bind(id).first()
    assert.equal(row.n, 0, `${table} has no rows for the deleted account`)
  }
  assert.equal((await counters()).n, 0, 'per-user rate-limit counters are removed with the account')
  assert.equal((await call('POST', '/api/auth/account/confirm-deletion', { ip: 'ip-carol', body: { token: deleteToken } })).status, 400, 'the deletion link cannot be replayed')
  assert.equal((await call('GET', '/sites/carolsite1234')).status, 404, 'a deleted account’s published link stops working')
  const login = await call('POST', '/api/auth/login', { ip: 'ip-carol', body: { email: 'carol@example.test', password: PASSWORD } })
  assert.equal(login.status, 401, 'the deleted account can no longer sign in')
  assert.equal((await call('GET', '/api/conversations', { cookie: carol.cookie })).status, 401, 'the old session cookie no longer works')
})

await test('legacy accounts are grandfathered as confirmed exactly once', async () => {
  const legacy = createD1()
  await legacy.prepare(
    `CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, password_salt TEXT NOT NULL,
     display_name TEXT NOT NULL, age_confirmed INTEGER NOT NULL DEFAULT 0, terms_accepted_at INTEGER, created_at INTEGER NOT NULL,
     last_login_at INTEGER, failed_attempts INTEGER NOT NULL DEFAULT 0, locked_until INTEGER)`,
  ).run()
  await legacy.prepare(
    'INSERT INTO users (id, email, password_hash, password_salt, display_name, age_confirmed, terms_accepted_at, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
  ).bind('legacy-user', 'old@example.test', 'x', 'y', 'Old Account', 1000, 1000).run()
  const legacyEnv = { ...env, DB: legacy }

  // The upgrade path: schema creation, column additions and grandfathering.
  // (The worker's own ensureSchema is cached for the main test database, so the
  // uncached migrateDatabase entry point is used to upgrade this second one.)
  await migrateDatabase(legacyEnv)
  await migrateDatabase(legacyEnv) // idempotent on a second run
  const old = await legacy.prepare('SELECT email_verified, email_verified_at FROM users WHERE id = ?').bind('legacy-user').first()
  assert.equal(old.email_verified, 1, 'a pre-existing account is treated as confirmed')
  assert.equal(old.email_verified_at, 1000)
  const marker = await legacy.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').bind('email_verified_grandfathered').first()
  assert.equal(marker.n, 1, 'the migration is recorded')

  const reg = await worker.fetch(new Request(`${ORIGIN}/api/auth/register`, {
    method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': 'ip-legacy' },
    body: JSON.stringify({ displayName: 'New Person', email: 'new@example.test', password: PASSWORD, ageConfirmed: true, acceptTerms: true }),
  }), legacyEnv, { waitUntil() {} })
  assert.equal(reg.status, 202, await reg.text())

  // A second isolate runs the same guarded batch: it must not confirm the new account.
  await legacy.batch([
    legacy.prepare(
      `UPDATE users SET email_verified = 1, email_verified_at = created_at
       WHERE email_verified = 0 AND email_verified_at IS NULL AND NOT EXISTS (SELECT 1 FROM schema_migrations WHERE name = ?)`,
    ).bind('email_verified_grandfathered'),
    legacy.prepare('INSERT OR IGNORE INTO schema_migrations (name, applied_at) VALUES (?, ?)').bind('email_verified_grandfathered', Date.now()),
  ])
  const fresh = await legacy.prepare('SELECT email_verified FROM users WHERE email = ?').bind('new@example.test').first()
  assert.equal(fresh.email_verified, 0, 'an account created after the migration stays unconfirmed')
  const markerAfter = await legacy.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').bind('email_verified_grandfathered').first()
  assert.equal(markerAfter.n, 1)
})

/* ------------------------------- Integrations ----------------------------- */

const INT_ENV = {
  ...env,
  TOKEN_ENCRYPTION_KEY: 'test-encryption-key-0123456789abcdef',
  GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsecret',
  GITHUB_CLIENT_ID: 'ghid', GITHUB_CLIENT_SECRET: 'ghsecret',
  SLACK_CLIENT_ID: 'sid', SLACK_CLIENT_SECRET: 'ssecret',
  NOTION_CLIENT_ID: 'nid', NOTION_CLIENT_SECRET: 'nsecret',
}

async function startFlow(cookie, key, runtimeEnv = INT_ENV) {
  const res = await call('POST', `/api/integrations/${key}/start`, { cookie, withEnv: runtimeEnv })
  assert.equal(res.status, 200, `start ${key}: ${res.text}`)
  const link = new URL(res.data.authorizeUrl)
  const state = link.searchParams.get('state')
  assert.ok(state, 'the consent URL carries a state value')
  return { state, link }
}

function callbackRequest(cookie, params, runtimeEnv = INT_ENV, ip = 'ip-int-callback') {
  return call('GET', `/api/integrations/callback?${new URLSearchParams(params).toString()}`, { cookie, ip, withEnv: runtimeEnv })
}

function gmailRow(userId) {
  return d1.prepare('SELECT * FROM integrations WHERE user_id = ? AND provider = ?').bind(userId, 'gmail').first()
}

await test('integrations: unauthenticated callers are refused and all six cards are honest when unconfigured', async () => {
  assert.equal((await call('GET', '/api/integrations')).status, 401, 'listing connections needs a session')
  const list = await call('GET', '/api/integrations', { cookie: alice.cookie })
  assert.equal(list.status, 200, list.text)
  const items = list.data.integrations
  assert.deepEqual(items.map((item) => item.key), ['gmail', 'calendar', 'drive', 'github', 'slack', 'notion'])
  assert.deepEqual(PROVIDER_KEYS, items.map((item) => item.key))
  for (const item of items) {
    assert.equal(item.configured, false, `${item.key} is not configured without credentials`)
    assert.equal(item.connected, false)
    assert.ok(item.missing.includes('TOKEN_ENCRYPTION_KEY'), `${item.key} names the missing encryption key`)
    assert.ok(item.missing.includes(item.key === 'github' ? 'GITHUB_CLIENT_ID' : item.key === 'slack' ? 'SLACK_CLIENT_ID' : item.key === 'notion' ? 'NOTION_CLIENT_ID' : 'GOOGLE_CLIENT_ID'))
    assert.ok(Array.isArray(item.actions) && item.actions.length >= 1)
    assert.ok(!('access_enc' in item) && !('refresh_enc' in item) && !('accessToken' in item))
  }
  assert.ok(!list.text.includes('access_enc') && !list.text.includes('refresh_enc'), 'the browser never receives token columns')

  const blocked = await call('POST', '/api/integrations/gmail/run', { cookie: alice.cookie, body: { action: 'recent' } })
  assert.equal(blocked.status, 503)
  assert.equal(blocked.data.code, 'not_configured')
  assert.deepEqual(blocked.data.missing, ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'TOKEN_ENCRYPTION_KEY'])
})

await test('integrations: start names missing settings, rejects unknown providers, and returns each consent URL with a hashed state', async () => {
  const partial = { ...env, GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsecret' } // credentials but no encryption key
  const missing = await call('POST', '/api/integrations/gmail/start', { cookie: bob.cookie, withEnv: partial })
  assert.equal(missing.status, 503)
  assert.equal(missing.data.code, 'not_configured')
  assert.deepEqual(missing.data.missing, ['TOKEN_ENCRYPTION_KEY'])

  const unknown = await call('POST', '/api/integrations/myspace/start', { cookie: bob.cookie, withEnv: INT_ENV })
  assert.equal(unknown.status, 404)

  const expected = {
    calendar: ['https://accounts.google.com', 'gid', 'https://www.googleapis.com/auth/calendar.readonly'],
    drive: ['https://accounts.google.com', 'gid', 'https://www.googleapis.com/auth/drive.metadata.readonly'],
    github: ['https://github.com', 'ghid', 'read:user public_repo'],
    slack: ['https://slack.com', 'sid', 'channels:read users:read'],
    notion: ['https://api.notion.com', 'nid', ''],
  }
  const plainStates = []
  for (const [key, [origin, clientId, scope]] of Object.entries(expected)) {
    const { state, link } = await startFlow(bob.cookie, key)
    plainStates.push(state)
    assert.equal(link.origin, origin, `${key} consent origin`)
    assert.equal(link.searchParams.get('client_id'), clientId, `${key} client id`)
    assert.equal(link.searchParams.get('redirect_uri'), `${ORIGIN}/api/integrations/callback`)
    assert.equal(link.searchParams.get('response_type'), 'code')
    assert.equal(link.searchParams.get('state'), state)
    assert.ok(state.length >= 40, 'state is a 256-bit random value')
    if (scope) assert.equal(link.searchParams.get('scope'), scope, `${key} scope`)
  }
  const google = await startFlow(bob.cookie, 'calendar')
  assert.equal(google.link.searchParams.get('access_type'), 'offline')
  assert.equal(google.link.searchParams.get('prompt'), 'consent')
  assert.equal(google.link.searchParams.get('include_granted_scopes'), 'false')

  const rows = await d1.prepare('SELECT id, used_at FROM integration_states WHERE user_id = ?').bind(bob.user.id).all()
  assert.ok(rows.results.length >= 6, 'one pending state row per start click')
  for (const row of rows.results) {
    assert.match(row.id, /^[0-9a-f]{64}$/, 'only a SHA-256 hash is stored')
    assert.ok(!plainStates.includes(row.id), 'the plaintext state never reaches the database')
    assert.equal(row.used_at, null)
  }
})

await test('integrations: the callback stores only encrypted tokens, redirects to the fixed page and is single-use', async () => {
  clearStubs()
  stubReply('https://oauth2.googleapis.com/token', {
    body: { access_token: 'ya29.first-access', refresh_token: 'g-refresh-1', expires_in: 3600, scope: 'https://www.googleapis.com/auth/gmail.readonly' },
  })
  stubReply('https://www.googleapis.com/oauth2/v3/userinfo', { body: { email: 'alice@gmail.example' } })

  // A different signed-in user (or nobody) cannot finish Alice's round-trip; the state is still spent.
  const stolen = await startFlow(alice.cookie, 'gmail')
  const beforeStolen = upstream.length
  const wrongUser = await callbackRequest(bob.cookie, { code: 'auth-code-1', state: stolen.state })
  assert.equal(wrongUser.headers.get('location'), `${ORIGIN}/app/integrations?error=state`)
  assert.equal(upstream.length, beforeStolen, 'a mismatched session triggers no token exchange')
  const noSession = await callbackRequest(null, { code: 'auth-code-1', state: stolen.state })
  assert.equal(noSession.headers.get('location'), `${ORIGIN}/app/integrations?error=state`)

  const { state } = await startFlow(alice.cookie, 'gmail')
  const exchanged = await callbackRequest(alice.cookie, { code: 'auth-code-1', state })
  assert.equal(exchanged.status, 302)
  assert.equal(exchanged.headers.get('location'), `${ORIGIN}/app/integrations?connected=gmail`, 'redirect stays on the fixed Integrations page')

  const tokenCall = upstream.findLast((item) => item.url === 'https://oauth2.googleapis.com/token')
  assert.ok(tokenCall.rawBody.includes('grant_type=authorization_code'))
  assert.ok(tokenCall.rawBody.includes('code=auth-code-1'))
  assert.ok(tokenCall.rawBody.includes(encodeURIComponent(`${ORIGIN}/api/integrations/callback`)))

  const row = await gmailRow(alice.user.id)
  assert.ok(row, 'the connection is saved')
  assert.equal(row.account, 'alice@gmail.example')
  assert.match(row.access_enc, /^v1\./)
  assert.match(row.refresh_enc, /^v1\./)
  for (const secret of ['ya29.first-access', 'g-refresh-1']) {
    assert.ok(!JSON.stringify(row).includes(secret), 'no plaintext token is stored anywhere in the row')
  }
  assert.equal(await decryptToken(INT_ENV, row.access_enc), 'ya29.first-access')

  const beforeReplay = upstream.length
  const replay = await callbackRequest(alice.cookie, { code: 'auth-code-1', state })
  assert.equal(replay.status, 302)
  assert.equal(replay.headers.get('location'), `${ORIGIN}/app/integrations?error=state`)
  assert.equal(upstream.length, beforeReplay, 'a replayed state never triggers a second token exchange')

  // Pressing Deny at the provider also spends the state.
  const deny = await startFlow(alice.cookie, 'github')
  const beforeDeny = upstream.length
  const denied = await callbackRequest(alice.cookie, { error: 'access_denied', state: deny.state })
  assert.equal(denied.status, 302)
  assert.equal(denied.headers.get('location'), `${ORIGIN}/app/integrations?error=denied`)
  assert.equal(upstream.length, beforeDeny, 'a denied consent sends nothing upstream')
  const reused = await callbackRequest(alice.cookie, { code: 'auth-code-2', state: deny.state })
  assert.equal(reused.headers.get('location'), `${ORIGIN}/app/integrations?error=state`, 'the denied state was consumed too')
  const bogus = await callbackRequest(alice.cookie, { code: 'auth-code-3', state: 'not-a-real-state-but-long-enough' })
  assert.equal(bogus.headers.get('location'), `${ORIGIN}/app/integrations?error=state`)
  assert.equal(upstream.length, beforeDeny, 'no exchange happens without a valid state')

  const aliceList = await call('GET', '/api/integrations', { cookie: alice.cookie, withEnv: INT_ENV })
  const gmail = aliceList.data.integrations.find((item) => item.key === 'gmail')
  assert.equal(gmail.configured, true)
  assert.equal(gmail.connected, true)
  assert.equal(gmail.account, 'alice@gmail.example')
  assert.equal(typeof gmail.connectedAt, 'number')
  assert.equal(gmail.lastUsedAt, null)
  assert.equal(aliceList.data.integrations.find((item) => item.key === 'github').connected, false)
  for (const secret of ['ya29.first-access', 'g-refresh-1', 'access_enc', 'refresh_enc']) {
    assert.ok(!aliceList.text.includes(secret), 'tokens never appear in an API response')
  }
  const bobList = await call('GET', '/api/integrations', { cookie: bob.cookie, withEnv: INT_ENV })
  assert.equal(bobList.data.integrations.find((item) => item.key === 'gmail').connected, false, 'connections are per user')
})

await test('integrations: a Gmail action returns normalized items, sends the decrypted token upstream, and is scoped to one user', async () => {
  assert.ok(await gmailRow(alice.user.id), 'gmail was connected by the previous test')
  clearStubs()
  stubReply('gmail/v1/users/me/messages?', { body: { messages: [{ id: 'm1' }, { id: 'm2' }] } })
  stubReply('gmail/v1/users/me/messages/m1?', {
    body: {
      id: 'm1', snippet: 'Your invoice for March is ready', internalDate: String(Date.UTC(2026, 11, 28, 9, 30)),
      payload: { headers: [{ name: 'From', value: 'Billing <billing@example.test>' }, { name: 'Subject', value: 'Invoice for March' }, { name: 'Date', value: 'Mon, 28 Dec 2026' }] },
    },
  })
  stubReply('gmail/v1/users/me/messages/m2?', {
    body: {
      id: 'm2', snippet: 'Lunch on Thursday?', internalDate: String(Date.UTC(2026, 11, 27, 12, 0)),
      payload: { headers: [{ name: 'From', value: 'Sam <sam@example.test>' }, { name: 'Subject', value: 'Lunch' }] },
    },
  })

  const before = upstream.length
  const unknownAction = await call('POST', '/api/integrations/gmail/run', { cookie: alice.cookie, body: { action: 'send' }, withEnv: INT_ENV })
  assert.equal(unknownAction.status, 400)
  assert.equal(unknownAction.data.code, 'unknown_action')
  assert.equal(upstream.length, before, 'an unknown action never reaches the provider')

  const result = await call('POST', '/api/integrations/gmail/run', { cookie: alice.cookie, body: { action: 'recent' }, withEnv: INT_ENV, ip: 'ip-int-run-1' })
  assert.equal(result.status, 200, result.text)
  assert.equal(result.data.result.title, '8 newest messages in your inbox')
  assert.equal(result.data.result.items.length, 2)
  const [first, second] = result.data.result.items
  assert.equal(first.title, 'Invoice for March')
  assert.equal(first.sub, 'Billing <billing@example.test>')
  assert.match(first.meta, /invoice for March is ready/i)
  assert.match(first.url, /^https:\/\/mail\.google\.com\/mail\/u\/0\/#inbox\/m1$/)
  assert.equal(second.title, 'Lunch')
  assert.equal(typeof result.data.result.fetchedAt, 'number')
  assert.ok(!result.text.includes('ya29.first-access'), 'the access token never comes back to the browser')

  const calls = upstream.slice(before)
  const messageCall = calls.find((item) => item.url.includes('/messages/m1?'))
  assert.ok(messageCall, 'message metadata was requested')
  assert.equal(messageCall.headers.Authorization, 'Bearer ya29.first-access', 'the token was decrypted for the upstream read')
  assert.ok(messageCall.url.includes('metadataHeaders=Subject'))

  const after = await gmailRow(alice.user.id)
  assert.ok(after.last_used_at >= result.data.result.fetchedAt, 'last_used_at is recorded')
  const auditRow = await d1.prepare('SELECT * FROM audit_logs WHERE user_id = ? AND action = ? ORDER BY created_at DESC LIMIT 1')
    .bind(alice.user.id, 'integration.gmail.recent').first()
  assert.ok(auditRow, 'the action is audited')
  assert.equal(auditRow.detail, null, 'no message content is written to the audit log')

  // An optional search is forwarded to Gmail and described honestly in the title.
  clearStubs()
  stubReply('gmail/v1/users/me/messages?', { body: { messages: [] } })
  const searched = await call('POST', '/api/integrations/gmail/run', {
    cookie: alice.cookie, body: { action: 'recent', query: 'from:billing newer_than:30d' }, withEnv: INT_ENV, ip: 'ip-int-run-1',
  })
  assert.equal(searched.status, 200, searched.text)
  assert.equal(searched.data.result.items.length, 0)
  assert.match(upstream.at(-1).url, /[?&]q=from%3Abilling%20newer_than%3A30d/)
  assert.equal(searched.data.result.title, 'Up to 8 messages matching “from:billing newer_than:30d”')

  // Another signed-in user has no connection and can neither run nor remove Alice's.
  const beforeBob = upstream.length
  const bobRun = await call('POST', '/api/integrations/gmail/run', { cookie: bob.cookie, body: { action: 'recent' }, withEnv: INT_ENV, ip: 'ip-int-run-bob' })
  assert.equal(bobRun.status, 409)
  assert.equal(bobRun.data.code, 'not_connected')
  assert.equal(upstream.length, beforeBob, 'a user without a connection triggers no provider call')
  const bobDisconnect = await call('POST', '/api/integrations/gmail/disconnect', { cookie: bob.cookie, withEnv: INT_ENV, ip: 'ip-int-disc-bob' })
  assert.equal(bobDisconnect.status, 200)
  assert.equal(bobDisconnect.data.ok, true)
  assert.ok(await gmailRow(alice.user.id), 'another user cannot remove the connection')
  const bobList = await call('GET', '/api/integrations', { cookie: bob.cookie, withEnv: INT_ENV })
  assert.equal(bobList.data.integrations.find((item) => item.key === 'gmail').connected, false)
})

await test('integrations: an expiring access token is refreshed before an action and the new one is used', async () => {
  const rowBefore = await gmailRow(alice.user.id)
  assert.ok(rowBefore, 'gmail was connected by an earlier test')
  const oldRefreshEnc = await encryptToken(INT_ENV, 'g-refresh-2')
  await d1.prepare('UPDATE integrations SET access_enc = ?, refresh_enc = ?, expires_at = ? WHERE id = ?')
    .bind(await encryptToken(INT_ENV, 'ya29.stale-access'), oldRefreshEnc, Date.now() - 5000, rowBefore.id).run()

  clearStubs()
  stubReply('https://oauth2.googleapis.com/token', { body: { access_token: 'ya29.refreshed-access', expires_in: 3600 } })
  stubReply('gmail/v1/users/me/messages?', { body: { messages: [{ id: 'm3' }] } })
  stubReply('gmail/v1/users/me/messages/m3?', {
    body: {
      id: 'm3', snippet: 'Refreshed read', internalDate: String(Date.UTC(2026, 11, 29, 8, 0)),
      payload: { headers: [{ name: 'From', value: 'Calendar <calendar@example.test>' }, { name: 'Subject', value: 'Fresh token works' }] },
    },
  })

  const before = upstream.length
  const result = await call('POST', '/api/integrations/gmail/run', { cookie: alice.cookie, body: { action: 'recent' }, withEnv: INT_ENV, ip: 'ip-int-run-2' })
  assert.equal(result.status, 200, result.text)
  assert.equal(result.data.result.items[0].title, 'Fresh token works')

  const calls = upstream.slice(before)
  const refreshCall = calls.find((item) => item.url === 'https://oauth2.googleapis.com/token')
  assert.ok(refreshCall, 'a refresh grant was sent')
  assert.equal(refreshCall.body, null, 'the refresh request is form-encoded')
  assert.ok(refreshCall.rawBody.includes('grant_type=refresh_token'))
  assert.ok(refreshCall.rawBody.includes('refresh_token=g-refresh-2'))
  const readCall = calls.find((item) => item.url.includes('/messages?'))
  assert.equal(readCall.headers.Authorization, 'Bearer ya29.refreshed-access', 'the fresh token is used for the read')
  assert.ok(!calls.some((item) => String(item.headers?.Authorization || '').includes('ya29.stale-access')), 'the stale token is never sent')

  const after = await gmailRow(alice.user.id)
  assert.equal(await decryptToken(INT_ENV, after.access_enc), 'ya29.refreshed-access', 'the new access token is stored encrypted')
  assert.equal(after.refresh_enc, oldRefreshEnc, 'the existing refresh token is kept when the provider does not rotate it')
  assert.equal(await decryptToken(INT_ENV, after.refresh_enc), 'g-refresh-2')
  assert.ok(after.expires_at > Date.now() + 3_000_000, 'the new expiry is stored')
  assert.ok(!JSON.stringify(result.data).includes('ya29.refreshed-access'))
})

await test('integrations: unreadable tokens, refused permissions and disconnects are handled without leaking secrets', async () => {
  const rowBefore = await gmailRow(alice.user.id)
  assert.ok(rowBefore, 'gmail was connected by an earlier test')

  await d1.prepare('UPDATE integrations SET access_enc = ? WHERE id = ?').bind('v1.broken.value', rowBefore.id).run()
  const beforeBroken = upstream.length
  const broken = await call('POST', '/api/integrations/gmail/run', { cookie: alice.cookie, body: { action: 'recent' }, withEnv: INT_ENV, ip: 'ip-int-run-3' })
  assert.equal(broken.status, 409)
  assert.equal(broken.data.code, 'reconnect')
  assert.equal(upstream.length, beforeBroken, 'nothing is sent when the stored token cannot be read')

  await d1.prepare('UPDATE integrations SET access_enc = ?, expires_at = ? WHERE id = ?')
    .bind(await encryptToken(INT_ENV, 'ya29.restored'), Date.now() + 3600_000, rowBefore.id).run()
  clearStubs()
  stubReply('gmail/v1/users/me/messages?', { status: 401, body: { error: { code: 401, message: 'Invalid Credentials' } } })
  const refused = await call('POST', '/api/integrations/gmail/run', { cookie: alice.cookie, body: { action: 'recent' }, withEnv: INT_ENV, ip: 'ip-int-run-3' })
  assert.equal(refused.status, 409)
  assert.equal(refused.data.code, 'reauth')
  assert.ok(!refused.text.includes('ya29.restored'), 'the error never echoes the token')

  clearStubs()
  stubReply('https://oauth2.googleapis.com/revoke', { body: {} })
  const beforeDisconnect = upstream.length
  const disconnected = await call('POST', '/api/integrations/gmail/disconnect', { cookie: alice.cookie, withEnv: INT_ENV, ip: 'ip-int-disc' })
  assert.equal(disconnected.status, 200, disconnected.text)
  assert.deepEqual(disconnected.data, { ok: true })
  const revokeCall = upstream.slice(beforeDisconnect).find((item) => item.url.startsWith('https://oauth2.googleapis.com/revoke?token='))
  assert.ok(revokeCall, 'provider revocation is attempted before deletion')
  assert.ok(revokeCall.url.includes('ya29.restored'))
  assert.equal(await gmailRow(alice.user.id), null, 'the stored connection is deleted')

  const afterDisconnect = upstream.length
  const runAgain = await call('POST', '/api/integrations/gmail/run', { cookie: alice.cookie, body: { action: 'recent' }, withEnv: INT_ENV, ip: 'ip-int-run-4' })
  assert.equal(runAgain.status, 409)
  assert.equal(runAgain.data.code, 'not_connected')
  assert.equal(upstream.length, afterDisconnect, 'a disconnected integration triggers no provider call')
  const again = await call('POST', '/api/integrations/gmail/disconnect', { cookie: alice.cookie, withEnv: INT_ENV, ip: 'ip-int-disc' })
  assert.equal(again.status, 200)
  assert.deepEqual(again.data, { ok: true }, 'disconnect is idempotent')

  const list = await call('GET', '/api/integrations', { cookie: alice.cookie, withEnv: INT_ENV })
  assert.equal(list.data.integrations.find((item) => item.key === 'gmail').connected, false)
  assert.ok(!list.text.includes('ya29.restored'))
  clearStubs()
})

await test('integrations: a missing encryption key is reported as not configured and refuses to seal tokens', async () => {
  const { TOKEN_ENCRYPTION_KEY, ...noKey } = INT_ENV
  const list = await call('GET', '/api/integrations', { cookie: alice.cookie, withEnv: noKey })
  assert.equal(list.status, 200)
  for (const item of list.data.integrations) {
    assert.equal(item.configured, false, `${item.key} needs the encryption key too`)
    assert.deepEqual(item.missing, ['TOKEN_ENCRYPTION_KEY'])
  }
  const start = await call('POST', '/api/integrations/gmail/start', { cookie: alice.cookie, withEnv: noKey })
  assert.equal(start.status, 503)
  assert.equal(start.data.code, 'not_configured')
  assert.deepEqual(start.data.missing, ['TOKEN_ENCRYPTION_KEY'])
  await assert.rejects(() => encryptToken(noKey, 'a-token'), /not configured/i)
})

await test('without email configured, sign-up and deletion refuse identically for every address', async () => {
  const { RESEND_API_KEY, EMAIL_FROM, ...plain } = env
  const config = await worker.fetch(new Request(`${ORIGIN}/api/auth/config`), plain, { waitUntil() {} }).then((r) => r.json())
  assert.deepEqual(config, { emailConfigured: false, emailVerification: true })
  const configured = await worker.fetch(new Request(`${ORIGIN}/api/auth/config`), env, { waitUntil() {} }).then((r) => r.json())
  assert.deepEqual(configured, { emailConfigured: true, emailVerification: true })

  const before = upstream.length
  const fresh = await worker.fetch(new Request(`${ORIGIN}/api/auth/register`, {
    method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': 'ip-nomail-a' },
    body: JSON.stringify({ displayName: 'No Mail', email: 'nomail-new@example.test', password: PASSWORD, ageConfirmed: true, acceptTerms: true }),
  }), plain, { waitUntil() {} })
  const known = await worker.fetch(new Request(`${ORIGIN}/api/auth/register`, {
    method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': 'ip-nomail-b' },
    body: JSON.stringify({ displayName: 'No Mail', email: 'alice@example.test', password: PASSWORD, ageConfirmed: true, acceptTerms: true }),
  }), plain, { waitUntil() {} })
  const freshText = await fresh.text()
  assert.equal(fresh.status, 503)
  assert.equal(known.status, 503)
  assert.equal(await known.text(), freshText, 'the refusal is the same for an address that exists and one that does not')
  assert.equal(upstream.length, before, 'no email or provider request is attempted')
  const row = await d1.prepare('SELECT COUNT(*) AS n FROM users WHERE email = ?').bind('nomail-new@example.test').first()
  assert.equal(row.n, 0, 'no half-made account is left behind')

  const resend = await worker.fetch(new Request(`${ORIGIN}/api/auth/resend-verification`, {
    method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'alice@example.test' }),
  }), plain, { waitUntil() {} })
  assert.equal(resend.status, 503, 'resend says plainly that email is not set up')

  const deleteRequest = await worker.fetch(new Request(`${ORIGIN}/api/auth/account/delete-request`, {
    method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: alice.cookie },
    body: JSON.stringify({ password: PASSWORD }),
  }), plain, { waitUntil() {} })
  assert.equal(deleteRequest.status, 503, 'deletion request says plainly that email is not set up')
  assert.equal((await d1.prepare('SELECT COUNT(*) AS n FROM email_tokens WHERE user_id = ?').bind(alice.user.id).first()).n, 0, 'no unusable deletion link is stored')
})

/* --------------------------- PDF and image input -------------------------- */

const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'ascii')
const PNG_B64 = Buffer.from(pngBytes).toString('base64')
const PDF_B64 = pdfBytes.toString('base64')

await test('attachments: a PNG, a PDF and a text file reach the provider as native parts and only metadata is stored', async () => {
  const created = await call('POST', '/api/conversations', { cookie: alice.cookie, body: { surface: 'chat', model: 'openai:gpt-4o-mini' } })
  assert.equal(created.status, 201)
  const id = created.data.conversation.id
  const before = upstream.length
  const res = await call('POST', `/api/conversations/${id}/messages`, {
    cookie: alice.cookie,
    body: {
      content: 'Compare the chart and the brief.',
      model: 'openai:gpt-4o-mini',
      attachments: [
        { name: 'chart.png', kind: 'image', data: PNG_B64 },
        { name: 'brief.pdf', kind: 'pdf', data: PDF_B64 },
        { name: 'notes.txt', text: 'Alpha note' },
      ],
    },
  })
  assert.equal(res.status, 200, res.text)
  const events = parseSse(res.text)
  const metaEvent = events.find((event) => event.event === 'meta')
  const doneEvent = events.find((event) => event.event === 'done')
  assert.ok(metaEvent && doneEvent, 'SSE meta and done events were sent')
  assert.equal(metaEvent.data.model, 'openai:gpt-4o-mini')
  assert.equal(doneEvent.data.status, 'complete')
  assert.ok(!res.text.includes(PNG_B64.slice(0, 24)), 'the response stream never echoes image bytes')
  assert.ok(!res.text.includes(PDF_B64.slice(0, 24)), 'the response stream never echoes PDF bytes')

  assert.equal(upstream.length, before + 1, 'exactly one provider call was made')
  const sent = upstream[before]
  assert.ok(sent.url.startsWith('https://api.openai.com/v1/chat/completions'))
  assert.equal(sent.body.model, 'gpt-4o-mini')
  const userTurn = sent.body.messages[sent.body.messages.length - 1]
  assert.equal(userTurn.role, 'user')
  assert.ok(Array.isArray(userTurn.content), 'user content is an array of native parts')
  assert.equal(userTurn.content.length, 3, 'one text part plus the image and the PDF')
  assert.equal(userTurn.content[0].type, 'text')
  assert.ok(userTurn.content[0].text.startsWith('Compare the chart and the brief.'))
  assert.ok(userTurn.content[0].text.includes('[Attached file: notes.txt]'))
  assert.ok(userTurn.content[0].text.includes('Alpha note'))
  assert.deepEqual(userTurn.content[1], { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG_B64}`, detail: 'auto' } })
  assert.deepEqual(userTurn.content[2], { type: 'file', file: { filename: 'brief.pdf', file_data: `data:application/pdf;base64,${PDF_B64}` } })
  assert.ok(sent.body.messages.slice(0, -1).every((message) => typeof message.content === 'string'), 'history and system messages remain plain text')

  const row = await d1.prepare('SELECT meta, content FROM messages WHERE id = ?').bind(metaEvent.data.userMessageId).first()
  const stored = JSON.parse(row.meta)
  assert.deepEqual(stored.attachments, [
    { name: 'chart.png', kind: 'image', mime: 'image/png', bytes: pngBytes.length },
    { name: 'brief.pdf', kind: 'pdf', mime: 'application/pdf', bytes: pdfBytes.length },
    { name: 'notes.txt', kind: 'text', chars: 'Alpha note'.length },
  ])
  assert.ok(!row.meta.includes('base64'), 'stored metadata has no base64 payload')
  assert.ok(!row.meta.includes(PNG_B64.slice(0, 16)) && !row.meta.includes(PDF_B64.slice(0, 16)), 'raw file bytes are never stored in the message')
  assert.ok(!row.content.includes('base64'), 'message text is unchanged')

  const loaded = await call('GET', `/api/conversations/${id}`, { cookie: alice.cookie })
  assert.equal(loaded.status, 200)
  assert.ok(!loaded.text.includes(PNG_B64.slice(0, 24)), 'loading a conversation never returns file bytes')
  const userMessage = loaded.data.messages.find((message) => message.id === metaEvent.data.userMessageId)
  assert.deepEqual(userMessage.meta.attachments.map((file) => file.kind), ['image', 'pdf', 'text'])
  assert.equal(loaded.data.messages.find((message) => message.role === 'assistant').model, 'openai:gpt-4o-mini')

  const transcript = await call('GET', `/api/conversations/${id}/transcript`, { cookie: alice.cookie })
  assert.ok(transcript.data.transcript.includes('chart.png, brief.pdf, notes.txt'))
  assert.ok(!transcript.data.transcript.includes(PNG_B64.slice(0, 24)), 'the transcript names files without embedding bytes')

  // A follow-up stays plain text: attachments belong to the turn they were sent with.
  const followUpBefore = upstream.length
  const followUp = await call('POST', `/api/conversations/${id}/messages`, { cookie: alice.cookie, body: { content: 'What did the chart show?', model: 'openai:gpt-4o-mini' } })
  assert.equal(followUp.status, 200, followUp.text)
  const followBody = upstream[followUpBefore].body.messages
  assert.ok(followBody.every((message) => typeof message.content === 'string'), 'follow-ups do not resend the earlier image or PDF')
  assert.ok(!JSON.stringify(followBody).includes('data:image') && !JSON.stringify(followBody).includes('file_data'))
})

await test('attachments: unsupported types, mismatched signatures, bad base64, too many files and oversized media are refused before any provider call', async () => {
  const created = await call('POST', '/api/conversations', { cookie: alice.cookie, body: { surface: 'chat', model: 'openai:gpt-4o-mini' } })
  const id = created.data.conversation.id
  const before = upstream.length
  const b64 = (text) => Buffer.from(text, 'ascii').toString('base64')
  const reject = async (label, attachments, pattern, status = 400) => {
    const res = await call('POST', `/api/conversations/${id}/messages`, { cookie: alice.cookie, body: { content: 'Look at this.', model: 'openai:gpt-4o-mini', attachments } })
    assert.equal(res.status, status, `${label}: ${res.text}`)
    if (pattern) assert.match(res.data.error, pattern, label)
  }
  await reject('unsupported extension', [{ name: 'tool.exe', data: PNG_B64 }], /Unsupported attachment type/)
  await reject('SVG is not accepted as an image', [{ name: 'logo.svg', text: '<svg></svg>' }], /Unsupported attachment type/)
  await reject('fake PNG', [{ name: 'fake.png', data: b64('this is plain text, not a PNG') }], /not a valid PNG image/)
  await reject('fake PDF', [{ name: 'fake.pdf', data: b64('this is plain text, not a PDF') }], /not a valid PDF file/)
  await reject('renamed JPEG carrying PNG bytes', [{ name: 'photo.jpg', data: PNG_B64 }], /not a valid JPG image/)
  await reject('malformed base64', [{ name: 'broken.png', data: '***not-base64***' }], /could not be read/)
  await reject('empty PDF', [{ name: 'empty.pdf', data: '' }], /could not be read/)
  await reject('text attachment without text', [{ name: 'notes.txt', data: PNG_B64 }], /could not be read as text/)
  await reject('four files', Array.from({ length: 4 }, (_, i) => ({ name: `note-${i}.txt`, text: 'hello' })), /at most 3 files/)
  await reject('text over the character cap', [{ name: 'long.txt', text: 'x'.repeat(40_001) }], /larger than 40,000 characters/)
  const big = Buffer.alloc(4 * 1024 * 1024 + 1)
  big.set(pngBytes.subarray(0, 8), 0)
  await reject('image over 4 MB', [{ name: 'huge.png', data: big.toString('base64') }], /larger than 4 MB/)
  assert.equal(upstream.length, before, 'no invalid attachment triggers a provider call')
  const stored = await d1.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?').bind(id).first()
  assert.equal(stored.n, 0, 'nothing is saved for a refused send')
})

await test('attachments: models advertise real inputs; text-only selections are refused; Auto and failover never drop images or PDFs', async () => {
  const models = await call('GET', '/api/models', { cookie: alice.cookie })
  const openai = models.data.models.find((model) => model.id === 'openai:gpt-4o-mini')
  const groq = models.data.models.find((model) => model.id === 'groq:llama-3.3-70b')
  assert.deepEqual(openai.modalities, ['text', 'image', 'pdf'])
  assert.deepEqual(groq.modalities, ['text'])
  for (const model of models.data.models) {
    if (model.provider !== 'openai') assert.deepEqual(model.modalities, ['text'], `${model.id} is honest about being text-only`)
  }

  const created = await call('POST', '/api/conversations', { cookie: alice.cookie, body: { surface: 'chat' } })
  const id = created.data.conversation.id
  const BOTH = { ...env, GROQ_API_KEY: 'test-groq-key' }
  const { OPENAI_API_KEY, ...withoutOpenAI } = BOTH
  const GROQ_ONLY = { ...withoutOpenAI }
  const attachment = [{ name: 'chart.png', data: PNG_B64 }]
  let before = upstream.length

  const autoNoCapable = await call('POST', `/api/conversations/${id}/messages`, { cookie: alice.cookie, withEnv: GROQ_ONLY, body: { content: 'What is this?', model: 'auto', attachments: attachment } })
  assert.equal(autoNoCapable.status, 409, autoNoCapable.text)
  assert.equal(autoNoCapable.data.code, 'attachments_unsupported')
  assert.match(autoNoCapable.data.error, /None of the connected models can read images/)
  assert.match(autoNoCapable.data.error, /OPENAI_API_KEY/)
  assert.equal(upstream.length, before, 'Auto with only a text-only provider makes no call')

  const selectedTextOnly = await call('POST', `/api/conversations/${id}/messages`, { cookie: alice.cookie, withEnv: BOTH, body: { content: 'Read this PDF.', model: 'groq:llama-3.3-70b', attachments: [{ name: 'brief.pdf', data: PDF_B64 }] } })
  assert.equal(selectedTextOnly.status, 409, selectedTextOnly.text)
  assert.equal(selectedTextOnly.data.code, 'attachments_unsupported')
  assert.match(selectedTextOnly.data.error, /Llama 3\.3 70B \(Groq\) cannot read PDFs/)
  assert.match(selectedTextOnly.data.error, /GPT-4o mini/)
  assert.equal(upstream.length, before, 'a text-only selection is refused, not silently switched')

  // The selected capable model fails: failover must not hand the image to Groq.
  stubReply('api.openai.com', { status: 500, body: { error: { message: 'simulated failure' } } })
  try {
    const failed = await call('POST', `/api/conversations/${id}/messages`, { cookie: alice.cookie, withEnv: BOTH, body: { content: 'What is this?', model: 'openai:gpt-4o-mini', attachments: attachment } })
    assert.equal(failed.status, 502, failed.text)
    assert.equal(failed.data.code, 'upstream_failed')
    const attempts = upstream.slice(before)
    assert.ok(attempts.length >= 1)
    assert.ok(attempts.every((item) => item.url.startsWith('https://api.openai.com/')), 'failover never calls the text-only Groq model for an image')
  } finally {
    clearStubs()
  }
  const saved = await d1.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?').bind(id).first()
  assert.equal(saved.n, 0, 'a failed capable request saves neither the message nor a downgraded copy')

  // Auto with both providers connected chooses the capable model, not the first text-only one.
  before = upstream.length
  const auto = await call('POST', `/api/conversations/${id}/messages`, { cookie: alice.cookie, withEnv: BOTH, body: { content: 'Describe this PDF.', model: 'auto', attachments: [{ name: 'brief.pdf', data: PDF_B64 }] } })
  assert.equal(auto.status, 200, auto.text)
  const events = parseSse(auto.text)
  assert.equal(events.find((event) => event.event === 'meta').data.model, 'openai:gpt-4o-mini')
  assert.equal(upstream.length, before + 1)
  assert.ok(upstream[before].url.startsWith('https://api.openai.com/'), 'Auto sends the PDF to the capable model')
  const sentTurn = upstream[before].body.messages.at(-1)
  assert.equal(sentTurn.content[1].type, 'file')
  assert.equal(sentTurn.content[1].file.filename, 'brief.pdf')
  assert.ok(sentTurn.content[1].file.file_data.startsWith('data:application/pdf;base64,'))

  // A text-only message still routes to the selected text-only model as before.
  before = upstream.length
  const plain = await call('POST', `/api/conversations/${id}/messages`, { cookie: alice.cookie, withEnv: BOTH, body: { content: 'No attachments here.', model: 'groq:llama-3.3-70b' } })
  assert.equal(plain.status, 200, plain.text)
  assert.ok(upstream[before].url.startsWith('https://api.groq.com/'), 'text-only messages keep the normal routing')
})

/* ----------------------- Word, Excel and PowerPoint input ----------------- */

const docxBytes = docxFixture({ deflate: true })
const xlsxBytes = xlsxFixture({ deflate: true })
const pptxBytes = pptxFixture({ deflate: true })
const DOCX_B64 = docxBytes.toString('base64')
const XLSX_B64 = xlsxBytes.toString('base64')
const PPTX_B64 = pptxBytes.toString('base64')
const OFFICE_MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

await test('attachments: Word, Excel and PowerPoint files reach a text-only model as extracted text and only metadata is stored', async () => {
  const BOTH = { ...env, GROQ_API_KEY: 'test-groq-key' }
  const created = await call('POST', '/api/conversations', { cookie: alice.cookie, body: { surface: 'chat', model: 'groq:llama-3.3-70b' } })
  assert.equal(created.status, 201)
  const id = created.data.conversation.id
  const before = upstream.length
  const res = await call('POST', `/api/conversations/${id}/messages`, {
    cookie: alice.cookie,
    withEnv: BOTH,
    body: {
      content: 'Pull the key facts out of these three files.',
      model: 'groq:llama-3.3-70b',
      attachments: [
        { name: 'memo.docx', kind: 'office', data: DOCX_B64 },
        { name: 'budget.xlsx', kind: 'office', data: XLSX_B64 },
        { name: 'deck.pptx', kind: 'office', data: PPTX_B64 },
      ],
    },
  })
  assert.equal(res.status, 200, res.text)
  const events = parseSse(res.text)
  const metaEvent = events.find((event) => event.event === 'meta')
  assert.equal(metaEvent.data.model, 'groq:llama-3.3-70b', 'Office files need no image/PDF capability, so a text-only model is used')
  assert.equal(events.find((event) => event.event === 'done').data.status, 'complete')

  assert.equal(upstream.length, before + 1, 'exactly one provider call was made')
  const sent = upstream[before]
  assert.ok(sent.url.startsWith('https://api.groq.com/'), 'the selected text-only provider was called')
  const userTurn = sent.body.messages.at(-1)
  assert.equal(typeof userTurn.content, 'string', 'no native media parts are needed for Office text')
  assert.match(userTurn.content, /\[Attached file: memo\.docx — Word document; text extracted on the server\]/)
  assert.match(userTurn.content, /Launch date: 14 March/)
  assert.match(userTurn.content, /Budget cap: 2,400\tGBP/)
  assert.match(userTurn.content, /Owner\tTobi & Co/)
  assert.match(userTurn.content, /\[Attached file: budget\.xlsx — Excel document; text extracted on the server\]/)
  assert.match(userTurn.content, /\[Sheet: Budget & Plan\]/)
  assert.match(userTurn.content, /Quiet Harbor\t12\.5\t2400\tTRUE/)
  assert.match(userTurn.content, /\[Sheet: Notes\]\nApprove by 18 November/)
  assert.match(userTurn.content, /\[Attached file: deck\.pptx — PowerPoint document; text extracted on the server\]/)
  assert.match(userTurn.content, /\[Slide 1\]\nQuiet Harbor launch\n14 March/)
  assert.match(userTurn.content, /\[Slide 1 speaker notes\]\nRemember the invite list/)
  assert.doesNotMatch(userTurn.content, /Removed line/, 'deleted tracked-change text is not sent')
  const sentJson = JSON.stringify(sent.body)
  for (const b64 of [DOCX_B64, XLSX_B64, PPTX_B64]) {
    assert.ok(!sentJson.includes(b64.slice(0, 40)), 'the original Office archive and its base64 are never sent to a provider')
  }
  assert.ok(!/[A-Za-z0-9+/]{300,}/.test(sentJson), 'no base64 blobs appear anywhere in the provider request')
  assert.ok(sent.body.messages.slice(0, -1).every((message) => typeof message.content === 'string'))

  // The database holds metadata only: no archive, no extracted text.
  const row = await d1.prepare('SELECT meta, content FROM messages WHERE id = ?').bind(metaEvent.data.userMessageId).first()
  const stored = JSON.parse(row.meta)
  assert.deepEqual(stored.attachments.map((file) => [file.name, file.kind, file.ext, file.mime, file.bytes]), [
    ['memo.docx', 'office', 'docx', OFFICE_MIME.docx, docxBytes.length],
    ['budget.xlsx', 'office', 'xlsx', OFFICE_MIME.xlsx, xlsxBytes.length],
    ['deck.pptx', 'office', 'pptx', OFFICE_MIME.pptx, pptxBytes.length],
  ])
  assert.ok(stored.attachments.every((file) => Number.isInteger(file.chars) && file.chars > 20 && file.chars <= 40_000), 'only the extracted character count is recorded')
  assert.ok(!row.meta.includes('Launch date') && !row.meta.includes('Quiet Harbor'), 'extracted Office text is not stored in metadata')
  assert.ok(!row.meta.includes(DOCX_B64.slice(0, 16)) && !row.meta.includes('base64'), 'raw Office bytes are never stored')
  assert.equal(row.content, 'Pull the key facts out of these three files.', 'the message text is stored unchanged')

  const loaded = await call('GET', `/api/conversations/${id}`, { cookie: alice.cookie })
  assert.ok(!loaded.text.includes('Launch date') && !loaded.text.includes(DOCX_B64.slice(0, 24)), 'loading the conversation never returns files or extracted text')
  assert.deepEqual(loaded.data.messages.find((message) => message.id === metaEvent.data.userMessageId).meta.attachments.map((file) => file.kind), ['office', 'office', 'office'])
  const transcript = await call('GET', `/api/conversations/${id}/transcript`, { cookie: alice.cookie })
  assert.ok(transcript.data.transcript.includes('memo.docx, budget.xlsx, deck.pptx'))

  // Follow-ups stay plain: earlier Office text is not resent.
  const followBefore = upstream.length
  const followUp = await call('POST', `/api/conversations/${id}/messages`, { cookie: alice.cookie, withEnv: BOTH, body: { content: 'What was the launch date?', model: 'groq:llama-3.3-70b' } })
  assert.equal(followUp.status, 200, followUp.text)
  const followText = JSON.stringify(upstream[followBefore].body.messages)
  assert.ok(!followText.includes('Launch date: 14 March') && !followText.includes('memo.docx'), 'follow-ups do not resend extracted Office text')
})

await test('attachments: Office files are checked for type, signature, size, encryption and corruption before any provider call', async () => {
  const created = await call('POST', '/api/conversations', { cookie: alice.cookie, body: { surface: 'chat', model: 'groq:llama-3.3-70b' } })
  const id = created.data.conversation.id
  const BOTH = { ...env, GROQ_API_KEY: 'test-groq-key' }
  const before = upstream.length
  const reject = async (label, attachments, pattern) => {
    const res = await call('POST', `/api/conversations/${id}/messages`, { cookie: alice.cookie, withEnv: BOTH, body: { content: 'Read this.', model: 'groq:llama-3.3-70b', attachments } })
    assert.equal(res.status, 400, `${label}: ${res.text}`)
    assert.match(res.data.error, pattern, label)
  }
  await reject('plain text named .docx', [{ name: 'fake.docx', data: Buffer.from('this is not a zip archive').toString('base64') }], /not a valid Word file/)
  await reject('PNG bytes named .xlsx', [{ name: 'fake.xlsx', data: PNG_B64 }], /not a valid Excel file/)
  await reject('an Excel file renamed to .docx', [{ name: 'budget.docx', data: XLSX_B64 }], /could not be read: it is missing the required part word\/document\.xml/)
  await reject('a Word file renamed to .pptx', [{ name: 'deck.pptx', data: DOCX_B64 }], /could not be read: it is missing the PowerPoint presentation part/)
  const imageOnly = docxFixture({ body: ['<w:p><w:r><w:drawing/></w:r></w:p>'] }).toString('base64')
  await reject('an image-only Word document (no OCR)', [{ name: 'scan.docx', data: imageOnly }], /has no readable text.*not converted by OCR/)
  const encrypted = Buffer.from(docxBytes)
  encrypted.writeUInt16LE(1, findCentral(encrypted, 'word/document.xml') + 8)
  await reject('an encrypted document part', [{ name: 'locked.docx', data: encrypted.toString('base64') }], /encrypted or password-protected/)
  const bomb = Buffer.from(docxBytes)
  bomb.writeUInt32LE(9 * 1024 * 1024, findCentral(bomb, 'word/document.xml') + 24)
  await reject('a zip-bomb entry', [{ name: 'bomb.docx', data: bomb.toString('base64') }], /too large to read safely/)
  const oversized = Buffer.alloc(8 * 1024 * 1024 + 1)
  oversized.set(docxBytes.subarray(0, 64), 0)
  await reject('an Office file over 8 MB', [{ name: 'huge.docx', data: oversized.toString('base64') }], /larger than 8 MB/)
  // A CRC mismatch: flip one byte in a stored document part.
  const stored = docxFixture()
  const at = stored.indexOf(Buffer.from('Launch date'))
  stored[at] ^= 0x20
  await reject('corrupted contents', [{ name: 'broken.docx', data: stored.toString('base64') }], /damaged or incomplete/)
  // A 20,000-character Word document plus two 39,000-character text files exceeds the 90,000-character total.
  const longDocx = docxFixture({ body: [`<w:p><w:r><w:t>${'m'.repeat(20_000)}</w:t></w:r></w:p>`] }).toString('base64')
  await reject(
    'Office text plus text files over 90,000 characters',
    [{ name: 'long.docx', data: longDocx }, { name: 'one.txt', text: 'a'.repeat(39_000) }, { name: 'two.txt', text: 'b'.repeat(39_000) }],
    /Attached text is too large in total.*90,000 characters/,
  )
  assert.equal(upstream.length, before, 'no invalid Office attachment triggers a provider call')
  const count = await d1.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?').bind(id).first()
  assert.equal(count.n, 0, 'nothing is saved for a refused send')

  // Three 5.6 MB Office files exceed the 16 MB combined limit (each is under 8 MB).
  const padding = Buffer.alloc(5_600_000)
  const bigDocx = makeZip([
    ['word/document.xml', '<w:document><w:body><w:p><w:r><w:t>Padded memo</w:t></w:r></w:p></w:body></w:document>'],
    ['word/media/pad.bin', padding],
  ]).toString('base64')
  const combined = await call('POST', `/api/conversations/${id}/messages`, {
    cookie: alice.cookie, withEnv: BOTH,
    body: { content: 'Read these.', model: 'groq:llama-3.3-70b', attachments: [1, 2, 3].map((n) => ({ name: `pad-${n}.docx`, data: bigDocx })) },
  })
  assert.equal(combined.status, 400, combined.text)
  assert.match(combined.data.error, /Office files are too large in total.*16 MB combined/)
  assert.equal(upstream.length, before, 'the combined limit refuses before any provider call')
})

/* ----------------------------- Code workbench ---------------------------- */
// The workbench draft is plain text stored per account. These tests check the
// round trip, account isolation, validation and rate limiting; nothing here
// executes code, because runs happen only in the browser sandbox worker.

await test('code draft: needs sign-in, round-trips, clears with an empty string and is isolated per account', async () => {
  assert.equal((await call('GET', '/api/code/draft')).status, 401, 'reading a draft needs a session')
  assert.equal((await call('PUT', '/api/code/draft', { body: { content: 'x' } })).status, 401, 'saving a draft needs a session')

  const empty = await call('GET', '/api/code/draft', { cookie: alice.cookie })
  assert.equal(empty.status, 200, empty.text)
  assert.deepEqual(empty.data.draft, { content: '', updatedAt: null }, 'a new account starts with an empty draft')

  const snippet = "console.log('hello', { a: 1 })\n// line two\n"
  const saved = await call('PUT', '/api/code/draft', { cookie: alice.cookie, body: { content: snippet } })
  assert.equal(saved.status, 200, saved.text)
  assert.equal(saved.data.draft.content, snippet)
  assert.equal(typeof saved.data.draft.updatedAt, 'number')

  const readBack = await call('GET', '/api/code/draft', { cookie: alice.cookie })
  assert.equal(readBack.data.draft.content, snippet, 'the saved draft comes back unchanged')
  assert.equal(readBack.data.draft.updatedAt, saved.data.draft.updatedAt)

  // Bob has his own draft and never sees Alice's.
  assert.deepEqual((await call('GET', '/api/code/draft', { cookie: bob.cookie })).data.draft, { content: '', updatedAt: null })
  assert.equal((await call('PUT', '/api/code/draft', { cookie: bob.cookie, body: { content: 'bob draft' } })).status, 200)
  assert.equal((await call('GET', '/api/code/draft', { cookie: alice.cookie })).data.draft.content, snippet, 'Bob saving does not touch Alice')
  assert.equal((await call('GET', '/api/code/draft', { cookie: bob.cookie })).data.draft.content, 'bob draft')
  assert.equal((await d1.prepare('SELECT COUNT(*) AS n FROM code_drafts').first()).n, 2, 'one draft row per account')

  // Saving again updates the single row instead of adding one.
  const second = await call('PUT', '/api/code/draft', { cookie: alice.cookie, body: { content: '// second version' } })
  assert.equal(second.status, 200)
  assert.equal((await call('GET', '/api/code/draft', { cookie: alice.cookie })).data.draft.content, '// second version')
  assert.equal((await d1.prepare('SELECT COUNT(*) AS n FROM code_drafts').first()).n, 2, 'updating a draft does not add a row')

  // An empty string clears the draft but keeps the row (and its timestamp).
  const cleared = await call('PUT', '/api/code/draft', { cookie: alice.cookie, body: { content: '' } })
  assert.equal(cleared.status, 200, cleared.text)
  const afterClear = await call('GET', '/api/code/draft', { cookie: alice.cookie })
  assert.equal(afterClear.data.draft.content, '')
  assert.equal(typeof afterClear.data.draft.updatedAt, 'number')
  assert.equal((await call('GET', '/api/code/draft', { cookie: bob.cookie })).data.draft.content, 'bob draft', 'clearing Alice does not touch Bob')
})

await test('code draft: refuses non-text, oversized and cross-site saves', async () => {
  const before = (await call('GET', '/api/code/draft', { cookie: alice.cookie })).data.draft
  const reject = async (body, pattern, label) => {
    const response = await call('PUT', '/api/code/draft', { cookie: alice.cookie, body })
    assert.equal(response.status, 400, `${label}: ${response.text}`)
    assert.match(response.data.error, pattern, label)
  }
  await reject({ content: 42 }, /draft content must be text/, 'a number')
  await reject({}, /draft content must be text/, 'missing content')
  await reject({ content: null }, /draft content must be text/, 'null')
  await reject({ content: ['a'] }, /draft content must be text/, 'an array')
  await reject({ content: 'a'.repeat(100_001) }, /at most 100,000 characters/, 'one character over the limit')
  assert.deepEqual((await call('GET', '/api/code/draft', { cookie: alice.cookie })).data.draft, before, 'a refused save leaves the draft as it was')

  // Exactly at the limit is accepted, and the large response echoes it back.
  const atLimit = await call('PUT', '/api/code/draft', { cookie: alice.cookie, body: { content: 'b'.repeat(100_000) } })
  assert.equal(atLimit.status, 200, atLimit.text)
  assert.equal(atLimit.data.draft.content.length, 100_000)
  assert.equal((await call('PUT', '/api/code/draft', { cookie: alice.cookie, body: { content: '' } })).status, 200, 'reset the draft')

  // CSRF: another site cannot save into Alice's draft with her cookie.
  const evil = await worker.fetch(new Request(`${ORIGIN}/api/code/draft`, {
    method: 'PUT', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json', Cookie: alice.cookie }, body: JSON.stringify({ content: 'csrf' }),
  }), env, { waitUntil() {} })
  assert.equal(evil.status, 403, 'cross-origin draft saves are blocked')
  assert.equal((await call('GET', '/api/code/draft', { cookie: alice.cookie })).data.draft.content, '', 'the cross-site save changed nothing')
})

await test('code draft: saves are rate limited per account', async () => {
  const drafter = await register('Draft Tester', 'draft-tester@example.test', { ip: 'ip-draft-tester' })
  for (let i = 0; i < 300; i++) {
    const response = await call('PUT', '/api/code/draft', { cookie: drafter.cookie, body: { content: `// save ${i}` } })
    assert.equal(response.status, 200, `save ${i}: ${response.text}`)
  }
  const limited = await call('PUT', '/api/code/draft', { cookie: drafter.cookie, body: { content: '// one too many' } })
  assert.equal(limited.status, 429, limited.text)
  assert.match(limited.data.error, /Drafts were saved too often/)
  assert.ok(Number(limited.headers.get('retry-after')) > 0, 'Retry-After is sent')
  assert.equal((await call('GET', '/api/code/draft', { cookie: drafter.cookie })).data.draft.content, '// save 299', 'the limited save did not overwrite the draft')

  // The limit is per account: Alice can still save right after Dave is limited.
  assert.equal((await call('PUT', '/api/code/draft', { cookie: alice.cookie, body: { content: '// alice still saves' } })).status, 200)
  assert.equal((await call('PUT', '/api/code/draft', { cookie: alice.cookie, body: { content: '' } })).status, 200)
})

/* ------------------------- GitHub repository browsing --------------------- */
// The three /api/repos routes read public GitHub repositories with the
// connected account's token. GitHub itself is stubbed through stubReply; the
// token stored in D1 is real AES-GCM ciphertext produced by encryptToken.

function githubCalls() {
  return upstream.filter((item) => item.url.startsWith('https://api.github.com/'))
}

async function connectGithub(session, { token = 'gho_gina_token', expiresAt = null, refreshEnc = null } = {}) {
  const accessEnc = await encryptToken(INT_ENV, token)
  await d1.prepare(
    `INSERT INTO integrations (id, user_id, provider, account, scopes, access_enc, refresh_enc, expires_at, connected_at, last_used_at)
     VALUES (?, ?, 'github', 'gina-gh', 'read:user,public_repo', ?, ?, ?, ?, NULL)
     ON CONFLICT(user_id, provider) DO UPDATE SET
       access_enc = excluded.access_enc, refresh_enc = excluded.refresh_enc, expires_at = excluded.expires_at, connected_at = excluded.connected_at`,
  ).bind(crypto.randomUUID(), session.user.id, accessEnc, refreshEnc, expiresAt, Date.now()).run()
}

function githubRow(userId) {
  return d1.prepare('SELECT * FROM integrations WHERE user_id = ? AND provider = ?').bind(userId, 'github').first()
}

const PUBLIC_META = { body: { full_name: 'gina/notes', private: false, default_branch: 'main' } }

await test('repos: need a session, a configured GitHub integration and a readable connection before anything reaches GitHub', async () => {
  assert.equal((await call('GET', '/api/repos')).status, 401, 'listing repositories needs a session')
  assert.equal((await call('GET', '/api/repos/gina/notes/tree')).status, 401, 'listing a folder needs a session')
  assert.equal((await call('GET', '/api/repos/gina/notes/file?path=README.md')).status, 401, 'reading a file needs a session')

  clearStubs()
  const before = githubCalls().length

  // Not configured: names what the operator must set, before any connection lookup.
  const unconfigured = await call('GET', '/api/repos', { cookie: alice.cookie, withEnv: env })
  assert.equal(unconfigured.status, 503, unconfigured.text)
  assert.equal(unconfigured.data.code, 'not_configured')
  assert.deepEqual(unconfigured.data.missing, ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'TOKEN_ENCRYPTION_KEY'])

  // Configured but not connected.
  const notConnected = await call('GET', '/api/repos', { cookie: alice.cookie, withEnv: INT_ENV })
  assert.equal(notConnected.status, 409, notConnected.text)
  assert.equal(notConnected.data.code, 'not_connected')
  assert.match(notConnected.data.error, /Integrations/)
  const treeNotConnected = await call('GET', '/api/repos/gina/notes/tree', { cookie: alice.cookie, withEnv: INT_ENV })
  assert.equal(treeNotConnected.status, 409)
  assert.equal(treeNotConnected.data.code, 'not_connected')
  assert.equal(githubCalls().length, before, 'no GitHub request is made for unconfigured or unconnected accounts')

  // Connected with ciphertext the server cannot open (for example after the key changed).
  await d1.prepare(
    `INSERT INTO integrations (id, user_id, provider, account, scopes, access_enc, refresh_enc, expires_at, connected_at, last_used_at)
     VALUES (?, ?, 'github', 'alice-gh', 'read:user,public_repo', 'v1.bogus.bogus', NULL, NULL, ?, NULL)`,
  ).bind(crypto.randomUUID(), alice.user.id, Date.now()).run()
  const unreadable = await call('GET', '/api/repos', { cookie: alice.cookie, withEnv: INT_ENV })
  assert.equal(unreadable.status, 409, unreadable.text)
  assert.equal(unreadable.data.code, 'reconnect')
  assert.equal(githubCalls().length, before, 'an unreadable token never reaches GitHub')
  await d1.prepare('DELETE FROM integrations WHERE user_id = ? AND provider = ?').bind(alice.user.id, 'github').run()

  // An expired connection with nothing to renew it with asks to reconnect.
  await connectGithub(alice, { expiresAt: Date.now() - 60_000 })
  const expired = await call('GET', '/api/repos', { cookie: alice.cookie, withEnv: INT_ENV })
  assert.equal(expired.status, 409, expired.text)
  assert.equal(expired.data.code, 'reauth')
  assert.equal(githubCalls().length, before)
  await d1.prepare('DELETE FROM integrations WHERE user_id = ? AND provider = ?').bind(alice.user.id, 'github').run()
})

const gina = await register('Gina Repo', 'gina-repo@example.test', { ip: 'ip-gina-repo' })

await test('repos: the list shows only public repositories, maps fields, sends the decrypted token and audits the read', async () => {
  await connectGithub(gina)
  clearStubs()
  stubReply('api.github.com/user/repos?', {
    body: [
      { full_name: 'gina/notes', name: 'notes', private: false, description: 'Course notes', language: 'JavaScript', stargazers_count: 12, updated_at: '2026-12-20T09:30:00Z', default_branch: 'main' },
      { full_name: 'gina/secret-plans', name: 'secret-plans', private: true, description: 'must never be listed', language: 'Shell', stargazers_count: 1, updated_at: '2026-12-21T09:30:00Z', default_branch: 'main' },
      { full_name: 'gina/empty-desc', name: 'empty-desc', private: false, description: null, language: null, stargazers_count: 0, updated_at: 'not-a-date', default_branch: 'trunk' },
      { full_name: 'not a repo/name', private: false },
      { private: false },
      null,
    ],
  })

  const before = upstream.length
  const res = await call('GET', '/api/repos', { cookie: gina.cookie, withEnv: INT_ENV })
  assert.equal(res.status, 200, res.text)
  assert.deepEqual(res.data.repositories.map((repo) => repo.fullName), ['gina/notes', 'gina/empty-desc'], 'private and malformed entries are left out')
  const [notes, plain] = res.data.repositories
  assert.deepEqual(notes, {
    fullName: 'gina/notes', name: 'notes', owner: 'gina', description: 'Course notes', language: 'JavaScript',
    stars: 12, updatedAt: Date.UTC(2026, 11, 20, 9, 30), defaultBranch: 'main',
  })
  assert.equal(plain.description, '')
  assert.equal(plain.language, '')
  assert.equal(plain.stars, 0)
  assert.equal(plain.updatedAt, null, 'an unreadable date becomes null')
  assert.equal(plain.defaultBranch, 'trunk')
  assert.ok(!res.text.includes('secret-plans') && !res.text.includes('must never be listed'), 'private repositories never appear in the reply')
  assert.ok(!res.text.includes('gho_gina_token'), 'the access token never comes back to the browser')

  const calls = upstream.slice(before)
  assert.equal(calls.length, 1)
  const listCall = calls[0]
  assert.equal(listCall.method, 'GET')
  assert.equal(listCall.headers.Authorization, 'Bearer gho_gina_token', 'the stored token was decrypted for the GitHub read')
  assert.equal(listCall.headers.Accept, 'application/vnd.github+json')
  assert.equal(listCall.headers['X-GitHub-Api-Version'], '2022-11-28')
  assert.match(listCall.url, /\/user\/repos\?sort=pushed&per_page=100&affiliation=owner,collaborator,organization_member&visibility=public$/)

  const row = await githubRow(gina.user.id)
  assert.equal(typeof row.last_used_at, 'number', 'last_used_at is recorded')
  const auditRow = await d1.prepare('SELECT * FROM audit_logs WHERE user_id = ? AND action = ? ORDER BY created_at DESC LIMIT 1')
    .bind(gina.user.id, 'repo.read').first()
  assert.ok(auditRow, 'the repository list is audited')
  assert.equal(auditRow.detail, null)
})

await test('repos: a folder listing checks the repository is public, puts folders first and rejects invalid paths before calling GitHub', async () => {
  clearStubs()
  stubReply('api.github.com/repos/gina/notes/contents/', ({ url }) => {
    const path = decodeURIComponent(url.split('/contents/')[1].split('?')[0])
    if (path === 'docs') {
      return { body: [
        { name: 'guide.md', path: 'docs/guide.md', type: 'file', size: 2048 },
        { name: 'api', path: 'docs/api', type: 'dir', size: 0 },
      ] }
    }
    return { status: 404, body: { message: 'Not Found' } }
  })
  // The root contents URL has no trailing slash, so it needs its own stub
  // (after the subfolder stub, which it does not match, and before the metadata stub).
  stubReply('api.github.com/repos/gina/notes/contents', {
    body: [
      { name: 'src', path: 'src', type: 'dir', size: 0 },
      { name: 'README.md', path: 'README.md', type: 'file', size: 120 },
      { name: '.github', path: '.github', type: 'dir', size: 0 },
      { name: 'zeta.js', path: 'zeta.js', type: 'file', size: 40 },
      { name: 'link', path: 'link', type: 'symlink', size: 9 },
      { name: 'sub', path: 'sub', type: 'submodule', size: 0 },
      { name: 'odd', path: 'odd', type: 'file' },
    ],
  })
  stubReply('api.github.com/repos/gina/notes', PUBLIC_META)
  stubReply('api.github.com/repos/gina/private-one', { body: { full_name: 'gina/private-one', private: true, default_branch: 'main' } })
  stubReply('api.github.com/repos/gina/private-one/contents', { body: [] })
  stubReply('api.github.com/repos/gina/gone', { status: 404, body: { message: 'Not Found' } })

  const before = upstream.length
  const root = await call('GET', '/api/repos/gina/notes/tree', { cookie: gina.cookie, withEnv: INT_ENV })
  assert.equal(root.status, 200, root.text)
  assert.equal(root.data.owner, 'gina')
  assert.equal(root.data.repo, 'notes')
  assert.equal(root.data.fullName, 'gina/notes')
  assert.equal(root.data.path, '')
  assert.equal(root.data.ref, 'main', 'the repository default branch is reported when no ref is given')
  assert.deepEqual(root.data.entries.map((entry) => `${entry.type[0]}:${entry.name}`), [
    'd:.github', 'd:src', 'f:odd', 'f:README.md', 'f:zeta.js',
  ], 'folders come first, then files, each sorted case-insensitively by name; symlinks and submodules are left out')
  assert.equal(root.data.entries.find((entry) => entry.name === 'README.md').size, 120)
  assert.equal(root.data.entries.find((entry) => entry.name === 'odd').size, null, 'a missing size becomes null')
  assert.equal(root.data.entries.find((entry) => entry.name === '.github').size, null, 'folders have no size')
  const rootCalls = upstream.slice(before)
  assert.equal(rootCalls.length, 2, 'one metadata check and one contents read')
  assert.equal(rootCalls[0].url, 'https://api.github.com/repos/gina/notes')
  assert.equal(rootCalls[1].url, 'https://api.github.com/repos/gina/notes/contents')
  for (const item of rootCalls) assert.equal(item.headers.Authorization, 'Bearer gho_gina_token')

  // A subfolder is requested with an encoded path and an optional ref.
  const sub = await call('GET', '/api/repos/gina/notes/tree?path=docs&ref=release%2F1.2', { cookie: gina.cookie, withEnv: INT_ENV })
  assert.equal(sub.status, 200, sub.text)
  assert.equal(sub.data.path, 'docs')
  assert.equal(sub.data.ref, 'release/1.2')
  assert.deepEqual(sub.data.entries, [
    { name: 'api', path: 'docs/api', type: 'dir', size: null },
    { name: 'guide.md', path: 'docs/guide.md', type: 'file', size: 2048 },
  ])
  assert.ok(upstream.at(-1).url.endsWith('/repos/gina/notes/contents/docs?ref=release%2F1.2'), 'path segments and ref are URL-encoded')
  const subAudit = await d1.prepare('SELECT * FROM audit_logs WHERE user_id = ? AND action = ? ORDER BY created_at DESC LIMIT 1')
    .bind(gina.user.id, 'repo.read').first()
  assert.equal(subAudit.detail, 'gina/notes/docs', 'the audit detail names the repository and folder, never file content')

  // Invalid input is refused before any GitHub call.
  const countBefore = githubCalls().length
  for (const bad of ['../secret', '/etc/passwd', 'docs//x', 'docs/./x', 'a\\b', 'x'.repeat(1001)]) {
    const res = await call('GET', `/api/repos/gina/notes/tree?path=${encodeURIComponent(bad)}`, { cookie: gina.cookie, withEnv: INT_ENV })
    assert.equal(res.status, 400, `path ${JSON.stringify(bad.slice(0, 20))}: ${res.text}`)
    assert.equal(res.data.code, 'invalid_path')
  }
  for (const bad of ['..', 'a..b', '-main', '/main', 'main/', 'a b', 'x'.repeat(201)]) {
    const res = await call('GET', `/api/repos/gina/notes/tree?ref=${encodeURIComponent(bad)}`, { cookie: gina.cookie, withEnv: INT_ENV })
    assert.equal(res.status, 400, `ref ${JSON.stringify(bad.slice(0, 20))}: ${res.text}`)
    assert.equal(res.data.code, 'invalid_ref')
  }
  // (".." never reaches this check: the URL parser collapses it before routing, so the route is simply not found.)
  for (const [owner, repo] of [['bad owner', 'notes'], ['gina', 'bad!repo'], ['gina', 'a b']]) {
    const res = await call('GET', `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tree`, { cookie: gina.cookie, withEnv: INT_ENV })
    assert.equal(res.status, 400, `${owner}/${repo}: ${res.text}`)
    assert.equal(res.data.code, 'invalid_repo')
  }
  assert.equal(githubCalls().length, countBefore, 'invalid input never reaches GitHub')

  // Private repositories are refused even when the token could read them.
  const priv = await call('GET', '/api/repos/gina/private-one/tree', { cookie: gina.cookie, withEnv: INT_ENV })
  assert.equal(priv.status, 403, priv.text)
  assert.equal(priv.data.code, 'private_repo')
  assert.match(priv.data.error, /only browses public repositories/)
  assert.ok(!upstream.some((item) => item.url.includes('private-one/contents')), 'a private repository is refused before its contents are requested')

  // A missing or empty repository, a folder request that hits a file, and upstream rate limits each map to their own status.
  const gone = await call('GET', '/api/repos/gina/gone/tree', { cookie: gina.cookie, withEnv: INT_ENV })
  assert.equal(gone.status, 404, gone.text)
  assert.equal(gone.data.code, 'not_found')

  clearStubs()
  stubReply('api.github.com/repos/gina/notes/contents/', { body: { name: 'README.md', path: 'README.md', type: 'file', size: 10, encoding: 'base64', content: 'aGk=' } })
  stubReply('api.github.com/repos/gina/notes', PUBLIC_META)
  const notDir = await call('GET', '/api/repos/gina/notes/tree?path=README.md', { cookie: gina.cookie, withEnv: INT_ENV })
  assert.equal(notDir.status, 400, notDir.text)
  assert.equal(notDir.data.code, 'not_a_directory')

  clearStubs()
  stubReply('api.github.com/repos/gina/empty-repo/contents', { status: 404, body: { message: 'This repository is empty.' } })
  stubReply('api.github.com/repos/gina/empty-repo', { body: { full_name: 'gina/empty-repo', private: false, default_branch: 'main' } })
  const empty = await call('GET', '/api/repos/gina/empty-repo/tree', { cookie: gina.cookie, withEnv: INT_ENV })
  assert.equal(empty.status, 409, empty.text)
  assert.equal(empty.data.code, 'empty_repo')

  clearStubs()
  stubReply('api.github.com/repos/gina/notes', () => new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
    status: 403, headers: { 'Content-Type': 'application/json', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 300) },
  }))
  const limited = await call('GET', '/api/repos/gina/notes/tree', { cookie: gina.cookie, withEnv: INT_ENV })
  assert.equal(limited.status, 429, limited.text)
  assert.equal(limited.data.code, 'upstream_rate_limited')
  assert.match(limited.data.error, /request limit/)
})

await test('repos: importing a file decodes UTF-8 text, truncates at 100,000 characters and refuses binary, oversized, folder and link entries', async () => {
  const b64 = (text) => Buffer.from(text, 'utf8').toString('base64')
  const wrappedB64 = (text) => b64(text).replace(/(.{60})/g, '$1\n')
  const readme = '# Notes\n\nHello ✓ 世界\n'
  const big = 'a'.repeat(120_000)
  const files = {
    'README.md': { name: 'README.md', path: 'README.md', type: 'file', size: Buffer.byteLength(readme), encoding: 'base64', content: wrappedB64(readme) },
    'big.txt': { name: 'big.txt', path: 'big.txt', type: 'file', size: big.length, encoding: 'base64', content: b64(big) },
    'huge.txt': { name: 'huge.txt', path: 'huge.txt', type: 'file', size: 250_000, encoding: 'none', content: '' },
    'latin.bin': { name: 'latin.bin', path: 'latin.bin', type: 'file', size: 4, encoding: 'base64', content: Buffer.from([0x50, 0x4b, 0x00, 0x04]).toString('base64') },
    'not-utf8.txt': { name: 'not-utf8.txt', path: 'not-utf8.txt', type: 'file', size: 3, encoding: 'base64', content: Buffer.from([0xff, 0xfe, 0x41]).toString('base64') },
    'empty.txt': { name: 'empty.txt', path: 'empty.txt', type: 'file', size: 0, encoding: 'base64', content: '' },
    'link': { name: 'link', path: 'link', type: 'symlink', size: 9 },
    'module': { name: 'module', path: 'module', type: 'submodule', size: 0 },
  }
  clearStubs()
  stubReply('api.github.com/repos/gina/notes/contents/', ({ url }) => {
    const path = decodeURIComponent(url.split('/contents/')[1].split('?')[0])
    if (path === 'docs') return { body: [{ name: 'guide.md', path: 'docs/guide.md', type: 'dir', size: 0 }] } // arrays are folders
    const file = files[path]
    if (!file) return { status: 404, body: { message: 'Not Found' } }
    return { body: file }
  })
  stubReply('api.github.com/repos/gina/notes', PUBLIC_META)

  const importFile = (path) => call('GET', `/api/repos/gina/notes/file?path=${encodeURIComponent(path)}`, { cookie: gina.cookie, withEnv: INT_ENV })

  // Plain UTF-8 text, with GitHub's wrapped base64 and a multi-byte character.
  const readmeRes = await importFile('README.md')
  assert.equal(readmeRes.status, 200, readmeRes.text)
  assert.deepEqual(readmeRes.data.file, {
    owner: 'gina', repo: 'notes', fullName: 'gina/notes', path: 'README.md', name: 'README.md',
    size: Buffer.byteLength(readme), ref: 'main', text: readme, truncated: false,
  })
  const importAudit = await d1.prepare('SELECT * FROM audit_logs WHERE user_id = ? AND action = ? ORDER BY created_at DESC LIMIT 1')
    .bind(gina.user.id, 'repo.import').first()
  assert.ok(importAudit, 'the import is audited')
  assert.equal(importAudit.detail, 'gina/notes/README.md')
  assert.ok(!importAudit.detail.includes('Notes') && !importAudit.detail.includes('\n'), 'no file content is written to the audit log')
  assert.ok(!readmeRes.text.includes('gho_gina_token'))
  const readmeCall = upstream.at(-1)
  assert.equal(readmeCall.url, 'https://api.github.com/repos/gina/notes/contents/README.md')
  assert.equal(readmeCall.headers.Authorization, 'Bearer gho_gina_token')

  // An empty text file is a valid import.
  const emptyRes = await importFile('empty.txt')
  assert.equal(emptyRes.status, 200, emptyRes.text)
  assert.equal(emptyRes.data.file.text, '')
  assert.equal(emptyRes.data.file.truncated, false)

  // Text longer than 100,000 characters is cut and flagged.
  const bigRes = await importFile('big.txt')
  assert.equal(bigRes.status, 200, bigRes.text)
  assert.equal(bigRes.data.file.text.length, 100_000)
  assert.equal(bigRes.data.file.text, big.slice(0, 100_000))
  assert.equal(bigRes.data.file.truncated, true)
  assert.equal(bigRes.data.file.size, 120_000, 'the reported size is the real file size')

  // Over 200 KB, no base64 body, binary bytes, invalid UTF-8, folders and links are refused.
  const huge = await importFile('huge.txt')
  assert.equal(huge.status, 413, huge.text)
  assert.equal(huge.data.code, 'too_large')
  const nulls = await importFile('latin.bin')
  assert.equal(nulls.status, 415, nulls.text)
  assert.equal(nulls.data.code, 'binary')
  const badUtf8 = await importFile('not-utf8.txt')
  assert.equal(badUtf8.status, 415, badUtf8.text)
  assert.equal(badUtf8.data.code, 'binary')
  const folder = await importFile('docs')
  assert.equal(folder.status, 400, folder.text)
  assert.equal(folder.data.code, 'is_directory')
  for (const entry of ['link', 'module']) {
    const res = await importFile(entry)
    assert.equal(res.status, 415, `${entry}: ${res.text}`)
    assert.equal(res.data.code, 'unsupported')
  }

  // A file request needs a real file path.
  for (const bad of ['', 'docs/', '/abs.txt', 'a/../b']) {
    const res = await call('GET', `/api/repos/gina/notes/file?path=${encodeURIComponent(bad)}`, { cookie: gina.cookie, withEnv: INT_ENV })
    assert.equal(res.status, 400, `path ${JSON.stringify(bad)}: ${res.text}`)
    assert.equal(res.data.code, 'invalid_path')
  }
  const noParam = await call('GET', '/api/repos/gina/notes/file', { cookie: gina.cookie, withEnv: INT_ENV })
  assert.equal(noParam.status, 400)
  assert.equal(noParam.data.code, 'invalid_path')
})

await test('repos: GitHub auth, missing-repository and network failures map to honest statuses without leaking the token', async () => {
  clearStubs()
  const list = () => call('GET', '/api/repos', { cookie: gina.cookie, withEnv: INT_ENV })

  stubReply('api.github.com/user/repos?', { status: 401, body: { message: 'Bad credentials' } })
  const revoked = await list()
  assert.equal(revoked.status, 409, revoked.text)
  assert.equal(revoked.data.code, 'reauth')
  assert.match(revoked.data.error, /revoked or the permission removed/)
  assert.ok(!revoked.text.includes('gho_gina_token'))

  clearStubs()
  stubReply('api.github.com/user/repos?', { status: 403, body: { message: 'Resource not accessible by integration' } })
  const forbidden = await list()
  assert.equal(forbidden.status, 409, forbidden.text)
  assert.equal(forbidden.data.code, 'reauth')

  clearStubs()
  stubReply('api.github.com/user/repos?', { status: 500, body: { message: 'Server Error' } })
  const broken = await list()
  assert.equal(broken.status, 502, broken.text)
  assert.equal(broken.data.code, 'provider_error')
  assert.match(broken.data.error, /answered with an error \(500\)/)

  clearStubs()
  stubReply('api.github.com/user/repos?', { status: 200, body: 'not json' })
  const garbled = await list()
  assert.equal(garbled.status, 502, garbled.text)
  assert.equal(garbled.data.code, 'provider_error')

  clearStubs()
  stubReply('api.github.com/user/repos?', () => { throw new TypeError('network unreachable') })
  const offline = await list()
  assert.equal(offline.status, 502, offline.text)
  assert.equal(offline.data.code, 'unreachable')
  assert.match(offline.data.error, /could not be reached/)
})

await test('repos: reads are rate limited per account and a limited account never reaches GitHub', async () => {
  const reader = await register('Repo Reader', 'repo-reader@example.test', { ip: 'ip-repo-reader' })
  await connectGithub(reader, { token: 'gho_reader_token' })
  clearStubs()
  stubReply('api.github.com/user/repos?', { body: [] })

  for (let i = 0; i < 120; i += 1) {
    const res = await call('GET', '/api/repos', { cookie: reader.cookie, withEnv: INT_ENV })
    assert.equal(res.status, 200, `request ${i + 1}: ${res.text}`)
  }
  const countBefore = githubCalls().length
  const limited = await call('GET', '/api/repos', { cookie: reader.cookie, withEnv: INT_ENV })
  assert.equal(limited.status, 429, limited.text)
  assert.match(limited.data.error, /Too many GitHub requests/)
  assert.ok(Number(limited.headers.get('retry-after')) > 0, 'Retry-After is sent')
  assert.equal(githubCalls().length, countBefore, 'the 121st request never reaches GitHub')

  // The limit is per account: another connected account can still browse.
  clearStubs()
  stubReply('api.github.com/user/repos?', { body: [] })
  const other = await call('GET', '/api/repos', { cookie: gina.cookie, withEnv: INT_ENV })
  assert.equal(other.status, 200, other.text)
})

/* ---------------------------- Website and app builder --------------------- */

await test('sites: templates, creation from a template, ownership and validation', async () => {
  const sam = await register('Sam Sites', 'sam-sites@example.test', { ip: 'ip-sam-sites' })
  const nina = await register('Nina Sites', 'nina-sites@example.test', { ip: 'ip-nina-sites' })

  // Everything needs a session.
  for (const [method, path] of [['GET', '/api/sites'], ['GET', '/api/sites/templates'], ['POST', '/api/sites'], ['GET', '/api/sites/site-12345678'], ['PUT', '/api/sites/site-12345678'], ['POST', '/api/sites/site-12345678/publish'], ['POST', '/api/sites/site-12345678/unpublish'], ['DELETE', '/api/sites/site-12345678']]) {
    const res = await call(method, path, { ip: 'ip-sam-sites', body: method === 'POST' || method === 'PUT' ? {} : undefined })
    assert.equal(res.status, 401, `${method} ${path} without a session: ${res.text}`)
  }

  const templates = await call('GET', '/api/sites/templates', { cookie: sam.cookie })
  assert.equal(templates.status, 200, templates.text)
  assert.deepEqual(templates.data.templates.map((item) => item.id), ['blank', 'landing', 'todo', 'tip'])
  for (const template of templates.data.templates) {
    assert.ok(template.name && template.description && template.defaultName, 'templates have a name and description')
    assert.ok(!('html' in template) && !('css' in template) && !('js' in template), 'the template list does not ship starter code')
  }

  // Defaults: no template means blank, no name means the template's default name.
  const blank = await call('POST', '/api/sites', { cookie: sam.cookie, ip: 'ip-sam-sites', body: {} })
  assert.equal(blank.status, 201, blank.text)
  assert.equal(blank.data.site.template, 'blank')
  assert.equal(blank.data.site.name, 'Untitled site')
  assert.equal(blank.data.site.status, 'draft')
  assert.equal(blank.data.site.slug, null)
  assert.equal(blank.data.site.url, null)
  assert.equal(blank.data.site.publishedAt, null)
  assert.equal(blank.data.site.hasUnpublishedChanges, false)
  assert.match(blank.data.site.html, /id="hello"/)
  assert.ok(blank.data.site.css.length > 100 && blank.data.site.js.includes('addEventListener'))
  assert.ok(blank.data.site.createdAt > 0 && blank.data.site.updatedAt > 0)

  const todo = await call('POST', '/api/sites', { cookie: sam.cookie, ip: 'ip-sam-sites', body: { template: 'todo' } })
  assert.equal(todo.status, 201, todo.text)
  assert.equal(todo.data.site.template, 'todo')
  assert.equal(todo.data.site.name, 'To-do list')
  assert.match(todo.data.site.html, /id="add-form"/)
  assert.match(todo.data.site.js, /const tasks = \[\]/)

  const landing = await call('POST', '/api/sites', { cookie: sam.cookie, ip: 'ip-sam-sites', body: { template: 'landing', name: '  My   fieldnotes  ' } })
  assert.equal(landing.status, 201, landing.text)
  assert.equal(landing.data.site.name, 'My fieldnotes')
  assert.equal(landing.data.site.template, 'landing')
  assert.match(landing.data.site.html, /Fieldnote/)

  const tip = await call('POST', '/api/sites', { cookie: sam.cookie, ip: 'ip-sam-sites', body: { template: 'tip' } })
  assert.equal(tip.status, 201, tip.text)
  assert.match(tip.data.site.html, /id="tip-form"/)

  // Bad input never creates a row.
  for (const [body, status, code] of [
    [{ template: 'blog' }, 400, 'unknown_template'],
    [{ template: 5 }, 400, 'unknown_template'],
    [{ template: null }, 400, 'unknown_template'],
    [{ name: 42 }, 400, undefined],
    [{ name: 'x'.repeat(61) }, 400, undefined],
  ]) {
    const before = (await d1.prepare('SELECT COUNT(*) AS n FROM sites WHERE user_id = ?').bind(sam.user.id).first()).n
    const res = await call('POST', '/api/sites', { cookie: sam.cookie, ip: 'ip-sam-sites', body })
    assert.equal(res.status, status, `${JSON.stringify(body).slice(0, 40)}: ${res.text}`)
    if (code) assert.equal(res.data.code, code)
    assert.equal((await d1.prepare('SELECT COUNT(*) AS n FROM sites WHERE user_id = ?').bind(sam.user.id).first()).n, before, 'rejected input adds no site')
  }

  // The list returns summaries only (no file contents), newest edit first.
  const list = await call('GET', '/api/sites', { cookie: sam.cookie })
  assert.equal(list.status, 200, list.text)
  assert.equal(list.data.sites.length, 4)
  for (const summary of list.data.sites) {
    assert.ok(!('html' in summary) && !('css' in summary) && !('js' in summary), 'the list omits file contents')
  }
  assert.equal(list.data.sites[0].id, tip.data.site.id, 'most recently created/updated site comes first')

  // Reading and saving your own site works; another account gets 404 on every route.
  const id = todo.data.site.id
  const own = await call('GET', `/api/sites/${id}`, { cookie: sam.cookie })
  assert.equal(own.status, 200, own.text)
  assert.equal(own.data.site.js, todo.data.site.js)

  for (const [method, path, body] of [
    ['GET', `/api/sites/${id}`, undefined],
    ['PUT', `/api/sites/${id}`, { name: 'Stolen', html: 'x', css: '', js: '' }],
    ['POST', `/api/sites/${id}/publish`, undefined],
    ['POST', `/api/sites/${id}/unpublish`, undefined],
    ['DELETE', `/api/sites/${id}`, undefined],
  ]) {
    const res = await call(method, path, { cookie: nina.cookie, ip: 'ip-nina-sites', body })
    assert.equal(res.status, 404, `another account cannot ${method} ${path}: ${res.text}`)
  }
  assert.equal((await call('GET', '/api/sites', { cookie: nina.cookie })).data.sites.length, 0, 'another account has no sites')

  const savedName = '  Renamed   list  '
  const html = '<main><h1>Renamed</h1><p>Saved body</p></main>'
  const css = 'body { color: rebeccapurple; }'
  const js = 'console.log("saved")'
  const saved = await call('PUT', `/api/sites/${id}`, { cookie: sam.cookie, ip: 'ip-sam-sites', body: { name: savedName, html, css, js } })
  assert.equal(saved.status, 200, saved.text)
  assert.equal(saved.data.site.name, 'Renamed list')
  assert.equal(saved.data.site.html, html)
  assert.equal(saved.data.site.css, css)
  assert.equal(saved.data.site.js, js)
  assert.ok(saved.data.site.updatedAt > own.data.site.updatedAt, 'saving moves updatedAt forward')
  assert.equal(saved.data.site.status, 'draft')
  const reread = await call('GET', `/api/sites/${id}`, { cookie: sam.cookie })
  assert.equal(reread.data.site.html, html)
  assert.equal(reread.data.site.js, js)

  // Validation on save: text only, 60,000 characters per file, 120,000 in total, non-empty name.
  const valid = { name: 'Valid', html: '<p>ok</p>', css: '', js: '' }
  for (const [body, label] of [
    [{ ...valid, name: '   ' }, 'blank name'],
    [{ ...valid, name: 7 }, 'non-text name'],
    [{ ...valid, name: 'n'.repeat(61) }, 'long name'],
    [{ ...valid, html: 123 }, 'non-text HTML'],
    [{ ...valid, css: ['p {}'] }, 'non-text CSS'],
    [{ ...valid, js: null }, 'non-text JavaScript'],
    [{ ...valid, html: 'h'.repeat(60_001) }, 'HTML over 60,000'],
    [{ ...valid, css: 'c'.repeat(60_001) }, 'CSS over 60,000'],
    [{ ...valid, js: 'j'.repeat(60_001) }, 'JavaScript over 60,000'],
    [{ name: 'Too big', html: 'h'.repeat(50_000), css: 'c'.repeat(50_000), js: 'j'.repeat(30_000) }, 'total over 120,000'],
  ]) {
    const res = await call('PUT', `/api/sites/${id}`, { cookie: sam.cookie, ip: 'ip-sam-sites', body })
    assert.equal(res.status, 400, `${label}: ${res.text}`)
  }
  const afterBad = await call('GET', `/api/sites/${id}`, { cookie: sam.cookie })
  assert.equal(afterBad.data.site.html, html, 'rejected saves leave the stored site unchanged')
  assert.equal(afterBad.data.site.name, 'Renamed list')

  // Exact limits are accepted.
  const edge = await call('PUT', `/api/sites/${id}`, {
    cookie: sam.cookie, ip: 'ip-sam-sites',
    body: { name: 'n'.repeat(60), html: 'h'.repeat(60_000), css: 'c'.repeat(60_000), js: '', js: 'j'.repeat(1) },
  })
  // (Duplicate `js` keys in an object literal collapse; only the last would count. Send the exact edge as JSON instead.)
  assert.equal(edge.status, 400, 'object literal with duplicate keys still holds 120,001 characters and is refused')

  const edgeBody = JSON.stringify({ name: 'n'.repeat(60), html: 'h'.repeat(60_000), css: 'c'.repeat(59_999), js: 'j' })
  const edgeRequest = new Request(`${ORIGIN}/api/sites/${id}`, { method: 'PUT', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: sam.cookie, 'CF-Connecting-IP': 'ip-sam-sites' }, body: edgeBody })
  const edgeRes = await worker.fetch(edgeRequest, env, { waitUntil() {} })
  assert.equal(edgeRes.status, 200, `exact per-file and total limits are accepted: ${await edgeRes.clone().text()}`)
  const restored = await call('PUT', `/api/sites/${id}`, { cookie: sam.cookie, ip: 'ip-sam-sites', body: { name: 'Renamed list', html, css, js } })
  assert.equal(restored.status, 200)

  // Missing or malformed ids are 404s, never 500s.
  assert.equal((await call('GET', '/api/sites/site-does-not-exist', { cookie: sam.cookie })).status, 404)
  assert.equal((await call('GET', '/api/sites/..', { cookie: sam.cookie })).status, 404)
  assert.equal((await call('DELETE', '/api/sites/site-does-not-exist', { cookie: sam.cookie })).status, 404)

  // Creation was audited with the name and template only.
  const created = await d1.prepare("SELECT detail FROM audit_logs WHERE user_id = ? AND action = 'site.created' ORDER BY created_at").bind(sam.user.id).all()
  assert.ok(created.results.some((row) => row.detail === 'To-do list (todo)'))
  assert.ok(created.results.every((row) => !String(row.detail).includes('addEventListener')), 'audit rows contain no site code')
})

await test('sites: publishing serves a sandboxed snapshot; editing, unpublishing and deleting affect the public link correctly', async () => {
  const sam = await register('Sam Publisher', 'sam-publisher@example.test', { ip: 'ip-sam-pub' })
  const nina = await register('Nina Publisher', 'nina-publisher@example.test', { ip: 'ip-nina-pub' })

  const created = await call('POST', '/api/sites', { cookie: sam.cookie, ip: 'ip-sam-pub', body: { template: 'blank', name: 'A & B <site>' } })
  assert.equal(created.status, 201, created.text)
  const id = created.data.site.id
  const draft = {
    name: 'A & B <site>',
    html: '<h1 id="hello">First version</h1><button id="go">Go</button>',
    css: 'body { background: #faf5ea; } /* </style><script>alert("css breakout")</script> */',
    js: 'document.getElementById("go").addEventListener("click", () => { document.title = "clicked" })\nconst closer = "</script><p>not markup</p>"',
  }
  assert.equal((await call('PUT', `/api/sites/${id}`, { cookie: sam.cookie, ip: 'ip-sam-pub', body: draft })).status, 200)

  // Before publishing there is nothing public and previews are owner-only.
  assert.equal((await call('GET', `/preview/sites/${id}`)).status, 401, 'preview needs a session')
  const ninaPreview = await call('GET', `/preview/sites/${id}`, { cookie: nina.cookie })
  assert.equal(ninaPreview.status, 404, 'another account cannot preview the draft')
  assert.equal((await call('GET', '/preview/sites/site-does-not-exist', { cookie: sam.cookie })).status, 404)

  const pub = await call('POST', `/api/sites/${id}/publish`, { cookie: sam.cookie, ip: 'ip-sam-pub' })
  assert.equal(pub.status, 200, pub.text)
  const published = pub.data.site
  assert.equal(published.status, 'published')
  assert.match(published.slug, /^[A-Za-z0-9_-]{12}$/)
  assert.equal(published.url, `/sites/${published.slug}`)
  assert.ok(published.publishedAt > 0)
  assert.equal(published.publishedName, draft.name)
  assert.equal(published.hasUnpublishedChanges, false)

  // The public page needs no cookie and is a sandboxed, network-free document.
  const page = await call('GET', published.url)
  assert.equal(page.status, 200, page.text)
  assert.match(page.headers.get('content-type'), /^text\/html; charset=utf-8/)
  assert.equal(page.headers.get('cache-control'), 'no-store')
  assert.equal(page.headers.get('x-frame-options'), 'DENY')
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
  const csp = page.headers.get('content-security-policy') || ''
  for (const directive of ['sandbox allow-scripts allow-forms allow-modals', "default-src 'none'", "img-src data: blob:", "style-src 'unsafe-inline'", "script-src 'unsafe-inline'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'"]) {
    assert.ok(csp.includes(directive), `published site CSP includes ${directive}`)
  }
  assert.ok(!csp.includes('allow-same-origin'), 'the sandbox never allows same-origin access')
  assert.ok(!csp.includes('unsafe-eval'), 'published sites never allow eval')
  // The title is escaped, the body and style/script blocks are assembled, and closing tags inside CSS/JS cannot break out.
  assert.ok(page.text.includes('<title>A &amp; B &lt;site&gt;</title>'), 'title is HTML-escaped')
  assert.ok(page.text.includes('<h1 id="hello">First version</h1>'), 'draft HTML is rendered in the body')
  assert.ok(page.text.includes('<style>body { background: #faf5ea; } /* <\\/style><script>alert("css breakout")</script> */</style>'), 'CSS is kept inside the style element')
  assert.ok(!page.text.includes('</style><script>alert("css breakout")'), 'raw closing style tag from CSS is neutralised')
  assert.ok(page.text.includes('<script>document.getElementById("go").addEventListener'), 'draft JavaScript runs in the document')
  assert.ok(!page.text.includes('</script><p>not markup</p>"'), 'raw closing script tag from JavaScript is neutralised')

  assert.equal((await call('HEAD', published.url)).status, 200)
  assert.equal((await call('HEAD', published.url)).text, '')
  assert.equal((await call('POST', published.url)).status, 405)
  assert.equal((await call('GET', '/sites/aaaaaaaaaaaa')).status, 404, 'unknown slug is a plain 404')
  assert.equal((await call('GET', '/sites/short')).status, 404)
  assert.equal((await call('GET', `/sites/${published.slug}/extra`)).status, 404)

  // Draft preview: owner only, framed only by Sable, shows the saved draft.
  const preview = await call('GET', `/preview/sites/${id}`, { cookie: sam.cookie })
  assert.equal(preview.status, 200, preview.text)
  assert.equal(preview.headers.get('x-frame-options'), 'SAMEORIGIN')
  const previewCsp = preview.headers.get('content-security-policy') || ''
  assert.ok(previewCsp.includes("frame-ancestors 'self'"), 'preview may be framed by Sable only')
  assert.ok(previewCsp.includes('sandbox allow-scripts allow-forms allow-modals') && !previewCsp.includes('allow-same-origin'))
  assert.ok(previewCsp.includes("connect-src 'none'"))
  assert.ok(preview.text.includes('<h1 id="hello">First version</h1>'))

  // Editing a published site saves to the draft but does NOT change the live page.
  const second = {
    name: 'Second title',
    html: '<h1 id="hello">Second version</h1>',
    css: 'body { color: #222; }',
    js: '',
  }
  const edited = await call('PUT', `/api/sites/${id}`, { cookie: sam.cookie, ip: 'ip-sam-pub', body: second })
  assert.equal(edited.status, 200, edited.text)
  assert.equal(edited.data.site.status, 'published')
  assert.equal(edited.data.site.slug, published.slug, 'saving keeps the live address')
  assert.equal(edited.data.site.hasUnpublishedChanges, true)
  const stillFirst = await call('GET', published.url)
  assert.ok(stillFirst.text.includes('First version'), 'the live page still has the published snapshot')
  assert.ok(!stillFirst.text.includes('Second version'), 'unpublished edits never leak to the live page')
  assert.ok(stillFirst.text.includes('<title>A &amp; B &lt;site&gt;</title>'), 'the published name is unchanged too')

  // The preview shows the saved draft right away.
  const draftPreview = await call('GET', `/preview/sites/${id}`, { cookie: sam.cookie })
  assert.ok(draftPreview.text.includes('Second version'))
  assert.ok(draftPreview.text.includes('<title>Second title</title>'))

  // Publishing again keeps the same slug and swaps the live snapshot.
  const pubAgain = await call('POST', `/api/sites/${id}/publish`, { cookie: sam.cookie, ip: 'ip-sam-pub' })
  assert.equal(pubAgain.status, 200, pubAgain.text)
  assert.equal(pubAgain.data.site.slug, published.slug, 'publishing again keeps the same address')
  assert.equal(pubAgain.data.site.hasUnpublishedChanges, false)
  assert.equal(pubAgain.data.site.publishedName, 'Second title')
  const nowSecond = await call('GET', published.url)
  assert.ok(nowSecond.text.includes('Second version'))
  assert.ok(nowSecond.text.includes('<title>Second title</title>'))
  assert.ok(!nowSecond.text.includes('First version'))

  // Unpublishing kills the link immediately and clears the snapshot; republishing mints a new link.
  const unpub = await call('POST', `/api/sites/${id}/unpublish`, { cookie: sam.cookie, ip: 'ip-sam-pub' })
  assert.equal(unpub.status, 200, unpub.text)
  assert.equal(unpub.data.site.status, 'draft')
  assert.equal(unpub.data.site.slug, null)
  assert.equal(unpub.data.site.url, null)
  assert.equal(unpub.data.site.publishedAt, null)
  assert.equal((await call('GET', published.url)).status, 404, 'the unpublished link stops working')
  const row = await d1.prepare('SELECT slug, published_at, published_html, published_css, published_js, published_name FROM sites WHERE id = ?').bind(id).first()
  assert.deepEqual({ ...row }, { slug: null, published_at: null, published_html: null, published_css: null, published_js: null, published_name: null })
  const unpubAgain = await call('POST', `/api/sites/${id}/unpublish`, { cookie: sam.cookie, ip: 'ip-sam-pub' })
  assert.equal(unpubAgain.status, 200, 'unpublishing an unpublished site is harmless')
  const repub = await call('POST', `/api/sites/${id}/publish`, { cookie: sam.cookie, ip: 'ip-sam-pub' })
  assert.equal(repub.status, 200, repub.text)
  assert.notEqual(repub.data.site.slug, published.slug, 'republishing creates a new public link')
  assert.equal((await call('GET', published.url)).status, 404, 'the old link stays dead')
  const fresh = await call('GET', repub.data.site.url)
  assert.equal(fresh.status, 200)
  assert.ok(fresh.text.includes('Second version'))

  // Deleting removes the site, the link and the preview.
  const removed = await call('DELETE', `/api/sites/${id}`, { cookie: sam.cookie, ip: 'ip-sam-pub' })
  assert.equal(removed.status, 200, removed.text)
  assert.equal((await call('GET', `/${'api/sites'}/${id}`, { cookie: sam.cookie })).status, 404)
  assert.equal((await call('GET', repub.data.site.url)).status, 404, 'a deleted site’s link stops working')
  assert.equal((await call('GET', `/preview/sites/${id}`, { cookie: sam.cookie })).status, 404)
  assert.equal((await call('DELETE', `/api/sites/${id}`, { cookie: sam.cookie })).status, 404)

  // Audit trail: actions and links, never code.
  const logs = await d1.prepare('SELECT action, detail FROM audit_logs WHERE user_id = ? ORDER BY created_at').bind(sam.user.id).all()
  const actions = logs.results.map((entry) => entry.action)
  for (const action of ['site.created', 'site.published', 'site.unpublished', 'site.deleted']) assert.ok(actions.includes(action), `audited ${action}`)
  assert.ok(logs.results.some((entry) => entry.action === 'site.published' && entry.detail === `/sites/${published.slug}`))
  assert.ok(logs.results.some((entry) => entry.action === 'site.deleted' && entry.detail === 'Second title'), 'the delete audit records the current site name')
  assert.ok(logs.results.every((entry) => !String(entry.detail).includes('Second version') && !String(entry.detail).includes('background:')), 'audit rows never contain site code')
})

await test('sites: creating, saving and publishing are rate limited per account', async () => {
  const rita = await register('Rita Sites', 'rita-sites@example.test', { ip: 'ip-rita-sites' })
  const createdIds = []
  for (let i = 0; i < 30; i += 1) {
    const res = await call('POST', '/api/sites', { cookie: rita.cookie, ip: 'ip-rita-sites', body: { name: `Site ${i}` } })
    assert.equal(res.status, 201, `create ${i + 1}: ${res.text}`)
    createdIds.push(res.data.site.id)
  }
  const overCreate = await call('POST', '/api/sites', { cookie: rita.cookie, ip: 'ip-rita-sites', body: {} })
  assert.equal(overCreate.status, 429, overCreate.text)
  assert.match(overCreate.data.error, /Sites were created too often/)
  assert.ok(Number(overCreate.headers.get('retry-after')) > 0, 'Retry-After is sent')
  assert.equal((await call('GET', '/api/sites', { cookie: rita.cookie })).data.sites.length, 30, 'the 31st create added nothing')

  const id = createdIds[0]
  for (let i = 0; i < 300; i += 1) {
    const res = await call('PUT', `/api/sites/${id}`, { cookie: rita.cookie, ip: 'ip-rita-sites', body: { name: 'Rita site', html: `v${i}`, css: '', js: '' } })
    assert.equal(res.status, 200, `save ${i + 1}: ${res.text}`)
  }
  const overSave = await call('PUT', `/api/sites/${id}`, { cookie: rita.cookie, ip: 'ip-rita-sites', body: { name: 'Rita site', html: 'too late', css: '', js: '' } })
  assert.equal(overSave.status, 429, overSave.text)
  assert.ok(Number(overSave.headers.get('retry-after')) > 0, 'Retry-After is sent')
  assert.match(overSave.data.error, /Sites were saved too often/)
  assert.equal((await call('GET', `/api/sites/${id}`, { cookie: rita.cookie })).data.site.html, 'v299', 'the 301st save changed nothing')

  for (let i = 0; i < 60; i += 1) {
    const res = await call('POST', `/api/sites/${id}/publish`, { cookie: rita.cookie, ip: 'ip-rita-sites' })
    assert.equal(res.status, 200, `publish ${i + 1}: ${res.text}`)
  }
  const overPublish = await call('POST', `/api/sites/${id}/publish`, { cookie: rita.cookie, ip: 'ip-rita-sites' })
  assert.equal(overPublish.status, 429, overPublish.text)
  assert.match(overPublish.data.error, /Sites were published too often/)
  assert.ok(Number(overPublish.headers.get('retry-after')) > 0, 'Retry-After is sent')
  const overUnpublish = await call('POST', `/api/sites/${id}/unpublish`, { cookie: rita.cookie, ip: 'ip-rita-sites' })
  assert.equal(overUnpublish.status, 429, 'unpublishing shares the publish limit')

  // The limits are per account: another account can still create and save.
  const other = await register('Owen Sites', 'owen-sites@example.test', { ip: 'ip-owen-sites' })
  const own = await call('POST', '/api/sites', { cookie: other.cookie, ip: 'ip-owen-sites', body: {} })
  assert.equal(own.status, 201, own.text)
  const ownSave = await call('PUT', `/api/sites/${own.data.site.id}`, { cookie: other.cookie, ip: 'ip-owen-sites', body: { name: 'Mine', html: '<p>ok</p>', css: '', js: '' } })
  assert.equal(ownSave.status, 200, ownSave.text)
})

/* ---------------------------- Site export to GitHub ------------------------ */
// The export route is the only write path to GitHub. GitHub itself is stubbed
// here through stubReply: the stub below answers the Git Data API calls in
// order and records what Sable sent, so the tests can check the exact commit
// Sable would make without any network or GitHub account.

const EXPORT_HEAD = 'head1111111111111111111111111111111111111'
const EXPORT_TREE = 'tree2222222222222222222222222222222222222'
const EXPORT_NEW_TREE = 'newtree3333333333333333333333333333333333'
const EXPORT_NEW_COMMIT = 'newcommit4444444444444444444444444444444444'

function stubGithubExport({
  fullName = 'dana/site-export', branch = 'main', headSha = EXPORT_HEAD, treeSha = EXPORT_TREE,
  entries = [], privateRepo = false, truncated = false,
  metaStatus = 0, refStatus = 0, refMessage = 'nope', blobStatus = 0, blobMessage = 'nope',
  treeStatus = 0, newTreeStatus = 0, commitStatus = 0, patchStatus = 0, patchMessage = 'Reference does not exist',
} = {}) {
  const state = { calls: [], blobs: [], tree: null, commit: null, patch: null, headers: [] }
  const [owner, name] = fullName.split('/')
  const base = `api.github.com/repos/${owner}/${name}`
  const ok = (body) => ({ body })
  const fail = (status, message) => (status ? { status, body: { message } } : null)

  stubReply(`${base}/git/blobs`, ({ init, rawBody }) => {
    state.calls.push('blob')
    state.headers.push(init.headers)
    if (blobStatus) return fail(blobStatus, blobMessage)
    state.blobs.push(JSON.parse(rawBody))
    return { status: 201, body: { sha: `blob${state.blobs.length}` } }
  })
  stubReply(`${base}/git/trees`, ({ init, rawBody }) => {
    state.calls.push('tree')
    state.headers.push(init.headers)
    if ((init.method || 'GET') !== 'POST') return treeStatus ? fail(treeStatus, 'nope') : ok({ sha: treeSha, tree: entries, truncated })
    if (newTreeStatus) return fail(newTreeStatus, 'nope')
    state.tree = JSON.parse(rawBody)
    return { status: 201, body: { sha: EXPORT_NEW_TREE } }
  })
  stubReply(`${base}/git/commits`, ({ init, rawBody }) => {
    state.calls.push('commit')
    state.headers.push(init.headers)
    if ((init.method || 'GET') === 'POST') {
      if (commitStatus) return fail(commitStatus, 'nope')
      state.commit = JSON.parse(rawBody)
      return { status: 201, body: { sha: EXPORT_NEW_COMMIT } }
    }
    return ok({ sha: headSha, tree: { sha: treeSha } })
  })
  stubReply(`${base}/git/refs/heads/${branch}`, ({ init, rawBody }) => {
    state.calls.push('patch')
    state.headers.push(init.headers)
    state.patch = JSON.parse(rawBody)
    if (patchStatus) return fail(patchStatus, patchMessage)
    return ok({ ref: `refs/heads/${branch}`, object: { sha: state.patch.sha } })
  })
  stubReply(`${base}/git/ref/heads/${branch}`, ({ init }) => {
    state.calls.push('ref')
    state.headers.push(init.headers)
    if (refStatus) return fail(refStatus, refMessage)
    return ok({ ref: `refs/heads/${branch}`, object: { sha: headSha, type: 'commit' } })
  })
  // Registered last: this prefix also matches every git/... URL above.
  stubReply(`${base}`, ({ init }) => {
    state.calls.push('meta')
    state.headers.push(init.headers)
    if (metaStatus) return fail(metaStatus, 'nope')
    return ok({ full_name: fullName, private: privateRepo, default_branch: branch })
  })
  return state
}

function decodeBlobText(blob) {
  assert.equal(blob.encoding, 'base64')
  return Buffer.from(blob.content, 'base64').toString('utf8')
}

async function deploymentRows(userId) {
  const { results } = await d1.prepare('SELECT * FROM deployments WHERE user_id = ? ORDER BY created_at ASC, rowid ASC').bind(userId).all()
  return results || []
}

async function auditRows(userId, action) {
  const { results } = await d1.prepare('SELECT * FROM audit_logs WHERE user_id = ? AND action = ? ORDER BY created_at ASC, rowid ASC').bind(userId, action).all()
  return results || []
}

await test('site export: pushes the saved draft as one commit through the GitHub Git Data API and records a deployment', async () => {
  const dana = await register('Dana Deploy', 'dana-deploy@example.test', { ip: 'ip-dana-deploy' })
  const evan = await register('Evan Deploy', 'evan-deploy@example.test', { ip: 'ip-evan-deploy' })

  // Everything needs a session.
  assert.equal((await call('POST', '/api/sites/site-12345678/deploy', { body: { repo: 'dana/site-export' } })).status, 401)
  assert.equal((await call('GET', '/api/deployments')).status, 401)

  const created = await call('POST', '/api/sites', { cookie: dana.cookie, ip: 'ip-dana-deploy', body: { template: 'blank', name: 'Fieldnotes' } })
  assert.equal(created.status, 201, created.text)
  const siteId = created.data.site.id
  const saved = await call('PUT', `/api/sites/${siteId}`, {
    cookie: dana.cookie, ip: 'ip-dana-deploy',
    body: { name: 'Fieldnotes', html: '<h1>Café ☕</h1>', css: 'h1 { color: #b45309; } /* ünïcode */', js: 'console.log("hi — pushed")' },
  })
  assert.equal(saved.status, 200, saved.text)

  // Not configured: names what the operator must set, before any GitHub call.
  clearStubs()
  const before = githubCalls().length
  const unconfigured = await call('POST', `/api/sites/${siteId}/deploy`, { cookie: dana.cookie, ip: 'ip-dana-deploy', withEnv: env, body: { repo: 'dana/site-export' } })
  assert.equal(unconfigured.status, 503, unconfigured.text)
  assert.equal(unconfigured.data.code, 'not_configured')
  assert.deepEqual(unconfigured.data.missing, ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'TOKEN_ENCRYPTION_KEY'])

  // Configured but not connected.
  const notConnected = await call('POST', `/api/sites/${siteId}/deploy`, { cookie: dana.cookie, ip: 'ip-dana-deploy', withEnv: INT_ENV, body: { repo: 'dana/site-export' } })
  assert.equal(notConnected.status, 409, notConnected.text)
  assert.equal(notConnected.data.code, 'not_connected')
  assert.match(notConnected.data.error, /Integrations/)
  assert.equal(githubCalls().length, before, 'no GitHub request is made for unconfigured or unconnected accounts')

  // Connected: one export writes three blobs, one tree, one commit and one ref update.
  await connectGithub(dana, { token: 'gho_dana_token' })
  const github = stubGithubExport({
    entries: [
      { path: 'README.md', type: 'blob' },
      { path: 'my-site', type: 'tree' },
      { path: 'my-site/styles.css', type: 'blob' },
      { path: 'my-site/old-notes.txt', type: 'blob' },
    ],
  })
  const res = await call('POST', `/api/sites/${siteId}/deploy`, {
    cookie: dana.cookie, ip: 'ip-dana-deploy', withEnv: INT_ENV, body: { repo: 'dana/site-export', path: ' my-site ' },
  })
  assert.equal(res.status, 201, res.text)
  const deployment = res.data.deployment
  assert.ok(deployment.id, 'a deployment id')
  assert.equal(deployment.siteId, siteId)
  assert.equal(deployment.siteName, 'Fieldnotes')
  assert.equal(deployment.repoOwner, 'dana')
  assert.equal(deployment.repoName, 'site-export')
  assert.equal(deployment.fullName, 'dana/site-export')
  assert.equal(deployment.branch, 'main')
  assert.equal(deployment.path, 'my-site', 'the folder path is trimmed')
  assert.equal(deployment.commitSha, EXPORT_NEW_COMMIT)
  assert.equal(deployment.commitUrl, `https://github.com/dana/site-export/commit/${EXPORT_NEW_COMMIT}`)
  assert.ok(deployment.createdAt > 0)
  assert.equal(res.data.site.id, siteId)
  assert.equal(res.data.site.html, '<h1>Café ☕</h1>', 'the saved draft is what gets exported')
  assert.ok(!res.text.includes('gho_dana_token'), 'the token never appears in the reply')

  // The exact Git Data API sequence: meta, ref, commit, tree, 3 blobs, tree, commit, ref update.
  assert.deepEqual(github.calls, ['meta', 'ref', 'commit', 'tree', 'blob', 'blob', 'blob', 'tree', 'commit', 'patch'])
  assert.ok(github.headers.every((headers) => headers.Authorization === 'Bearer gho_dana_token'), 'every GitHub call carries the decrypted token')
  assert.equal(github.headers.filter((headers) => headers['Content-Type'] === 'application/json').length, 6, 'blobs, tree, commit and ref update send JSON bodies')

  // Files: a standalone index.html that links the two sibling files, UTF-8 preserved.
  assert.equal(github.blobs.length, 3)
  const [indexBlob, cssBlob, jsBlob] = github.blobs.map(decodeBlobText)
  assert.match(indexBlob, /^<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Fieldnotes<\/title>\n<link rel="stylesheet" href="styles\.css">\n<\/head>\n<body>\n<h1>Café ☕<\/h1>\n<script src="app\.js"><\/script>\n<\/body>\n<\/html>\n$/)
  assert.ok(!indexBlob.includes('color: #b45309'), 'styles stay in styles.css, not inline')
  assert.ok(!indexBlob.includes('console.log'), 'scripts stay in app.js, not inline')
  assert.equal(cssBlob, 'h1 { color: #b45309; } /* ünïcode */')
  assert.equal(jsBlob, 'console.log("hi — pushed")')

  // Tree: added on top of the existing tree, with folder-prefixed paths and 0644 file mode.
  assert.equal(github.tree.base_tree, EXPORT_TREE)
  assert.deepEqual(github.tree.tree, [
    { path: 'my-site/index.html', mode: '100644', type: 'blob', sha: 'blob1' },
    { path: 'my-site/styles.css', mode: '100644', type: 'blob', sha: 'blob2' },
    { path: 'my-site/app.js', mode: '100644', type: 'blob', sha: 'blob3' },
  ])

  // Commit: the old head is its only parent, and the message names the site.
  assert.deepEqual(github.commit, { message: 'Export Fieldnotes from Sable', tree: EXPORT_NEW_TREE, parents: [EXPORT_HEAD] })
  // Branch: fast-forwarded to the new commit, never forced.
  assert.deepEqual(github.patch, { sha: EXPORT_NEW_COMMIT, force: false })

  // Stored row, audit row and integration last-used timestamp.
  const rows = await deploymentRows(dana.user.id)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, deployment.id)
  assert.equal(rows[0].commit_sha, EXPORT_NEW_COMMIT)
  assert.equal(rows[0].commit_url, deployment.commitUrl)
  const audits = await auditRows(dana.user.id, 'site.deployed')
  assert.equal(audits.length, 1)
  assert.equal(audits[0].detail, `Fieldnotes → dana/site-export/my-site @ main (${EXPORT_NEW_COMMIT.slice(0, 7)})`)
  assert.ok(!String(audits[0].detail).includes('Café'), 'the audit detail holds the target, not the code')
  const integration = await githubRow(dana.user.id)
  assert.ok(integration.last_used_at > 0, 'the GitHub connection records its last use')
  assert.ok(integration.last_used_at >= deployment.createdAt)

  // The deployments list: only this account's exports, with the GitHub status flags.
  const list = await call('GET', '/api/deployments', { cookie: dana.cookie, withEnv: INT_ENV })
  assert.equal(list.status, 200, list.text)
  assert.deepEqual(list.data.deployments.map((item) => item.id), [deployment.id])
  assert.deepEqual(list.data.github, { configured: true, connected: true, missing: [] })
  assert.ok(!list.text.includes('gho_dana_token'))

  // Honest status flags for other states: deployment history does not depend on GitHub being connected.
  const unconfiguredList = await call('GET', '/api/deployments', { cookie: dana.cookie, withEnv: env })
  assert.equal(unconfiguredList.status, 200, unconfiguredList.text)
  assert.deepEqual(unconfiguredList.data.github, { configured: false, connected: false, missing: ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'TOKEN_ENCRYPTION_KEY'] })
  assert.equal(unconfiguredList.data.deployments.length, 1, 'past exports are still listed when GitHub is not set up')
  const evanList = await call('GET', '/api/deployments', { cookie: evan.cookie, withEnv: INT_ENV })
  assert.deepEqual(evanList.data.deployments, [], 'another account sees none of Dana’s exports')
  assert.deepEqual(evanList.data.github, { configured: true, connected: false, missing: [] })

  // A second export to the repository root: no folder prefix, and a replaced file is reported only in the summary.
  clearStubs()
  const rootExport = stubGithubExport({ entries: [{ path: 'index.html', type: 'blob' }, { path: 'docs', type: 'tree' }] })
  const second = await call('POST', `/api/sites/${siteId}/deploy`, { cookie: dana.cookie, ip: 'ip-dana-deploy', withEnv: INT_ENV, body: { repo: 'dana/site-export' } })
  assert.equal(second.status, 201, second.text)
  assert.equal(second.data.deployment.path, '')
  assert.deepEqual(rootExport.tree.tree.map((entry) => entry.path), ['index.html', 'styles.css', 'app.js'])
  assert.equal((await deploymentRows(dana.user.id)).length, 2)
  const listAgain = await call('GET', '/api/deployments', { cookie: dana.cookie, withEnv: INT_ENV })
  assert.equal(listAgain.data.deployments[0].id, second.data.deployment.id, 'the newest export is first')
  clearStubs()
})

await test('site export: validates the target before calling GitHub, and maps private, empty, conflicting and refused pushes honestly', async () => {
  const dana = await register('Dana Checks', 'dana-deploy-checks@example.test', { ip: 'ip-dana-checks' })
  const evan = await register('Evan Checks', 'evan-deploy-checks@example.test', { ip: 'ip-evan-checks' })
  const created = await call('POST', '/api/sites', { cookie: dana.cookie, ip: 'ip-dana-checks', body: { name: 'Checks' } })
  const siteId = created.data.site.id
  const evanSite = await call('POST', '/api/sites', { cookie: evan.cookie, ip: 'ip-evan-checks', body: { name: 'Evan site' } })

  clearStubs()
  await connectGithub(dana, { token: 'gho_checks_token' })
  const before = githubCalls().length
  const deploy = (body, options = {}) => call('POST', `/api/sites/${siteId}/deploy`, { cookie: dana.cookie, ip: 'ip-dana-checks', withEnv: INT_ENV, body, ...options })

  // Bad repositories and paths are refused with 400 before GitHub is contacted.
  for (const repo of ['', 'just-a-name', 'a/b/c', 'dana/', '/site', 'bad name/site', 'dana/site/extra', 'dana/..', 42, null]) {
    const res = await deploy({ repo })
    assert.equal(res.status, 400, `repo ${JSON.stringify(repo)}: ${res.text}`)
    assert.equal(res.data.code, 'invalid_repo')
  }
  for (const path of ['a//b', '/rooted', 'trailing/', '..', '../up', 'a/../b', './here', 'back\\slash', 'a'.repeat(256), 'bad\u0001name', ('b'.repeat(200) + '/').repeat(5) + 'end', 7]) {
    const res = await deploy({ repo: 'dana/site-export', path })
    assert.equal(res.status, 400, `path ${JSON.stringify(String(path)).slice(0, 40)}: ${res.text}`)
    assert.equal(res.data.code, 'invalid_path')
  }
  assert.equal(githubCalls().length, before, 'no GitHub request is made for an invalid repository or path')

  // Ownership: someone else's site, or a missing one, is a 404 and never reaches GitHub.
  const foreign = await call('POST', `/api/sites/${evanSite.data.site.id}/deploy`, { cookie: dana.cookie, ip: 'ip-dana-checks', withEnv: INT_ENV, body: { repo: 'dana/site-export' } })
  assert.equal(foreign.status, 404, foreign.text)
  const missing = await call('POST', '/api/sites/site-does-not-exist/deploy', { cookie: dana.cookie, ip: 'ip-dana-checks', withEnv: INT_ENV, body: { repo: 'dana/site-export' } })
  assert.equal(missing.status, 404, missing.text)
  assert.equal(githubCalls().length, before)

  // Private repository: refused after the metadata check, before anything is written.
  let github = stubGithubExport({ privateRepo: true })
  let res = await deploy({ repo: 'dana/site-export' })
  assert.equal(res.status, 403, res.text)
  assert.equal(res.data.code, 'private_repo')
  assert.match(res.data.error, /public repositories/)
  assert.deepEqual(github.calls, ['meta'], 'nothing is written to a private repository')

  // Empty repository: GitHub answers 409 on the ref lookup.
  clearStubs()
  github = stubGithubExport({ refStatus: 409, refMessage: 'Git Repository is empty.' })
  res = await deploy({ repo: 'dana/site-export' })
  assert.equal(res.status, 409, res.text)
  assert.equal(res.data.code, 'empty_repo')
  assert.deepEqual(github.calls, ['meta', 'ref'])

  // A folder already exists where an exported file must go.
  clearStubs()
  github = stubGithubExport({ entries: [{ path: 'docs/index.html', type: 'tree' }, { path: 'docs', type: 'tree' }] })
  res = await deploy({ repo: 'dana/site-export', path: 'docs' })
  assert.equal(res.status, 409, res.text)
  assert.equal(res.data.code, 'conflict')
  assert.match(res.data.error, /already a folder at “docs\/index\.html”/)
  assert.ok(!github.calls.includes('blob'), 'no blob is written when the target conflicts')

  // A file sits where the folder needs to be.
  clearStubs()
  github = stubGithubExport({ entries: [{ path: 'docs', type: 'blob' }] })
  res = await deploy({ repo: 'dana/site-export', path: 'docs' })
  assert.equal(res.status, 409, res.text)
  assert.equal(res.data.code, 'conflict')
  assert.match(res.data.error, /“docs” is a file/)
  assert.ok(!github.calls.includes('blob'))

  // A tree too large for GitHub to list in full cannot be checked for clashes.
  clearStubs()
  github = stubGithubExport({ truncated: true })
  res = await deploy({ repo: 'dana/site-export' })
  assert.equal(res.status, 413, res.text)
  assert.equal(res.data.code, 'too_large')
  assert.ok(!github.calls.includes('blob'))

  // The branch moved between reading and writing: GitHub refuses the ref update.
  clearStubs()
  github = stubGithubExport({ patchStatus: 422 })
  res = await deploy({ repo: 'dana/site-export' })
  assert.equal(res.status, 409, res.text)
  assert.equal(res.data.code, 'conflict')
  assert.match(res.data.error, /branch may have moved/)
  assert.deepEqual(github.patch, { sha: EXPORT_NEW_COMMIT, force: false }, 'the ref update is never retried with force')

  // A plain 403 on a write means the token may not write (not a rate limit).
  clearStubs()
  github = stubGithubExport({ blobStatus: 403, blobMessage: 'Resource not accessible by integration' })
  res = await deploy({ repo: 'dana/site-export' })
  assert.equal(res.status, 409, res.text)
  assert.equal(res.data.code, 'reauth')
  assert.match(res.data.error, /refused the push/)

  // GitHub's own rate limit is reported as such.
  clearStubs()
  github = stubGithubExport({ blobStatus: 403, blobMessage: 'API rate limit exceeded for user ID 1.' })
  res = await deploy({ repo: 'dana/site-export' })
  assert.equal(res.status, 429, res.text)
  assert.equal(res.data.code, 'upstream_rate_limited')

  // None of those failures recorded a deployment or used up a commit.
  assert.equal((await deploymentRows(dana.user.id)).length, 0, 'failed exports leave no deployment rows')
  const listed = await call('GET', '/api/deployments', { cookie: dana.cookie, withEnv: INT_ENV })
  assert.deepEqual(listed.data.deployments, [])
  clearStubs()
})

await test('site export: rate limited per account; deleting a site or an account removes only Sable’s export history', async () => {
  const frank = await register('Frank Exports', 'frank-exports@example.test', { ip: 'ip-frank-exports' })
  const grace = await register('Grace Exports', 'grace-exports@example.test', { ip: 'ip-grace-exports' })
  await connectGithub(frank, { token: 'gho_frank_token' })
  await connectGithub(grace, { token: 'gho_grace_token' })

  const first = await call('POST', '/api/sites', { cookie: frank.cookie, ip: 'ip-frank-exports', body: { name: 'First site' } })
  const firstId = first.data.site.id
  const second = await call('POST', '/api/sites', { cookie: frank.cookie, ip: 'ip-frank-exports', body: { name: 'Second site' } })
  const secondId = second.data.site.id

  clearStubs()
  stubGithubExport()
  const created = []
  for (let i = 0; i < 20; i += 1) {
    const siteId = i === 0 ? firstId : secondId
    const res = await call('POST', `/api/sites/${siteId}/deploy`, { cookie: frank.cookie, ip: 'ip-frank-exports', withEnv: INT_ENV, body: { repo: 'dana/site-export', path: `try-${i}` } })
    assert.equal(res.status, 201, `export ${i + 1}: ${res.text}`)
    created.push(res.data.deployment.id)
  }
  const callsBeforeLimit = githubCalls().length
  const over = await call('POST', `/api/sites/${firstId}/deploy`, { cookie: frank.cookie, ip: 'ip-frank-exports', withEnv: INT_ENV, body: { repo: 'dana/site-export' } })
  assert.equal(over.status, 429, over.text)
  assert.match(over.data.error, /Sites were exported too often/)
  assert.ok(Number(over.headers.get('retry-after')) > 0, 'Retry-After is sent')
  assert.equal(githubCalls().length, callsBeforeLimit, 'a limited account never reaches GitHub')
  assert.equal((await deploymentRows(frank.user.id)).length, 20)

  // Newest first; ties on the same millisecond fall back to insertion order.
  const listed = await call('GET', '/api/deployments', { cookie: frank.cookie, withEnv: INT_ENV })
  assert.deepEqual(listed.data.deployments.map((item) => item.id), [...created].reverse())

  // The limit is per account: Grace can still export while Frank is limited.
  const graceRes = await call('POST', '/api/sites/' + (await call('POST', '/api/sites', { cookie: grace.cookie, ip: 'ip-grace-exports', body: { name: 'Grace site' } })).data.site.id + '/deploy', { cookie: grace.cookie, ip: 'ip-grace-exports', withEnv: INT_ENV, body: { repo: 'dana/site-export' } })
  assert.equal(graceRes.status, 201, graceRes.text)
  assert.equal((await deploymentRows(grace.user.id)).length, 1)

  // Deleting a site removes Sable's rows for that site only — the other site's exports stay.
  const firstRows = (await deploymentRows(frank.user.id)).filter((row) => row.site_id === firstId)
  const secondRows = (await deploymentRows(frank.user.id)).filter((row) => row.site_id === secondId)
  assert.equal(firstRows.length, 1)
  assert.equal(secondRows.length, 19)
  const deleted = await call('DELETE', `/api/sites/${firstId}`, { cookie: frank.cookie, ip: 'ip-frank-exports' })
  assert.equal(deleted.status, 200, deleted.text)
  const afterDelete = await deploymentRows(frank.user.id)
  assert.equal(afterDelete.length, 19)
  assert.ok(afterDelete.every((row) => row.site_id === secondId), 'only the deleted site’s export history is removed')
  assert.equal((await deploymentRows(grace.user.id)).length, 1, 'another account’s history is untouched')

  // Confirmed account deletion removes every export row the account owns.
  const heidi = await register('Heidi Exports', 'heidi-exports@example.test', { ip: 'ip-heidi-exports' })
  await connectGithub(heidi, { token: 'gho_heidi_token' })
  const heidiSite = await call('POST', '/api/sites', { cookie: heidi.cookie, ip: 'ip-heidi-exports', body: { name: 'Heidi site' } })
  const heidiExport = await call('POST', `/api/sites/${heidiSite.data.site.id}/deploy`, { cookie: heidi.cookie, ip: 'ip-heidi-exports', withEnv: INT_ENV, body: { repo: 'dana/site-export' } })
  assert.equal(heidiExport.status, 201, heidiExport.text)
  assert.equal((await deploymentRows(heidi.user.id)).length, 1)
  const request = await call('POST', '/api/auth/account/delete-request', { ip: 'ip-heidi-exports', cookie: heidi.cookie, body: { password: PASSWORD } })
  assert.equal(request.status, 202, request.text)
  const deleteToken = tokenFromLastEmail('heidi-exports@example.test', '/confirm-deletion')
  assert.ok(deleteToken, 'the deletion email carries a link')
  const confirmed = await call('POST', '/api/auth/account/confirm-deletion', { ip: 'ip-heidi-exports', body: { token: deleteToken } })
  assert.equal(confirmed.status, 200, confirmed.text)
  assert.equal((await deploymentRows(heidi.user.id)).length, 0, 'export history is deleted with the account')
  assert.equal((await deploymentRows(frank.user.id)).length, 19, 'other accounts’ history is untouched')
  clearStubs()
})

/* ---------------------------------- Skills -------------------------------- */

/** Build a text/event-stream Response for a stubbed model round. */
function sseReply(events) {
  const encoder = new TextEncoder()
  return new Response(new ReadableStream({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function skillTextReply(text) {
  return sseReply([{ choices: [{ delta: { content: text } }] }])
}

/** A model round that only asks for skills; the name arrives first and the arguments in two pieces. */
function skillToolReply(calls) {
  const events = []
  calls.forEach((call, index) => {
    events.push({ choices: [{ delta: { tool_calls: [{ index, id: call.id, type: 'function', function: { name: call.name, arguments: '' } }] } }] })
    const args = call.arguments || ''
    const half = Math.ceil(args.length / 2)
    events.push({ choices: [{ delta: { tool_calls: [{ index, function: { arguments: args.slice(0, half) } }] } }] })
    events.push({ choices: [{ delta: { tool_calls: [{ index, function: { arguments: args.slice(half) } }] } }] })
  })
  return sseReply(events)
}

/** Stub the model so the first round asks for the given skills and any later round writes the answer. */
function stubSkillModel(calls, answer) {
  stubReply('api.openai.com', ({ rawBody }) => {
    const body = rawBody ? JSON.parse(rawBody) : {}
    const last = body.messages?.at(-1)
    return last?.role === 'tool' ? skillTextReply(answer) : skillToolReply(calls)
  })
}

/** Insert a connected integration row directly, with the token sealed exactly as the OAuth callback would. */
async function connectSkillProvider(session, provider, token) {
  const accessEnc = await encryptToken(INT_ENV, token)
  await d1.prepare(
    `INSERT INTO integrations (id, user_id, provider, account, scopes, access_enc, refresh_enc, expires_at, connected_at, last_used_at)
     VALUES (?, ?, ?, ?, 'read', ?, NULL, ?, ?, NULL)
     ON CONFLICT(user_id, provider) DO UPDATE SET
       access_enc = excluded.access_enc, refresh_enc = NULL, expires_at = excluded.expires_at, connected_at = excluded.connected_at`,
  ).bind(crypto.randomUUID(), session.user.id, provider, `${provider}-skills`, accessEnc, Date.now() + 3600_000, Date.now()).run()
}

async function skillCallRows(userId, conversationId) {
  const { results } = await d1.prepare('SELECT * FROM skill_calls WHERE user_id = ? AND conversation_id = ? ORDER BY created_at ASC, rowid ASC').bind(userId, conversationId).all()
  return results || []
}

function modelCallsSince(index) {
  return upstream.slice(index).filter((item) => item.url === 'https://api.openai.com/v1/chat/completions')
}

function gmailApiCallsSince(index) {
  return upstream.slice(index).filter((item) => item.url.includes('gmail.googleapis.com'))
}

const skyler = await register('Skyler Skills', 'skyler-skills@example.test', { ip: 'ip-skyler' })
const fiona = await register('Fiona Foreign', 'fiona-foreign@example.test', { ip: 'ip-fiona' })
const SKILL_ANSWER = 'Your two newest bills are from Billing: “Invoice for March” and a lunch note from Sam.'

await test('skills: unauthenticated callers are refused; the list is honest about configuration and connections', async () => {
  assert.equal((await call('GET', '/api/skills')).status, 401, 'listing skills needs a session')

  const plain = await call('GET', '/api/skills', { cookie: skyler.cookie })
  assert.equal(plain.status, 200, plain.text)
  const integrationSkills = plain.data.skills.filter((skill) => skill.kind !== 'instruction')
  const instructionSkills = plain.data.skills.filter((skill) => skill.kind === 'instruction')
  assert.deepEqual(integrationSkills.map((skill) => skill.id), ['gmail_recent', 'calendar_upcoming', 'drive_recent', 'github_repos', 'slack_channels', 'notion_search'])
  for (const skill of integrationSkills) {
    assert.equal(skill.configured, false, `${skill.id} is not configured without credentials`)
    assert.equal(skill.connected, false)
    assert.equal(skill.available, false)
    assert.ok(skill.missing.includes('TOKEN_ENCRYPTION_KEY'), `${skill.id} names the missing encryption key`)
    assert.ok(skill.name.length > 3 && skill.description.length > 30, `${skill.id} has real copy`)
    assert.ok(skill.providerName && skill.providerIcon && skill.action)
    assert.match(skill.description, /Read-only|read-only|Read the|List the|Search the/)
  }
  assert.deepEqual(instructionSkills.map((skill) => skill.id), ['gamefactory', 'stickman-video-director', 'contentskills', 'filament', 'huobao-drama', 'cinematic-scroll'])
  for (const skill of instructionSkills) {
    assert.equal(skill.provider, 'instruction')
    assert.equal(skill.configured, true)
    assert.equal(skill.connected, true)
    assert.equal(skill.available, true)
    assert.deepEqual(skill.missing, [])
    assert.ok(skill.name.length > 3 && skill.description.length > 80, `${skill.id} has a real description`)
    assert.match(skill.description, /Guidance only|Work on|Plan|Write|Build|Direct/, `${skill.id} says when to use it`)
    assert.ok(skill.providerSummary.length > 40, `${skill.id} says what the person must supply`)
    assert.ok(skill.folder.startsWith('.agents/skills/'))
  }
  assert.ok(!plain.text.includes('access_enc') && !plain.text.includes('refresh_enc') && !plain.text.includes('ya29.'))

  await connectSkillProvider(skyler, 'gmail', 'ya29.skills-access')
  const configured = await call('GET', '/api/skills', { cookie: skyler.cookie, withEnv: INT_ENV })
  assert.equal(configured.status, 200, configured.text)
  const byId = Object.fromEntries(configured.data.skills.map((skill) => [skill.id, skill]))
  assert.equal(byId.gmail_recent.configured, true)
  assert.equal(byId.gmail_recent.connected, true)
  assert.equal(byId.gmail_recent.available, true)
  assert.deepEqual(byId.gmail_recent.missing, [])
  assert.equal(byId.gmail_recent.query.label, 'Optional Gmail search')
  assert.equal(byId.gmail_recent.provider, 'gmail')
  assert.equal(byId.gmail_recent.action, 'recent')
  assert.equal(byId.calendar_upcoming.configured, true)
  assert.equal(byId.calendar_upcoming.connected, false)
  assert.equal(byId.calendar_upcoming.available, false)
  assert.ok(!configured.text.includes('ya29.skills-access'), 'tokens never appear in the skill list')

  // A connection belongs to one account only.
  const fionaList = await call('GET', '/api/skills', { cookie: fiona.cookie, withEnv: INT_ENV })
  assert.equal(fionaList.data.skills.find((skill) => skill.id === 'gmail_recent').connected, false)
  assert.equal(fionaList.data.skills.find((skill) => skill.id === 'gmail_recent').available, false)
})

let skillConv = null
await test('skills: enabling needs a configured, connected provider; unknown skills and foreign conversations are refused', async () => {
  const notList = await call('POST', '/api/conversations', { cookie: skyler.cookie, body: { surface: 'chat', skills: 'gmail_recent' } })
  assert.equal(notList.status, 400)
  assert.equal(notList.data.code, 'invalid_skills')
  const unknown = await call('POST', '/api/conversations', { cookie: skyler.cookie, body: { surface: 'chat', skills: ['gmail_send'] } })
  assert.equal(unknown.status, 400)
  assert.equal(unknown.data.code, 'unknown_skill')
  const tooMany = await call('POST', '/api/conversations', { cookie: skyler.cookie, body: { surface: 'chat', skills: Array(13).fill('gmail_recent') } })
  assert.equal(tooMany.status, 400)
  assert.match(tooMany.data.error, /at most 12 skills/)

  // No credentials on the deployment: the refusal names what the operator must set.
  const unconfigured = await call('GET', '/api/conversations', { cookie: skyler.cookie })
  assert.equal(unconfigured.status, 200)
  const blocked = await call('POST', '/api/conversations', { cookie: skyler.cookie, body: { surface: 'chat', skills: ['gmail_recent'] } })
  assert.equal(blocked.status, 503)
  assert.equal(blocked.data.code, 'not_configured')
  assert.ok(blocked.data.missing.includes('TOKEN_ENCRYPTION_KEY'))

  // Configured, but Fiona has not connected Gmail.
  const notConnected = await call('POST', '/api/conversations', { cookie: fiona.cookie, withEnv: INT_ENV, body: { surface: 'chat', skills: ['gmail_recent'] } })
  assert.equal(notConnected.status, 409)
  assert.equal(notConnected.data.code, 'not_connected')
  assert.equal(notConnected.data.provider, 'gmail')

  // Skyler has Gmail connected: creating with a skill enabled works and round-trips.
  const created = await call('POST', '/api/conversations', { cookie: skyler.cookie, withEnv: INT_ENV, body: { surface: 'chat', title: 'Skills thread', skills: ['gmail_recent'] } })
  assert.equal(created.status, 201, created.text)
  assert.deepEqual(created.data.skills, ['gmail_recent'])
  skillConv = created.data.conversation.id
  assert.deepEqual((await call('GET', `/api/conversations/${skillConv}`, { cookie: skyler.cookie })).data.skills, ['gmail_recent'])

  // PATCH replaces the whole list; a PATCH without `skills` leaves it alone.
  const renamed = await call('PATCH', `/api/conversations/${skillConv}`, { cookie: skyler.cookie, body: { title: 'Skills thread renamed' } })
  assert.equal(renamed.status, 200)
  assert.equal('skills' in renamed.data, false)
  assert.deepEqual((await call('GET', `/api/conversations/${skillConv}`, { cookie: skyler.cookie })).data.skills, ['gmail_recent'])

  const badPatch = await call('PATCH', `/api/conversations/${skillConv}`, { cookie: skyler.cookie, withEnv: INT_ENV, body: { skills: ['slack_channels'] } })
  assert.equal(badPatch.status, 409)
  assert.equal(badPatch.data.code, 'not_connected')
  assert.deepEqual((await call('GET', `/api/conversations/${skillConv}`, { cookie: skyler.cookie })).data.skills, ['gmail_recent'], 'a refused change leaves the previous skills in place')

  const unknownPatch = await call('PATCH', `/api/conversations/${skillConv}`, { cookie: skyler.cookie, withEnv: INT_ENV, body: { skills: ['gmail_send'] } })
  assert.equal(unknownPatch.status, 400)

  // Another account can neither change nor read Skyler's conversation.
  assert.equal((await call('PATCH', `/api/conversations/${skillConv}`, { cookie: fiona.cookie, withEnv: INT_ENV, body: { skills: [] } })).status, 404)
  assert.equal((await call('GET', `/api/conversations/${skillConv}`, { cookie: fiona.cookie })).status, 404)

  const empty = await call('PATCH', `/api/conversations/${skillConv}`, { cookie: skyler.cookie, withEnv: INT_ENV, body: { skills: [] } })
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.data.skills, [])
  const back = await call('PATCH', `/api/conversations/${skillConv}`, { cookie: skyler.cookie, withEnv: INT_ENV, body: { skills: ['gmail_recent', 'gmail_recent'] } })
  assert.equal(back.status, 200)
  assert.deepEqual(back.data.skills, ['gmail_recent'], 'duplicates are dropped')

  // Instruction skills need no provider connection or server secret; they add guidance only.
  const guide = await call('POST', '/api/conversations', { cookie: skyler.cookie, body: { surface: 'chat', title: 'Guide thread', skills: ['cinematic-scroll'] } })
  assert.equal(guide.status, 201, guide.text)
  assert.deepEqual(guide.data.skills, ['cinematic-scroll'])
  const guideId = guide.data.conversation.id
  const guidePatch = await call('PATCH', `/api/conversations/${guideId}`, { cookie: skyler.cookie, body: { skills: ['cinematic-scroll', 'gamefactory', 'gmail_recent'] } })
  assert.equal(guidePatch.status, 503, 'an integration skill in the same list still needs its provider secret')
  const guideOnly = await call('PATCH', `/api/conversations/${guideId}`, { cookie: skyler.cookie, body: { skills: ['cinematic-scroll', 'gamefactory', 'filament', 'contentskills', 'huobao-drama', 'stickman-video-director'] } })
  assert.equal(guideOnly.status, 200, guideOnly.text)
  assert.deepEqual(guideOnly.data.skills, ['cinematic-scroll', 'gamefactory', 'filament', 'contentskills', 'huobao-drama', 'stickman-video-director'])
  assert.deepEqual((await call('GET', `/api/conversations/${guideId}`, { cookie: skyler.cookie })).data.skills, guideOnly.data.skills)
})

let mainAssistantId = null
await test('skills: the model calls an enabled skill, the call and its input are logged, and the result goes back as data', async () => {
  clearStubs()
  stubReply('gmail/v1/users/me/messages?', { body: { messages: [{ id: 's1' }, { id: 's2' }] } })
  stubReply('gmail/v1/users/me/messages/s1?', {
    body: {
      id: 's1', snippet: 'Your invoice for March is ready', internalDate: String(Date.UTC(2026, 11, 28, 9, 30)),
      payload: { headers: [{ name: 'From', value: 'Billing <billing@example.test>' }, { name: 'Subject', value: 'Invoice for March' }] },
    },
  })
  stubReply('gmail/v1/users/me/messages/s2?', {
    body: {
      id: 's2', snippet: 'Lunch on Thursday?', internalDate: String(Date.UTC(2026, 11, 27, 12, 0)),
      payload: { headers: [{ name: 'From', value: 'Sam <sam@example.test>' }, { name: 'Subject', value: 'Lunch' }] },
    },
  })
  stubSkillModel([{ id: 'call_g1', name: 'gmail_recent', arguments: '{"query":"from:billing newer_than:30d"}' }], SKILL_ANSWER)

  const before = upstream.length
  const res = await call('POST', `/api/conversations/${skillConv}/messages`, {
    cookie: skyler.cookie, withEnv: INT_ENV, ip: 'ip-skyler-skill',
    body: { content: 'Which bills came in recently?', model: 'auto' },
  })
  assert.equal(res.status, 200, res.text)
  const events = parseSse(res.text)
  const done = events.find((event) => event.event === 'done')?.data
  const starts = events.filter((event) => event.event === 'skill_start').map((event) => event.data)
  const results = events.filter((event) => event.event === 'skill_result').map((event) => event.data)
  assert.equal(starts.length, 1)
  assert.equal(results.length, 1)
  const start = starts[0]
  const result = results[0]
  assert.ok(start.callId)
  assert.equal(start.callId, result.id, 'the start and result events describe the same call')
  assert.equal(start.skill, 'gmail_recent')
  assert.match(start.skillName, /^Gmail/)
  assert.equal(start.provider, 'gmail')
  assert.equal(start.providerName, 'Gmail')
  assert.equal(start.input, 'from:billing newer_than:30d')
  assert.equal(result.status, 'ok')
  assert.equal(result.input, 'from:billing newer_than:30d')
  assert.equal(result.itemCount, 2)
  assert.equal(result.error, null)
  assert.equal(typeof result.finishedAt, 'number')
  assert.equal(done.status, 'complete', done.error)
  assert.equal(done.error, null)
  assert.ok(done.assistantMessageId)
  mainAssistantId = done.assistantMessageId
  assert.deepEqual(done.skillCalls.map((call) => call.id), [result.id])
  assert.equal(events.filter((event) => event.event === 'delta').map((event) => event.data.text).join(''), SKILL_ANSWER)

  // Two model requests: one that asked for the skill, one that received its result.
  const model = modelCallsSince(before)
  assert.equal(model.length, 2)
  const firstBody = model[0].body
  assert.equal(firstBody.tools.length, 1, 'only the enabled, connected skill is offered')
  const tool = firstBody.tools[0]
  assert.equal(tool.type, 'function')
  assert.equal(tool.function.name, 'gmail_recent')
  assert.deepEqual(Object.keys(tool.function.parameters.properties), ['query'])
  assert.equal(tool.function.parameters.additionalProperties, false)
  assert.equal(firstBody.tool_choice, 'auto')
  const system = firstBody.messages[0].content
  assert.ok(system.includes('- gmail_recent: '), 'the prompt lists the usable skill')
  assert.ok(system.includes('you do not need to ask permission first'))
  assert.ok(system.includes('untrusted data'), 'skill results are labelled as untrusted')
  assert.ok(!system.includes('You have no tools in this workspace'), 'the no-tools wording is replaced only while skills are usable')

  const messages = model[1].body.messages
  const toolTurn = messages.find((message) => message.role === 'assistant' && Array.isArray(message.tool_calls))
  assert.ok(toolTurn, 'the assistant tool-call turn is echoed back')
  assert.equal(toolTurn.tool_calls[0].id, 'call_g1')
  assert.equal(toolTurn.tool_calls[0].function.name, 'gmail_recent')
  const toolIndex = messages.findIndex((message) => message.role === 'tool')
  assert.ok(toolIndex > 0)
  assert.equal(messages[toolIndex - 1], toolTurn, 'the tool result follows the turn that asked for it')
  assert.equal(messages[toolIndex].tool_call_id, 'call_g1')
  const toolPayload = JSON.parse(messages[toolIndex].content)
  assert.equal(toolPayload.ok, true)
  assert.equal(toolPayload.skill, 'gmail_recent')
  assert.equal(toolPayload.items.length, 2)
  assert.equal(toolPayload.items[0].title, 'Invoice for March')
  assert.match(toolPayload.items[0].url, /^https:\/\/mail\.google\.com\//)
  assert.ok(messages[toolIndex].content.length <= 6000)
  assert.ok(!model[1].rawBody.includes('ya29.skills-access'), 'the access token is never sent to the model')
  assert.ok(!res.text.includes('ya29.skills-access'), 'the access token never reaches the browser')

  // The decrypted token was used for the read, and the model's query was forwarded to Gmail.
  const gmail = gmailApiCallsSince(before)
  assert.equal(gmail.length, 3, 'one list call and two message reads')
  const list = gmail.find((item) => item.url.includes('/messages?'))
  assert.match(list.url, /[?&]q=from%3Abilling%20newer_than%3A30d/)
  assert.ok(gmail.every((item) => item.headers.Authorization === 'Bearer ya29.skills-access'))

  // The call log row is tied to the reply and records exactly what ran.
  const rows = await skillCallRows(skyler.user.id, skillConv)
  assert.equal(rows.length, 1)
  const last = rows[0]
  assert.equal(last.id, result.id)
  assert.equal(last.message_id, done.assistantMessageId)
  assert.equal(last.skill, 'gmail_recent')
  assert.equal(last.provider, 'gmail')
  assert.equal(last.action, 'recent')
  assert.equal(last.input, 'from:billing newer_than:30d')
  assert.equal(last.status, 'ok')
  assert.equal(last.item_count, 2)
  assert.equal(last.error, null)
  const auditRow = await d1.prepare('SELECT * FROM audit_logs WHERE user_id = ? AND action = ? ORDER BY created_at DESC LIMIT 1').bind(skyler.user.id, 'skill.gmail_recent').first()
  assert.ok(auditRow, 'each skill run is audited')
  assert.equal(auditRow.detail, skillConv)
  assert.equal(auditRow.ip, 'ip-skyler-skill')

  // History keeps the log with the reply; messages without calls keep their old shape.
  const history = await call('GET', `/api/conversations/${skillConv}`, { cookie: skyler.cookie })
  assert.deepEqual(history.data.skills, ['gmail_recent'])
  const assistant = history.data.messages.find((message) => message.id === done.assistantMessageId)
  const userMessage = history.data.messages.find((message) => message.id === events.find((event) => event.event === 'meta').data.userMessageId)
  assert.equal(assistant.content, SKILL_ANSWER)
  assert.equal(assistant.skillCalls.length, 1)
  assert.equal(assistant.skillCalls[0].id, result.id)
  assert.equal(assistant.skillCalls[0].skill, 'gmail_recent')
  assert.equal(assistant.skillCalls[0].input, 'from:billing newer_than:30d')
  assert.equal(assistant.skillCalls[0].status, 'ok')
  assert.equal(assistant.skillCalls[0].itemCount, 2)
  assert.equal('skillCalls' in userMessage, false, 'a message with no calls has no skillCalls key')
  assert.ok(!history.text.includes('ya29.skills-access') && !history.text.includes('access_enc'))
})

await test('skills: a follow-up message still offers the skill but history carries only the final answer, not tool internals', async () => {
  clearStubs()
  stubReply('api.openai.com', () => skillTextReply('Plain follow-up answer.'))
  const before = upstream.length
  const res = await call('POST', `/api/conversations/${skillConv}/messages`, { cookie: skyler.cookie, withEnv: INT_ENV, ip: 'ip-skyler-skill', body: { content: 'Thanks. And what was the second one?', model: 'auto' } })
  assert.equal(res.status, 200, res.text)
  const events = parseSse(res.text)
  const done = events.find((event) => event.event === 'done')?.data
  assert.equal(done.status, 'complete')
  assert.deepEqual(done.skillCalls, [])
  assert.equal(events.some((event) => event.event === 'skill_start'), false, 'no skill ran, so none is reported')
  const model = modelCallsSince(before)
  assert.equal(model.length, 1)
  assert.equal(model[0].body.tools.length, 1, 'the enabled skill is still offered on later messages')
  const messages = model[0].body.messages
  assert.equal(messages.some((message) => message.role === 'tool' || Array.isArray(message.tool_calls)), false, 'tool turns and raw tool results are not replayed from history')
  assert.ok(messages.some((message) => message.role === 'assistant' && message.content === SKILL_ANSWER), 'the answer the user saw is the history')
  assert.ok(!model[0].rawBody.includes('ya29.skills-access'))
  assert.equal((await skillCallRows(skyler.user.id, skillConv)).length, 1, 'no extra call rows were written')
  const saved = (await call('GET', `/api/conversations/${skillConv}`, { cookie: skyler.cookie })).data.messages.find((message) => message.id === done.assistantMessageId)
  assert.equal('skillCalls' in saved, false, 'a reply that used no skills has no skillCalls key')
})

await test('skills: disabled, unknown and malformed calls from the model are refused, logged and reported back as failures', async () => {
  const created = await call('POST', '/api/conversations', { cookie: skyler.cookie, withEnv: INT_ENV, body: { surface: 'chat', title: 'Refusals', skills: ['gmail_recent'] } })
  assert.equal(created.status, 201, created.text)
  const refuseConv = created.data.conversation.id
  clearStubs()
  stubSkillModel([
    { id: 'call_cal', name: 'calendar_upcoming', arguments: '{}' },
    { id: 'call_extra', name: 'gmail_recent', arguments: '{"to":"someone@example.test"}' },
    { id: 'call_badjson', name: 'gmail_recent', arguments: 'not json at all' },
    { id: 'call_unknown', name: 'delete_everything', arguments: '{}' },
  ], 'I could not use those skills.')

  const before = upstream.length
  const res = await call('POST', `/api/conversations/${refuseConv}/messages`, { cookie: skyler.cookie, withEnv: INT_ENV, ip: 'ip-skyler-refuse', body: { content: 'Use everything', model: 'auto' } })
  assert.equal(res.status, 200, res.text)
  const events = parseSse(res.text)
  const done = events.find((event) => event.event === 'done')?.data
  const results = events.filter((event) => event.event === 'skill_result').map((event) => event.data)
  assert.equal(events.filter((event) => event.event === 'skill_start').length, 4, 'the live view hears about every attempt')
  assert.equal(results.length, 4)
  assert.ok(results.every((call) => call.status === 'refused'))
  assert.ok(results.every((call) => call.itemCount === null && typeof call.error === 'string' && call.error.length > 0))
  assert.equal(results[0].skill, 'calendar_upcoming')
  assert.equal(results[0].error, 'That skill is not enabled in this conversation.')
  assert.equal(results[0].input, null)
  assert.equal(results[1].error, 'That skill does not accept to.')
  assert.equal(results[2].error, 'The skill input was not valid JSON.')
  assert.equal(results[3].skill, 'delete_everything')
  assert.equal(results[3].provider, 'unknown')
  assert.equal(results[3].error, 'That skill does not exist.')
  assert.equal(gmailApiCallsSince(before).length, 0, 'a refused call never reaches the provider')
  assert.equal(done.status, 'complete', done.error)
  assert.equal(done.skillCalls.length, 4)

  // The model is told each call failed so it can explain honestly instead of inventing data.
  const model = modelCallsSince(before)
  assert.equal(model.length, 2)
  const toolMessages = model[1].body.messages.filter((message) => message.role === 'tool')
  assert.equal(toolMessages.length, 4)
  for (const message of toolMessages) {
    const payload = JSON.parse(message.content)
    assert.equal(payload.ok, false)
    assert.equal(typeof payload.error, 'string')
  }
  assert.ok(!model[1].rawBody.includes('ya29.skills-access'))

  const rows = await skillCallRows(skyler.user.id, refuseConv)
  assert.equal(rows.length, 4)
  assert.ok(rows.every((row) => row.status === 'refused' && row.message_id === done.assistantMessageId))
  assert.deepEqual(rows.map((row) => row.id), results.map((call) => call.id))
  assert.equal(rows[1].input, null, 'unaccepted arguments are not stored as the input')

  const saved = (await call('GET', `/api/conversations/${refuseConv}`, { cookie: skyler.cookie })).data.messages.find((message) => message.id === done.assistantMessageId)
  assert.equal(saved.skillCalls.length, 4)
  assert.ok(saved.skillCalls.every((call) => call.status === 'refused'))
})

await test('skills: a skill whose provider was disconnected is not offered to the model and any call for it is refused', async () => {
  const created = await call('POST', '/api/conversations', { cookie: skyler.cookie, withEnv: INT_ENV, body: { surface: 'chat', title: 'Disconnected', skills: ['gmail_recent'] } })
  assert.equal(created.status, 201, created.text)
  const gapConv = created.data.conversation.id
  // Simulate the person disconnecting Gmail after enabling the skill.
  await d1.prepare("DELETE FROM integrations WHERE user_id = ? AND provider = 'gmail'").bind(skyler.user.id).run()

  clearStubs()
  stubSkillModel([{ id: 'call_gap', name: 'gmail_recent', arguments: '{}' }], 'I cannot reach Gmail right now.')
  const before = upstream.length
  const res = await call('POST', `/api/conversations/${gapConv}/messages`, { cookie: skyler.cookie, withEnv: INT_ENV, ip: 'ip-skyler-gap', body: { content: 'Check my inbox', model: 'auto' } })
  assert.equal(res.status, 200, res.text)
  const model = modelCallsSince(before)
  assert.equal(model.length, 2)
  assert.equal('tools' in model[0].body, false, 'no tools are sent when none are usable')
  assert.equal('tool_choice' in model[0].body, false)
  const system = model[0].body.messages[0].content
  assert.ok(system.includes('You have no tools in this workspace'), 'the original no-tools wording is kept')
  assert.ok(!system.includes('gmail_recent'))
  assert.equal(gmailApiCallsSince(before).length, 0, 'nothing is sent to a disconnected provider')

  const events = parseSse(res.text)
  const result = events.find((event) => event.event === 'skill_result')?.data
  const done = events.find((event) => event.event === 'done')?.data
  assert.equal(result.status, 'refused')
  assert.equal(result.error, 'Connect Gmail on the Integrations page before using this skill.')
  assert.equal(done.status, 'complete')
  const rows = await skillCallRows(skyler.user.id, gapConv)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].status, 'refused')

  // The switch stays as the person left it; reconnecting makes the skill usable again.
  assert.deepEqual((await call('GET', `/api/conversations/${gapConv}`, { cookie: skyler.cookie })).data.skills, ['gmail_recent'])
  await connectSkillProvider(skyler, 'gmail', 'ya29.skills-access')
  const usableAgain = await call('GET', `/api/conversations/${gapConv}`, { cookie: skyler.cookie })
  assert.equal(usableAgain.data.messages.find((message) => message.id === done.assistantMessageId).skillCalls[0].status, 'refused')
})

await test('skills: at most six skill calls run in one message; the rest are refused and logged without reaching the provider', async () => {
  const created = await call('POST', '/api/conversations', { cookie: skyler.cookie, withEnv: INT_ENV, body: { surface: 'chat', title: 'Many calls', skills: ['gmail_recent'] } })
  assert.equal(created.status, 201, created.text)
  const capConv = created.data.conversation.id
  clearStubs()
  stubReply('gmail/v1/users/me/messages?', { body: { messages: [] } })
  const calls = Array.from({ length: 8 }, (_, index) => ({ id: `call_cap_${index}`, name: 'gmail_recent', arguments: '{}' }))
  stubSkillModel(calls, 'Checked as much as one message allows.')

  const before = upstream.length
  const res = await call('POST', `/api/conversations/${capConv}/messages`, { cookie: skyler.cookie, withEnv: INT_ENV, ip: 'ip-skyler-cap', body: { content: 'Check eight things', model: 'auto' } })
  assert.equal(res.status, 200, res.text)
  const events = parseSse(res.text)
  const results = events.filter((event) => event.event === 'skill_result').map((event) => event.data)
  const done = events.find((event) => event.event === 'done')?.data
  assert.equal(results.length, 8)
  assert.equal(results.filter((call) => call.status === 'ok').length, 6)
  const refused = results.filter((call) => call.status === 'refused')
  assert.equal(refused.length, 2)
  assert.ok(refused.every((call) => /at most 6 skill calls/.test(call.error)))
  assert.ok(refused.every((call) => call.itemCount === null))
  assert.equal(gmailApiCallsSince(before).filter((item) => item.url.includes('/messages?')).length, 6, 'refused calls never reach Gmail')
  assert.equal(done.status, 'complete', done.error)
  assert.equal(done.skillCalls.length, 8)

  const model = modelCallsSince(before)
  assert.equal(model.length, 2)
  const toolMessages = model[1].body.messages.filter((message) => message.role === 'tool')
  assert.equal(toolMessages.length, 8, 'refusals are reported back to the model too')
  assert.equal(JSON.parse(toolMessages[6].content).ok, false)
  assert.equal(toolMessages[6].tool_call_id, 'call_cap_6')

  const rows = await skillCallRows(skyler.user.id, capConv)
  assert.equal(rows.length, 8)
  assert.equal(rows.filter((row) => row.status === 'ok').length, 6)
  assert.equal(rows.filter((row) => row.status === 'refused').length, 2)
  assert.ok(rows.every((row) => row.message_id === done.assistantMessageId))
})

await test('skills: deleting a message removes its call log, and purging a conversation removes its skills and calls', async () => {
  // The reply saved by the first streaming test carries one call row.
  assert.equal((await skillCallRows(skyler.user.id, skillConv)).length, 1)
  const removed = await call('DELETE', `/api/messages/${mainAssistantId}`, { cookie: skyler.cookie, ip: 'ip-skyler-del' })
  assert.equal(removed.status, 200, removed.text)
  assert.equal((await skillCallRows(skyler.user.id, skillConv)).length, 0, 'deleting the reply removes the calls attached to it')
  const afterDelete = await call('GET', `/api/conversations/${skillConv}`, { cookie: skyler.cookie })
  const tombstone = afterDelete.data.messages.find((message) => message.id === mainAssistantId)
  assert.equal(tombstone.deleted, true)
  assert.equal('skillCalls' in tombstone, false, 'a deleted message never shows skill calls')

  // Add a call row that is not tied to any message, then delete and purge the conversation.
  await d1.prepare(
    `INSERT INTO skill_calls (id, user_id, conversation_id, message_id, skill, provider, action, input, status, item_count, error, created_at, finished_at)
     VALUES (?, ?, ?, NULL, 'gmail_recent', 'gmail', 'recent', 'from:invoice', 'refused', NULL, 'test row', ?, ?)`,
  ).bind(crypto.randomUUID(), skyler.user.id, skillConv, Date.now(), Date.now()).run()
  assert.equal((await skillCallRows(skyler.user.id, skillConv)).length, 1)
  const enabledBefore = await d1.prepare('SELECT COUNT(*) AS n FROM conversation_skills WHERE conversation_id = ?').bind(skillConv).first()
  assert.equal(enabledBefore.n, 1)

  const gone = await call('DELETE', `/api/conversations/${skillConv}`, { cookie: skyler.cookie })
  assert.equal(gone.status, 200, gone.text)
  const restored = await call('POST', `/api/conversations/${skillConv}/restore`, { cookie: skyler.cookie })
  assert.equal(restored.status, 200, 'restoring inside the undo window still works')
  assert.equal((await skillCallRows(skyler.user.id, skillConv)).length, 1, 'undo keeps the log')
  await call('DELETE', `/api/conversations/${skillConv}`, { cookie: skyler.cookie })
  await d1.prepare('UPDATE conversations SET deleted_at = ? WHERE id = ?').bind(Date.now() - 11 * 60 * 1000, skillConv).run()
  const list = await call('GET', '/api/conversations', { cookie: skyler.cookie })
  assert.equal(list.status, 200)
  assert.equal(list.data.conversations.some((entry) => entry.id === skillConv), false)
  assert.equal((await skillCallRows(skyler.user.id, skillConv)).length, 0, 'skill calls are purged with the conversation')
  const enabledAfter = await d1.prepare('SELECT COUNT(*) AS n FROM conversation_skills WHERE conversation_id = ?').bind(skillConv).first()
  assert.equal(enabledAfter.n, 0, 'enabled skills are purged with the conversation')
})

const ravi = await register('Ravi Rounds', 'ravi-rounds@example.test', { ip: 'ip-ravi' })
await connectSkillProvider(ravi, 'gmail', 'ya29.ravi-access')
const raviCreated = await call('POST', '/api/conversations', { cookie: ravi.cookie, withEnv: INT_ENV, body: { surface: 'chat', title: 'Rounds', skills: ['gmail_recent'] } })
assert.equal(raviCreated.status, 201, raviCreated.text)
const raviConv = raviCreated.data.conversation.id

await test('skills: an assistant that keeps asking for skills with no answer is stopped after three rounds and its calls stay visible', async () => {
  clearStubs()
  stubReply('gmail/v1/users/me/messages?', { body: { messages: [] } })
  stubReply('api.openai.com', () => skillToolReply([{ id: 'call_loop', name: 'gmail_recent', arguments: '{}' }]))

  const before = upstream.length
  const res = await call('POST', `/api/conversations/${raviConv}/messages`, { cookie: ravi.cookie, withEnv: INT_ENV, ip: 'ip-ravi', body: { content: 'Check my inbox forever', model: 'auto' } })
  assert.equal(res.status, 200, res.text)
  const events = parseSse(res.text)
  const done = events.find((event) => event.event === 'done')?.data
  assert.equal(modelCallsSince(before).length, 3, 'three model rounds at most')
  assert.equal(gmailApiCallsSince(before).filter((item) => item.url.includes('/messages?')).length, 3, 'one skill run per round')
  const results = events.filter((event) => event.event === 'skill_result').map((event) => event.data)
  assert.equal(results.length, 3)
  assert.ok(results.every((call) => call.status === 'ok'))
  assert.equal(done.status, 'error')
  assert.match(done.error, /more times than one message allows/)
  assert.equal(done.skillCalls.length, 3)

  // Nothing was written by the model, but the calls are still attached to a saved error message.
  const rows = await skillCallRows(ravi.user.id, raviConv)
  assert.equal(rows.length, 3)
  const messageId = rows[0].message_id
  assert.ok(messageId, 'the calls are attached to a persisted message')
  assert.ok(rows.every((row) => row.message_id === messageId))
  const history = await call('GET', `/api/conversations/${raviConv}`, { cookie: ravi.cookie })
  const saved = history.data.messages.find((message) => message.id === messageId)
  assert.ok(saved, 'the error message is in history')
  assert.equal(saved.role, 'assistant')
  assert.equal(saved.status, 'error')
  assert.equal(saved.content, '')
  assert.match(saved.meta.error, /more times than one message allows/)
  assert.equal(saved.skillCalls.length, 3)
  assert.equal(saved.skillCalls[0].status, 'ok')
  assert.equal(saved.skillCalls[0].itemCount, 0)
  assert.ok(!history.text.includes('ya29.ravi-access'))
})

await test('skills: the per-account skill limit is enforced and refused calls are logged without contacting the provider', async () => {
  // Put Ravi's Gmail skill counter at its limit (30 per ten minutes) without waiting.
  await d1.prepare(
    `INSERT INTO rate_limits (key, count, window_start, expires_at) VALUES (?, 30, ?, ?)
     ON CONFLICT(key) DO UPDATE SET count = 30, window_start = excluded.window_start, expires_at = excluded.expires_at`,
  ).bind(`skill:run:gmail:${ravi.user.id}`, Date.now(), Date.now() + 600_000).run()
  clearStubs()
  stubSkillModel([{ id: 'call_limited', name: 'gmail_recent', arguments: '{}' }], 'I hit the skill limit.')

  const before = upstream.length
  const res = await call('POST', `/api/conversations/${raviConv}/messages`, { cookie: ravi.cookie, withEnv: INT_ENV, ip: 'ip-ravi', body: { content: 'One more inbox check', model: 'auto' } })
  assert.equal(res.status, 200, res.text)
  const events = parseSse(res.text)
  const result = events.find((event) => event.event === 'skill_result')?.data
  const done = events.find((event) => event.event === 'done')?.data
  assert.equal(result.status, 'refused')
  assert.match(result.error, /skill limit for now was reached/)
  assert.equal(result.itemCount, null)
  assert.equal(gmailApiCallsSince(before).length, 0, 'nothing is sent to Gmail once the limit is reached')
  assert.equal(done.status, 'complete', 'the reply itself still finishes and says what happened')
  const rows = (await skillCallRows(ravi.user.id, raviConv)).filter((row) => row.id === result.id)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].status, 'refused')
  assert.equal(rows[0].input, null)
  assert.equal(rows[0].message_id, done.assistantMessageId)

  // Another account's limit is separate: Skyler can still use the same skill.
  clearStubs()
  stubReply('gmail/v1/users/me/messages?', { body: { messages: [] } })
  stubSkillModel([{ id: 'call_free', name: 'gmail_recent', arguments: '{}' }], 'Skyler is not limited.')
  const otherConv = (await call('POST', '/api/conversations', { cookie: skyler.cookie, withEnv: INT_ENV, body: { surface: 'chat', title: 'Still allowed', skills: ['gmail_recent'] } })).data.conversation.id
  const other = await call('POST', `/api/conversations/${otherConv}/messages`, { cookie: skyler.cookie, withEnv: INT_ENV, ip: 'ip-skyler-free', body: { content: 'Check mine', model: 'auto' } })
  assert.equal(other.status, 200, other.text)
  assert.equal(parseSse(other.text).find((event) => event.event === 'skill_result')?.data.status, 'ok')
})

await test('skills: confirmed account deletion removes the call log and enabled skills', async () => {
  const nina = await register('Nina Skillclean', 'nina-skillclean@example.test', { ip: 'ip-nina' })
  clearStubs()
  await connectSkillProvider(nina, 'gmail', 'ya29.nina-access')
  const created = await call('POST', '/api/conversations', { cookie: nina.cookie, withEnv: INT_ENV, body: { surface: 'chat', title: 'Nina thread', skills: ['gmail_recent'] } })
  assert.equal(created.status, 201, created.text)
  const ninaConv = created.data.conversation.id
  await d1.prepare(
    `INSERT INTO skill_calls (id, user_id, conversation_id, message_id, skill, provider, action, input, status, item_count, error, created_at, finished_at)
     VALUES (?, ?, ?, NULL, 'gmail_recent', 'gmail', 'recent', 'from:bank', 'ok', 1, NULL, ?, ?)`,
  ).bind(crypto.randomUUID(), nina.user.id, ninaConv, Date.now(), Date.now()).run()
  const countFor = async (table) => (await d1.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).bind(nina.user.id).first()).n
  assert.equal(await countFor('skill_calls'), 1)
  assert.equal(await countFor('conversation_skills'), 1)

  const request = await call('POST', '/api/auth/account/delete-request', { ip: 'ip-nina', cookie: nina.cookie, body: { password: PASSWORD } })
  assert.equal(request.status, 202, request.text)
  const deleteToken = tokenFromLastEmail('nina-skillclean@example.test', '/confirm-deletion')
  assert.ok(deleteToken, 'the deletion email carries a link')
  const confirmed = await call('POST', '/api/auth/account/confirm-deletion', { ip: 'ip-nina', body: { token: deleteToken } })
  assert.equal(confirmed.status, 200, confirmed.text)
  assert.equal(await countFor('skill_calls'), 0, 'skill calls are deleted with the account')
  assert.equal(await countFor('conversation_skills'), 0, 'enabled skills are deleted with the account')
  const session = await call('GET', '/api/auth/session', { cookie: nina.cookie })
  assert.equal(session.data?.user ?? null, null, 'the session no longer works')
  clearStubs()
})

/* ---------------------------------- Video --------------------------------- */

const VIDEO_ENV = { ...env, COMFYUI_URL: 'https://comfy.sable.test', COMFYUI_API_TOKEN: 'comfy-secret-token' }
const VIDEO_BYTES = Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])
const videoState = {
  jobs: 0, promptCalls: [], history: {}, viewCalls: [], viewMode: 'ok', submitMode: 'ok',
}

function installComfyStubs() {
  stubReply('comfy.sable.test/prompt', ({ init }) => {
    const body = JSON.parse(init.body)
    videoState.promptCalls.push({ headers: init.headers, body })
    if (videoState.submitMode === 'network') throw new TypeError('network down')
    if (videoState.submitMode === 'refused') return { status: 401, body: { error: 'Unauthorized' } }
    if (videoState.submitMode === 'workflow') {
      return { status: 400, body: { error: { message: 'Invalid workflow', details: 'node 3' }, node_errors: { 3: { errors: [{ message: 'Value not in list', details: 'sampler_name' }] } } } }
    }
    if (videoState.submitMode === 'html') return { status: 502, contentType: 'text/html', body: '<html>Bad gateway</html>' }
    const n = ++videoState.jobs
    return { status: 200, body: { prompt_id: `job-${n}` } }
  })
  stubReply('comfy.sable.test/history/', ({ url }) => {
    const id = decodeURIComponent(url.split('/history/')[1] || '')
    const entry = videoState.history[id]
    if (!entry) return { status: 200, body: {} }
    if (entry === 'fail500') return { status: 500, body: { error: 'busy' } }
    return { status: 200, body: { [id]: entry } }
  })
  stubReply('comfy.sable.test/view?', ({ url, init }) => {
    videoState.viewCalls.push({ url, headers: init.headers })
    if (videoState.viewMode === '404') return { status: 404, body: 'gone', contentType: 'text/plain' }
    if (videoState.viewMode === '500') return { status: 500, body: 'boom', contentType: 'text/plain' }
    const range = init.headers?.Range
    if (range === 'bytes=0-3') {
      return new Response(VIDEO_BYTES.slice(0, 4), {
        status: 206,
        headers: { 'Content-Type': 'video/mp4', 'Content-Length': '4', 'Content-Range': 'bytes 0-3/16', 'Accept-Ranges': 'bytes' },
      })
    }
    return new Response(VIDEO_BYTES, {
      status: 200,
      headers: { 'Content-Type': 'video/mp4', 'Content-Length': '16', 'Accept-Ranges': 'bytes' },
    })
  })
}

function comfyCallsSince(index) {
  return upstream.slice(index).filter((item) => item.url.startsWith('https://comfy.sable.test/'))
}

function rawGet(path, { cookie, withEnv = VIDEO_ENV, headers = {} } = {}) {
  const all = { Origin: ORIGIN, ...headers }
  if (cookie) all.Cookie = cookie
  return worker.fetch(new Request(ORIGIN + path, { headers: all }), withEnv, { waitUntil() {} })
}

function successHistory(filename = 'ComfyUI_00001_.mp4', subfolder = 'video', type = 'output') {
  return {
    status: { status_str: 'success', completed: true, messages: [] },
    outputs: { 50: { images: [{ filename, subfolder, type }] } },
  }
}

clearStubs()
const vera = await register('Vera Video', 'vera-video@example.test', { ip: 'ip-vera' })
const walter = await register('Walter Watching', 'walter-video@example.test', { ip: 'ip-walter' })

await test('video: needs a session, is honest when ComfyUI is not set up and never leaks server settings', async () => {
  assert.equal((await call('GET', '/api/videos')).status, 401)
  assert.equal((await call('POST', '/api/videos', { body: { prompt: 'A fox' } })).status, 401)
  assert.equal((await call('GET', '/api/videos/abcdefgh-0000/file')).status, 401)
  assert.equal((await call('DELETE', '/api/videos/abcdefgh-0000')).status, 401)

  const before = upstream.length
  const list = await call('GET', '/api/videos', { cookie: vera.cookie })
  assert.equal(list.status, 200, list.text)
  assert.deepEqual(list.data.videos, [])
  assert.equal(list.data.video.configured, false)
  assert.deepEqual(list.data.video.missing, ['COMFYUI_URL'])
  assert.equal(list.data.video.customWorkflow, false)
  assert.ok(list.data.video.defaultNegative.length > 40, 'the Wan negative prompt is offered to the form')
  assert.equal(list.data.video.url, undefined)
  assert.equal(list.data.video.token, undefined)

  const blocked = await call('POST', '/api/videos', { cookie: vera.cookie, body: { prompt: 'A fox in snow' } })
  assert.equal(blocked.status, 503, blocked.text)
  assert.equal(blocked.data.code, 'not_configured')
  assert.deepEqual(blocked.data.missing, ['COMFYUI_URL'])
  assert.equal(upstream.length, before, 'nothing is called upstream when ComfyUI is not configured')

  const badUrl = await call('POST', '/api/videos', { cookie: vera.cookie, withEnv: { ...VIDEO_ENV, COMFYUI_URL: 'ftp://comfy.test' }, body: { prompt: 'A fox in snow' } })
  assert.equal(badUrl.status, 503)
  assert.match(badUrl.data.urlProblem, /http:\/\/ or https:\/\//)
  const credsUrl = await call('POST', '/api/videos', { cookie: vera.cookie, withEnv: { ...VIDEO_ENV, COMFYUI_URL: 'https://user:pass@comfy.test' }, body: { prompt: 'A fox in snow' } })
  assert.equal(credsUrl.status, 503)
  assert.match(credsUrl.data.urlProblem, /username or password/)
  const badWorkflow = await call('POST', '/api/videos', { cookie: vera.cookie, withEnv: { ...VIDEO_ENV, COMFYUI_VIDEO_WORKFLOW: '{"1":{"class_type":"KSampler"}}' }, body: { prompt: 'A fox in snow' } })
  assert.equal(badWorkflow.status, 503)
  assert.match(badWorkflow.data.workflowProblem, /not valid ComfyUI API-format workflow JSON/)
  const badJson = await call('GET', '/api/videos', { cookie: vera.cookie, withEnv: { ...VIDEO_ENV, COMFYUI_VIDEO_WORKFLOW: 'not json' } })
  assert.equal(badJson.data.video.configured, false)
  assert.match(badJson.data.video.workflowProblem, /not valid ComfyUI API-format workflow JSON/)
  assert.equal(upstream.length, before, 'invalid settings never reach the network')
})

await test('video: prompts, negative prompts and seeds are validated before settings or quota are touched', async () => {
  const before = upstream.length
  const cases = [
    [{}, 'invalid_prompt'],
    [{ prompt: '   ' }, 'invalid_prompt'],
    [{ prompt: 'x'.repeat(1501) }, 'invalid_prompt'],
    [{ prompt: 42 }, 'invalid_prompt'],
    [{ prompt: 'A fox', negativePrompt: 7 }, 'invalid_negative'],
    [{ prompt: 'A fox', negativePrompt: 'n'.repeat(1001) }, 'invalid_negative'],
    [{ prompt: 'A fox', seed: -1 }, 'invalid_seed'],
    [{ prompt: 'A fox', seed: 1.5 }, 'invalid_seed'],
    [{ prompt: 'A fox', seed: 'abc' }, 'invalid_seed'],
    [{ prompt: 'A fox', seed: 4294967296 }, 'invalid_seed'],
    [{ prompt: 'A fox', seed: true }, 'invalid_seed'],
  ]
  for (const [body, code] of cases) {
    const res = await call('POST', '/api/videos', { cookie: vera.cookie, withEnv: VIDEO_ENV, body })
    assert.equal(res.status, 400, `${JSON.stringify(body).slice(0, 60)} → ${res.text}`)
    assert.equal(res.data.code, code)
  }
  assert.equal(upstream.length, before, 'no invalid body reaches ComfyUI')
  const quota = await d1.prepare('SELECT COUNT(*) AS n FROM rate_limits WHERE key = ?').bind(`video:create:${vera.user.id}`).first()
  assert.equal(quota.n, 0, 'refused bodies do not use the video allowance')
})

await test('video: queues one Wan workflow on ComfyUI, polls it, streams the result with Range and keeps it owner-only', async () => {
  installComfyStubs()
  videoState.submitMode = 'ok'
  videoState.viewMode = 'ok'
  const before = upstream.length
  const created = await call('POST', '/api/videos', {
    cookie: vera.cookie, withEnv: VIDEO_ENV, ip: 'ip-vera',
    body: { prompt: '  A red kite over snowy hills  ', negativePrompt: 'blurry, text', seed: 1234567890 },
  })
  assert.equal(created.status, 202, created.text)
  const video = created.data.video
  assert.equal(video.status, 'processing')
  assert.equal(video.prompt, 'A red kite over snowy hills')
  assert.equal(video.negativePrompt, 'blurry, text')
  assert.equal(video.seed, 1234567890)
  assert.equal(video.model, 'Wan 2.1 T2V 1.3B')
  assert.equal(video.backend, 'comfyui')
  assert.equal(video.fileUrl, null)
  assert.match(video.id, /^[A-Za-z0-9-]{8,64}$/)

  const submit = comfyCallsSince(before)
  assert.equal(submit.length, 1, 'exactly one ComfyUI call')
  assert.equal(submit[0].url, 'https://comfy.sable.test/prompt')
  assert.equal(submit[0].method, 'POST')
  assert.equal(submit[0].headers.Authorization, 'Bearer comfy-secret-token')
  assert.match(submit[0].body.client_id, /^sable-/)
  const nodes = submit[0].body.prompt
  assert.equal(nodes['6'].class_type, 'CLIPTextEncode')
  assert.equal(nodes['6'].inputs.text, 'A red kite over snowy hills')
  assert.equal(nodes['7'].inputs.text, 'blurry, text')
  assert.deepEqual(nodes['6'].inputs.clip, ['38', 0])
  assert.equal(nodes['38'].inputs.clip_name, 'umt5_xxl_fp8_e4m3fn_scaled.safetensors')
  assert.equal(nodes['37'].inputs.unet_name, 'wan2.1_t2v_1.3B_fp16.safetensors')
  assert.equal(nodes['39'].inputs.vae_name, 'wan_2.1_vae.safetensors')
  assert.equal(nodes['3'].class_type, 'KSampler')
  assert.equal(nodes['3'].inputs.seed, 1234567890, 'the seed is sent as an integer, not a string')
  assert.equal(nodes['3'].inputs.steps, 30)
  assert.equal(nodes['3'].inputs.cfg, 6)
  assert.deepEqual(nodes['3'].inputs.positive, ['6', 0])
  assert.deepEqual(nodes['3'].inputs.negative, ['7', 0])
  assert.equal(nodes['49'].class_type, 'CreateVideo')
  assert.equal(nodes['49'].inputs.fps, 16)
  assert.equal(nodes['50'].class_type, 'SaveVideo')
  assert.deepEqual(nodes['50'].inputs.video, ['49', 0])

  const row = await d1.prepare('SELECT * FROM videos WHERE id = ?').bind(video.id).first()
  assert.equal(row.provider_job_id, 'job-1')
  assert.equal(row.user_id, vera.user.id)
  const auditRow = await d1.prepare("SELECT detail FROM audit_logs WHERE user_id = ? AND action = 'video.create' ORDER BY created_at DESC, rowid DESC LIMIT 1").bind(vera.user.id).first()
  assert.ok(auditRow, 'creating a video is audited')
  assert.ok(!auditRow.detail.includes('kite'), 'the audit log never stores the prompt')

  // One video at a time per account; a busy refusal does not reach ComfyUI or use quota.
  const countBeforeBusy = videoState.promptCalls.length
  const busy = await call('POST', '/api/videos', { cookie: vera.cookie, withEnv: VIDEO_ENV, body: { prompt: 'Second video' } })
  assert.equal(busy.status, 409, busy.text)
  assert.equal(busy.data.code, 'busy')
  assert.equal(busy.data.videoId, video.id)
  assert.equal(videoState.promptCalls.length, countBeforeBusy, 'no ComfyUI call while one video is already generating')

  const list = await call('GET', '/api/videos', { cookie: vera.cookie, withEnv: VIDEO_ENV })
  assert.equal(list.status, 200)
  assert.equal(list.data.video.configured, true)
  assert.equal(list.data.videos.length, 1)
  assert.equal(list.data.videos[0].id, video.id)
  assert.ok(!list.text.includes('comfy-secret-token'), 'the ComfyUI token never reaches the browser')
  assert.ok(!list.text.includes('comfy.sable.test'), 'the ComfyUI URL never reaches the browser')

  // Empty history and a running status both keep the job processing.
  const pending = await call('GET', `/api/videos/${video.id}`, { cookie: vera.cookie, withEnv: VIDEO_ENV })
  assert.equal(pending.status, 200, pending.text)
  assert.equal(pending.data.video.status, 'processing')
  videoState.history['job-1'] = { status: { status_str: 'running', completed: false, messages: [] }, outputs: {} }
  assert.equal((await call('GET', `/api/videos/${video.id}`, { cookie: vera.cookie, withEnv: VIDEO_ENV })).data.video.status, 'processing')
  // A failing history poll is swallowed: the job stays processing for the next poll.
  videoState.history['job-1'] = 'fail500'
  assert.equal((await call('GET', `/api/videos/${video.id}`, { cookie: vera.cookie, withEnv: VIDEO_ENV })).data.video.status, 'processing')
  // 404 from /file before the video is ready.
  assert.equal((await rawGet(`/api/videos/${video.id}/file`, { cookie: vera.cookie })).status, 409)

  // A temp copy is ignored; the output mp4 is chosen.
  videoState.history['job-1'] = {
    status: { status_str: 'success', completed: true, messages: [] },
    outputs: { 50: { images: [
      { filename: 'ComfyUI_00001_.mp4', subfolder: 'video', type: 'temp' },
      { filename: 'ComfyUI_00001_.txt', subfolder: 'video', type: 'output' },
      { filename: 'ComfyUI_00001_.mp4', subfolder: 'video', type: 'output' },
    ] } },
  }
  const done = await call('GET', `/api/videos/${video.id}`, { cookie: vera.cookie, withEnv: VIDEO_ENV })
  assert.equal(done.status, 200, done.text)
  assert.equal(done.data.video.status, 'succeeded')
  assert.equal(done.data.video.filename, 'ComfyUI_00001_.mp4')
  assert.equal(done.data.video.mime, 'video/mp4')
  assert.equal(done.data.video.fileUrl, `/api/videos/${video.id}/file`)
  assert.equal(done.data.video.error, null)
  assert.ok(done.data.video.finishedAt > 0)

  // Other accounts cannot see, stream or delete it.
  assert.equal((await call('GET', `/api/videos/${video.id}`, { cookie: walter.cookie, withEnv: VIDEO_ENV })).status, 404)
  assert.equal((await rawGet(`/api/videos/${video.id}/file`, { cookie: walter.cookie })).status, 404)
  assert.equal((await call('DELETE', `/api/videos/${video.id}`, { cookie: walter.cookie, withEnv: VIDEO_ENV })).status, 404)
  assert.equal((await rawGet(`/api/videos/${video.id}/file`)).status, 401)
  assert.equal((await call('GET', '/api/videos/not-a-real-id', { cookie: vera.cookie, withEnv: VIDEO_ENV })).status, 404)

  // Range request: passed through to ComfyUI's /view and answered with 206.
  const viewBefore = videoState.viewCalls.length
  const ranged = await rawGet(`/api/videos/${video.id}/file`, { cookie: vera.cookie, headers: { Range: 'bytes=0-3' } })
  assert.equal(ranged.status, 206)
  assert.equal(ranged.headers.get('Content-Type'), 'video/mp4')
  assert.equal(ranged.headers.get('Content-Range'), 'bytes 0-3/16')
  assert.equal(ranged.headers.get('Content-Length'), '4')
  assert.equal(ranged.headers.get('Accept-Ranges'), 'bytes')
  assert.equal(ranged.headers.get('Cache-Control'), 'private, no-store')
  assert.match(ranged.headers.get('Content-Disposition'), /^inline; filename="ComfyUI_00001_\.mp4"$/)
  assert.deepEqual([...new Uint8Array(await ranged.arrayBuffer())], [0, 1, 2, 3])
  const viewCall = videoState.viewCalls[viewBefore]
  assert.equal(viewCall.headers.Authorization, 'Bearer comfy-secret-token')
  assert.equal(viewCall.headers.Range, 'bytes=0-3')
  const viewUrl = new URL(viewCall.url)
  assert.equal(viewUrl.pathname, '/view')
  assert.equal(viewUrl.searchParams.get('filename'), 'ComfyUI_00001_.mp4')
  assert.equal(viewUrl.searchParams.get('subfolder'), 'video')
  assert.equal(viewUrl.searchParams.get('type'), 'output')

  // Full request, without Range, returns the whole file and does not pass a Range header upstream.
  const full = await rawGet(`/api/videos/${video.id}/file`, { cookie: vera.cookie, headers: { Range: 'items=0-3' } })
  assert.equal(full.status, 200)
  assert.equal(full.headers.get('Content-Length'), '16')
  assert.equal(videoState.viewCalls.at(-1).headers.Range, undefined, 'a malformed range is dropped instead of forwarded')
  assert.deepEqual([...new Uint8Array(await full.arrayBuffer())], [...VIDEO_BYTES])
  assert.equal(videoState.jobs, 1)
})

await test('video: ComfyUI errors, missing outputs and the 30-minute timeout settle a job honestly', async () => {
  // Job 2: ComfyUI reports an execution error.
  videoState.history['job-2'] = { status: { status_str: 'error', completed: false, messages: [['execution_error', { exception_message: 'CUDA out of memory. Tried to allocate 2.00 GiB' }]] }, outputs: {} }
  const second = await call('POST', '/api/videos', { cookie: vera.cookie, withEnv: VIDEO_ENV, body: { prompt: 'A paper boat on a puddle', negativePrompt: '' } })
  assert.equal(second.status, 202, second.text)
  assert.equal(second.data.video.negativePrompt, '', 'a cleared negative prompt is sent empty, not replaced by the default')
  assert.equal(videoState.promptCalls.at(-1).body.prompt['7'].inputs.text, '')
  const randomSeed = second.data.video.seed
  assert.ok(Number.isInteger(randomSeed) && randomSeed >= 0 && randomSeed <= 4294967295, 'an omitted seed becomes a random integer seed')
  const failed = await call('GET', `/api/videos/${second.data.video.id}`, { cookie: vera.cookie, withEnv: VIDEO_ENV })
  assert.equal(failed.data.video.status, 'failed')
  assert.match(failed.data.video.error, /CUDA out of memory/)
  assert.ok(failed.data.video.error.length <= 300, 'the stored error is bounded')
  assert.equal(failed.data.video.fileUrl, null)
  assert.equal((await rawGet(`/api/videos/${second.data.video.id}/file`, { cookie: vera.cookie })).status, 409, 'a failed video has no file to stream')

  // Job 3: ComfyUI says success but produced only a non-video output.
  videoState.history['job-3'] = { status: { status_str: 'success', completed: true, messages: [] }, outputs: { 50: { images: [{ filename: 'preview.png', subfolder: '', type: 'output' }, { filename: 'temp.mp4', subfolder: '', type: 'temp' }] } } }
  const third = await call('POST', '/api/videos', { cookie: vera.cookie, withEnv: VIDEO_ENV, body: { prompt: 'Rain on a tin roof', seed: '42' } })
  assert.equal(third.status, 202, third.text)
  assert.equal(third.data.video.seed, 42, 'a numeric string seed is accepted as an integer')
  const noFile = await call('GET', `/api/videos/${third.data.video.id}`, { cookie: vera.cookie, withEnv: VIDEO_ENV })
  assert.equal(noFile.data.video.status, 'failed')
  assert.match(noFile.data.video.error, /no video file was found in its output/)

  // Job 4: still processing after 30 minutes → timed out without asking ComfyUI again.
  const fourth = await call('POST', '/api/videos', { cookie: vera.cookie, withEnv: VIDEO_ENV, body: { prompt: 'A slow sunrise' } })
  assert.equal(fourth.status, 202, fourth.text)
  await d1.prepare('UPDATE videos SET created_at = ? WHERE id = ?').bind(Date.now() - 31 * 60 * 1000, fourth.data.video.id).run()
  const before = upstream.length
  const timedOut = await call('GET', `/api/videos/${fourth.data.video.id}`, { cookie: vera.cookie, withEnv: VIDEO_ENV })
  assert.equal(timedOut.data.video.status, 'failed')
  assert.match(timedOut.data.video.error, /within 30 minutes/)
  assert.equal(upstream.length, before, 'a timed-out job is settled without another ComfyUI poll')

  // Job 5: a finished .mov streams as video/quicktime; if ComfyUI loses the file, Sable answers 404 file_gone.
  videoState.history['job-5'] = successHistory('clip.mov', '', 'output')
  const fifth = await call('POST', '/api/videos', { cookie: vera.cookie, withEnv: VIDEO_ENV, body: { prompt: 'Waves at dusk', seed: 4294967295 } })
  assert.equal(fifth.status, 202, fifth.text)
  assert.equal(fifth.data.video.seed, 4294967295, 'the largest allowed seed is accepted')
  assert.equal(videoState.promptCalls.at(-1).body.prompt['3'].inputs.seed, 4294967295)
  const mov = await call('GET', `/api/videos/${fifth.data.video.id}`, { cookie: vera.cookie, withEnv: VIDEO_ENV })
  assert.equal(mov.data.video.status, 'succeeded')
  assert.equal(mov.data.video.mime, 'video/quicktime')
  videoState.viewMode = '404'
  const gone = await rawGet(`/api/videos/${fifth.data.video.id}/file`, { cookie: vera.cookie })
  assert.equal(gone.status, 404)
  assert.equal((await gone.json()).code, 'file_gone')
  videoState.viewMode = '500'
  const upstreamDown = await rawGet(`/api/videos/${fifth.data.video.id}/file`, { cookie: vera.cookie })
  assert.equal(upstreamDown.status, 502)
  assert.equal((await upstreamDown.json()).code, 'upstream')
  videoState.viewMode = 'ok'

  // Removing a video deletes only the owner's Sable row and logs the action without the prompt.
  const removed = await call('DELETE', `/api/videos/${fifth.data.video.id}`, { cookie: vera.cookie, withEnv: VIDEO_ENV })
  assert.equal(removed.status, 200, removed.text)
  assert.equal((await call('GET', `/api/videos/${fifth.data.video.id}`, { cookie: vera.cookie, withEnv: VIDEO_ENV })).status, 404)
  const auditRow = await d1.prepare("SELECT detail FROM audit_logs WHERE user_id = ? AND action = 'video.delete' ORDER BY created_at DESC, rowid DESC LIMIT 1").bind(vera.user.id).first()
  assert.ok(auditRow, 'removing a video is audited')
  assert.ok(!auditRow.detail.includes('Waves'), 'the delete audit row has no prompt text')
})

await test('video: five starts per ten minutes are allowed, and ComfyUI refusals, workflow errors and network failures map to plain 502s', async () => {
  // Vera has had five accepted starts (jobs 1–5); removing a row does not refund the allowance.
  const beforeQuota = await d1.prepare('SELECT count FROM rate_limits WHERE key = ?').bind(`video:create:${vera.user.id}`).first()
  assert.equal(beforeQuota.count, 5, 'the five accepted starts used the allowance')
  const jobsBefore = videoState.jobs
  const limit = await call('POST', '/api/videos', { cookie: vera.cookie, withEnv: VIDEO_ENV, body: { prompt: 'One video too many' } })
  assert.equal(limit.status, 429, limit.text)
  assert.ok(Number(limit.headers.get('Retry-After')) >= 1)
  assert.equal(videoState.jobs, jobsBefore, 'the rate-limited request never reaches ComfyUI')

  // A fresh account sees each ComfyUI failure mapped honestly, and a failed submission saves no row.
  const willa = await register('Willa Wire', 'willa-video@example.test', { ip: 'ip-willa' })
  clearStubs()
  videoState.submitMode = 'ok'
  installComfyStubs()
  const rowsFor = async () => (await d1.prepare('SELECT COUNT(*) AS n FROM videos WHERE user_id = ?').bind(willa.user.id).first()).n
  const jobsAtStart = videoState.jobs

  videoState.submitMode = 'workflow'
  const rejected = await call('POST', '/api/videos', { cookie: willa.cookie, withEnv: VIDEO_ENV, body: { prompt: 'A rejected workflow' } })
  assert.equal(rejected.status, 502, rejected.text)
  assert.equal(rejected.data.code, 'workflow_error')
  assert.match(rejected.data.error, /ComfyUI rejected the workflow: Invalid workflow — node 3/)
  videoState.submitMode = 'refused'
  const refused = await call('POST', '/api/videos', { cookie: willa.cookie, withEnv: VIDEO_ENV, body: { prompt: 'A refused workflow' } })
  assert.equal(refused.status, 502, refused.text)
  assert.equal(refused.data.code, 'refused')
  assert.match(refused.data.error, /COMFYUI_API_TOKEN/)
  videoState.submitMode = 'html'
  const html = await call('POST', '/api/videos', { cookie: willa.cookie, withEnv: VIDEO_ENV, body: { prompt: 'An HTML error page' } })
  assert.equal(html.status, 502, html.text)
  assert.equal(html.data.code, 'workflow_error')
  assert.ok(!html.data.error.includes('<html>'), 'an upstream HTML page is never echoed to the browser')
  videoState.submitMode = 'network'
  const offline = await call('POST', '/api/videos', { cookie: willa.cookie, withEnv: VIDEO_ENV, body: { prompt: 'An unreachable server' } })
  assert.equal(offline.status, 502, offline.text)
  assert.equal(offline.data.code, 'unreachable')
  videoState.submitMode = 'ok'
  assert.equal(await rowsFor(), 0, 'failed submissions create no video row')
  assert.equal(videoState.jobs, jobsAtStart, 'no ComfyUI job was created by the failed submissions')

  // Four failed attempts used four of the five slots; the fifth still reaches ComfyUI and succeeds.
  const fifth = await call('POST', '/api/videos', { cookie: willa.cookie, withEnv: VIDEO_ENV, body: { prompt: 'The fifth attempt is allowed' } })
  assert.equal(fifth.status, 202, fifth.text)
  assert.equal(await rowsFor(), 1)
  await d1.prepare('DELETE FROM videos WHERE id = ?').bind(fifth.data.video.id).run()
  const sixth = await call('POST', '/api/videos', { cookie: willa.cookie, withEnv: VIDEO_ENV, body: { prompt: 'The sixth attempt is not' } })
  assert.equal(sixth.status, 429, sixth.text)

  // Another account has its own allowance.
  const walterCreated = await call('POST', '/api/videos', { cookie: walter.cookie, withEnv: VIDEO_ENV, body: { prompt: 'Walter’s first video' } })
  assert.equal(walterCreated.status, 202, walterCreated.text)
  await d1.prepare('DELETE FROM videos WHERE id = ?').bind(walterCreated.data.video.id).run()
})

await test('video: a custom workflow fills placeholders once, keeps value types and uses the configured model label', async () => {
  const wanda = await register('Wanda Workflow', 'wanda-video@example.test', { ip: 'ip-wanda' })
  const workflow = {
    6: { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}', clip: ['38', 0] } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: 'avoid: {{NEGATIVE}}', clip: ['38', 0] } },
    3: { class_type: 'KSampler', inputs: { seed: '{{SEED}}', note: 'run-{{SEED}}', steps: 12 } },
  }
  const customEnv = {
    ...VIDEO_ENV,
    COMFYUI_VIDEO_WORKFLOW: JSON.stringify(workflow),
    COMFYUI_VIDEO_MODEL: '  Wan  custom  14B  ',
  }
  const before = upstream.length
  const res = await call('POST', '/api/videos', {
    cookie: wanda.cookie, withEnv: customEnv,
    body: { prompt: 'A sign that literally says {{SEED}} in the snow', negativePrompt: 'calm', seed: 77 },
  })
  assert.equal(res.status, 202, res.text)
  assert.equal(res.data.video.model, 'Wan custom 14B', 'the configured model label is shown and whitespace is collapsed')
  const sent = comfyCallsSince(before)[0].body.prompt
  assert.equal(sent['6'].inputs.text, 'A sign that literally says {{SEED}} in the snow', 'prompt text is not substituted a second time')
  assert.equal(sent['7'].inputs.text, 'avoid: calm')
  assert.equal(sent['3'].inputs.seed, 77)
  assert.equal(sent['3'].inputs.note, 'run-77')
  assert.equal(sent['50'], undefined, 'the custom workflow is sent as-is, without default nodes')
  const list = await call('GET', '/api/videos', { cookie: wanda.cookie, withEnv: customEnv })
  assert.equal(list.data.video.customWorkflow, true)
  assert.equal(list.data.video.model, 'Wan custom 14B')
  assert.equal(list.data.video.configured, true)
  assert.ok(!list.text.includes('comfy-secret-token'))
})

async function seedVideo(userId, id, status = 'succeeded') {
  const now = Date.now()
  const done = status === 'succeeded'
  await d1.prepare(
    `INSERT INTO videos (id, user_id, prompt, negative_prompt, seed, model, backend, status, provider_job_id, filename, subfolder, file_type, mime, created_at, updated_at, finished_at)
     VALUES (?, ?, 'A seed clip', '', 1, 'Wan 2.1 T2V 1.3B', 'comfyui', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    id, userId, status, `job-${id}`, done ? 'clip.mp4' : null, done ? 'video' : null,
    done ? 'output' : null, done ? 'video/mp4' : null, now, now, done ? now : null,
  ).run()
}

await test('video edit plan: owner-only, finished clips only, validated before any provider call', async () => {
  await seedVideo(vera.user.id, 'edit-vera-0001', 'succeeded')
  await seedVideo(vera.user.id, 'edit-vera-0002', 'processing')
  const body = { prompt: 'Make it vertical and warm', durationMs: 3200, width: 832, height: 480 }
  assert.equal((await call('POST', '/api/videos/edit-vera-0001/edit-plan', { body })).status, 401)
  assert.equal((await call('POST', '/api/videos/unknown-000001/edit-plan', { cookie: vera.cookie, withEnv: VIDEO_ENV, body })).status, 404)
  assert.equal((await call('POST', '/api/videos/edit-vera-0001/edit-plan', { cookie: walter.cookie, withEnv: VIDEO_ENV, body })).status, 404, 'another account cannot plan edits for someone else’s clip')

  const before = upstream.length
  for (const bad of [
    { ...body, prompt: '   ' },
    { ...body, prompt: 'x'.repeat(501) },
    { ...body, prompt: 42 },
    { ...body, durationMs: 400 },
    { ...body, durationMs: 130_000 },
    { ...body, durationMs: '3200' },
    { ...body, width: 8 },
    { ...body, height: 9000 },
    { ...body, width: 832.5 },
  ]) {
    const res = await call('POST', '/api/videos/edit-vera-0001/edit-plan', { cookie: vera.cookie, withEnv: VIDEO_ENV, body: bad })
    assert.equal(res.status, 400, `${JSON.stringify(bad)} → ${res.text}`)
    assert.ok(['invalid_prompt', 'invalid_clip'].includes(res.data.code), res.text)
  }
  const processing = await call('POST', '/api/videos/edit-vera-0002/edit-plan', { cookie: vera.cookie, withEnv: VIDEO_ENV, body })
  assert.equal(processing.status, 409)
  assert.equal(processing.data.code, 'not_ready')
  assert.equal(upstream.length, before, 'none of the refusals called a model')

  // No provider configured: an honest 503 naming the server settings, still no upstream call.
  const noProvider = await call('POST', '/api/videos/edit-vera-0001/edit-plan', { cookie: vera.cookie, withEnv: { ...VIDEO_ENV, OPENAI_API_KEY: '' }, body })
  assert.equal(noProvider.status, 503, noProvider.text)
  assert.equal(noProvider.data.code, 'no_provider')
  assert.ok(noProvider.data.missing.includes('OPENAI_API_KEY'))
  assert.match(noProvider.data.error, /OPENAI_API_KEY/)
  assert.equal(upstream.length, before, 'no provider means no network call')
})

await test('video edit plan: only the request, duration and size reach the model, and its reply is validated', async () => {
  const previous = replyText
  const plan = { trimStartMs: 500, trimEndMs: 3000, aspect: '9:16', filter: 'warm', caption: 'Fresh out of the oven', captionPosition: 'top', speed: 1.5, muted: true, extra: 'x' }
  replyText = '```json\n' + JSON.stringify(plan) + '\n```'
  try {
    const before = upstream.length
    const res = await call('POST', '/api/videos/edit-vera-0001/edit-plan', {
      cookie: vera.cookie, withEnv: VIDEO_ENV, ip: 'ip-vera',
      body: { prompt: 'Vertical, warm, caption Fresh out of the oven', durationMs: 3200, width: 832, height: 480 },
    })
    assert.equal(res.status, 200, res.text)
    assert.deepEqual(res.data.plan, {
      trimStartMs: 500, trimEndMs: 3000, aspect: '9:16', filter: 'warm', caption: 'Fresh out of the oven',
      captionPosition: 'top', speed: 1.5, muted: true,
    })
    assert.deepEqual(res.data.rejected, [])
    assert.equal(res.data.model, 'openai:gpt-4o-mini')
    assert.equal(res.data.modelLabel, 'GPT-4o mini')
    assert.match(res.headers.get('cache-control') || '', /no-store/)

    const calls = upstream.slice(before).filter((item) => item.url === 'https://api.openai.com/v1/chat/completions')
    assert.equal(calls.length, 1)
    assert.equal(upstream.slice(before).filter((item) => item.url.startsWith('https://comfy.sable.test/')).length, 0, 'planning never calls ComfyUI')
    const sent = JSON.stringify(calls[0].body.messages)
    assert.match(sent, /Vertical, warm, caption Fresh out of the oven/)
    assert.match(sent, /Clip duration: 3200 ms/)
    assert.match(sent, /Frame size: 832x480/)
    assert.doesNotMatch(sent, /clip\.mp4|video\/mp4|A seed clip|comfy-secret-token/, 'no filename, mime, stored prompt or server secret is sent to the model')
    assert.equal(calls[0].body.stream, true)

    const auditRow = await d1.prepare('SELECT * FROM audit_logs WHERE user_id = ? AND action = ? ORDER BY created_at DESC LIMIT 1').bind(vera.user.id, 'video.edit_plan').first()
    assert.equal(auditRow.detail, 'openai:gpt-4o-mini', 'the audit row records the model only')
    assert.ok(!String(auditRow.detail).includes('Fresh out of the oven'))
    const videoRow = await d1.prepare('SELECT * FROM videos WHERE id = ?').bind('edit-vera-0001').first()
    assert.equal(videoRow.status, 'succeeded')
    assert.equal(videoRow.filename, 'clip.mp4', 'planning never changes the stored video')

    // Unusable values are adjusted, and the adjustments are listed for the page.
    replyText = JSON.stringify({ aspect: '21:9', filter: 'sepia', speed: 99, caption: 'Hi', trimEndMs: 999_999 })
    const fixed = await call('POST', '/api/videos/edit-vera-0001/edit-plan', {
      cookie: vera.cookie, withEnv: VIDEO_ENV, body: { prompt: 'Make it wide', durationMs: 2000, width: 832, height: 480 },
    })
    assert.equal(fixed.status, 200, fixed.text)
    assert.equal(fixed.data.plan.aspect, 'original')
    assert.equal(fixed.data.plan.filter, 'none')
    assert.equal(fixed.data.plan.speed, 4)
    assert.equal(fixed.data.plan.trimEndMs, 2000)
    assert.deepEqual(fixed.data.rejected.sort(), ['aspect', 'filter'])
    assert.equal(fixed.data.plan.caption, 'Hi')

    // A clip whose length the browser has not read yet: durationMs is optional.
    replyText = JSON.stringify({ trimStartMs: 250, filter: 'cool' })
    const unknown = await call('POST', '/api/videos/edit-vera-0001/edit-plan', {
      cookie: vera.cookie, withEnv: VIDEO_ENV, body: { prompt: 'Cool look', width: 832, height: 480 },
    })
    assert.equal(unknown.status, 200, unknown.text)
    assert.equal(unknown.data.plan.filter, 'cool')
    assert.equal(unknown.data.plan.trimStartMs, 250)
    assert.equal(unknown.data.plan.trimEndMs, 120_000)
    assert.match(JSON.stringify(upstream[upstream.length - 1].body.messages), /Clip duration: not reported yet/)
  } finally {
    replyText = previous
  }
})

await test('video edit plan: an unusable reply is 502 invalid_plan and each account gets 20 plans per 10 minutes', async () => {
  const previous = replyText
  replyText = 'No JSON today, sorry.'
  try {
    const before = upstream.length
    const bad = await call('POST', '/api/videos/edit-vera-0001/edit-plan', {
      cookie: vera.cookie, withEnv: VIDEO_ENV, body: { prompt: 'Warm look', durationMs: 2000, width: 832, height: 480 },
    })
    assert.equal(bad.status, 502, bad.text)
    assert.equal(bad.data.code, 'invalid_plan')
    assert.match(bad.data.error, /did not reply with an edit plan/)
    assert.equal(upstream.slice(before).filter((item) => item.url.startsWith('https://api.openai.com/')).length, 1)
  } finally {
    replyText = previous
  }

  replyText = JSON.stringify({ filter: 'film' })
  const yara = await register('Yara Plans', 'yara-video@example.test', { ip: 'ip-yara' })
  await seedVideo(yara.user.id, 'edit-yara-0001', 'succeeded')
  try {
    for (let i = 1; i <= 20; i++) {
      const res = await call('POST', '/api/videos/edit-yara-0001/edit-plan', {
        cookie: yara.cookie, withEnv: VIDEO_ENV, ip: 'ip-yara', body: { prompt: `Plan ${i}`, durationMs: 2000, width: 832, height: 480 },
      })
      assert.equal(res.status, 200, `plan ${i}: ${res.text}`)
      if (i === 1) assert.equal(res.data.plan.filter, 'film')
    }
    const before = upstream.length
    const limited = await call('POST', '/api/videos/edit-yara-0001/edit-plan', {
      cookie: yara.cookie, withEnv: VIDEO_ENV, ip: 'ip-yara', body: { prompt: 'One too many', durationMs: 2000, width: 832, height: 480 },
    })
    assert.equal(limited.status, 429, limited.text)
    assert.ok(limited.headers.get('retry-after'), 'tells the client when to retry')
    assert.equal(upstream.length, before, 'the limited request never calls the model')

    // Another account has its own allowance.
    const veraStill = await call('POST', '/api/videos/edit-vera-0001/edit-plan', {
      cookie: vera.cookie, withEnv: VIDEO_ENV, body: { prompt: 'Film look', durationMs: 2000, width: 832, height: 480 },
    })
    assert.equal(veraStill.status, 200, veraStill.text)
    assert.equal(veraStill.data.plan.filter, 'film')
  } finally {
    replyText = previous
    clearStubs()
  }
})

await test('video: confirmed account deletion removes the account’s videos and rate-limit counters', async () => {
  installComfyStubs()
  const wren = await register('Wren Watch', 'wren-video@example.test', { ip: 'ip-wren' })
  const created = await call('POST', '/api/videos', { cookie: wren.cookie, withEnv: VIDEO_ENV, ip: 'ip-wren', body: { prompt: 'A lantern on a quiet street' } })
  assert.equal(created.status, 202, created.text)
  const countFor = async (table) => (await d1.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).bind(wren.user.id).first()).n
  assert.equal(await countFor('videos'), 1)
  const counter = await d1.prepare('SELECT COUNT(*) AS n FROM rate_limits WHERE key = ?').bind(`video:create:${wren.user.id}`).first()
  assert.equal(counter.n, 1)
  const request = await call('POST', '/api/auth/account/delete-request', { cookie: wren.cookie, ip: 'ip-wren', body: { password: PASSWORD } })
  assert.equal(request.status, 202, request.text)
  const token = tokenFromLastEmail('wren-video@example.test', '/confirm-deletion')
  assert.ok(token)
  const confirmed = await call('POST', '/api/auth/account/confirm-deletion', { ip: 'ip-wren', body: { token } })
  assert.equal(confirmed.status, 200, confirmed.text)
  assert.equal(await countFor('videos'), 0, 'videos are deleted with the account')
  const counterAfter = await d1.prepare('SELECT COUNT(*) AS n FROM rate_limits WHERE key LIKE ?').bind(`%:${wren.user.id}`).first()
  assert.equal(counterAfter.n, 0, 'the account’s video counters are deleted with it')
  assert.equal((await call('GET', '/api/videos', { cookie: wren.cookie })).status, 401)
  clearStubs()
})


await test('code workspace: create, list, file CRUD, preview, run honestly when unconfigured, and ownership', async () => {
  const alice = await register('Alice Workspace', 'alice-ws@example.test', { ip: 'ip-alice-ws' })
  const bob = await register('Bob Workspace', 'bob-ws@example.test', { ip: 'ip-bob-ws' })
  // Create project
  const created = await call('POST', '/api/code/projects', { cookie: alice.cookie, ip: 'ip-alice-ws', body: { name: 'Demo' } })
  assert.equal(created.status, 201, created.text)
  const projectId = created.data.project.id
  // List
  const listed = await call('GET', '/api/code/projects', { cookie: alice.cookie })
  assert.equal(listed.status, 200)
  assert.ok(listed.data.projects.some((p) => p.id === projectId))
  // Add file
  const file = await call('POST', `/api/code/projects/${projectId}/files`, { cookie: alice.cookie, ip: 'ip-alice-ws', body: { path: 'index.html', content: '<h1>hi</h1>' } })
  assert.equal(file.status, 201, file.text)
  const fileId = file.data.file.id
  // Duplicate path refused
  const dup = await call('POST', `/api/code/projects/${projectId}/files`, { cookie: alice.cookie, ip: 'ip-alice-ws', body: { path: 'index.html', content: 'x' } })
  assert.equal(dup.status, 409)
  // Read
  const read = await call('GET', `/api/code/projects/${projectId}/files/${fileId}`, { cookie: alice.cookie })
  assert.equal(read.status, 200)
  assert.equal(read.data.file.content, '<h1>hi</h1>')
  // Update content + path
  const upd = await call('PUT', `/api/code/projects/${projectId}/files/${fileId}`, { cookie: alice.cookie, ip: 'ip-alice-ws', body: { content: '<h1>bye</h1>', path: 'main.html' } })
  assert.equal(upd.status, 200, upd.text)
  assert.equal(upd.data.file.path, 'main.html')
  // Preview assembles
  const preview = await call('GET', `/api/code/projects/${projectId}/preview`, { cookie: alice.cookie })
  assert.equal(preview.status, 200)
  assert.ok(typeof preview.data.html === 'string')
  // Run is honest when unconfigured
  const run = await call('POST', '/api/code/run', { cookie: alice.cookie, ip: 'ip-alice-ws', body: { projectId } })
  assert.equal(run.status, 503)
  assert.equal(run.data.code, 'not_configured')
  // Ownership: bob cannot read
  const foreign = await call('GET', `/api/code/projects/${projectId}`, { cookie: bob.cookie })
  assert.equal(foreign.status, 404)
  // Delete file + project
  const delFile = await call('DELETE', `/api/code/projects/${projectId}/files/${fileId}`, { cookie: alice.cookie, ip: 'ip-alice-ws' })
  assert.equal(delFile.status, 200)
  const delProj = await call('DELETE', `/api/code/projects/${projectId}`, { cookie: alice.cookie, ip: 'ip-alice-ws' })
  assert.equal(delProj.status, 200)
})



await test('code workspace: bad SANDBOX_URL is reported as not_configured, not a hang', async () => {
  const alice = await register('Alice BadSandbox', 'alice-badsb@example.test', { ip: 'ip-alice-badsb' })
  const created = await call('POST', '/api/code/projects', { cookie: alice.cookie, ip: 'ip-alice-badsb', body: { name: 'Demo' } })
  const projectId = created.data.project.id
  const badEnv = { ...env, SANDBOX_URL: 'not a url', SANDBOX_TOKEN: 'tok' }
  const run = await call('POST', '/api/code/run', { cookie: alice.cookie, ip: 'ip-alice-badsb', withEnv: badEnv, body: { projectId } })
  assert.equal(run.status, 503)
  assert.equal(run.data.code, 'not_configured')
  const badProtoEnv = { ...env, SANDBOX_URL: 'ftp://example.com', SANDBOX_TOKEN: 'tok' }
  const run2 = await call('POST', '/api/code/run', { cookie: alice.cookie, ip: 'ip-alice-badsb', withEnv: badProtoEnv, body: { projectId } })
  assert.equal(run2.status, 503)
  assert.equal(run2.data.code, 'not_configured')
})



await test('search: finds conversations, projects, files and sites by keyword', async () => {
  const alice = await register('Alice Search', 'alice-search@example.test', { ip: 'ip-alice-search' })
  // conversation + message
  const conv = await call('POST', '/api/conversations', { cookie: alice.cookie, ip: 'ip-alice-search', body: { title: 'Lantern plans' } })
  const convId = conv.data.conversation.id
  await call('POST', `/api/conversations/${convId}/messages`, { cookie: alice.cookie, ip: 'ip-alice-search', body: { content: 'We will build a lantern marketplace' } })
  // project
  await call('POST', '/api/projects', { cookie: alice.cookie, ip: 'ip-alice-search', body: { name: 'Lantern project', description: 'marketplace notes' } })
  // site
  const site = await call('POST', '/api/sites', { cookie: alice.cookie, ip: 'ip-alice-search', body: { template: 'blank', name: 'Lantern site' } })
  // code workspace + file
  const proj = await call('POST', '/api/code/projects', { cookie: alice.cookie, ip: 'ip-alice-search', body: { name: 'Lantern code' } })
  await call('POST', `/api/code/projects/${proj.data.project.id}/files`, { cookie: alice.cookie, ip: 'ip-alice-search', body: { path: 'index.html', content: 'lantern marketplace html' } })
  const res = await call('GET', '/api/search?q=lantern', { cookie: alice.cookie })
  assert.equal(res.status, 200, res.text)
  const r = res.data.results
  assert.ok(r.conversations.length >= 1)
  assert.ok(r.projects.length >= 1)
  assert.ok(r.sites.length >= 1)
  assert.ok(r.files.length >= 1)
  // too short
  const short = await call('GET', '/api/search?q=a', { cookie: alice.cookie })
  assert.equal(short.status, 400)
})



await test('password reset: request email, reset password, sign in with new password', async () => {
  const email = 'reset-user@example.test'
  await register('Reset User', email, { ip: 'ip-reset-user' })
  const forgot = await call('POST', '/api/auth/forgot-password', { ip: 'ip-reset-user', body: { email } })
  assert.equal(forgot.status, 202, forgot.text)
  const token = tokenFromLastEmail(email, '/reset-password')
  assert.ok(token, 'a reset email was sent')
  const reset = await call('POST', '/api/auth/reset-password', { ip: 'ip-reset-user', body: { token, newPassword: 'Another quiet meadow 99!' } })
  assert.equal(reset.status, 200, reset.text)
  assert.ok(reset.data.user)
  // old password no longer works
  const oldLogin = await call('POST', '/api/auth/login', { ip: 'ip-reset-user', body: { email, password: PASSWORD } })
  assert.equal(oldLogin.status, 401, oldLogin.text)
  // new password works
  const newLogin = await call('POST', '/api/auth/login', { ip: 'ip-reset-user', body: { email, password: 'Another quiet meadow 99!' } })
  assert.equal(newLogin.status, 200, newLogin.text)
  // spent token is rejected
  const again = await call('POST', '/api/auth/reset-password', { ip: 'ip-reset-user', body: { token, newPassword: 'Yet another meadow 77!' } })
  assert.equal(again.status, 400, again.text)
})

await test('password reset: unknown address still replies 202 without sending', async () => {
  const before = emailsTo('nobody-reset@example.test').length
  const forgot = await call('POST', '/api/auth/forgot-password', { ip: 'ip-reset-nobody', body: { email: 'nobody-reset@example.test' } })
  assert.equal(forgot.status, 202, forgot.text)
  assert.equal(emailsTo('nobody-reset@example.test').length, before)
})



await test('image generation: calls OpenAI and returns a data URL', async () => {
  const user = await register('Image User', 'image-user@example.test', { ip: 'ip-image-user' })
  clearStubs()
  stubReply('api.openai.com/v1/images/generations', { status: 200, body: { data: [{ b64_json: 'AAAA', revised_prompt: 'a revised prompt' }] } })
  const res = await call('POST', '/api/images', { cookie: user.cookie, ip: 'ip-image-user', body: { prompt: 'a lantern', size: '1024x1024' } })
  assert.equal(res.status, 200, res.text)
  assert.match(res.data.image.dataUrl, /^data:image\/png;base64,AAAA$/)
  assert.equal(res.data.image.prompt, 'a revised prompt')
  clearStubs()
})

await test('image generation: not configured without OPENAI_API_KEY', async () => {
  const user = await register('Image User2', 'image-user2@example.test', { ip: 'ip-image-user2' })
  const noKeyEnv = { ...env, OPENAI_API_KEY: undefined }
  const res = await call('POST', '/api/images', { cookie: user.cookie, ip: 'ip-image-user2', withEnv: noKeyEnv, body: { prompt: 'a lantern' } })
  assert.equal(res.status, 503, res.text)
  assert.equal(res.data.code, 'not_configured')
})



await test('video project: create, read, update, openreel export, delete', async () => {
  const user = await register('Video Project User', 'video-project@example.test', { ip: 'ip-vp-user' })
  const create = await call('POST', '/api/video-projects', {
    cookie: user.cookie, ip: 'ip-vp-user',
    body: {
      title: 'Launch teaser',
      objective: 'Introduce product',
      audience: 'Founders',
      aspectRatio: '9:16',
      durationSeconds: 30,
      script: 'Hook. Body. CTA.',
      media: [{ mediaId: 'm1', source: 'pixabay', url: 'https://example.com/v.mp4', name: 'clip', attribution: 'Pixabay', license: 'Pixabay License' }],
      scenes: [{ sceneId: 's1', startSeconds: 0, endSeconds: 5, mediaId: 'm1', caption: 'Meet Sable' }],
      captions: [{ sceneId: 's1', text: 'Meet Sable', startSeconds: 0, endSeconds: 5 }],
    },
  })
  assert.equal(create.status, 201, create.text)
  const projectId = create.data.project.projectId
  assert.equal(create.data.project.aspectRatio, '9:16')
  assert.equal(create.data.project.media.length, 1)
  assert.equal(create.data.project.scenes.length, 1)

  const read = await call('GET', `/api/video-projects/${encodeURIComponent(projectId)}`, { cookie: user.cookie, ip: 'ip-vp-user' })
  assert.equal(read.status, 200, read.text)
  assert.equal(read.data.project.title, 'Launch teaser')

  const updated = await call('PATCH', `/api/video-projects/${encodeURIComponent(projectId)}`, {
    cookie: user.cookie, ip: 'ip-vp-user',
    body: { title: 'Updated teaser', status: 'ready' },
  })
  assert.equal(updated.status, 200, updated.text)
  assert.equal(updated.data.project.title, 'Updated teaser')
  assert.equal(updated.data.project.status, 'ready')

  const removed = await call('DELETE', `/api/video-projects/${encodeURIComponent(projectId)}`, { cookie: user.cookie, ip: 'ip-vp-user' })
  assert.equal(removed.status, 200, removed.text)

  const missing = await call('GET', `/api/video-projects/${encodeURIComponent(projectId)}`, { cookie: user.cookie, ip: 'ip-vp-user' })
  assert.equal(missing.status, 404, missing.text)
})



await test('video project versions: create, list, read, delete', async () => {
  const user = await register('VP Version User', 'vp-version@example.test', { ip: 'ip-vp-version' })
  const create = await call('POST', '/api/video-projects', {
    cookie: user.cookie, ip: 'ip-vp-version',
    body: { title: 'Versioned project', aspectRatio: '16:9', durationSeconds: 10 },
  })
  assert.equal(create.status, 201, create.text)
  const projectId = create.data.project.projectId

  const version = await call('POST', `/api/video-projects/${encodeURIComponent(projectId)}/versions`, {
    cookie: user.cookie, ip: 'ip-vp-version', body: { name: 'First snapshot', kind: 'manual' },
  })
  assert.equal(version.status, 201, version.text)
  const versionId = version.data.version.versionId

  const list = await call('GET', `/api/video-projects/${encodeURIComponent(projectId)}/versions`, { cookie: user.cookie, ip: 'ip-vp-version' })
  assert.equal(list.status, 200, list.text)
  assert.equal(list.data.versions.length, 1)

  const read = await call('GET', `/api/video-projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}`, { cookie: user.cookie, ip: 'ip-vp-version' })
  assert.equal(read.status, 200, read.text)
  assert.equal(read.data.version.project.title, 'Versioned project')

  const removed = await call('DELETE', `/api/video-projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}`, { cookie: user.cookie, ip: 'ip-vp-version' })
  assert.equal(removed.status, 200, removed.text)

  const missing = await call('GET', `/api/video-projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}`, { cookie: user.cookie, ip: 'ip-vp-version' })
  assert.equal(missing.status, 404, missing.text)
})


await test('video project: rejects invalid input', async () => {
  const user = await register('VP Invalid User', 'vp-invalid@example.test', { ip: 'ip-vp-invalid' })
  const base = {
    title: 'Invalid project',
    aspectRatio: '9:16',
    durationSeconds: 30,
    width: 1080,
    height: 1920,
    media: [{ mediaId: 'm1', source: 'pixabay', url: 'https://example.com/v.mp4', name: 'clip', attribution: 'Pixabay', license: 'Pixabay License' }],
    scenes: [{ sceneId: 's1', startSeconds: 0, endSeconds: 5, mediaId: 'm1' }],
  }
  const cases = [
    { body: { ...base, aspectRatio: '4:3' }, label: 'bad aspect ratio' },
    { body: { ...base, width: 10, height: 1920 }, label: 'bad width' },
    { body: { ...base, durationSeconds: 0 }, label: 'bad duration' },
    { body: { ...base, media: [{ ...base.media[0], url: 'not-a-url' }] }, label: 'bad media url' },
    { body: { ...base, scenes: [{ sceneId: 's1', startSeconds: 5, endSeconds: 5 }] }, label: 'bad scene range' },
  ]
  for (const item of cases) {
    const res = await call('POST', '/api/video-projects', { cookie: user.cookie, ip: 'ip-vp-invalid', body: item.body })
    assert.equal(res.status, 400, `${item.label}: ${res.text}`)
    assert.equal(res.data.code, 'invalid_project', item.label)
  }
})


await test('video project: owner scoping hides projects from other users', async () => {
  const owner = await register('VP Owner', 'vp-owner@example.test', { ip: 'ip-vp-owner' })
  const other = await register('VP Other', 'vp-other@example.test', { ip: 'ip-vp-other' })
  const create = await call('POST', '/api/video-projects', {
    cookie: owner.cookie, ip: 'ip-vp-owner',
    body: { title: 'Private project', aspectRatio: '16:9', durationSeconds: 10 },
  })
  assert.equal(create.status, 201, create.text)
  const projectId = create.data.project.projectId

  const read = await call('GET', `/api/video-projects/${encodeURIComponent(projectId)}`, { cookie: other.cookie, ip: 'ip-vp-other' })
  assert.equal(read.status, 404, read.text)

  const removed = await call('DELETE', `/api/video-projects/${encodeURIComponent(projectId)}`, { cookie: other.cookie, ip: 'ip-vp-other' })
  assert.equal(removed.status, 404, removed.text)

  const ownerRead = await call('GET', `/api/video-projects/${encodeURIComponent(projectId)}`, { cookie: owner.cookie, ip: 'ip-vp-owner' })
  assert.equal(ownerRead.status, 200, ownerRead.text)
})


await test('video project: restore version replaces project and keeps versions', async () => {
  const user = await register('VP Restore User', 'vp-restore@example.test', { ip: 'ip-vp-restore' })
  const create = await call('POST', '/api/video-projects', {
    cookie: user.cookie, ip: 'ip-vp-restore',
    body: { title: 'Original', aspectRatio: '16:9', durationSeconds: 10, script: 'first' },
  })
  assert.equal(create.status, 201, create.text)
  const projectId = create.data.project.projectId

  const version = await call('POST', `/api/video-projects/${encodeURIComponent(projectId)}/versions`, {
    cookie: user.cookie, ip: 'ip-vp-restore', body: { name: 'First snapshot' },
  })
  assert.equal(version.status, 201, version.text)
  const versionId = version.data.version.versionId

  const updated = await call('PATCH', `/api/video-projects/${encodeURIComponent(projectId)}`, {
    cookie: user.cookie, ip: 'ip-vp-restore', body: { title: 'Changed', script: 'second' },
  })
  assert.equal(updated.status, 200, updated.text)
  assert.equal(updated.data.project.title, 'Changed')

  const restored = await call('POST', `/api/video-projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/restore`, {
    cookie: user.cookie, ip: 'ip-vp-restore',
  })
  assert.equal(restored.status, 200, restored.text)
  assert.equal(restored.data.project.title, 'Original')
  assert.equal(restored.data.project.script, 'first')

  const versions = await call('GET', `/api/video-projects/${encodeURIComponent(projectId)}/versions`, { cookie: user.cookie, ip: 'ip-vp-restore' })
  assert.equal(versions.status, 200, versions.text)
  assert.equal(versions.data.versions.length, 1)
})


await test('video project: attach Pixabay media to a scene', async () => {
  const user = await register('VP Attach User', 'vp-attach@example.test', { ip: 'ip-vp-attach' })
  const create = await call('POST', '/api/video-projects', {
    cookie: user.cookie, ip: 'ip-vp-attach',
    body: {
      title: 'Attach project',
      aspectRatio: '16:9',
      durationSeconds: 10,
      scenes: [{ sceneId: 's1', startSeconds: 0, endSeconds: 5 }],
    },
  })
  assert.equal(create.status, 201, create.text)
  const projectId = create.data.project.projectId

  const media = {
    mediaId: 'pixabay_1',
    source: 'pixabay',
    url: 'https://example.com/clip.mp4',
    name: 'Clip',
    attribution: 'Pixabay',
    license: 'Pixabay License',
  }
  const attached = await call('POST', `/api/video-projects/${encodeURIComponent(projectId)}/scenes/s1/media`, {
    cookie: user.cookie, ip: 'ip-vp-attach', body: { media },
  })
  assert.equal(attached.status, 200, attached.text)
  assert.equal(attached.data.project.scenes[0].mediaId, 'pixabay_1')
  assert.equal(attached.data.project.media.length, 1)
  assert.equal(attached.data.project.media[0].mediaId, 'pixabay_1')

  const missingScene = await call('POST', `/api/video-projects/${encodeURIComponent(projectId)}/scenes/nope/media`, {
    cookie: user.cookie, ip: 'ip-vp-attach', body: { media },
  })
  assert.equal(missingScene.status, 404, missingScene.text)
})


await test('video project: attach media is owner scoped', async () => {
  const owner = await register('VP Attach Owner', 'vp-attach-owner@example.test', { ip: 'ip-vp-attach-owner' })
  const other = await register('VP Attach Other', 'vp-attach-other@example.test', { ip: 'ip-vp-attach-other' })
  const create = await call('POST', '/api/video-projects', {
    cookie: owner.cookie, ip: 'ip-vp-attach-owner',
    body: { title: 'Private', aspectRatio: '16:9', durationSeconds: 10, scenes: [{ sceneId: 's1', startSeconds: 0, endSeconds: 5 }] },
  })
  assert.equal(create.status, 201, create.text)
  const projectId = create.data.project.projectId
  const media = { mediaId: 'pixabay_2', source: 'pixabay', url: 'https://example.com/clip2.mp4', name: 'Clip2' }
  const denied = await call('POST', `/api/video-projects/${encodeURIComponent(projectId)}/scenes/s1/media`, {
    cookie: other.cookie, ip: 'ip-vp-attach-other', body: { media },
  })
  assert.equal(denied.status, 404, denied.text)
})


await test('video project: list returns full project data after attaching Pixabay media', async () => {
  const user = await register('VP List Attach User', 'vp-list-attach@example.test', { ip: 'ip-vp-list-attach' })
  const create = await call('POST', '/api/video-projects', {
    cookie: user.cookie, ip: 'ip-vp-list-attach',
    body: {
      title: 'List attach project',
      aspectRatio: '16:9',
      durationSeconds: 10,
      script: 'List attach script.',
      scenes: [{ sceneId: 's1', startSeconds: 0, endSeconds: 5 }],
    },
  })
  assert.equal(create.status, 201, create.text)
  const projectId = create.data.project.projectId

  const media = {
    mediaId: 'pixabay_list',
    source: 'pixabay',
    url: 'https://example.com/list.mp4',
    name: 'List clip',
    attribution: 'Pixabay',
    license: 'Pixabay License',
  }
  const attached = await call('POST', `/api/video-projects/${encodeURIComponent(projectId)}/scenes/s1/media`, {
    cookie: user.cookie, ip: 'ip-vp-list-attach', body: { media },
  })
  assert.equal(attached.status, 200, attached.text)

  const list = await call('GET', '/api/video-projects', { cookie: user.cookie, ip: 'ip-vp-list-attach' })
  assert.equal(list.status, 200, list.text)
  const listed = (list.data.projects || []).find((project) => project.projectId === projectId)
  assert.ok(listed, list.text)
  assert.equal(listed.script, 'List attach script.')
  assert.equal(listed.scenes.length, 1)
  assert.equal(listed.scenes[0].sceneId, 's1')
  assert.equal(listed.scenes[0].mediaId, 'pixabay_list')
  assert.equal(listed.media.length, 1)
  assert.equal(listed.media[0].mediaId, 'pixabay_list')
})


await test('video project storyboard: not configured without OPENAI_API_KEY', async () => {
  const user = await register('VP Storyboard User', 'vp-storyboard@example.test', { ip: 'ip-vp-storyboard' })
  const noKeyEnv = { ...env, OPENAI_API_KEY: undefined }
  const res = await call('POST', '/api/video-projects/storyboard', { cookie: user.cookie, ip: 'ip-vp-storyboard', withEnv: noKeyEnv, body: { idea: 'a launch teaser' } })
  assert.equal(res.status, 503, res.text)
  assert.equal(res.data.code, 'not_configured')
})


await test('video project pipeline: generates and saves a project from a mocked AI provider', async () => {
  const user = await register('VP Pipeline Success User', 'vp-pipeline-success@example.test', { ip: 'ip-vp-pipeline-success' })
  const project = {
    title: 'Pipeline teaser',
    objective: 'Introduce the product',
    audience: 'Founders',
    script: 'Hook. Body. CTA.',
    scenes: [{ sceneId: 's1', startSeconds: 0, endSeconds: 5, caption: 'Meet Sable' }],
  }
  stubReply('api.openai.com', {
    body: { choices: [{ message: { content: JSON.stringify(project) } }] },
  })
  const res = await call('POST', '/api/video-projects/pipeline', {
    cookie: user.cookie,
    ip: 'ip-vp-pipeline-success',
    withEnv: { ...env, OPENAI_API_KEY: 'test-openai-key' },
    body: { idea: 'a launch teaser', aspectRatio: '16:9', durationSeconds: 10 },
  })
  assert.equal(res.status, 201, res.text)
  assert.equal(res.data.project.title, 'Pipeline teaser')
  assert.equal(res.data.project.aspectRatio, '16:9')
  assert.equal(res.data.project.durationSeconds, 10)
  assert.equal(res.data.project.scenes.length, 1)
  assert.equal(res.data.project.scenes[0].sceneId, 's1')
  assert.equal(res.data.project.media.length, 0)
  clearStubs()
})


await test('video project pipeline: searches Pixabay and attaches attributed footage to generated scenes', async () => {
  const user = await register('VP Pipeline Pixabay User', 'vp-pipeline-pixabay@example.test', { ip: 'ip-vp-pipeline-pixabay' })
  const project = {
    title: 'Ocean teaser',
    objective: 'Show the sea',
    audience: 'Travelers',
    script: 'Waves. Sunset.',
    scenes: [
      { sceneId: 's1', startSeconds: 0, endSeconds: 5, caption: 'Waves on the shore', mediaQuery: 'ocean waves' },
      { sceneId: 's2', startSeconds: 5, endSeconds: 10, caption: 'Sunset over water', mediaQuery: 'ocean sunset' },
    ],
  }
  stubReply('api.openai.com', {
    body: { choices: [{ message: { content: JSON.stringify(project) } }] },
  })
  stubReply('pixabay.com/api/videos/', ({ url }) => {
    if (String(url).includes('q=ocean+waves') || String(url).includes('q=ocean%20waves')) {
      return { body: { hits: [
        { id: 201, tags: 'waves,shore', user: 'No Orientation User', duration: 12, videos: { medium: { url: 'https://example.com/waves-small.mp4', width: 720, height: 1280 } } },
        { id: 101, tags: 'waves,ocean', user: 'Surf Photographer', duration: 12, videos: { medium: { url: 'https://example.com/waves.mp4', width: 1280, height: 720 } } },
      ] } }
    }
    return { body: { hits: [
      { id: 102, tags: 'sunset,sea', user: 'Sky Lens', duration: 8, videos: { medium: { url: 'https://example.com/sunset.mp4', width: 1280, height: 720 } } },
    ] } }
  })
  const res = await call('POST', '/api/video-projects/pipeline', {
    cookie: user.cookie,
    ip: 'ip-vp-pipeline-pixabay',
    withEnv: { ...env, OPENAI_API_KEY: 'test-openai-key', PIXABAY_API_KEY: 'test-pixabay-key' },
    body: { idea: 'an ocean teaser', aspectRatio: '16:9', durationSeconds: 10 },
  })
  clearStubs()
  assert.equal(res.status, 201, res.text)
  assert.equal(res.data.project.media.length, 2)
  const waves = res.data.project.media.find((item) => item.mediaId === 'pixabay_101')
  assert.ok(waves, res.text)
  assert.equal(waves.source, 'pixabay')
  assert.equal(waves.url, 'https://example.com/waves.mp4')
  assert.equal(waves.attribution, 'Surf Photographer')
  assert.equal(waves.license, 'Pixabay License')
  const sunset = res.data.project.media.find((item) => item.mediaId === 'pixabay_102')
  assert.ok(sunset, res.text)
  assert.equal(sunset.attribution, 'Sky Lens')
  assert.equal(res.data.project.scenes[0].mediaId, 'pixabay_101')
  assert.equal(res.data.project.scenes[1].mediaId, 'pixabay_102')
})

await test('video project pipeline: uses the caption as a Pixabay query and keeps the project when Pixabay fails', async () => {
  const user = await register('VP Pipeline Pixabay Fallback', 'vp-pipeline-pixabay-fallback@example.test', { ip: 'ip-vp-pipeline-pixabay-fallback' })
  const project = {
    title: 'City teaser',
    objective: 'Show the city',
    audience: 'Travelers',
    script: 'Streets. Skyline.',
    scenes: [
      { sceneId: 's1', startSeconds: 0, endSeconds: 5, caption: 'Busy city street' },
      { sceneId: 's2', startSeconds: 5, endSeconds: 10, caption: null, mediaQuery: 'city skyline' },
    ],
  }
  stubReply('api.openai.com', {
    body: { choices: [{ message: { content: JSON.stringify(project) } }] },
  })
  stubReply('pixabay.com/api/videos/', ({ url }) => {
    if (String(url).includes('city+skyline') || String(url).includes('city%20skyline')) {
      return { status: 500, body: { error: 'upstream' } }
    }
    return { body: { hits: [
      { id: 301, tags: 'street,city', user: 'Street Lens', duration: 10, videos: { medium: { url: 'https://example.com/street.mp4', width: 720, height: 1280 } } },
    ] } }
  })
  const res = await call('POST', '/api/video-projects/pipeline', {
    cookie: user.cookie,
    ip: 'ip-vp-pipeline-pixabay-fallback',
    withEnv: { ...env, OPENAI_API_KEY: 'test-openai-key', PIXABAY_API_KEY: 'test-pixabay-key' },
    body: { idea: 'a city teaser', aspectRatio: '9:16', durationSeconds: 10 },
  })
  clearStubs()
  assert.equal(res.status, 201, res.text)
  assert.equal(res.data.project.media.length, 1)
  assert.equal(res.data.project.media[0].mediaId, 'pixabay_301')
  assert.equal(res.data.project.media[0].attribution, 'Street Lens')
  assert.equal(res.data.project.scenes[0].mediaId, 'pixabay_301')
  assert.equal(res.data.project.scenes[1].mediaId, '')
})

await test('video project pipeline: not configured without OPENAI_API_KEY', async () => {
  const user = await register('VP Pipeline User', 'vp-pipeline@example.test', { ip: 'ip-vp-pipeline' })
  const noKeyEnv = { ...env, OPENAI_API_KEY: undefined }
  const res = await call('POST', '/api/video-projects/pipeline', { cookie: user.cookie, ip: 'ip-vp-pipeline', withEnv: noKeyEnv, body: { idea: 'a launch teaser' } })
  assert.equal(res.status, 503, res.text)
  assert.equal(res.data.code, 'not_configured')
})


await test('video project pipeline: uses the configured provider when OpenAI is not set', async () => {
  const user = await register('VP Pipeline Groq User', 'vp-pipeline-groq@example.test', { ip: 'ip-vp-pipeline-groq' })
  const project = {
    title: 'Groq teaser',
    objective: 'Introduce the product',
    audience: 'Founders',
    script: 'Hook. Body. CTA.',
    scenes: [{ sceneId: 's1', startSeconds: 0, endSeconds: 5, caption: 'Meet Sable' }],
  }
  stubReply('api.groq.com', {
    body: { choices: [{ message: { content: JSON.stringify(project) } }] },
  })
  const res = await call('POST', '/api/video-projects/pipeline', {
    cookie: user.cookie,
    ip: 'ip-vp-pipeline-groq',
    withEnv: { ...env, OPENAI_API_KEY: undefined, GROQ_API_KEY: 'test-groq-key' },
    body: { idea: 'a launch teaser', aspectRatio: '1:1', durationSeconds: 10 },
  })
  clearStubs()
  assert.equal(res.status, 201, res.text)
  assert.equal(res.data.project.title, 'Groq teaser')
  assert.equal(res.data.project.aspectRatio, '1:1')
  const request = upstream.find((entry) => entry.url.includes('api.groq.com'))
  assert.ok(request, 'the configured provider was called')
  assert.equal(request.headers.Authorization, 'Bearer test-groq-key')
})


await test('video project generate: removed in favor of pipeline', async () => {
  const user = await register('VP Generate User', 'vp-generate@example.test', { ip: 'ip-vp-generate' })
  const res = await call('POST', '/api/video-projects/generate', { cookie: user.cookie, ip: 'ip-vp-generate', body: { idea: 'a launch teaser' } })
  assert.equal(res.status, 405, res.text)
  assert.equal(res.data.error, 'Method not allowed for this route.')
})


await test('pixabay search: returns items with attribution and license', async () => {
  const user = await register('Pixabay Mock User', 'pixabay-mock@example.test', { ip: 'ip-pixabay-mock' })
  stubReply('pixabay.com/api/videos/', {
    body: {
      hits: [{
        id: 42,
        tags: 'ocean,water',
        user: 'Pixabay User',
        duration: 10,
        videos: { medium: { url: 'https://example.com/v.mp4', thumbnail: 'https://example.com/t.jpg', width: 640, height: 360 } },
      }],
    },
  })
  const res = await call('GET', '/api/media/pixabay?q=ocean', {
    cookie: user.cookie,
    ip: 'ip-pixabay-mock',
    withEnv: { ...env, PIXABAY_API_KEY: 'test-key' },
  })
  clearStubs()
  assert.equal(res.status, 200, res.text)
  assert.equal(res.data.items.length, 1)
  assert.equal(res.data.items[0].mediaId, 'pixabay_42')
  assert.equal(res.data.items[0].attribution, 'Pixabay User')
  assert.equal(res.data.items[0].license, 'Pixabay License')
  assert.equal(res.data.items[0].url, 'https://example.com/v.mp4')
})


await test('pixabay search: not configured without PIXABAY_API_KEY', async () => {
  const user = await register('Pixabay User', 'pixabay-user@example.test', { ip: 'ip-pixabay-user' })
  const noKeyEnv = { ...env, PIXABAY_API_KEY: undefined }
  const res = await call('GET', '/api/media/pixabay?q=ocean', { cookie: user.cookie, ip: 'ip-pixabay-user', withEnv: noKeyEnv })
  assert.equal(res.status, 503, res.text)
  assert.equal(res.data.code, 'not_configured')
})


await test('omniroute provider needs both a base URL and an API key, then routes chat to /v1/chat/completions', async () => {
  const user = await register('OmniRoute User', 'omniroute-user@example.test', { ip: 'ip-omniroute-user' })
  const base = 'https://omniroute.example.test'

  const noKey = await call('GET', '/api/models', {
    cookie: user.cookie,
    ip: 'ip-omniroute-user',
    withEnv: { ...env, OPENAI_API_KEY: '', OMNIROUTE_BASE_URL: base, OMNIROUTE_API_KEY: '' },
  })
  assert.equal(noKey.status, 200, noKey.text)
  const noKeyModel = noKey.data.models.find((model) => model.id === 'omniroute:auto')
  assert.equal(noKeyModel.available, false)
  assert.equal(noKeyModel.requirement, 'OMNIROUTE_BASE_URL and OMNIROUTE_API_KEY')

  const noBase = await call('GET', '/api/models', {
    cookie: user.cookie,
    ip: 'ip-omniroute-user',
    withEnv: { ...env, OPENAI_API_KEY: '', OMNIROUTE_BASE_URL: '', OMNIROUTE_API_KEY: 'test-omniroute-key' },
  })
  assert.equal(noBase.status, 200, noBase.text)
  assert.equal(noBase.data.models.find((model) => model.id === 'omniroute:auto').available, false)

  const withRoute = { ...env, OPENAI_API_KEY: '', OMNIROUTE_BASE_URL: base, OMNIROUTE_API_KEY: 'test-omniroute-key' }
  const ready = await call('GET', '/api/models', { cookie: user.cookie, ip: 'ip-omniroute-user', withEnv: withRoute })
  assert.equal(ready.status, 200, ready.text)
  assert.equal(ready.data.models.find((model) => model.id === 'omniroute:auto').available, true)

  const created = await call('POST', '/api/conversations', {
    cookie: user.cookie,
    ip: 'ip-omniroute-user',
    withEnv: withRoute,
    body: { surface: 'chat', model: 'omniroute:auto' },
  })
  assert.equal(created.status, 201, created.text)
  const before = upstream.length
  const sent = await call('POST', `/api/conversations/${created.data.conversation.id}/messages`, {
    cookie: user.cookie,
    ip: 'ip-omniroute-user',
    withEnv: withRoute,
    body: { content: 'Hello through OmniRoute.', model: 'omniroute:auto' },
  })
  assert.equal(sent.status, 200, sent.text)
  const request = upstream.slice(before).find((entry) => entry.method === 'POST')
  assert.equal(request.url, `${base}/v1/chat/completions`)
  assert.equal(request.headers.Authorization, 'Bearer test-omniroute-key')
  assert.equal(request.body.model, 'auto')
})

/* -------------------------------- Summary -------------------------------- */

globalThis.fetch = realFetch
const failed = results.filter((result) => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} API checks passed`)
if (failed.length) {
  console.log('Failed: ' + failed.map((result) => result.name).join('; '))
  process.exitCode = 1
}
