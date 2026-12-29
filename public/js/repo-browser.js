// GitHub repository browser for the Sable Code workbench.
//
// Lets a signed-in person browse their public GitHub repositories, open
// folders and compare one text file with their scratchpad. Nothing is fetched
// until the browser is opened, one folder or file is requested at a time, and
// only the file the person picks is handed to the workbench (as a diff they
// still have to apply). The API client is injected so tests can run offline.
import { h, icon } from './ui.js'
import { api } from './api.js'

// Mirrors the server's MAX_FILE_BYTES in lib/github-repos.js; files above it
// are shown as too large instead of being requested.
export const MAX_IMPORT_BYTES = 200_000

const defaultClient = {
  listRepos: () => api('/api/repos'),
  listTree: (owner, repo, path = '') => api(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tree?path=${encodeURIComponent(path)}`),
  getFile: (owner, repo, path) => api(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/file?path=${encodeURIComponent(path)}`),
}

export function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function formatRepoDate(ms) {
  if (!Number.isFinite(ms)) return ''
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return ''
  return date.toISOString().slice(0, 10)
}

/**
 * Build the repository browser panel.
 *
 * options.client  { listRepos(), listTree(owner, repo, path), getFile(owner, repo, path) }
 *                 (default: the real API under /api/repos)
 * options.onPick  (file) => called with { fullName, owner, repo, path, name, size, ref, text, truncated }
 * options.onClose () => called whenever the panel closes (including on pick)
 */
