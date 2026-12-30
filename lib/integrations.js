// Third-party integrations: OAuth connections to Gmail, Calendar, Drive, GitHub,
// Slack and Notion, with encrypted token storage and user-initiated, read-only
// actions. Nothing here runs on a schedule and nothing here is simulated: a
// request only leaves the Worker when a signed-in person presses an action on
// the Integrations page, and only then with a token the provider issued.

const encoder = new TextEncoder()

/* -------------------------------- Registry -------------------------------- */

// Each entry describes what the user is agreeing to when they press Connect.
// "scopes" goes to the provider; "scopeNote" and "cannot" are the plain-words
// version shown on the page and in the consent explanation.
export const PROVIDERS = {
  gmail: {
    key: 'gmail', name: 'Gmail', icon: 'mail', flow: 'google', group: 'Google',
    summary: 'See what is waiting in your inbox without leaving Sable.',
    scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    scopeNote: 'Read the sender, subject, date and short preview of messages in the mailbox you choose.',
    cannot: 'Send, reply, label, archive or delete messages, or read attachments.',
    env: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
    actions: [
      { key: 'recent', label: 'Read my 8 newest inbox messages', query: { label: 'Optional Gmail search', placeholder: 'from:billing newer_than:30d' } },
    ],
  },
  calendar: {
    key: 'calendar', name: 'Google Calendar', icon: 'clock', flow: 'google', group: 'Google',
    summary: 'Check what is coming up on your primary calendar.',
    scopes: ['https://www.googleapis.com/auth/calendar.readonly'],
    scopeNote: 'Read the title, time, location and link of events on your primary calendar.',
    cannot: 'Create, edit, move or delete events, or invite anyone.',
    env: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
    actions: [
      { key: 'upcoming', label: 'Read my next 10 upcoming events' },
    ],
  },
  drive: {
    key: 'drive', name: 'Google Drive', icon: 'folder', flow: 'google', group: 'Google',
    summary: 'List the files you have touched most recently.',
    scopes: ['https://www.googleapis.com/auth/drive.metadata.readonly'],
    scopeNote: 'See the name, type, modification date and link of files in the Drive you choose.',
    cannot: 'Open file contents, upload, move, share or delete files.',
    env: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
    actions: [
      { key: 'recent', label: 'List my 10 most recently modified files' },
    ],
  },
  github: {
    key: 'github', name: 'GitHub', icon: 'code', flow: 'github', group: 'GitHub',
    summary: 'See your public repositories and export a Sable-built site to one of them as a single commit.',
    scopes: ['read:user', 'public_repo'],
    scopeNote: 'Read your profile name and the names, descriptions, languages and stars of your public repositories, and — only when you press Export to GitHub in the Sites builder — add one commit to a public repository you choose.',
    cannot: 'Read private repositories, create or delete repositories or branches, force-push, delete files, open or close issues, or change repository settings.',
    env: ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET'],
    actions: [
      { key: 'repos', label: 'List my 10 most recently updated public repositories' },
    ],
  },
  slack: {
    key: 'slack', name: 'Slack', icon: 'chat', flow: 'slack', group: 'Slack',
    summary: 'See which public channels exist in the workspace you approve.',
    scopes: ['channels:read', 'users:read'],
    scopeNote: 'Read public channel names, topics and member counts, and display names of people in the workspace.',
    cannot: 'Read channel messages or files, post or react, or join or leave channels.',
    env: ['SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET'],
    actions: [
      { key: 'channels', label: 'List the public channels in the workspace' },
    ],
  },
  notion: {
    key: 'notion', name: 'Notion', icon: 'book', flow: 'notion', group: 'Notion',
    summary: 'Find pages and databases you have chosen to share.',
    scopes: [],
    scopeNote: 'Search the pages and databases you tick on Notion’s approval screen, and read their titles, types, edit dates and links.',
    cannot: 'Read page contents, create or edit pages, or see anything you did not select.',
    env: ['NOTION_CLIENT_ID', 'NOTION_CLIENT_SECRET'],
    actions: [
      { key: 'search', label: 'Search the pages and databases you shared', query: { label: 'Optional search words', placeholder: 'Meeting notes' } },
    ],
  },
}

