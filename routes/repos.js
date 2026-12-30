// GitHub repository browsing for the Sable Code workbench.
//
// These three read-only routes use the signed-in person's stored GitHub OAuth
// token to list their public repositories, list one folder, or read one text
// file. Nothing is written to GitHub here, file contents are never returned by
// any other route, and the token never leaves the server. The token guard and
// error mapping are exported so the site export route (routes/sites.js) can
// reuse them for its one write path (lib/github-deploy.js).
import { ApiError, clientIp, json } from '../lib/http.js'
import { audit, enforceRateLimit } from '../lib/db.js'
import { requireUser } from '../lib/security.js'
import {
  IntegrationError, PROVIDERS, decryptToken, encryptToken, missingEnv, refreshAccessToken,
} from '../lib/integrations.js'
import {
  getFile, listRepositories, listTree, validRepoName, validRepoPath, validRepoRef,
} from '../lib/github-repos.js'

const GITHUB = PROVIDERS.github

// How each GitHub helper failure is reported to the browser.
const ERROR_MAP = {
  unreachable: [502, 'unreachable'],
  provider_error: [502, 'provider_error'],
  reauth: [409, 'reauth'],
  not_found: [404, 'not_found'],
  empty: [409, 'empty_repo'],
  private_repo: [403, 'private_repo'],
  upstream_rate_limited: [429, 'upstream_rate_limited'],
  too_large: [413, 'too_large'],
  binary: [415, 'binary'],
  is_directory: [400, 'is_directory'],
  not_a_directory: [400, 'not_a_directory'],
  unsupported: [415, 'unsupported'],
  conflict: [409, 'conflict'],
}

/** Turn a GitHub helper's IntegrationError into the ApiError the browser sees. */
export function mapError(error) {
  if (!(error instanceof IntegrationError)) return error
  const [status, code] = ERROR_MAP[error.code] || [502, 'provider_error']
  return new ApiError(status, error.message, { code })
}

/**
 * Shared guard for the repository routes and the site export route: a signed-in
 * person under the repo read rate limit, a configured GitHub integration, and a
 * usable access token (decrypted, and renewed first if it is about to expire).
 * Exported so routes/sites.js can reuse it without duplicating the token logic.
 */
export async function githubAccess(ctx) {
  const user = await requireUser(ctx)
  await enforceRateLimit(ctx.env, `repo:read:${user.id}`, 120, 600, 'Too many GitHub requests. Wait a few minutes and try again.')

  const missing = missingEnv(ctx.env, GITHUB)
  if (missing.length) {
    throw new ApiError(
      503,
      `${GITHUB.name} is not set up on this deployment yet. The operator needs to set ${missing.join(', ')}.`,
      { code: 'not_configured', missing },
    )
  }

  const row = await ctx.env.DB.prepare('SELECT * FROM integrations WHERE user_id = ? AND provider = ?')
    .bind(user.id, GITHUB.key).first()
  if (!row) {
    throw new ApiError(409, 'Connect GitHub on the Integrations page first, then try again.', { code: 'not_connected' })
  }

  let accessToken
  try {
    accessToken = await decryptToken(ctx.env, row.access_enc)
  } catch {
    throw new ApiError(409, 'The stored GitHub connection could not be read, usually because the server’s encryption key changed. Disconnect and connect it again.', { code: 'reconnect' })
  }

  const now = Date.now()
  const expiresSoon = typeof row.expires_at === 'number' && row.expires_at < now + 60_000
  if (expiresSoon) {
    if (!row.refresh_enc) {
      throw new ApiError(409, 'GitHub needs you to approve the connection again before it can be used. Disconnect and connect it again on the Integrations page.', { code: 'reauth' })
    }
    let refreshed
    try {
      const refreshToken = await decryptToken(ctx.env, row.refresh_enc)
      refreshed = await refreshAccessToken(ctx.env, GITHUB, refreshToken)
    } catch (error) {
      if (error instanceof IntegrationError && error.code === 'reauth') {
        throw new ApiError(409, 'GitHub did not renew the connection. Disconnect and connect it again on the Integrations page.', { code: 'reauth' })
      }
      if (error instanceof IntegrationError) {
        throw new ApiError(502, error.message, { code: error.code === 'unreachable' ? 'unreachable' : 'provider_error' })
      }
      throw new ApiError(409, 'The stored GitHub connection could not be renewed. Disconnect and connect it again.', { code: 'reconnect' })
    }
    accessToken = refreshed.accessToken
    const nextAccess = await encryptToken(ctx.env, refreshed.accessToken)
    const nextRefresh = refreshed.refreshToken ? await encryptToken(ctx.env, refreshed.refreshToken) : null
    await ctx.env.DB.prepare(
      `UPDATE integrations
          SET access_enc = ?, refresh_enc = COALESCE(?, refresh_enc), expires_at = ?
        WHERE id = ? AND user_id = ?`,
    ).bind(nextAccess, nextRefresh, refreshed.expiresAt ?? null, row.id, user.id).run()
  }

  return { user, row, accessToken }
}

