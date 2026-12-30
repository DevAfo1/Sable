// GitHub repository browsing helpers for the Sable Code workbench import flow.
//
// Calls to the GitHub REST API using the connected person's OAuth token. The
// browsing helpers below are read-only: only public repositories are listed or
// read, only text files are returned, and every file is capped in bytes and
// characters. No file content is ever logged or audited. The request helper is
// exported so lib/github-deploy.js can make the explicit, user-pressed writes
// that export a site (see that file).
import { IntegrationError } from './integrations.js'

export const MAX_FILE_BYTES = 200_000
export const MAX_IMPORT_CHARS = 100_000
const MAX_ENTRIES = 1000
const API = 'https://api.github.com'
const GITHUB_HEADERS = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }

/* ------------------------------- Validation ------------------------------- */

const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/

/** A GitHub owner or repository name: letters, digits, dot, dash, underscore. */
export function validRepoName(value) {
  return typeof value === 'string' && NAME_RE.test(value) && value !== '.' && value !== '..'
}

/**
 * A repository-relative folder or file path: slash-separated segments with no
 * empty, "." or ".." segments, no backslashes, no control characters and no
 * leading or trailing slash. Empty paths (the repository root) are allowed
 * only when allowRoot is true.
 */
export function validRepoPath(value, { allowRoot = false } = {}) {
  if (typeof value !== 'string' || value.length > 1000) return false
  if (value.length === 0) return allowRoot
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return false
  return value.split('/').every((part) => part.length > 0 && part.length <= 255 && part !== '.' && part !== '..')
}

/** A branch or tag name, e.g. "main" or "release/1.2" (not starting with "-"). */
export function validRepoRef(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) return false
  if (value.startsWith('-') || value.startsWith('/') || value.endsWith('/') || value.endsWith('.') || value.endsWith('.lock')) return false
  if (value.includes('..') || value.includes('//') || value.includes('@{')) return false
  if (/[\u0000-\u0020\u007f~^:?*[\\]/.test(value)) return false
  return true
}

/* ------------------------------- GitHub reads ------------------------------ */

function unreadable() {
  return new IntegrationError('GitHub sent a reply Sable could not read.', 'provider_error')
}

/**
 * One request against the GitHub REST API (GET unless told otherwise). Maps
 * GitHub's failures onto IntegrationError codes the routes translate into
 * statuses: unreachable, reauth, upstream_rate_limited, not_found, empty,
 * conflict, provider_error. `write: true` is for the export flow only, where a
 * 403 is more likely to mean the token lacks write permission than that it
 * expired, and a 422 means the branch moved or the rule set refused the push.
 */
export async function githubRequest(url, accessToken, { method = 'GET', body, write = false } = {}) {
  let response
  try {
    const init = {
      method,
      headers: { Authorization: `Bearer ${accessToken}`, ...GITHUB_HEADERS },
      signal: AbortSignal.timeout(12_000),
    }
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
    response = await fetch(url, init)
  } catch {
    throw new IntegrationError('GitHub could not be reached from this deployment. Try again in a moment.', 'unreachable')
  }
  const text = await response.text()
  let data = null
  if (text) {
    try { data = JSON.parse(text) } catch { data = null }
  }
  if (response.ok) return data

  const message = typeof data?.message === 'string' ? data.message : ''
  if (response.status === 401) {
    throw new IntegrationError('GitHub refused the request. The connection may have been revoked or the permission removed — disconnect and connect it again.', 'reauth')
  }
  if (response.status === 403 || response.status === 429) {
    const remaining = response.headers.get('x-ratelimit-remaining')
    if (response.status === 429 || remaining === '0' || /rate limit|abuse/i.test(message)) {
      throw new IntegrationError('GitHub’s request limit was reached. Try again in a few minutes.', 'upstream_rate_limited')
    }
    if (write) {
      throw new IntegrationError('GitHub refused the push. The connection may have been revoked, or it may not allow writing to this repository — disconnect and connect GitHub again on the Integrations page.', 'reauth')
    }
    throw new IntegrationError('GitHub refused the request. The connection may have been revoked or the permission removed — disconnect and connect it again.', 'reauth')
  }
  if (response.status === 404 || response.status === 409) {
    if (/empty/i.test(message)) throw new IntegrationError('That repository is empty on GitHub. Pick another repository.', 'empty')
    if (response.status === 404) throw new IntegrationError('That repository or path was not found on GitHub. It may be private, renamed or deleted.', 'not_found')
  }
  if (response.status === 422 && write) {
    throw new IntegrationError('GitHub would not accept the commit. The branch may have moved while you were editing, or a branch rule blocked the push. Reload and export again.', 'conflict')
  }
  throw new IntegrationError(`GitHub answered with an error (${response.status}). Try again in a moment.`, 'provider_error')
}

function contentsUrl(owner, repo, path, ref) {
  const encodedPath = path ? `/${path.split('/').map(encodeURIComponent).join('/')}` : ''
  const query = ref ? `?ref=${encodeURIComponent(ref)}` : ''
  return `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents${encodedPath}${query}`
}