export const PROVIDER_KEYS = Object.keys(PROVIDERS)

export class IntegrationError extends Error {
  constructor(message, code = 'provider_error') {
    super(message)
    this.name = 'IntegrationError'
    this.code = code
  }
}

/** Server settings a provider needs before it can be connected or used. */
export function missingEnv(env, def) {
  const missing = def.env.filter((name) => !env?.[name])
  if (typeof env?.TOKEN_ENCRYPTION_KEY !== 'string' || env.TOKEN_ENCRYPTION_KEY.length < 16) missing.push('TOKEN_ENCRYPTION_KEY')
  return missing
}

export function redirectUriFor(url) {
  return `${url.origin}/api/integrations/callback`
}

/* ----------------------------- Token storage ----------------------------- */

/* Tokens are sealed with AES-256-GCM before they touch the database. The key is
   derived from TOKEN_ENCRYPTION_KEY, a server secret that never reaches any
   table, response or log. A stored value is "v1.<iv>.<ciphertext>" in base64url. */

function toBase64Url(bytes) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(text) {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

async function sealingKey(env) {
  const secret = env?.TOKEN_ENCRYPTION_KEY
  if (typeof secret !== 'string' || secret.length < 16) return null
  const material = await crypto.subtle.digest('SHA-256', encoder.encode(`sable:integration-tokens:v1:${secret}`))
  return crypto.subtle.importKey('raw', material, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export async function encryptToken(env, plaintext) {
  const key = await sealingKey(env)
  if (!key) throw new IntegrationError('Token encryption is not configured on this deployment.', 'config')
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(String(plaintext))))
  return `v1.${toBase64Url(iv)}.${toBase64Url(sealed)}`
}

/** Returns the plaintext token, or throws when the value cannot be opened (wrong key, tampering). */
export async function decryptToken(env, packed) {
  const key = await sealingKey(env)
  if (!key || typeof packed !== 'string') throw new Error('No decryption key')
  const [version, ivText, bodyText] = packed.split('.')
  if (version !== 'v1' || !ivText || !bodyText) throw new Error('Unrecognised token format')
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(ivText) }, key, fromBase64Url(bodyText))
  return new TextDecoder().decode(plain)
}

/* --------------------------------- OAuth --------------------------------- */

export function authorizeUrl(def, { clientId, redirectUri, state }) {
  const url = new URL({
    google: 'https://accounts.google.com/o/oauth2/v2/auth',
    github: 'https://github.com/login/oauth/authorize',
    slack: 'https://slack.com/oauth/v2/authorize',
    notion: 'https://api.notion.com/v1/oauth/authorize',
  }[def.flow])
  url.searchParams.set('client_id', clientId)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('state', state)
  if (def.flow === 'google') {
    url.searchParams.set('scope', def.scopes.join(' '))
    url.searchParams.set('access_type', 'offline')
    url.searchParams.set('prompt', 'consent')
    url.searchParams.set('include_granted_scopes', 'false')
  } else if (def.flow === 'github' || def.flow === 'slack') {
    url.searchParams.set('scope', def.scopes.join(' '))
    if (def.flow === 'github') url.searchParams.set('allow_signup', 'false')
  } else if (def.flow === 'notion') {
    url.searchParams.set('owner', 'user')
  }
  return url.toString()
}

