// Integration endpoints: connect a third-party account with OAuth, list what is
// connected, disconnect, and run the read-only actions the signed-in person
// explicitly presses. No tokens ever leave the server in plaintext.
import { ApiError, clientIp, json, readJson } from '../lib/http.js'
import { audit, enforceRateLimit, uuid } from '../lib/db.js'
import { optionalUser, requireUser, randomToken, sha256Hex } from '../lib/security.js'
import {
  IntegrationError, PROVIDERS, PROVIDER_KEYS, accessTokenFor, authorizeUrl, decryptToken, encryptToken,
  exchangeCode, missingEnv, redirectUriFor, revokeToken, runAction,
} from '../lib/integrations.js'

const STATE_TTL_MS = 10 * 60 * 1000

function providerFor(key) {
  const def = Object.prototype.hasOwnProperty.call(PROVIDERS, key) ? PROVIDERS[key] : null
  if (!def) throw new ApiError(404, 'That integration does not exist.')
  return def
}

function notConfigured(def, missing) {
  return new ApiError(
    503,
    `${def.name} is not set up on this deployment yet. The operator needs to set ${missing.join(', ')}.`,
    { code: 'not_configured', missing },
  )
}

/** Only ever redirects to the fixed same-origin Integrations page — never to a value from the request. */
function backToIntegrations(url, key, value) {
  return new Response(null, {
    status: 302,
    headers: { Location: `${url.origin}/app/integrations?${key}=${encodeURIComponent(value)}`, 'Cache-Control': 'no-store' },
  })
}

function publicProvider(def, env, row) {
  const missing = missingEnv(env, def)
  return {
    key: def.key,
    name: def.name,
    group: def.group,
    icon: def.icon,
    summary: def.summary,
    scopes: def.scopes,
    scopeNote: def.scopeNote,
    cannot: def.cannot,
    actions: def.actions,
    configured: missing.length === 0,
    missing,
    connected: Boolean(row),
    account: row?.account || null,
    connectedAt: row?.connected_at ?? null,
    lastUsedAt: row?.last_used_at ?? null,
  }
}