/** Repository metadata, only to confirm the repository is public. */
async function repoMeta(accessToken, owner, repo) {
  const meta = await githubRequest(`${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, accessToken)
  if (!meta || typeof meta !== 'object') throw unreadable()
  if (meta.private === true) throw new IntegrationError('Sable only browses public repositories.', 'private_repo')
  return {
    owner,
    repo,
    fullName: typeof meta.full_name === 'string' ? meta.full_name : `${owner}/${repo}`,
    defaultBranch: typeof meta.default_branch === 'string' ? meta.default_branch : null,
  }
}

function updatedMs(value) {
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : null
}

/** The signed-in person's public repositories, most recently pushed first. */
export async function listRepositories(accessToken) {
  const url = `${API}/user/repos?sort=pushed&per_page=100&affiliation=owner,collaborator,organization_member&visibility=public`
  const data = await githubRequest(url, accessToken)
  if (!Array.isArray(data)) throw unreadable()
  const repositories = []
  for (const repo of data) {
    if (!repo || typeof repo !== 'object' || repo.private === true) continue
    if (typeof repo.full_name !== 'string') continue
    const [owner, name] = repo.full_name.split('/')
    if (!validRepoName(owner) || !validRepoName(name)) continue
    repositories.push({
      fullName: repo.full_name,
      name,
      owner,
      description: typeof repo.description === 'string' ? repo.description.slice(0, 300) : '',
      language: typeof repo.language === 'string' ? repo.language : '',
      stars: Number.isFinite(repo.stargazers_count) ? repo.stargazers_count : 0,
      updatedAt: updatedMs(repo.updated_at),
      defaultBranch: typeof repo.default_branch === 'string' ? repo.default_branch : null,
    })
    if (repositories.length >= 100) break
  }
  return repositories
}

/**
 * List one folder of a public repository. Folders come first, then files, each
 * sorted by name. Symbolic links and submodules are left out.
 */
export async function listTree(accessToken, owner, repo, { path = '', ref = '' } = {}) {
  const meta = await repoMeta(accessToken, owner, repo)
  const data = await githubRequest(contentsUrl(owner, repo, path, ref), accessToken)
  if (!Array.isArray(data)) {
    throw new IntegrationError('That path is a file, not a folder. Pick the file to import it.', 'not_a_directory')
  }
  const entries = data
    .filter((entry) => entry && (entry.type === 'dir' || entry.type === 'file') && typeof entry.name === 'string' && typeof entry.path === 'string')
    .slice(0, MAX_ENTRIES)
    .map((entry) => ({
      name: entry.name,
      path: entry.path,
      type: entry.type,
      size: entry.type === 'file' && Number.isFinite(entry.size) ? entry.size : null,
    }))
    .sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
      const an = a.name.toLowerCase()
      const bn = b.name.toLowerCase()
      return an < bn ? -1 : an > bn ? 1 : 0
    })
  return { owner: meta.owner, repo: meta.repo, fullName: meta.fullName, path, ref: ref || meta.defaultBranch || null, entries }
}

function decodeBase64(content) {
  const clean = content.replace(/\s+/g, '')
  if (clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) return null
  let binary
  try { binary = atob(clean) } catch { return null }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function tooLarge() {
  return new IntegrationError(`That file is larger than ${MAX_FILE_BYTES / 1000} KB, which is too big to import here. Pick a smaller text file.`, 'too_large')
}

function notText() {
  return new IntegrationError('That file looks binary, not plain text, so it cannot be imported into the workbench.', 'binary')
}

/**
 * Read one regular text file from a public repository. Refuses folders,
 * symbolic links, submodules, binary files and anything over MAX_FILE_BYTES.
 * Text longer than MAX_IMPORT_CHARS is cut and flagged with truncated: true.
 */
export async function getFile(accessToken, owner, repo, { path, ref = '' } = {}) {
  const meta = await repoMeta(accessToken, owner, repo)
  const data = await githubRequest(contentsUrl(owner, repo, path, ref), accessToken)
  if (Array.isArray(data)) {
    throw new IntegrationError('That path is a folder, not a file. Open it and pick a file inside.', 'is_directory')
  }
  if (!data || typeof data !== 'object') throw unreadable()
  if (data.type === 'symlink' || data.type === 'submodule') {
    throw new IntegrationError('That entry is a symbolic link or submodule, which Sable does not follow. Pick a regular text file.', 'unsupported')
  }
  if (data.type !== 'file') throw new IntegrationError('That entry is not a regular file.', 'unsupported')

  const size = Number.isFinite(data.size) ? data.size : null
  if (size !== null && size > MAX_FILE_BYTES) throw tooLarge()
  // Above about 1 MB GitHub stops sending the content for a file, so a missing
  // base64 body means the file is too large however its size is reported.
  if (data.encoding !== 'base64' || typeof data.content !== 'string') throw tooLarge()
  const bytes = decodeBase64(data.content)
  if (!bytes) throw unreadable()
  if (bytes.length > MAX_FILE_BYTES) throw tooLarge()
  if (bytes.includes(0)) throw notText()

  let text
  try {
    // TextDecoder strips a UTF-8 byte order mark; fatal mode rejects invalid UTF-8 as binary.
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw notText()
  }
  let truncated = false
  if (text.length > MAX_IMPORT_CHARS) {
    text = text.slice(0, MAX_IMPORT_CHARS)
    // Do not leave half of a surrogate pair at the cut.
    const last = text.charCodeAt(text.length - 1)
    if (last >= 0xd800 && last <= 0xdbff) text = text.slice(0, -1)
    truncated = true
  }

  return {
    owner: meta.owner,
    repo: meta.repo,
    fullName: meta.fullName,
    path: typeof data.path === 'string' ? data.path : path,
    name: typeof data.name === 'string' ? data.name : path.split('/').pop(),
    size,
    ref: ref || meta.defaultBranch || null,
    text,
    truncated,
  }
}
