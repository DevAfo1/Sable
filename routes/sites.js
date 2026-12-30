// Website and app builder: small single-page sites stored in D1.
//
// A site keeps its editable draft (name, body HTML, CSS, JavaScript) separate
// from a published snapshot, so saving a change never alters a live page until
// the owner presses Publish. Published pages are served at /sites/:slug and
// previews at /preview/sites/:id (signed-in owner only).
//
// User-authored HTML, CSS and JavaScript only ever run inside a sandboxed
// document with an opaque origin, no network access and no storage: the CSP
// "sandbox" directive below gives it a unique origin even though the URL is on
// Sable's host, so it cannot read Sable cookies, call the Sable API or frame
// the workspace. Inline styles and scripts are allowed only inside that
// sandbox document, never on Sable's own pages.
import { ApiError, clientIp, json, readJson } from '../lib/http.js'
import { audit, enforceRateLimit, uuid } from '../lib/db.js'
import { optionalUser, randomToken, requireUser } from '../lib/security.js'
import {
  MAX_SITE_FILE_CHARS, MAX_SITE_NAME_CHARS, MAX_SITE_TOTAL_CHARS,
  getTemplate, templateSummaries,
} from '../lib/site-templates.js'
import { PROVIDERS, missingEnv } from '../lib/integrations.js'
import { validRepoName, validRepoPath } from '../lib/github-repos.js'
import { buildSiteFiles, exportSiteToGithub } from '../lib/github-deploy.js'
import { githubAccess, readFromGithub, recordUse } from './repos.js'

export const MAX_SITE_BODY_BYTES = 900_000
const MAX_SITES_PER_USER = 100
const SLUG_PATTERN = /^[A-Za-z0-9_-]{8,32}$/
const ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/

const COMMON_SITE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
}