export function registerIntegrationRoutes(router) {
  /** List the six integrations with their connection state. Never includes tokens. */
  router.get('/api/integrations', async (ctx) => {
    const user = await requireUser(ctx)
    const { results } = await ctx.env.DB.prepare('SELECT * FROM integrations WHERE user_id = ?').bind(user.id).all()
    const byProvider = new Map((results || []).map((row) => [row.provider, row]))
    return json({ integrations: PROVIDER_KEYS.map((key) => publicProvider(PROVIDERS[key], ctx.env, byProvider.get(key))) })
  })

  /** Begin an OAuth round-trip. Returns the provider's consent URL; nothing is stored but a hashed state. */
  router.post('/api/integrations/:key/start', async (ctx) => {
    const user = await requireUser(ctx)
    const def = providerFor(ctx.params.key)
    await enforceRateLimit(ctx.env, `integration:start:${user.id}`, 20, 600)
    const missing = missingEnv(ctx.env, def)
    if (missing.length) throw notConfigured(def, missing)

    const state = randomToken(32)
    const now = Date.now()
    // Only the SHA-256 of the state is stored, so a database read cannot be turned into a valid callback.
    await ctx.env.DB.batch([
      ctx.env.DB.prepare('DELETE FROM integration_states WHERE expires_at <= ? OR used_at IS NOT NULL').bind(now),
      ctx.env.DB.prepare(
        'INSERT INTO integration_states (id, user_id, provider, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, ?, NULL)',
      ).bind(await sha256Hex(state), user.id, def.key, now, now + STATE_TTL_MS),
    ])
    return json({
      authorizeUrl: authorizeUrl(def, {
        clientId: ctx.env[def.env[0]],
        redirectUri: redirectUriFor(ctx.url),
        state,
      }),
    })
  })

  /**
   * OAuth callback. The state is consumed before anything else, even when the
   * person pressed Deny at the provider, so every round-trip is single-use.
   */
  router.get('/api/integrations/callback', async (ctx) => {
    const { env, url, request } = ctx
    await enforceRateLimit(env, `integration:callback:ip:${clientIp(request)}`, 60, 600)
    try {
      const state = url.searchParams.get('state')
      if (!state || state.length < 20 || state.length > 200) return backToIntegrations(url, 'error', 'state')
      const stateId = await sha256Hex(state)
      const now = Date.now()
      const consumed = await env.DB.prepare(
        'UPDATE integration_states SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?',
      ).bind(now, stateId, now).run()
      if ((consumed?.meta?.changes ?? 0) !== 1) return backToIntegrations(url, 'error', 'state')
      const pending = await env.DB.prepare('SELECT * FROM integration_states WHERE id = ?').bind(stateId).first()
      if (!pending) return backToIntegrations(url, 'error', 'state')
      // The round-trip must finish in the same signed-in session that started it.
      const user = await optionalUser(ctx)
      if (!user || user.id !== pending.user_id) return backToIntegrations(url, 'error', 'state')

      const providerError = url.searchParams.get('error')
      if (providerError) return backToIntegrations(url, 'error', 'denied')

      const def = PROVIDERS[pending.provider]
      if (!def) return backToIntegrations(url, 'error', 'server')
      if (missingEnv(env, def).length) return backToIntegrations(url, 'error', 'config')
      const code = url.searchParams.get('code')
      if (!code || code.length > 2000) return backToIntegrations(url, 'error', 'exchange')

      let tokens
      try {
        tokens = await exchangeCode(env, def, { code, redirectUri: redirectUriFor(url) })
      } catch (error) {
        console.error('integration token exchange failed', def.key, error?.message)
        return backToIntegrations(url, 'error', 'exchange')
      }

      let accessEnc
      let refreshEnc = null
      try {
        accessEnc = await encryptToken(env, tokens.accessToken)
        refreshEnc = tokens.refreshToken ? await encryptToken(env, tokens.refreshToken) : null
      } catch {
        return backToIntegrations(url, 'error', 'config')
      }

      await env.DB.prepare(
        `INSERT INTO integrations (id, user_id, provider, account, scopes, access_enc, refresh_enc, expires_at, connected_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(user_id, provider) DO UPDATE SET
           account = excluded.account,
           scopes = excluded.scopes,
           access_enc = excluded.access_enc,
           refresh_enc = COALESCE(excluded.refresh_enc, integrations.refresh_enc),
           expires_at = excluded.expires_at,
           connected_at = excluded.connected_at,
           last_used_at = NULL`,
      ).bind(
        uuid(), pending.user_id, def.key, tokens.account || null, tokens.scopes || null,
        accessEnc, refreshEnc, tokens.expiresAt ?? null, Date.now(),
      ).run()
      await audit(env, { userId: pending.user_id, action: 'integration.connected', detail: def.key, ip: clientIp(request) })
      return backToIntegrations(url, 'connected', def.key)
    } catch (error) {
      console.error('integration callback failed', error)
      return backToIntegrations(url, 'error', 'server')
    }
  })

  /** Disconnect: best-effort revoke at the provider, then always delete the stored tokens. */
  router.post('/api/integrations/:key/disconnect', async (ctx) => {
    const user = await requireUser(ctx)
    const def = providerFor(ctx.params.key)
    await enforceRateLimit(ctx.env, `integration:disconnect:${user.id}`, 30, 600)
    const row = await ctx.env.DB.prepare('SELECT * FROM integrations WHERE user_id = ? AND provider = ?')
      .bind(user.id, def.key).first()
    if (row) {
      try {
        const token = await decryptToken(ctx.env, row.access_enc)
        await revokeToken(ctx.env, def, token)
      } catch { /* Revocation is best effort; deleting the row is what removes Sable's access. */ }
      await ctx.env.DB.batch([
        ctx.env.DB.prepare('DELETE FROM integrations WHERE id = ? AND user_id = ?').bind(row.id, user.id),
        ctx.env.DB.prepare('DELETE FROM integration_states WHERE user_id = ? AND provider = ?').bind(user.id, def.key),
      ])
      await audit(ctx.env, { userId: user.id, action: 'integration.disconnected', detail: def.key, ip: clientIp(ctx.request) })
    }
    return json({ ok: true })
  })

  /** Run one read-only action the person explicitly chose. This is the only code path that calls a provider API. */
  router.post('/api/integrations/:key/run', async (ctx) => {
    const user = await requireUser(ctx)
    const def = providerFor(ctx.params.key)
    await enforceRateLimit(ctx.env, `integration:run:${def.key}:${user.id}`, 30, 600)
    const body = await readJson(ctx.request)
    const action = def.actions.find((entry) => entry.key === body.action)
    if (!action) throw new ApiError(400, 'That action is not available for this integration.', { code: 'unknown_action' })
    const missing = missingEnv(ctx.env, def)
    if (missing.length) throw notConfigured(def, missing)

    const row = await ctx.env.DB.prepare('SELECT * FROM integrations WHERE user_id = ? AND provider = ?')
      .bind(user.id, def.key).first()
    if (!row) throw new ApiError(409, `Connect ${def.name} before running this action.`, { code: 'not_connected' })

    let accessToken
    try {
      accessToken = await accessTokenFor(ctx.env, def, row, user.id)
    } catch (error) {
      if (error instanceof IntegrationError) {
        if (error.code === 'reauth' || error.code === 'reconnect') throw new ApiError(409, error.message, { code: error.code })
        throw new ApiError(502, error.message, { code: error.code === 'unreachable' ? 'unreachable' : 'provider_error' })
      }
      throw error
    }

    let result
    try {
      result = await runAction(ctx.env, def, action.key, { query: body.query }, accessToken)
    } catch (error) {
      if (error instanceof IntegrationError) {
        if (error.code === 'reauth') throw new ApiError(409, error.message, { code: 'reauth' })
        throw new ApiError(502, error.message, { code: error.code === 'unreachable' ? 'unreachable' : 'provider_error' })
      }
      throw error
    }

    const usedAt = Date.now()
    await ctx.env.DB.prepare('UPDATE integrations SET last_used_at = ? WHERE id = ? AND user_id = ?').bind(usedAt, row.id, user.id).run()
    await audit(ctx.env, { userId: user.id, action: `integration.${def.key}.${action.key}`, detail: null, ip: clientIp(ctx.request) })
    return json({ result: { title: result.title, items: result.items, fetchedAt: usedAt } })
  })
}