export function createRepoBrowser({ client = null, onPick = () => {}, onClose = () => {} } = {}) {
  const apiClient = client || defaultClient
  let open = false
  let repos = null
  let repo = null // { fullName, owner, name }
  let folder = ''
  let entries = []
  let requestId = 0

  const titleEl = h('span', { class: 'wb-repos-title' }, 'GitHub repositories')
  const subEl = h('span', { class: 'wb-repos-sub' }, 'Public repositories · read-only')
  const closeBtn = h('button', {
    type: 'button', class: 'btn btn-ghost btn-sm wb-repos-close', id: 'wb-repos-close', 'aria-label': 'Close repository browser',
    onClick: () => close(),
  }, icon('x', 14), 'Close')
  const body = h('div', { class: 'wb-repos-body', id: 'wb-repos-body' })
  const el = h('section', { class: 'wb-repos', id: 'wb-repos', 'aria-label': 'GitHub repositories', hidden: true },
    h('div', { class: 'wb-repos-head' },
      h('div', { class: 'wb-repos-heading' }, icon('code', 16), titleEl, subEl),
      closeBtn,
    ),
    body,
  )

  /* --------------------------------- Views --------------------------------- */

  function loadingView(text) {
    body.replaceChildren(h('p', { class: 'wb-repos-loading', role: 'status' }, text))
  }

  function errorView(error, retry) {
    const status = typeof error?.status === 'number' ? error.status : 0
    const code = error?.data?.code || ''
    const message = error?.message || 'GitHub could not be reached. Check your connection and try again.'
    const actions = []
    const connectionProblem = status === 409 && ['not_connected', 'reconnect', 'reauth'].includes(code)
    if (connectionProblem) {
      actions.push(h('a', { href: '/app/integrations', class: 'btn btn-secondary btn-sm', 'data-link': '' }, 'Open Integrations'))
    }
    if (typeof retry === 'function') {
      actions.push(h('button', { type: 'button', class: 'btn btn-ghost btn-sm wb-repos-retry', onClick: retry }, icon('refresh', 14), 'Try again'))
    }
    let hint = ''
    if (status === 503 || code === 'not_configured') {
      hint = 'Repository browsing is not set up on this deployment yet, so nothing was loaded from GitHub.'
    } else if (connectionProblem) {
      hint = 'GitHub reads only work while your GitHub connection is active.'
    } else if (status === 429) {
      hint = 'Nothing was changed. Wait a moment before trying again.'
    }
    body.replaceChildren(h('div', { class: 'wb-repos-error', role: 'alert' },
      h('div', { class: 'wb-repos-error-head' }, icon('alert', 16), h('span', null, 'Could not load from GitHub')),
      h('p', { class: 'wb-repos-error-msg' }, message),
      hint ? h('p', { class: 'wb-repos-error-hint' }, hint) : null,
      actions.length ? h('div', { class: 'wb-repos-error-actions' }, ...actions) : null,
    ))
  }

  function renderRepos() {
    repo = null
    folder = ''
    const list = repos || []
    const head = h('div', { class: 'wb-repos-bar' },
      h('p', { class: 'wb-repos-intro' }, 'Public repositories from your connected GitHub account. Pick one to browse its files. Sable reads a file only when you pick it, and never changes anything on GitHub.'),
      h('button', {
        type: 'button', class: 'btn btn-ghost btn-sm wb-repos-refresh', id: 'wb-repos-refresh',
        onClick: () => loadRepos(),
      }, icon('refresh', 14), 'Refresh'),
    )
    if (list.length === 0) {
      body.replaceChildren(head, h('p', { class: 'wb-repos-empty' }, 'No public repositories were found for this GitHub account.'))
      return
    }
    const items = list.map((item) => {
      const meta = [
        item.language || '',
        Number.isFinite(item.stars) ? `★ ${item.stars}` : '',
        item.updatedAt ? `updated ${formatRepoDate(item.updatedAt)}` : '',
      ].filter(Boolean).join(' · ')
      return h('li', null,
        h('button', {
          type: 'button', class: 'repo-item', 'data-repo': item.fullName,
          onClick: () => openRepo(item),
        },
          h('span', { class: 'repo-item-icon' }, icon('folder', 16)),
          h('span', { class: 'repo-item-main' },
            h('span', { class: 'repo-item-name' }, item.fullName),
            item.description ? h('span', { class: 'repo-item-desc' }, item.description) : null,
          ),
          meta ? h('span', { class: 'repo-item-meta' }, meta) : null,
        ),
      )
    })
    body.replaceChildren(head, h('ul', { class: 'repo-list' }, ...items))
  }

  function renderTree() {
    const crumbs = [h('button', { type: 'button', class: 'repo-crumb', 'data-crumb': '', onClick: () => loadFolder('') }, repo.fullName)]
    let prefix = ''
    folder.split('/').filter(Boolean).forEach((segment, index, segments) => {
      prefix = prefix ? `${prefix}/${segment}` : segment
      const target = prefix
      crumbs.push(h('span', { class: 'repo-crumb-sep', 'aria-hidden': 'true' }, '/'))
      if (index === segments.length - 1) crumbs.push(h('span', { class: 'repo-crumb repo-crumb-current', 'aria-current': 'page' }, segment))
      else crumbs.push(h('button', { type: 'button', class: 'repo-crumb', 'data-crumb': target, onClick: () => loadFolder(target) }, segment))
    })

    const back = h('button', {
      type: 'button', class: 'btn btn-ghost btn-sm wb-repos-back', id: 'wb-repos-back',
      onClick: () => (folder ? loadFolder(folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '') : backToRepos()),
    }, icon('arrowleft', 14), folder ? 'Up one folder' : 'All repositories')

    const head = h('div', { class: 'wb-repos-bar' },
      back,
      h('nav', { class: 'repo-crumbs', 'aria-label': 'Folder path' }, ...crumbs),
      h('button', {
        type: 'button', class: 'btn btn-ghost btn-sm wb-repos-refresh', id: 'wb-repos-refresh',
        onClick: () => loadFolder(folder),
      }, icon('refresh', 14), 'Refresh'),
    )

    if (entries.length === 0) {
      body.replaceChildren(head, h('p', { class: 'wb-repos-empty' }, 'This folder is empty.'))
      return
    }
    const items = entries.map((entry) => {
      if (entry.type === 'dir') {
        return h('li', null,
          h('button', {
            type: 'button', class: 'repo-entry repo-dir', 'data-path': entry.path,
            onClick: () => loadFolder(entry.path),
          },
            h('span', { class: 'repo-entry-icon' }, icon('folder', 16)),
            h('span', { class: 'repo-entry-name' }, entry.name),
            h('span', { class: 'repo-entry-meta' }, 'Folder'),
            h('span', { class: 'repo-entry-go', 'aria-hidden': 'true' }, icon('chevronright', 14)),
          ),
        )
      }
      const tooLarge = Number.isFinite(entry.size) && entry.size > MAX_IMPORT_BYTES
      const meta = [formatSize(entry.size), tooLarge ? 'too large to import' : ''].filter(Boolean).join(' · ')
      return h('li', null,
        h('button', {
          type: 'button', class: 'repo-entry repo-file', 'data-path': entry.path,
          disabled: tooLarge,
          title: tooLarge ? `Files larger than ${MAX_IMPORT_BYTES / 1000} KB cannot be imported.` : `Compare ${entry.name} with your scratchpad`,
          onClick: () => pickFile(entry),
        },
          h('span', { class: 'repo-entry-icon' }, icon('file', 16)),
          h('span', { class: 'repo-entry-name' }, entry.name),
          meta ? h('span', { class: 'repo-entry-meta' }, meta) : null,
        ),
      )
    })
    body.replaceChildren(head, h('ul', { class: 'repo-list repo-tree' }, ...items))
  }

  /* -------------------------------- Actions -------------------------------- */

  function isCurrent(ticket) {
    return ticket === requestId && open
  }

  function backToRepos() {
    if (repos) renderRepos()
    else loadRepos()
  }

  async function loadRepos() {
    const ticket = ++requestId
    loadingView('Loading your public repositories from GitHub…')
    try {
      const data = await apiClient.listRepos()
      if (!isCurrent(ticket)) return
      repos = Array.isArray(data?.repositories) ? data.repositories : []
      renderRepos()
    } catch (error) {
      if (!isCurrent(ticket)) return
      errorView(error, () => loadRepos())
    }
  }

  function openRepo(item) {
    repo = { fullName: item.fullName, owner: item.owner, name: item.name }
    loadFolder('')
  }

  async function loadFolder(path) {
    if (!repo) return
    const ticket = ++requestId
    folder = String(path ?? '')
    loadingView(folder ? `Loading ${folder}…` : `Loading ${repo.fullName}…`)
    try {
      const data = await apiClient.listTree(repo.owner, repo.name, folder)
      if (!isCurrent(ticket)) return
      if (typeof data?.path === 'string') folder = data.path
      entries = Array.isArray(data?.entries) ? data.entries : []
      renderTree()
    } catch (error) {
      if (!isCurrent(ticket)) return
      const retryPath = folder
      errorView(error, () => loadFolder(retryPath))
    }
  }

  async function pickFile(entry) {
    if (!repo) return
    const ticket = ++requestId
    loadingView(`Loading ${entry.name}…`)
    try {
      const data = await apiClient.getFile(repo.owner, repo.name, entry.path)
      if (!isCurrent(ticket)) return
      if (!data || typeof data.file?.text !== 'string') {
        errorView(new Error('GitHub sent a reply Sable could not read.'), () => pickFile(entry))
        return
      }
      // Closing first invalidates this request and tells the workbench the
      // browser is no longer open; then the file goes to the diff panel.
      close()
      onPick(data.file)
    } catch (error) {
      if (!isCurrent(ticket)) return
      errorView(error, () => pickFile(entry))
    }
  }

  /* -------------------------------- Public --------------------------------- */

  function openPanel() {
    open = true
    el.hidden = false
    // The list is reloaded every time the panel opens so a newly connected
    // account or a new repository shows up without a page reload.
    loadRepos()
  }

  function close() {
    const wasOpen = open
    open = false
    requestId += 1
    el.hidden = true
    if (wasOpen) onClose()
  }

  function toggle() {
    if (open) close()
    else openPanel()
  }

  function reset() {
    open = false
    requestId += 1
    repos = null
    repo = null
    folder = ''
    entries = []
    el.hidden = true
    body.replaceChildren()
  }

  return {
    el,
    open: openPanel,
    close,
    toggle,
    isOpen: () => open,
    reset,
    reload: () => (open ? loadRepos() : undefined),
    elements: { el, body, closeBtn, titleEl, subEl },
  }
}