async function tokenRequest(url, { headers = {}, form, jsonBody }) {
  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        ...(jsonBody ? { 'Content-Type': 'application/json' } : { 'Content-Type': 'application/x-www-form-urlencoded' }),
        ...headers,
      },
      body: jsonBody ? JSON.stringify(jsonBody) : new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(12_000),
    })
  } catch (error) {
    throw new IntegrationError(`The provider’s sign-in service could not be reached (${error?.name || 'network error'}).`, 'unreachable')
  }
  const text = await response.text()
  let data = null
  try { data = JSON.parse(text) } catch { data = null }
  if (!data && text.includes('=')) {
    // A few token endpoints answer form-encoded even when asked for JSON.
    data = Object.fromEntries(new URLSearchParams(text))
  }
  return { ok: response.ok, status: response.status, data: data || {} }
}

/** Reads a provider API with a bearer token. Throws IntegrationError with a browser-safe message. */
async function providerRequest(url, accessToken, { method = 'GET', headers = {}, jsonBody } = {}) {
  let response
  try {
    response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        ...(jsonBody ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: jsonBody ? JSON.stringify(jsonBody) : undefined,
      signal: AbortSignal.timeout(12_000),
    })
  } catch {
    throw new IntegrationError('The provider could not be reached from this deployment. Try again in a moment.', 'unreachable')
  }
  if (response.status === 401 || response.status === 403) {
    throw new IntegrationError('The provider refused the request. The connection may have been revoked or the permission removed — disconnect and connect it again.', 'reauth')
  }
  if (!response.ok) {
    throw new IntegrationError(`The provider answered with an error (${response.status}). Try again in a moment.`, 'provider_error')
  }
  const text = await response.text()
  try {
    return JSON.parse(text)
  } catch {
    throw new IntegrationError('The provider sent a reply Sable could not read.', 'provider_error')
  }
}

function expiryFrom(expiresIn) {
  const seconds = Number(expiresIn)
  return Number.isFinite(seconds) && seconds > 0 ? Date.now() + seconds * 1000 : null
}