function sandboxCsp({ preview = false } = {}) {
  return [
    'sandbox allow-scripts allow-forms allow-modals',
    "default-src 'none'",
    "img-src data: blob:",
    "style-src 'unsafe-inline'",
    "script-src 'unsafe-inline'",
    "font-src data:",
    "media-src data: blob:",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    preview ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
  ].join('; ')
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Assemble one complete page from the stored body HTML, CSS and JavaScript. */
export function renderSiteDocument({ name, html, css, js }) {
  const safeCss = String(css ?? '').replace(/<\/style/gi, '<\\/style')
  const safeJs = String(js ?? '').replace(/<\/script/gi, '<\\/script')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(name || 'Sable site')}</title>
<style>${safeCss}</style>
</head>
<body>
${String(html ?? '')}
<script>${safeJs}</script>
</body>
</html>`
}

function siteDocumentResponse(site, { preview = false } = {}) {
  return new Response(renderSiteDocument(site), {
    status: 200,
    headers: {
      ...COMMON_SITE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': sandboxCsp({ preview }),
      'X-Frame-Options': preview ? 'SAMEORIGIN' : 'DENY',
    },
  })
}

function plainProblem(message, status) {
  return new Response(message, {
    status,
    headers: { ...COMMON_SITE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

/** Public published page: GET /sites/:slug */
export async function servePublishedSite(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { ...COMMON_SITE_HEADERS, Allow: 'GET, HEAD' } })
  }
  const found = /^\/sites\/([A-Za-z0-9_-]{8,32})\/?$/.exec(url.pathname)
  const slug = found ? found[1] : ''
  if (!slug) return plainProblem('That published site does not exist or has been unpublished.', 404)
  const row = await env.DB.prepare(
    `SELECT published_name, published_html, published_css, published_js
       FROM sites WHERE slug = ? AND published_at IS NOT NULL`,
  ).bind(slug).first()
  if (!row) return plainProblem('That published site does not exist or has been unpublished.', 404)
  const site = { name: row.published_name, html: row.published_html, css: row.published_css, js: row.published_js }
  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers: { ...COMMON_SITE_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': sandboxCsp(), 'X-Frame-Options': 'DENY' } })
  }
  return siteDocumentResponse(site)
}

/** Draft preview for its owner: GET /preview/sites/:id (framed only by Sable itself). */
export async function serveSitePreview(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { ...COMMON_SITE_HEADERS, Allow: 'GET, HEAD' } })
  }
  const found = /^\/preview\/sites\/([^/]+)\/?$/.exec(url.pathname)
  let id = ''
  try { id = found ? decodeURIComponent(found[1]) : '' } catch { id = '' }
  if (!ID_PATTERN.test(id)) return plainProblem('That site does not exist.', 404)
  const user = await optionalUser({ request, env })
  if (!user) return plainProblem('Sign in to preview this site.', 401)
  const row = await env.DB.prepare(
    'SELECT name, html, css, js FROM sites WHERE id = ? AND user_id = ?',
  ).bind(id, user.id).first()
  if (!row) return plainProblem('That site does not exist or was deleted.', 404)
  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers: { ...COMMON_SITE_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': sandboxCsp({ preview: true }), 'X-Frame-Options': 'SAMEORIGIN' } })
  }
  return siteDocumentResponse(row, { preview: true })
}

/* -------------------------------- API helpers ------------------------------ */

function cleanName(value, fallback = null) {
  if (value === undefined || value === null) {
    if (fallback !== null) return fallback
    throw new ApiError(400, 'Give the site a name.')
  }
  if (typeof value !== 'string') throw new ApiError(400, 'The site name must be text.')
  const name = value.replace(/\s+/g, ' ').trim()
  if (!name) {
    if (fallback !== null) return fallback
    throw new ApiError(400, 'Give the site a name.')
  }
  if (name.length > MAX_SITE_NAME_CHARS) throw new ApiError(400, `Keep the site name to ${MAX_SITE_NAME_CHARS} characters or fewer.`)
  return name
}

function cleanCode(value, label, max = MAX_SITE_FILE_CHARS) {
  if (typeof value !== 'string') throw new ApiError(400, `The ${label} must be text.`)
  if (value.length > max) {
    throw new ApiError(400, `The ${label} can be at most ${max.toLocaleString('en-US')} characters.`)
  }
  return value
}

function mapSite(row) {
  const published = !!row.slug && row.published_at !== null && row.published_at !== undefined
  const changed = published && (
    row.html !== row.published_html
    || row.css !== row.published_css
    || row.js !== row.published_js
    || row.name !== row.published_name
  )
  return {
    id: row.id,
    name: row.name,
    html: row.html,
    css: row.css,
    js: row.js,
    template: row.template,
    status: published ? 'published' : 'draft',
    slug: published ? row.slug : null,
    url: published ? `/sites/${row.slug}` : null,
    publishedName: published ? row.published_name : null,
    publishedAt: published ? row.published_at : null,
    hasUnpublishedChanges: changed,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapSummary(row) {
  const full = mapSite(row)
  return {
    id: full.id,
    name: full.name,
    template: full.template,
    status: full.status,
    slug: full.slug,
    url: full.url,
    publishedAt: full.publishedAt,
    hasUnpublishedChanges: full.hasUnpublishedChanges,
    createdAt: full.createdAt,
    updatedAt: full.updatedAt,
  }
}

function mapDeployment(row) {
  return {
    id: row.id,
    siteId: row.site_id,
    siteName: row.site_name,
    repoOwner: row.repo_owner,
    repoName: row.repo_name,
    fullName: `${row.repo_owner}/${row.repo_name}`,
    branch: row.branch,
    path: row.path || '',
    commitSha: row.commit_sha,
    commitUrl: row.commit_url,
    createdAt: row.created_at,
  }
}

async function loadOwnedSite(env, userId, id) {
  if (!ID_PATTERN.test(String(id || ''))) throw new ApiError(404, 'That site does not exist or was deleted.')
  const row = await env.DB.prepare('SELECT * FROM sites WHERE id = ? AND user_id = ?').bind(id, userId).first()
  if (!row) throw new ApiError(404, 'That site does not exist or was deleted.')
  return row
}

async function freshSlug(env) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const slug = randomToken(9)
    if (!SLUG_PATTERN.test(slug)) continue
    const taken = await env.DB.prepare('SELECT 1 AS n FROM sites WHERE slug = ?').bind(slug).first()
    if (!taken) return slug
  }
  throw new ApiError(503, 'A public address could not be reserved right now. Try again in a moment.')
}

/* --------------------------------- Routes --------------------------------- */

export function registerSiteRoutes(router) {
  router.get('/api/sites/templates', async (ctx) => {
    await requireUser(ctx)
    return json({ templates: templateSummaries() })
  })

  router.get('/api/sites', async (ctx) => {
    const user = await requireUser(ctx)
    const { results } = await ctx.env.DB.prepare(
      'SELECT * FROM sites WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100',
    ).bind(user.id).all()
    return json({ sites: results.map(mapSummary) })
  })

  router.post('/api/sites', async (ctx) => {
    const user = await requireUser(ctx)
    await enforceRateLimit(ctx.env, `sites:create:${user.id}`, 30, 600, 'Sites were created too often. Wait a few minutes, then try again.')
    const body = await readJson(ctx.request, MAX_SITE_BODY_BYTES)
    const templateId = body.template === undefined ? 'blank' : body.template
    const template = typeof templateId === 'string' ? getTemplate(templateId) : null
    if (!template) throw new ApiError(400, 'Pick one of the starter templates.', { code: 'unknown_template' })
    const name = cleanName(body.name, template.defaultName)

    const count = await ctx.env.DB.prepare('SELECT COUNT(*) AS n FROM sites WHERE user_id = ?').bind(user.id).first()
    if ((count?.n || 0) >= MAX_SITES_PER_USER) {
      throw new ApiError(409, `You can keep up to ${MAX_SITES_PER_USER} sites. Delete one you no longer need first.`, { code: 'site_limit' })
    }

    const id = uuid()
    const now = Date.now()
    await ctx.env.DB.prepare(
      `INSERT INTO sites (id, user_id, name, html, css, js, template, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, user.id, name, template.html, template.css, template.js, template.id, now, now).run()
    await audit(ctx.env, { userId: user.id, action: 'site.created', detail: `${name} (${template.id})`, ip: clientIp(ctx.request) })
    const row = await ctx.env.DB.prepare('SELECT * FROM sites WHERE id = ?').bind(id).first()
    return json({ site: mapSite(row) }, 201)
  })

  router.get('/api/sites/:id', async (ctx) => {
    const user = await requireUser(ctx)
    const row = await loadOwnedSite(ctx.env, user.id, ctx.params.id)
    return json({ site: mapSite(row) })
  })

  router.put('/api/sites/:id', async (ctx) => {
    const user = await requireUser(ctx)
    await enforceRateLimit(ctx.env, `sites:write:${user.id}`, 300, 600, 'Sites were saved too often. Wait a minute, then try again.')
    const row = await loadOwnedSite(ctx.env, user.id, ctx.params.id)
    const body = await readJson(ctx.request, MAX_SITE_BODY_BYTES)
    const name = cleanName(body.name)
    const html = cleanCode(body.html, 'HTML')
    const css = cleanCode(body.css, 'CSS')
    const js = cleanCode(body.js, 'JavaScript')
    const total = html.length + css.length + js.length
    if (total > MAX_SITE_TOTAL_CHARS) {
      throw new ApiError(400, `A site can hold at most ${MAX_SITE_TOTAL_CHARS.toLocaleString('en-US')} characters across its three files. Shorten the code, or split it into two sites.`)
    }
    const now = Math.max(Date.now(), (row.updated_at || 0) + 1)
    await ctx.env.DB.prepare(
      'UPDATE sites SET name = ?, html = ?, css = ?, js = ?, updated_at = ? WHERE id = ? AND user_id = ?',
    ).bind(name, html, css, js, now, row.id, user.id).run()
    const updated = await ctx.env.DB.prepare('SELECT * FROM sites WHERE id = ?').bind(row.id).first()
    return json({ site: mapSite(updated) })
  })

  router.post('/api/sites/:id/publish', async (ctx) => {
    const user = await requireUser(ctx)
    await enforceRateLimit(ctx.env, `sites:publish:${user.id}`, 60, 600, 'Sites were published too often. Wait a few minutes, then try again.')
    const row = await loadOwnedSite(ctx.env, user.id, ctx.params.id)
    const now = Date.now()
    const slug = row.slug || await freshSlug(ctx.env)
    await ctx.env.DB.prepare(
      `UPDATE sites SET slug = ?, published_at = ?, published_name = ?, published_html = ?, published_css = ?, published_js = ?
        WHERE id = ? AND user_id = ?`,
    ).bind(slug, now, row.name, row.html, row.css, row.js, row.id, user.id).run()
    await audit(ctx.env, { userId: user.id, action: 'site.published', detail: `/sites/${slug}`, ip: clientIp(ctx.request) })
    const updated = await ctx.env.DB.prepare('SELECT * FROM sites WHERE id = ?').bind(row.id).first()
    return json({ site: mapSite(updated) })
  })

  router.post('/api/sites/:id/unpublish', async (ctx) => {
    const user = await requireUser(ctx)
    await enforceRateLimit(ctx.env, `sites:publish:${user.id}`, 60, 600, 'Sites were published too often. Wait a few minutes, then try again.')
    const row = await loadOwnedSite(ctx.env, user.id, ctx.params.id)
    if (row.slug) {
      await ctx.env.DB.prepare(
        `UPDATE sites SET slug = NULL, published_at = NULL, published_name = NULL,
           published_html = NULL, published_css = NULL, published_js = NULL
         WHERE id = ? AND user_id = ?`,
      ).bind(row.id, user.id).run()
      await audit(ctx.env, { userId: user.id, action: 'site.unpublished', detail: row.name, ip: clientIp(ctx.request) })
    }
    const updated = await ctx.env.DB.prepare('SELECT * FROM sites WHERE id = ?').bind(row.id).first()
    return json({ site: mapSite(updated) })
  })

  /**
   * Export the saved draft to a public GitHub repository as one commit on its
   * default branch. This is the only route that writes to GitHub: the owner
   * presses "Export to GitHub" in the builder, picks one of their public
   * repositories and (optionally) a folder. Sable never deletes or rolls back
   * anything on GitHub, so removing a site here leaves its commits in place.
   */
  router.post('/api/sites/:id/deploy', async (ctx) => {
    const user = await requireUser(ctx)
    const row = await loadOwnedSite(ctx.env, user.id, ctx.params.id)
    const body = await readJson(ctx.request, 4096)

    // Validate the target first: a malformed repository or folder is refused
    // without touching GitHub and without using up the export allowance.
    const repoText = typeof body.repo === 'string' ? body.repo.trim() : ''
    const parts = repoText.split('/')
    if (parts.length !== 2 || !validRepoName(parts[0]) || !validRepoName(parts[1])) {
      throw new ApiError(400, 'Pick a repository as owner/name.', { code: 'invalid_repo' })
    }
    const [owner, repo] = parts
    if (body.path !== undefined && body.path !== null && typeof body.path !== 'string') {
      throw new ApiError(400, 'The folder path is not valid.', { code: 'invalid_path' })
    }
    const path = typeof body.path === 'string' ? body.path.trim() : ''
    if (!validRepoPath(path, { allowRoot: true })) {
      throw new ApiError(400, 'The folder path is not valid. Use folder names separated by single slashes, with no “.” or “..”.', { code: 'invalid_path' })
    }

    await enforceRateLimit(ctx.env, `sites:deploy:${user.id}`, 20, 600, 'Sites were exported too often. Wait a few minutes, then try again.')
    const access = await githubAccess(ctx)
    const files = buildSiteFiles(row)
    const result = await readFromGithub(() => exportSiteToGithub(access.accessToken, owner, repo, {
      folder: path,
      files,
      message: `Export ${row.name} from Sable`,
    }))

    const id = uuid()
    const now = Date.now()
    await ctx.env.DB.prepare(
      `INSERT INTO deployments (id, user_id, site_id, site_name, repo_owner, repo_name, branch, path, commit_sha, commit_url, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id, user.id, row.id, row.name, result.owner, result.repo, result.branch, result.path,
      result.commitSha, result.commitUrl, now,
    ).run()
    await recordUse(
      ctx, user, access.row, 'site.deployed',
      `${row.name} → ${result.fullName}${result.path ? `/${result.path}` : ''} @ ${result.branch} (${result.commitSha.slice(0, 7)})`,
    )
    const deployment = await ctx.env.DB.prepare('SELECT * FROM deployments WHERE id = ?').bind(id).first()
    return json({ deployment: mapDeployment(deployment), site: mapSite(row) }, 201)
  })

  /** The signed-in person's exports, newest first, plus the GitHub status the page shows. */
  router.get('/api/deployments', async (ctx) => {
    const user = await requireUser(ctx)
    const { results } = await ctx.env.DB.prepare(
      'SELECT * FROM deployments WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100',
    ).bind(user.id).all()
    const github = PROVIDERS.github
    const missing = missingEnv(ctx.env, github)
    let connected = false
    if (!missing.length) {
      const row = await ctx.env.DB.prepare('SELECT 1 AS n FROM integrations WHERE user_id = ? AND provider = ?')
        .bind(user.id, github.key).first()
      connected = !!row
    }
    return json({
      deployments: results.map(mapDeployment),
      github: { configured: missing.length === 0, connected, missing },
    })
  })

  router.delete('/api/sites/:id', async (ctx) => {
    const user = await requireUser(ctx)
    await enforceRateLimit(ctx.env, `sites:delete:${user.id}`, 60, 600, 'Sites were deleted too often. Wait a few minutes, then try again.')
    const row = await loadOwnedSite(ctx.env, user.id, ctx.params.id)
    // Deleting a site forgets its export history here; the commits already
    // pushed to GitHub are untouched — Sable never deletes from a repository.
    await ctx.env.DB.batch([
      ctx.env.DB.prepare('DELETE FROM deployments WHERE site_id = ? AND user_id = ?').bind(row.id, user.id),
      ctx.env.DB.prepare('DELETE FROM sites WHERE id = ? AND user_id = ?').bind(row.id, user.id),
    ])
    await audit(ctx.env, { userId: user.id, action: 'site.deleted', detail: row.name, ip: clientIp(ctx.request) })
    return json({ ok: true })
  })
}
