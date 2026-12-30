// Account, session, email-verification and preference endpoints.
import { ApiError, clientIp, clearSessionCookie, json, readJson, sessionCookie } from '../lib/http.js'
import { audit, enforceRateLimit as enforceLimit, uuid } from '../lib/db.js'
import {
  SESSION_COOKIE, SESSION_TTL_SECONDS, cleanName, hashPassword, normalizeEmail, optionalUser,
  passwordProblem, randomToken, requireUser, sha256Hex, verifyPassword,
} from '../lib/security.js'
import {
  accountExistsEmail, deletionEmail, mailConfigured, passwordResetEmail, sendEmail, verificationEmail,
} from '../lib/mail.js'

const LOCK_THRESHOLD = 5
const LOCK_MS = 15 * 60 * 1000
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000
const DELETE_TTL_MS = 30 * 60 * 1000
const RESET_TTL_MS = 60 * 60 * 1000
// Used only to equalise work when an email is unknown.
const DUMMY_SALT = 'AAAAAAAAAAAAAAAAAAAAAA'
const DUMMY_HASH = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'

// The sign-up and resend replies are deliberately identical whether or not the
// address belongs to an account, so neither endpoint can be used to find out.
const SIGNUP_REPLY = 'If that address can be used for a new account, a confirmation link is on its way. Check your inbox and spam folder.'
const RESEND_REPLY = 'If that address has an account waiting for confirmation, a new link is on its way. Check your inbox and spam folder.'
const FORGOT_REPLY = 'If that address has an account, a password reset link is on its way. Check your inbox and spam folder.'
const RESET_DONE = 'Your password has been reset. You are signed in.'
const MAIL_UNAVAILABLE = 'Email delivery is not set up on this deployment yet, so this cannot be done right now. The operator needs to configure it.'
const SIGNUP_MAIL_FAILED = 'We could not send the confirmation email right now. Try again in a few minutes.'
const TOKEN_INVALID = 'That link has expired or was already used. Request a new one and try again.'

function publicUser(row) {
  return { id: row.id, email: row.email, displayName: row.display_name ?? row.displayName, createdAt: row.created_at ?? row.createdAt }
}

async function emailLimitKey(email) {
  return (await sha256Hex(email)).slice(0, 24)
}

async function createSession(env, request, userId) {
  const token = randomToken(32)
  const id = await sha256Hex(token)
  const now = Date.now()
  await env.DB.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
    .bind(id, userId, now, now + SESSION_TTL_SECONDS * 1000, (request.headers.get('User-Agent') || '').slice(0, 200))
    .run()
  return token
}

/** Create a one-time token for an email link. Replaces older unused tokens of the same purpose. */
async function issueToken(env, userId, email, purpose, ttlMs) {
  const token = randomToken(32)
  const now = Date.now()
  await env.DB.batch([
    env.DB.prepare('DELETE FROM email_tokens WHERE expires_at <= ? OR used_at IS NOT NULL').bind(now),
    env.DB.prepare('DELETE FROM email_tokens WHERE user_id = ? AND purpose = ? AND used_at IS NULL').bind(userId, purpose),
    env.DB.prepare('INSERT INTO email_tokens (id, user_id, email, purpose, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(await sha256Hex(token), userId, email, purpose, now, now + ttlMs),
  ])
  return token
}

/**
 * Mark a one-time token as used. The conditional UPDATE is the race guard: only
 * one request can ever flip used_at from NULL, so a link works exactly once.
 * Returns the token row, or null when it is unknown, expired, wrong purpose or spent.
 */
async function consumeToken(env, token, purpose) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null
  const now = Date.now()
  const id = await sha256Hex(token)
  const result = await env.DB.prepare(
    'UPDATE email_tokens SET used_at = ? WHERE id = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?',
  ).bind(now, id, purpose, now).run()
  if ((result?.meta?.changes ?? 0) !== 1) return null
  return env.DB.prepare('SELECT * FROM email_tokens WHERE id = ?').bind(id).first()
}

