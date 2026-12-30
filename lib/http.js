// Small HTTP toolkit for the Sable Worker: typed errors, JSON replies, cookies and routing.

export class ApiError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  // HSTS: browsers ignore it on plain HTTP, so it is safe to send from every deployment.
  'Strict-Transport-Security': 'max-age=31536000',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  // The Code workbench runs draft JavaScript in the same-origin sandbox worker
  // (/js/sandbox-worker.js), which imports the draft as a short-lived blob module.
  // That is why blob: is allowed for scripts and 'self' for workers. The Sites
  // builder frames same-origin draft previews (/preview/sites/:id), which are
  // themselves sandboxed documents with an opaque origin (see routes/sites.js).
  // eval and inline scripts stay blocked on Sable's own pages, and connect-src
  // only allows this site. media-src is 'self' blob: so the Video page can
  // play finished videos streamed by /api/videos/:id/file for their owner and
  // the clip editor can preview and export video/audio files the user picks
  // from their own device as short-lived in-page object URLs (never uploaded).
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' blob:; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'self'; media-src 'self' blob:; worker-src 'self'; manifest-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
}

/** The subset of security headers that make sense on JSON API responses too. */
export const API_SECURITY_HEADERS = {
  'X-Content-Type-Options': SECURITY_HEADERS['X-Content-Type-Options'],
  'Referrer-Policy': SECURITY_HEADERS['Referrer-Policy'],
  'Strict-Transport-Security': SECURITY_HEADERS['Strict-Transport-Security'],
  'Cross-Origin-Opener-Policy': SECURITY_HEADERS['Cross-Origin-Opener-Policy'],
  'Cross-Origin-Resource-Policy': SECURITY_HEADERS['Cross-Origin-Resource-Policy'],
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  })
}

export function sseHeaders() {
  return {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  }
}

export function getCookie(request, name) {
  const header = request.headers.get('Cookie') || ''
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index === -1) continue
    if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim())
  }
  return null
}

export function sessionCookie(token, url, maxAgeSeconds = 60 * 60 * 24 * 30) {
  const secure = url.protocol === 'https:' ? '; Secure' : ''
  return `sable_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure}`
}

export function clearSessionCookie(url) {
  const secure = url.protocol === 'https:' ? '; Secure' : ''
  return `sable_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`
}

export function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() || 'local'
}

export async function readJson(request, maxBytes = 350_000) {
  const text = await request.text()
  if (text.length > maxBytes) throw new ApiError(413, 'That request is larger than the allowed limit.')
  if (!text) return {}
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new ApiError(400, 'The request body was not valid JSON.')
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError(400, 'The request body must be a JSON object.')
  return data
}

/** Reject cross-site state-changing requests (defence in depth alongside SameSite=Lax cookies). */
export function isSameOrigin(request, url) {
  if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') return true
  const origin = request.headers.get('Origin')
  if (origin && origin !== url.origin) return false
  const site = request.headers.get('Sec-Fetch-Site')
  if (site && site !== 'same-origin' && site !== 'none') return false
  return true
}

export class Router {
  constructor() {
    this.routes = []
  }

  add(method, pattern, handler) {
    const keys = []
    const source = pattern
      .split('/')
      .map((segment) => {
        if (segment.startsWith(':')) {
          keys.push(segment.slice(1))
          return '([^/]+)'
        }
        return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      })
      .join('/')
    this.routes.push({ method, regex: new RegExp('^' + source + '$'), keys, handler })
  }

  get(pattern, handler) { this.add('GET', pattern, handler) }
  post(pattern, handler) { this.add('POST', pattern, handler) }
  put(pattern, handler) { this.add('PUT', pattern, handler) }
  patch(pattern, handler) { this.add('PATCH', pattern, handler) }
  delete(pattern, handler) { this.add('DELETE', pattern, handler) }

  match(method, pathname) {
    let pathMatched = false
    for (const route of this.routes) {
      const found = route.regex.exec(pathname)
      if (!found) continue
      pathMatched = true
      if (route.method !== method) continue
      const params = {}
      route.keys.forEach((key, i) => { params[key] = decodeURIComponent(found[i + 1]) })
      return { handler: route.handler, params }
    }
    return pathMatched ? { methodNotAllowed: true } : null
  }
}
