// Export a Sable-built site to a public GitHub repository as one commit.
//
// Nothing here runs on its own: the owner presses "Export to GitHub" in the
// builder, the server builds three files from the saved draft (index.html,
// styles.css, app.js), and this module writes them with the connected GitHub
// account's OAuth token through GitHub's Git Data API:
//
//   GET  /repos/:owner/:repo                      confirm the repository is public
//   GET  /repos/:owner/:repo/git/ref/heads/:branch  the branch head to build on
//   GET  /repos/:owner/:repo/git/commits/:sha      its tree
//   GET  /repos/:owner/:repo/git/trees/:tree?recursive=1  existing paths, to check for conflicts
//   POST /repos/:owner/:repo/git/blobs             one blob per file
//   POST /repos/:owner/:repo/git/trees             a new tree on top of the existing one
//   POST /repos/:owner/:repo/git/commits           the commit, with the old head as its parent
//   PATCH /repos/:owner/:repo/git/refs/heads/:branch  fast-forward the branch (force: false)
//
// Sable only ever adds one commit on the default branch of a public repository.
// It never creates, merges or deletes branches, never force-pushes, never
// deletes files, and never touches the repository afterwards.
import { IntegrationError } from './integrations.js'
import { githubRequest, validRepoName, validRepoPath, validRepoRef } from './github-repos.js'

const API = 'https://api.github.com'
const encoder = new TextEncoder()