function linkTo(url, path, token) {
  return `${url.origin}${path}?token=${encodeURIComponent(token)}`
}

/** Erase every row an account owns, then the account itself. Used only by confirmed deletion. */
async function deleteAccountRows(env, userId) {
  await env.DB.batch([
    // Per-account rate-limit counters are keyed "...:<user id>"; remove them with the account.
    env.DB.prepare("DELETE FROM rate_limits WHERE key LIKE '%:' || ?").bind(userId),
    env.DB.prepare('DELETE FROM message_references WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM message_tags WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM message_bookmarks WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM skill_calls WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM conversation_skills WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM messages WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM conversations WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM projects WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM integrations WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM integration_states WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM code_drafts WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM deployments WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM videos WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM sites WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM user_preferences WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM usage_events WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM email_tokens WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM audit_logs WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(userId),
  ])
}

export function registerAuthRoutes(router) {
  /** Public capability check so the sign-up form can say when email delivery is not set up. */
  router.get('/api/auth/config', async (ctx) => {
    return json({ emailConfigured: mailConfigured(ctx.env), emailVerification: true })
  })

  router.post('/api/auth/register', async (ctx) => {
    const { request, env, url } = ctx
    const ip = clientIp(request)
    await enforceLimit(env, `register:ip:${ip}`, 10, 600)
    const body = await readJson(request)
    const email = normalizeEmail(body.email)
    const password = typeof body.password === 'string' ? body.password : ''
    const displayName = cleanName(body.displayName)
    // Validation errors depend only on what was submitted, never on stored accounts.
    if (!email) throw new ApiError(400, 'Enter a valid email address.')
    if (!displayName) throw new ApiError(400, 'Enter the name you want shown in your workspace.')
    if (body.ageConfirmed !== true) throw new ApiError(400, 'You must confirm that you are at least 13 years old.')
    if (body.acceptTerms !== true) throw new ApiError(400, 'Please accept the Terms of Service and Privacy Policy.')
    const problem = passwordProblem(password)
    if (problem) throw new ApiError(400, problem)
    // Checked before any address lookup, so a missing mail setup looks the same to every visitor.
    if (!mailConfigured(env)) throw new ApiError(503, MAIL_UNAVAILABLE)
    // Keyed by the address, not by whether it exists, so the limit itself reveals nothing.
    await enforceLimit(env, `register:email:${await emailLimitKey(email)}`, 5, 3600)

    // Hash first for every request so new and existing addresses cost the same time.
    const { hash, salt } = await hashPassword(password)
    const now = Date.now()
    let row = await env.DB.prepare('SELECT id, display_name, email_verified FROM users WHERE email = ?').bind(email).first()
    let created = false
    if (!row) {
      const userId = uuid()
      try {
        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO users (id, email, password_hash, password_salt, display_name, age_confirmed, terms_accepted_at, created_at, last_login_at, email_verified)
             VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 0)`,
          ).bind(userId, email, hash, salt, displayName, now, now, now),
          env.DB.prepare('INSERT INTO user_preferences (user_id, updated_at) VALUES (?, ?)').bind(userId, now),
        ])
        row = { id: userId, display_name: displayName, email_verified: 0 }
        created = true
      } catch (error) {
        if (!String(error?.message || '').includes('UNIQUE')) throw error
        row = await env.DB.prepare('SELECT id, display_name, email_verified FROM users WHERE email = ?').bind(email).first()
        if (!row) throw error
      }
    }

    try {
      if (row.email_verified) {
        // The address already has an account. Nothing is changed; its owner is told someone tried.
        await sendEmail(env, { to: email, ...accountExistsEmail({ link: `${url.origin}/login`, displayName: row.display_name }) })
        await audit(env, { userId: row.id, action: 'register.existing', ip })
      } else {
        if (!created) {
          // An earlier sign-up never confirmed the address: replace it with this attempt and send a fresh link.
          await env.DB.prepare(
            'UPDATE users SET display_name = ?, password_hash = ?, password_salt = ?, terms_accepted_at = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?',
          ).bind(displayName, hash, salt, now, row.id).run()
        }
        const token = await issueToken(env, row.id, email, 'verify', VERIFY_TTL_MS)
        await sendEmail(env, { to: email, ...verificationEmail({ link: linkTo(url, '/verify-email', token), displayName }) })
        await audit(env, { userId: row.id, action: created ? 'account.created' : 'register.resent', ip })
      }
    } catch (error) {
      console.error('verification email failed', error)
      throw new ApiError(503, SIGNUP_MAIL_FAILED)
    }
    return json({ ok: true, message: SIGNUP_REPLY }, 202)
  })

  router.post('/api/auth/resend-verification', async (ctx) => {
    const { request, env, url } = ctx
    const ip = clientIp(request)
    await enforceLimit(env, `resend:ip:${ip}`, 10, 600)
    const body = await readJson(request)
    const email = normalizeEmail(body.email)
    if (!email) throw new ApiError(400, 'Enter a valid email address.')
    if (!mailConfigured(env)) throw new ApiError(503, MAIL_UNAVAILABLE)
    await enforceLimit(env, `resend:email:${await emailLimitKey(email)}`, 3, 900)

    const row = await env.DB.prepare('SELECT id, display_name, email_verified FROM users WHERE email = ?').bind(email).first()
    if (row) {
      try {
        if (row.email_verified) {
          await sendEmail(env, { to: email, ...accountExistsEmail({ link: `${url.origin}/login`, displayName: row.display_name }) })
        } else {
          const token = await issueToken(env, row.id, email, 'verify', VERIFY_TTL_MS)
          await sendEmail(env, { to: email, ...verificationEmail({ link: linkTo(url, '/verify-email', token), displayName: row.display_name }) })
        }
        await audit(env, { userId: row.id, action: 'verification.resent', ip })
      } catch (error) {
        console.error('resend failed', error)
        throw new ApiError(503, 'We could not send the email right now. Try again in a few minutes.')
      }
    }
    return json({ ok: true, message: RESEND_REPLY }, 202)
  })

  router.post('/api/auth/forgot-password', async (ctx) => {
    const { request, env, url } = ctx
    const ip = clientIp(request)
    await enforceLimit(env, `forgot:ip:${ip}`, 10, 600)
    const body = await readJson(request)
    const email = normalizeEmail(body.email)
    if (!email) throw new ApiError(400, 'Enter a valid email address.')
    if (!mailConfigured(env)) throw new ApiError(503, MAIL_UNAVAILABLE)
    await enforceLimit(env, `forgot:email:${await emailLimitKey(email)}`, 3, 900)

    const row = await env.DB.prepare('SELECT id, display_name FROM users WHERE email = ?').bind(email).first()
    if (row) {
      try {
        const token = await issueToken(env, row.id, email, 'reset', RESET_TTL_MS)
        await sendEmail(env, { to: email, ...passwordResetEmail({ link: linkTo(url, '/reset-password', token), displayName: row.display_name }) })
        await audit(env, { userId: row.id, action: 'password.reset_requested', ip })
      } catch (error) {
        console.error('password reset email failed', error)
        throw new ApiError(503, 'We could not send the email right now. Try again in a few minutes.')
      }
    }
    return json({ ok: true, message: FORGOT_REPLY }, 202)
  })

  router.post('/api/auth/reset-password', async (ctx) => {
    const { request, env, url } = ctx
    const ip = clientIp(request)
    await enforceLimit(env, `reset:ip:${ip}`, 20, 600)
    const body = await readJson(request)
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : ''
    const problem = passwordProblem(newPassword)
    if (problem) throw new ApiError(400, problem)
    const record = await consumeToken(env, body.token, 'reset')
    if (!record) throw new ApiError(400, TOKEN_INVALID, { code: 'token_invalid' })
    const row = await env.DB.prepare('SELECT id, email, display_name, created_at FROM users WHERE id = ?').bind(record.user_id).first()
    if (!row) throw new ApiError(400, TOKEN_INVALID, { code: 'token_invalid' })
    if (record.email !== row.email) throw new ApiError(400, TOKEN_INVALID, { code: 'token_invalid' })

    const { hash, salt } = await hashPassword(newPassword)
    const session = await createSession(env, request, row.id)
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET password_hash = ?, password_salt = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?').bind(hash, salt, row.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(row.id, await sha256Hex(session)),
      env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ? AND purpose = 'reset' AND used_at IS NULL").bind(row.id),
    ])
    await audit(env, { userId: row.id, action: 'password.reset', ip })
    return json(
      { user: { id: row.id, email: row.email, displayName: row.display_name, createdAt: row.created_at }, message: RESET_DONE },
      200,
      { 'Set-Cookie': sessionCookie(session, url, SESSION_TTL_SECONDS) },
    )
  })

  router.post('/api/auth/verify-email', async (ctx) => {
    const { request, env, url } = ctx
    await enforceLimit(env, `verify:ip:${clientIp(request)}`, 30, 600)
    const body = await readJson(request)
    const record = await consumeToken(env, body.token, 'verify')
    if (!record) throw new ApiError(400, TOKEN_INVALID, { code: 'token_invalid' })

    const now = Date.now()
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET email_verified = 1, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?').bind(now, record.user_id),
      env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ? AND purpose = 'verify' AND used_at IS NULL").bind(record.user_id),
    ])
    const row = await env.DB.prepare('SELECT id, email, display_name, created_at FROM users WHERE id = ?').bind(record.user_id).first()
    if (!row) throw new ApiError(400, TOKEN_INVALID, { code: 'token_invalid' })

    const session = await createSession(env, request, row.id)
    await audit(env, { userId: row.id, action: 'email.verified', ip: clientIp(request) })
    return json(
      { user: { id: row.id, email: row.email, displayName: row.display_name, createdAt: row.created_at }, message: 'Email confirmed. You are signed in.' },
      200,
      { 'Set-Cookie': sessionCookie(session, url, SESSION_TTL_SECONDS) },
    )
  })

  router.post('/api/auth/login', async (ctx) => {
    const { request, env, url } = ctx
    const ip = clientIp(request)
    await enforceLimit(env, `login:ip:${ip}`, 25, 600)
    const body = await readJson(request)
    const email = normalizeEmail(body.email)
    const password = typeof body.password === 'string' ? body.password : ''
    if (!email || !password) throw new ApiError(400, 'Enter your email and password.')

    const row = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first()
    const now = Date.now()
    if (row?.locked_until && row.locked_until > now) {
      const minutes = Math.ceil((row.locked_until - now) / 60_000)
      throw new ApiError(429, `Too many failed attempts. This account is locked for ${minutes} more minute(s).`, { retryAfter: Math.ceil((row.locked_until - now) / 1000) })
    }

    const valid = row
      ? await verifyPassword(password, row.password_salt, row.password_hash)
      : await verifyPassword(password, DUMMY_SALT, DUMMY_HASH).then(() => false)

    if (!row || !valid) {
      if (row) {
        const attempts = (row.failed_attempts || 0) + 1
        if (attempts >= LOCK_THRESHOLD) {
          await env.DB.prepare('UPDATE users SET failed_attempts = 0, locked_until = ? WHERE id = ?').bind(now + LOCK_MS, row.id).run()
          await audit(env, { userId: row.id, action: 'account.locked', detail: '5 failed sign-in attempts', ip })
          throw new ApiError(429, 'Too many failed attempts. This account is locked for 15 minutes.', { retryAfter: 900 })
        }
        await env.DB.prepare('UPDATE users SET failed_attempts = ? WHERE id = ?').bind(attempts, row.id).run()
        await audit(env, { userId: row.id, action: 'login.failed', detail: `attempt ${attempts} of ${LOCK_THRESHOLD}`, ip })
      }
      throw new ApiError(401, 'Email or password is incorrect.')
    }

    // Only someone with the right password learns that the address is still unconfirmed.
    if (!row.email_verified) {
      await audit(env, { userId: row.id, action: 'login.unverified', ip })
      throw new ApiError(403, 'Confirm your email address before signing in. Open the link we emailed you, or request a new one below.', { code: 'email_unverified' })
    }

    const token = await createSession(env, request, row.id)
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?').bind(now, row.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?').bind(row.id, now),
    ])
    await audit(env, { userId: row.id, action: 'login.succeeded', ip })
    return json({ user: publicUser(row) }, 200, { 'Set-Cookie': sessionCookie(token, url, SESSION_TTL_SECONDS) })
  })

  router.post('/api/auth/logout', async (ctx) => {
    const { request, env, url } = ctx
    const token = request.headers.get('Cookie')?.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`))?.[1]
    if (token) {
      const id = await sha256Hex(decodeURIComponent(token))
      const session = await env.DB.prepare('SELECT user_id FROM sessions WHERE id = ?').bind(id).first()
      await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run()
      if (session) await audit(env, { userId: session.user_id, action: 'logout', ip: clientIp(request) })
    }
    return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie(url) })
  })

  router.get('/api/auth/session', async (ctx) => {
    const user = await optionalUser(ctx)
    return json({ user })
  })

  router.patch('/api/auth/profile', async (ctx) => {
    const user = await requireUser(ctx)
    await enforceLimit(ctx.env, `profile:write:${user.id}`, 20, 600)
    const body = await readJson(ctx.request)
    const displayName = cleanName(body.displayName)
    if (!displayName) throw new ApiError(400, 'Enter a display name between 1 and 60 characters.')
    await ctx.env.DB.prepare('UPDATE users SET display_name = ? WHERE id = ?').bind(displayName, user.id).run()
    await audit(ctx.env, { userId: user.id, action: 'profile.updated', ip: clientIp(ctx.request) })
    return json({ user: { ...user, displayName } })
  })

  router.post('/api/auth/password', async (ctx) => {
    const user = await requireUser(ctx)
    const { request, env, url } = ctx
    await enforceLimit(env, `password:user:${user.id}`, 5, 900)
    const body = await readJson(request)
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : ''
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : ''
    const row = await env.DB.prepare('SELECT password_hash, password_salt FROM users WHERE id = ?').bind(user.id).first()
    if (!row || !(await verifyPassword(currentPassword, row.password_salt, row.password_hash))) {
      throw new ApiError(400, 'Your current password is incorrect.')
    }
    const problem = passwordProblem(newPassword)
    if (problem) throw new ApiError(400, problem)
    if (currentPassword === newPassword) throw new ApiError(400, 'Choose a password you have not used here before.')
    const { hash, salt } = await hashPassword(newPassword)
    const token = await createSession(env, request, user.id)
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET password_hash = ?, password_salt = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?').bind(hash, salt, user.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(user.id, await sha256Hex(token)),
      // A pending deletion link was requested with the old password; a new password cancels it.
      env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ? AND purpose = 'delete' AND used_at IS NULL").bind(user.id),
    ])
    await audit(env, { userId: user.id, action: 'password.changed', ip: clientIp(request) })
    return json({ ok: true, message: 'Password updated. Other devices have been signed out.' }, 200, { 'Set-Cookie': sessionCookie(token, url, SESSION_TTL_SECONDS) })
  })

  // Step 1 of deletion: confirm with the password, then email a one-time link. Nothing is deleted yet.
  router.post('/api/auth/account/delete-request', async (ctx) => {
    const user = await requireUser(ctx)
    const { request, env, url } = ctx
    await enforceLimit(env, `delete:user:${user.id}`, 5, 900)
    const body = await readJson(request)
    const row = await env.DB.prepare('SELECT password_hash, password_salt FROM users WHERE id = ?').bind(user.id).first()
    if (!row || !(await verifyPassword(typeof body.password === 'string' ? body.password : '', row.password_salt, row.password_hash))) {
      throw new ApiError(400, 'Your password is incorrect.')
    }
    if (!mailConfigured(env)) throw new ApiError(503, MAIL_UNAVAILABLE)
    try {
      const token = await issueToken(env, user.id, user.email, 'delete', DELETE_TTL_MS)
      await sendEmail(env, { to: user.email, ...deletionEmail({ link: linkTo(url, '/confirm-deletion', token), displayName: user.displayName }) })
    } catch (error) {
      console.error('deletion email failed', error)
      throw new ApiError(503, 'We could not send the confirmation email right now. Your account has not been changed — try again in a few minutes.')
    }
    await audit(env, { userId: user.id, action: 'account.delete_requested', ip: clientIp(request) })
    return json({
      ok: true,
      message: `We sent a confirmation link to ${user.email}. Open it within 30 minutes to delete your account. Nothing is deleted until you do.`,
      expiresInMinutes: 30,
    }, 202)
  })

  // Step 2: the emailed link. Possession of the token proves control of the address; no session needed.
  router.post('/api/auth/account/confirm-deletion', async (ctx) => {
    const { request, env, url } = ctx
    await enforceLimit(env, `delete:confirm:ip:${clientIp(request)}`, 10, 600)
    const body = await readJson(request)
    const record = await consumeToken(env, body.token, 'delete')
    if (!record) {
      throw new ApiError(400, 'This deletion link has expired or was already used. Request a new one from Settings.', { code: 'token_invalid' })
    }
    const row = await env.DB.prepare('SELECT id, email FROM users WHERE id = ?').bind(record.user_id).first()
    if (!row) throw new ApiError(400, 'This deletion link has expired or was already used. Request a new one from Settings.', { code: 'token_invalid' })
    await deleteAccountRows(env, row.id)
    return json({ ok: true, email: row.email, message: 'Your account and all of its data have been deleted.' }, 200, { 'Set-Cookie': clearSessionCookie(url) })
  })

  router.get('/api/preferences', async (ctx) => {
    const user = await requireUser(ctx)
    let prefs = await ctx.env.DB.prepare('SELECT * FROM user_preferences WHERE user_id = ?').bind(user.id).first()
    if (!prefs) {
      await ctx.env.DB.prepare('INSERT OR IGNORE INTO user_preferences (user_id, updated_at) VALUES (?, ?)').bind(user.id, Date.now()).run()
      prefs = await ctx.env.DB.prepare('SELECT * FROM user_preferences WHERE user_id = ?').bind(user.id).first()
    }
    return json({
      preferences: {
        theme: prefs.theme,
        personalInstructions: prefs.personal_instructions,
        usePersonalInstructions: !!prefs.use_personal_instructions,
        defaultModel: prefs.default_model,
      },
    })
  })

  router.patch('/api/preferences', async (ctx) => {
    const user = await requireUser(ctx)
    await enforceLimit(ctx.env, `prefs:write:${user.id}`, 40, 600)
    const body = await readJson(ctx.request)
    const current = await ctx.env.DB.prepare('SELECT * FROM user_preferences WHERE user_id = ?').bind(user.id).first()
    const theme = ['system', 'light', 'dark'].includes(body.theme) ? body.theme : current?.theme || 'system'
    let instructions = typeof body.personalInstructions === 'string' ? body.personalInstructions.trim() : current?.personal_instructions || ''
    if (instructions.length > 2000) throw new ApiError(400, 'Personal instructions must be 2,000 characters or fewer.')
    const useInstructions = typeof body.usePersonalInstructions === 'boolean' ? body.usePersonalInstructions : !!current?.use_personal_instructions
    const defaultModel = typeof body.defaultModel === 'string' && body.defaultModel.length <= 80 ? body.defaultModel : current?.default_model || 'auto'
    await ctx.env.DB.prepare(
      `INSERT INTO user_preferences (user_id, theme, personal_instructions, use_personal_instructions, default_model, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET theme = excluded.theme, personal_instructions = excluded.personal_instructions,
         use_personal_instructions = excluded.use_personal_instructions, default_model = excluded.default_model, updated_at = excluded.updated_at`,
    )
      .bind(user.id, theme, instructions, useInstructions ? 1 : 0, defaultModel, Date.now())
      .run()
    return json({ preferences: { theme, personalInstructions: instructions, usePersonalInstructions: useInstructions, defaultModel } })
  })
}
