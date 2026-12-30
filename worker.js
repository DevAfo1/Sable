// Sable Worker entry: API router, security headers, and SPA hosting through the ASSETS binding.
import { API_SECURITY_HEADERS, ApiError, Router, SECURITY_HEADERS, isSameOrigin, json } from './lib/http.js'
import { ensureSchema } from './lib/db.js'
import { registerAuthRoutes } from './routes/auth.js'
import { registerChatRoutes } from './routes/chat.js'
import { registerProjectRoutes } from './routes/projects.js'
import { registerIntegrationRoutes } from './routes/integrations.js'
import { registerCodeRoutes } from './routes/code.js'
import { registerWorkspaceRoutes } from './routes/workspace.js'
import { registerRepoRoutes } from './routes/repos.js'
import { registerSiteRoutes, servePublishedSite, serveSitePreview } from './routes/sites.js'
import { registerSkillRoutes } from './routes/skills.js'
import { registerSearchRoutes } from './routes/search.js'
import { registerVideoRoutes } from './routes/video.js'
import { registerVideoProjectRoutes } from './routes/video-projects.js'
import { registerImageRoutes } from './routes/images.js'
import { registerPixabayRoutes } from './routes/pixabay.js'

const router = new Router()
registerAuthRoutes(router)
registerChatRoutes(router)
registerProjectRoutes(router)
registerIntegrationRoutes(router)
registerCodeRoutes(router)
registerWorkspaceRoutes(router)
registerRepoRoutes(router)
registerSiteRoutes(router)
registerSkillRoutes(router)
registerSearchRoutes(router)
registerVideoRoutes(router)
registerVideoProjectRoutes(router)
registerImageRoutes(router)
registerPixabayRoutes(router)

function unavailable(message) {
  return new Response(message, {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  })
}

function harden(response, url, kind) {
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (kind !== 'html' && name === 'Content-Security-Policy') continue
    if (kind !== 'html' && name === 'X-Frame-Options') continue
    if (!headers.has(name)) headers.set(name, value)
  }
  if (kind === 'html') headers.set('Cache-Control', 'no-cache')
  if (kind === 'asset') headers.set('Cache-Control', 'no-cache')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

const SPA_ROUTES = new Set([
  '/', '/login', '/signup', '/verify-email', '/confirm-deletion', '/docs', '/blog', '/trust',
  '/privacy-policy', '/terms-of-service', '/cookies', '/refund-policy', '/app',
])

function looksLikeSpaRoute(pathname) {
  // Treat "/docs/" the same as "/docs" so trailing slashes never fall through to the 404 page.
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  return SPA_ROUTES.has(path) || path.startsWith('/blog/') || path.startsWith('/app/')
}

async function serveStatic(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } })
  }
  const hasExtension = /\.[a-z0-9]+$/i.test(url.pathname)
  let assetResponse = null
  if (env.ASSETS) {
    try {
      assetResponse = await env.ASSETS.fetch(request)
    } catch (error) {
      console.error('ASSETS fetch failed', error)
    }
  }
  if (assetResponse && assetResponse.status !== 404) {
    return harden(assetResponse, url, hasExtension ? 'asset' : 'html')
  }
  if (looksLikeSpaRoute(url.pathname) && !hasExtension) {
    if (!env.ASSETS) return new Response('Not found', { status: 404 })
    const index = await env.ASSETS.fetch(new Request(new URL('/index.html', url.origin).toString(), { method: 'GET' }))
    if (index.status === 200) {
      return harden(request.method === 'HEAD' ? new Response(null, { status: 200, headers: index.headers }) : index, url, 'html')
    }
  }
  if (env.ASSETS && !hasExtension) {
    const notFound = await env.ASSETS.fetch(new Request(new URL('/404.html', url.origin).toString(), { method: 'GET' }))
    if (notFound.status === 200) {
      // Serve the custom 404 page with a real 404 status so crawlers and monitors see it as missing.
      const page = new Response(request.method === 'HEAD' ? null : notFound.body, {
        status: 404, statusText: 'Not Found', headers: notFound.headers,
      })
      return harden(page, url, 'html')
    }
  }
  return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
}

export default {
  async fetch(request, env, executionCtx) {
    const url = new URL(request.url)

    // Published sites and the owner's draft previews are HTML documents with
    // their own sandbox CSP (routes/sites.js), not Sable app pages or assets.
    if (url.pathname === '/sites' || url.pathname.startsWith('/sites/')) {
      try {
        await ensureSchema(env)
        return await servePublishedSite(request, env, url)
      } catch (error) {
        console.error('published site failed', error)
        return unavailable('This site is temporarily unavailable. Try again in a moment.')
      }
    }
    if (url.pathname.startsWith('/preview/sites/')) {
      try {
        await ensureSchema(env)
        return await serveSitePreview(request, env, url)
      } catch (error) {
        console.error('site preview failed', error)
        return unavailable('The preview is temporarily unavailable. Try again in a moment.')
      }
    }

    if (url.pathname.startsWith('/api/')) {
      if (!isSameOrigin(request, url)) {
        return json({ error: 'This request was blocked because it came from another site.' }, 403)
      }
      try {
        await ensureSchema(env)
      } catch (error) {
        console.error('schema initialization failed', error)
        return json({ error: 'The workspace database is not available right now.' }, 503)
      }
      const found = router.match(request.method, url.pathname)
      if (!found) return json({ error: 'API route not found.' }, 404)
      if (found.methodNotAllowed) return json({ error: 'Method not allowed for this route.' }, 405)

      const ctx = {
        request,
        env,
        url,
        params: found.params,
        waitUntil: executionCtx?.waitUntil ? executionCtx.waitUntil.bind(executionCtx) : () => {},
      }
      try {
        const response = await found.handler(ctx)
        const headers = new Headers(response.headers)
        for (const [name, value] of Object.entries(API_SECURITY_HEADERS)) headers.set(name, value)
        if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-store')
        return new Response(response.body, { status: response.status, headers })
      } catch (error) {
        if (error instanceof ApiError) {
          const headers = {}
          if (error.extra?.retryAfter) headers['Retry-After'] = String(error.extra.retryAfter)
          return json({ error: error.message, ...error.extra }, error.status, headers)
        }
        console.error('unhandled API error', error)
        return json({ error: 'Something went wrong on our side. Try again in a moment.' }, 500)
      }
    }

    return serveStatic(request, env, url)
  },
}