function unreadable() {
  return new IntegrationError('GitHub sent a reply Sable could not read.', 'provider_error')
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function base64Utf8(text) {
  const bytes = encoder.encode(text)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/**
 * The three files an export writes. index.html is a standalone page that links
 * styles.css and app.js with relative paths, so the three work from any folder
 * in a repository (and on GitHub Pages, from a project sub-path).
 */
export function buildSiteFiles({ name, html, css, js }) {
  const title = escapeHtml(name || 'Sable site')
  return {
    'index.html': `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="stylesheet" href="styles.css">
</head>
<body>
${String(html ?? '')}
<script src="app.js"></script>
</body>
</html>
`,
    'styles.css': String(css ?? ''),
    'app.js': String(js ?? ''),
  }
}

function enc(value) {
  return encodeURIComponent(value)
}

function encBranch(branch) {
  return branch.split('/').map(encodeURIComponent).join('/')
}

function joinPath(folder, file) {
  return folder ? `${folder}/${file}` : file
}

/**
 * Push `files` ({ 'index.html': '…', … }) into `folder` of owner/repo as one
 * commit on the repository's default branch. Returns a plain summary for the
 * deployment record. Throws IntegrationError with codes the routes map:
 * private_repo, not_found, empty, reauth, upstream_rate_limited, conflict,
 * too_large, unreachable, provider_error.
 */
export async function exportSiteToGithub(accessToken, owner, repo, { folder = '', files, message }) {
  if (!validRepoName(owner) || !validRepoName(repo)) {
    throw new IntegrationError('That repository name is not valid.', 'not_found')
  }
  if (!validRepoPath(folder, { allowRoot: true })) {
    throw new IntegrationError('That folder path is not valid.', 'provider_error')
  }
  const names = Object.keys(files || {})
  if (!names.length) throw new IntegrationError('There is nothing to export.', 'provider_error')

  const base = `${API}/repos/${enc(owner)}/${enc(repo)}`

  /* 1. Repository metadata: public only, and find the default branch. */
  const meta = await githubRequest(base, accessToken)
  if (!meta || typeof meta !== 'object') throw unreadable()
  if (meta.private === true) {
    throw new IntegrationError('Sable only exports to public repositories. Make this repository public on GitHub, or pick another one.', 'private_repo')
  }
  const branch = typeof meta.default_branch === 'string' && validRepoRef(meta.default_branch) ? meta.default_branch : 'main'
  const fullName = typeof meta.full_name === 'string' ? meta.full_name : `${owner}/${repo}`

  /* 2. The branch head, its commit and its tree. */
  const ref = await githubRequest(`${base}/git/ref/heads/${encBranch(branch)}`, accessToken)
  const headSha = ref && !Array.isArray(ref) && typeof ref.object?.sha === 'string' ? ref.object.sha : null
  if (!headSha) throw unreadable()

  const headCommit = await githubRequest(`${base}/git/commits/${enc(headSha)}`, accessToken)
  const baseTreeSha = typeof headCommit?.tree?.sha === 'string' ? headCommit.tree.sha : null
  if (!baseTreeSha) throw unreadable()

  const tree = await githubRequest(`${base}/git/trees/${enc(baseTreeSha)}?recursive=1`, accessToken)
  if (!tree || !Array.isArray(tree.tree)) throw unreadable()
  if (tree.truncated === true) {
    throw new IntegrationError('This repository has too many files for Sable to check for clashes before exporting. Pick a smaller repository.', 'too_large')
  }

  /* 3. Check the target folder for clashes before writing anything. */
  const targets = names.map((name) => joinPath(folder, name))
  const targetSet = new Set(targets)
  const existingByPath = new Map()
  for (const entry of tree.tree) {
    if (entry && typeof entry.path === 'string') existingByPath.set(entry.path, entry.type)
  }
  const replaced = []
  for (const target of targets) {
    const type = existingByPath.get(target)
    if (type === 'tree') {
      throw new IntegrationError(`There is already a folder at “${target}” in ${fullName}. Pick another folder name.`, 'conflict')
    }
    if (type === 'blob' || type === 'commit') replaced.push(target)
  }
  // A file already sitting where the folder needs to be (e.g. a file named
  // "docs" when exporting to the folder "docs") cannot become a directory.
  const segments = folder ? folder.split('/') : []
  for (let i = 1; i <= segments.length; i += 1) {
    const prefix = segments.slice(0, i).join('/')
    const type = existingByPath.get(prefix)
    if (type && type !== 'tree') {
      throw new IntegrationError(`“${prefix}” is a file in ${fullName}, so it cannot also be a folder. Pick another folder name.`, 'conflict')
    }
  }
  // Symbolic links and submodules at a target path are replaced like files, but
  // anything that is a tree at a target is refused above. Paths under the
  // folder that are not ours are left alone.

  /* 4. One blob per file, then a tree on top of the existing one. */
  const entries = []
  for (const name of names) {
    const content = String(files[name] ?? '')
    const blob = await githubRequest(`${base}/git/blobs`, accessToken, {
      method: 'POST',
      body: { content: base64Utf8(content), encoding: 'base64' },
      write: true,
    })
    if (!blob || typeof blob.sha !== 'string') throw unreadable()
    entries.push({ path: joinPath(folder, name), mode: '100644', type: 'blob', sha: blob.sha })
  }

  const newTree = await githubRequest(`${base}/git/trees`, accessToken, {
    method: 'POST',
    body: { base_tree: baseTreeSha, tree: entries },
    write: true,
  })
  if (!newTree || typeof newTree.sha !== 'string') throw unreadable()

  /* 5. The commit, with the old head as its only parent. */
  const commit = await githubRequest(`${base}/git/commits`, accessToken, {
    method: 'POST',
    body: { message, tree: newTree.sha, parents: [headSha] },
    write: true,
  })
  if (!commit || typeof commit.sha !== 'string') throw unreadable()

  /* 6. Fast-forward the branch. force: false means GitHub refuses if the
   *    branch moved since we read it, and the person can simply try again. */
  await githubRequest(`${base}/git/refs/heads/${encBranch(branch)}`, accessToken, {
    method: 'PATCH',
    body: { sha: commit.sha, force: false },
    write: true,
  })

  const folderPath = folder ? folder.split('/').map(encodeURIComponent).join('/') : ''
  return {
    owner,
    repo,
    fullName,
    branch,
    path: folder,
    commitSha: commit.sha,
    commitUrl: `https://github.com/${enc(owner)}/${enc(repo)}/commit/${commit.sha}`,
    folderUrl: folderPath
      ? `https://github.com/${enc(owner)}/${enc(repo)}/tree/${encBranch(branch)}/${folderPath}`
      : `https://github.com/${enc(owner)}/${enc(repo)}/tree/${encBranch(branch)}`,
    files: targets,
    replaced,
  }
}