/** Turn an authorization code into tokens plus a human label for the connected account. */
export async function exchangeCode(env, def, { code, redirectUri }) {
  const clientId = env[def.env[0]]
  const clientSecret = env[def.env[1]]

  if (def.flow === 'google') {
    const token = await tokenRequest('https://oauth2.googleapis.com/token', {
      form: { code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' },
    })
    if (!token.ok || !token.data.access_token) throw new IntegrationError(`Google token exchange failed (${token.status}).`, 'provider_error')
    let account = null
    try {
      const info = await providerRequest('https://www.googleapis.com/oauth2/v3/userinfo', token.data.access_token)
      account = typeof info?.email === 'string' ? info.email : null
    } catch { /* The connection is still usable; the label is optional. */ }
    return { accessToken: token.data.access_token, refreshToken: token.data.refresh_token || null, expiresAt: expiryFrom(token.data.expires_in), scopes: token.data.scope || def.scopes.join(' '), account }
  }

  if (def.flow === 'github') {
    const token = await tokenRequest('https://github.com/login/oauth/access_token', {
      form: { client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri },
    })
    if (!token.ok || !token.data.access_token || token.data.error) throw new IntegrationError(`GitHub token exchange failed (${token.status}).`, 'provider_error')
    let account = null
    try {
      const user = await providerRequest('https://api.github.com/user', token.data.access_token, { headers: { 'X-GitHub-Api-Version': '2022-11-28' } })
      account = typeof user?.login === 'string' ? `@${user.login}` : null
    } catch { /* label optional */ }
    return { accessToken: token.data.access_token, refreshToken: null, expiresAt: null, scopes: token.data.scope || def.scopes.join(' '), account }
  }

  if (def.flow === 'slack') {
    const token = await tokenRequest('https://slack.com/api/oauth.v2.access', {
      form: { client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri },
    })
    if (!token.ok || token.data.ok !== true || !token.data.access_token) throw new IntegrationError(`Slack token exchange failed (${token.status}).`, 'provider_error')
    return {
      accessToken: token.data.access_token,
      refreshToken: token.data.refresh_token || null,
      expiresAt: expiryFrom(token.data.expires_in),
      scopes: token.data.scope || def.scopes.join(' '),
      account: typeof token.data.team?.name === 'string' ? token.data.team.name : null,
    }
  }

  // Notion
  const token = await tokenRequest('https://api.notion.com/v1/oauth/token', {
    headers: { Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}` },
    jsonBody: { grant_type: 'authorization_code', code, redirect_uri: redirectUri },
  })
  if (!token.ok || !token.data.access_token) throw new IntegrationError(`Notion token exchange failed (${token.status}).`, 'provider_error')
  return {
    accessToken: token.data.access_token,
    refreshToken: token.data.refresh_token || null,
    expiresAt: expiryFrom(token.data.expires_in),
    scopes: '',
    account: typeof token.data.workspace_name === 'string' ? token.data.workspace_name : null,
  }
}

/** Renew an access token. Google and Slack rotate tokens; the others issue non-expiring ones. */
export async function refreshAccessToken(env, def, refreshToken) {
  const clientId = env[def.env[0]]
  const clientSecret = env[def.env[1]]
  if (def.flow === 'google') {
    const token = await tokenRequest('https://oauth2.googleapis.com/token', {
      form: { client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' },
    })
    if (!token.ok || !token.data.access_token) throw new IntegrationError('Google did not renew the connection.', 'reauth')
    return { accessToken: token.data.access_token, refreshToken: token.data.refresh_token || null, expiresAt: expiryFrom(token.data.expires_in) }
  }
  if (def.flow === 'slack') {
    const token = await tokenRequest('https://slack.com/api/oauth.v2.access', {
      form: { client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' },
    })
    if (!token.ok || token.data.ok !== true || !token.data.access_token) throw new IntegrationError('Slack did not renew the connection.', 'reauth')
    return { accessToken: token.data.access_token, refreshToken: token.data.refresh_token || null, expiresAt: expiryFrom(token.data.expires_in) }
  }
  throw new IntegrationError('This provider does not issue expiring tokens.', 'reauth')
}

/** Best-effort revocation at the provider. Failures are ignored: the local tokens are deleted regardless. */
export async function revokeToken(env, def, token) {
  try {
    if (def.flow === 'google') {
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(8000),
      })
    } else if (def.flow === 'slack') {
      await fetch('https://slack.com/api/auth.revoke', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'test=false', signal: AbortSignal.timeout(8000),
      })
    } else if (def.flow === 'github') {
      const basic = btoa(`${env[def.env[0]]}:${env[def.env[1]]}`)
      await fetch(`https://api.github.com/applications/${encodeURIComponent(env[def.env[0]])}/token`, {
        method: 'DELETE',
        headers: { Authorization: `Basic ${basic}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_token: token }),
        signal: AbortSignal.timeout(8000),
      })
    }
    // Notion has no per-token revoke endpoint for integrations; access is removed by the user in Notion.
  } catch { /* best effort */ }
}

/**
 * Return a usable access token for a stored connection, refreshing it first when
 * it is about to expire and saving the renewed tokens encrypted. Throws
 * IntegrationError with code 'reconnect' or 'reauth' when the person needs to
 * connect again, or the refresh call's own code when the provider is unreachable.
 */
export async function accessTokenFor(env, def, row, userId) {
  let accessToken
  try {
    accessToken = await decryptToken(env, row.access_enc)
  } catch {
    throw new IntegrationError('The stored connection could not be read, usually because the server’s encryption key changed. Disconnect and connect it again.', 'reconnect')
  }
  const now = Date.now()
  const expiresSoon = typeof row.expires_at === 'number' && row.expires_at < now + 60_000
  if (!expiresSoon) return accessToken
  if (!row.refresh_enc) {
    throw new IntegrationError(`${def.name} needs you to approve the connection again before it can be used.`, 'reauth')
  }
  let refreshed
  try {
    const refreshToken = await decryptToken(env, row.refresh_enc)
    refreshed = await refreshAccessToken(env, def, refreshToken)
  } catch (error) {
    if (error instanceof IntegrationError && error.code === 'reauth') {
      throw new IntegrationError('The provider did not renew the connection. Disconnect and connect it again.', 'reauth')
    }
    if (error instanceof IntegrationError) throw error
    throw new IntegrationError('The stored connection could not be renewed. Disconnect and connect it again.', 'reconnect')
  }
  const nextAccess = await encryptToken(env, refreshed.accessToken)
  const nextRefresh = refreshed.refreshToken ? await encryptToken(env, refreshed.refreshToken) : null
  await env.DB.prepare(
    `UPDATE integrations
        SET access_enc = ?, refresh_enc = COALESCE(?, refresh_enc), expires_at = ?
      WHERE id = ? AND user_id = ?`,
  ).bind(nextAccess, nextRefresh, refreshed.expiresAt ?? null, row.id, userId).run()
  return refreshed.accessToken
}

/* -------------------------------- Actions -------------------------------- */

/* Every action is read-only and returns { title, items } where each item is
   { title, sub, meta, time, url } — plain data, rendered as text by the page. */

export function cleanQuery(value) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120) : ''
}

function safeUrl(value) {
  return typeof value === 'string' && /^https:\/\//.test(value) ? value : null
}

function mailHeader(message, name) {
  const headers = message?.payload?.headers || []
  const found = headers.find((header) => String(header.name || '').toLowerCase() === name)
  return typeof found?.value === 'string' ? found.value : ''
}

async function gmailRecent(params, token) {
  const query = cleanQuery(params.query)
  const filter = query ? `q=${encodeURIComponent(query)}` : 'labelIds=INBOX'
  const list = await providerRequest(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=8&${filter}`, token)
  const ids = (list.messages || []).map((entry) => entry.id).filter(Boolean).slice(0, 8)
  const messages = await Promise.all(ids.map((id) =>
    providerRequest(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`, token)
      .catch(() => null)))
  const items = messages.filter(Boolean).map((message) => {
    const internal = Number(message.internalDate)
    return {
      title: mailHeader(message, 'subject') || '(no subject)',
      sub: mailHeader(message, 'from'),
      meta: typeof message.snippet === 'string' ? message.snippet.slice(0, 140) : '',
      time: Number.isFinite(internal) && internal > 0 ? internal : null,
      url: `https://mail.google.com/mail/u/0/#inbox/${encodeURIComponent(message.id)}`,
    }
  })
  return {
    title: query ? `Up to 8 messages matching “${query}”` : '8 newest messages in your inbox',
    items,
  }
}

async function calendarUpcoming(_params, token) {
  const url = `https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=${encodeURIComponent(new Date().toISOString())}&singleEvents=true&orderBy=startTime&maxResults=10`
  const data = await providerRequest(url, token)
  const items = (data.items || []).slice(0, 10).map((event) => {
    const start = event.start?.dateTime || event.start?.date || null
    const time = start ? Date.parse(start) : NaN
    return {
      title: event.summary || '(no title)',
      sub: event.location || (event.start?.date ? 'All day' : ''),
      meta: '',
      time: Number.isFinite(time) ? time : null,
      url: safeUrl(event.htmlLink),
    }
  })
  return { title: 'Next 10 events on your primary calendar', items }
}

async function driveRecent(_params, token) {
  const url = 'https://www.googleapis.com/drive/v3/files?orderBy=modifiedTime%20desc&pageSize=10&fields=files(id,name,mimeType,modifiedTime,webViewLink)'
  const data = await providerRequest(url, token)
  const items = (data.files || []).slice(0, 10).map((file) => {
    const time = Date.parse(file.modifiedTime)
    return {
      title: file.name || '(untitled)',
      sub: typeof file.mimeType === 'string' ? file.mimeType.replace('application/vnd.google-apps.', 'Google ') : '',
      meta: '',
      time: Number.isFinite(time) ? time : null,
      url: safeUrl(file.webViewLink),
    }
  })
  return { title: '10 most recently modified files in your Drive', items }
}

async function githubRepos(_params, token) {
  const url = 'https://api.github.com/user/repos?sort=updated&per_page=10&affiliation=owner,collaborator,organization_member'
  const data = await providerRequest(url, token, { headers: { 'X-GitHub-Api-Version': '2022-11-28' } })
  const items = (Array.isArray(data) ? data : []).filter((repo) => repo && !repo.private).slice(0, 10).map((repo) => {
    const time = Date.parse(repo.updated_at)
    const meta = [repo.language, Number.isFinite(repo.stargazers_count) ? `★ ${repo.stargazers_count}` : ''].filter(Boolean).join(' · ')
    return {
      title: repo.full_name || repo.name || '(unnamed repository)',
      sub: typeof repo.description === 'string' ? repo.description : '',
      meta,
      time: Number.isFinite(time) ? time : null,
      url: safeUrl(repo.html_url),
    }
  })
  return { title: '10 most recently updated public repositories', items }
}

async function slackChannels(_params, token) {
  const url = 'https://slack.com/api/conversations.list?limit=20&types=public_channel&exclude_archived=true'
  const data = await providerRequest(url, token)
  if (data.ok !== true) {
    if (['invalid_auth', 'not_authed', 'token_revoked', 'account_inactive'].includes(data.error)) {
      throw new IntegrationError('Slack refused the request. The connection may have been revoked or the permission removed — disconnect and connect it again.', 'reauth')
    }
    throw new IntegrationError(`Slack answered with an error (${data.error || 'unknown'}).`, 'provider_error')
  }
  const items = (data.channels || []).slice(0, 20).map((channel) => ({
    title: `#${channel.name || 'channel'}`,
    sub: channel.purpose?.value || channel.topic?.value || '',
    meta: Number.isFinite(channel.num_members) ? `${channel.num_members} member${channel.num_members === 1 ? '' : 's'}` : '',
    time: null,
    url: null,
  }))
  return { title: 'Public channels in the workspace', items }
}

function notionTitle(item) {
  if (item.object === 'database') {
    return (item.title || []).map((part) => part.plain_text || '').join('') || 'Untitled database'
  }
  for (const value of Object.values(item.properties || {})) {
    if (value?.type === 'title') {
      const title = (value.title || []).map((part) => part.plain_text || '').join('')
      if (title) return title
    }
  }
  return 'Untitled page'
}

async function notionSearch(params, token) {
  const query = cleanQuery(params.query)
  const body = { page_size: 10, sort: { direction: 'descending', timestamp: 'last_edited_time' } }
  if (query) body.query = query
  const data = await providerRequest('https://api.notion.com/v1/search', token, {
    method: 'POST', headers: { 'Notion-Version': '2022-06-28' }, jsonBody: body,
  })
  const items = (data.results || []).slice(0, 10).map((item) => {
    const time = Date.parse(item.last_edited_time)
    return {
      title: notionTitle(item),
      sub: item.object === 'database' ? 'Database' : 'Page',
      meta: '',
      time: Number.isFinite(time) ? time : null,
      url: safeUrl(item.url),
    }
  })
  return { title: query ? `Shared pages matching “${query}”` : 'Pages and databases you shared with Sable', items }
}

const ACTION_HANDLERS = {
  'gmail.recent': gmailRecent,
  'calendar.upcoming': calendarUpcoming,
  'drive.recent': driveRecent,
  'github.repos': githubRepos,
  'slack.channels': slackChannels,
  'notion.search': notionSearch,
}

export async function runAction(_env, def, actionKey, params, accessToken) {
  const handler = ACTION_HANDLERS[`${def.key}.${actionKey}`]
  if (!handler) throw new IntegrationError('That action is not available for this integration.', 'unknown_action')
  return handler(params || {}, accessToken)
}
