// Password hashing, session tokens and request authentication.
import { ApiError, getCookie } from './http.js'

const encoder = new TextEncoder()
// The Workers Web Crypto runtime rejects PBKDF2 counts above 100,000, so each
// password goes through two chained PBKDF2-SHA-256 rounds (200,000 in total).
const PBKDF2_ITERATIONS = 100_000
const PBKDF2_ROUNDS = 2
const SESSION_COOKIE = 'sable_session'
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30

export function toBase64Url(bytes) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64Url(text) {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function randomToken(byteCount = 32) {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(byteCount)))
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function derive(password, saltBytes) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  let block = saltBytes
  for (let round = 0; round < PBKDF2_ROUNDS; round++) {
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: block, iterations: PBKDF2_ITERATIONS },
      key,
      256,
    )
    block = new Uint8Array(bits)
  }
  return block
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const hash = await derive(password, salt)
  return { hash: toBase64Url(hash), salt: toBase64Url(salt) }
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

export async function verifyPassword(password, saltText, hashText) {
  try {
    const derived = await derive(password, fromBase64Url(saltText))
    return timingSafeEqual(derived, fromBase64Url(hashText))
  } catch {
    return false
  }
}

/** Returns a human-readable problem, or null when the password is acceptable. */
export function passwordProblem(password) {
  if (typeof password !== 'string') return 'Enter a password.'
  if (password.length < 10) return 'Use at least 10 characters. A short passphrase works well.'
  if (password.length > 200) return 'Use 200 characters or fewer.'
  const lowered = password.toLowerCase()
  const weak = ['password', '123456789', '12345678', 'qwertyuiop', 'letmein123', 'iloveyou', 'admin12345']
  if (weak.some((entry) => lowered.includes(entry)) || /^(.)\1+$/.test(password)) {
    return 'That password is too easy to guess. Try a passphrase of three or more words.'
  }
  return null
}

export function normalizeEmail(value) {
  if (typeof value !== 'string') return null
  const email = value.trim().toLowerCase()
  if (email.length < 3 || email.length > 254) return null
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return null
  return email
}

export function cleanName(value, fallback = '') {
  if (typeof value !== 'string') return fallback
  const name = value.replace(/\s+/g, ' ').trim().slice(0, 60)
  return name || fallback
}

/** Resolve the signed-in user from the HttpOnly session cookie. */
export async function optionalUser(ctx) {
  if (ctx.user !== undefined) return ctx.user
  const token = getCookie(ctx.request, SESSION_COOKIE)
  if (!token || token.length > 200) {
    ctx.user = null
    return null
  }
  const sessionId = await sha256Hex(token)
  const row = await ctx.env.DB.prepare(
    `SELECT u.id, u.email, u.display_name, u.created_at, u.last_login_at, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.expires_at > ? AND u.email_verified = 1`,
  )
    .bind(sessionId, Date.now())
    .first()
  ctx.user = row
    ? { id: row.id, email: row.email, displayName: row.display_name, createdAt: row.created_at, lastLoginAt: row.last_login_at }
    : null
  return ctx.user
}

export async function requireUser(ctx) {
  const user = await optionalUser(ctx)
  if (!user) throw new ApiError(401, 'Sign in to continue.')
  return user
}

export { SESSION_COOKIE }