/** Run a GitHub helper and turn its failures into API errors. */
export async function readFromGithub(fn) {
  try {
    return await fn()
  } catch (error) {
    throw mapError(error)
  }
}

export async function recordUse(ctx, user, row, action, detail) {
  const usedAt = Date.now()
  await ctx.env.DB.prepare('UPDATE integrations SET last_used_at = ? WHERE id = ? AND user_id = ?').bind(usedAt, row.id, user.id).run()
  await audit(ctx.env, { userId: user.id, action, detail, ip: clientIp(ctx.request) })
}

function repoParams(ctx) {
  const { owner, repo } = ctx.params
  if (!validRepoName(owner) || !validRepoName(repo)) {
    throw new ApiError(400, 'That repository name is not valid.', { code: 'invalid_repo' })
  }
  return { owner, repo }
}

export function registerRepoRoutes(router) {
  /** The signed-in person's public GitHub repositories. */
  router.get('/api/repos', async (ctx) => {
    const { user, row, accessToken } = await githubAccess(ctx)
    const repositories = await readFromGithub(() => listRepositories(accessToken))
    await recordUse(ctx, user, row, 'repo.read', null)
    return json({ repositories })
  })

  /** One folder of a public repository (symbolic links and submodules are left out). */
  router.get('/api/repos/:owner/:repo/tree', async (ctx) => {
    const { owner, repo } = repoParams(ctx)
    const path = ctx.url.searchParams.get('path') ?? ''
    const ref = ctx.url.searchParams.get('ref') ?? ''
    if (!validRepoPath(path, { allowRoot: true })) throw new ApiError(400, 'That folder path is not valid.', { code: 'invalid_path' })
    if (ref && !validRepoRef(ref)) throw new ApiError(400, 'That branch or tag name is not valid.', { code: 'invalid_ref' })

    const { user, row, accessToken } = await githubAccess(ctx)
    const listing = await readFromGithub(() => listTree(accessToken, owner, repo, { path, ref }))
    await recordUse(ctx, user, row, 'repo.read', `${owner}/${repo}/${path}`)
    return json(listing)
  })

  /** One text file of a public repository, capped and flagged if truncated. */
  router.get('/api/repos/:owner/:repo/file', async (ctx) => {
    const { owner, repo } = repoParams(ctx)
    const path = ctx.url.searchParams.get('path') ?? ''
    const ref = ctx.url.searchParams.get('ref') ?? ''
    if (!validRepoPath(path)) throw new ApiError(400, 'That file path is not valid.', { code: 'invalid_path' })
    if (ref && !validRepoRef(ref)) throw new ApiError(400, 'That branch or tag name is not valid.', { code: 'invalid_ref' })

    const { user, row, accessToken } = await githubAccess(ctx)
    const file = await readFromGithub(() => getFile(accessToken, owner, repo, { path, ref }))
    await recordUse(ctx, user, row, 'repo.import', `${owner}/${repo}/${path}`)
    return json({ file })
  })
}
