// Site builder: edit a site's HTML, CSS and JavaScript beside a sandboxed
// preview. All persistence goes through the callbacks passed in by the page
// (see public/js/pages/sites.js), so this module is also easy to drive in DOM
// tests with fakes.
import { h, icon, openModal, relativeTime, toast } from './ui.js'

const FILES = [
  { key: 'html', label: 'index.html', name: 'HTML', hint: 'The body of the page. Styles and scripts are added around it automatically.' },
  { key: 'css', label: 'styles.css', name: 'CSS', hint: 'Styles for the page, placed in the document head.' },
  { key: 'js', label: 'app.js', name: 'JavaScript', hint: 'Runs after the page body. No network, storage or access to Sable.' },
]
const FILE_BY_KEY = Object.fromEntries(FILES.map((file) => [file.key, file]))
const MAX_CHARS = 60_000

function normalize(site) {
  return {
    id: site?.id || '',
    name: typeof site?.name === 'string' ? site.name : '',
    html: typeof site?.html === 'string' ? site.html : '',
    css: typeof site?.css === 'string' ? site.css : '',
    js: typeof site?.js === 'string' ? site.js : '',
    template: site?.template || 'blank',
    status: site?.status === 'published' ? 'published' : 'draft',
    slug: site?.slug || null,
    url: site?.url || null,
    publishedName: site?.publishedName || null,
    publishedAt: site?.publishedAt || null,
    hasUnpublishedChanges: !!site?.hasUnpublishedChanges,
    createdAt: site?.createdAt || null,
    updatedAt: site?.updatedAt || null,
  }
}

function sameContent(a, b) {
  return a.name === b.name && a.html === b.html && a.css === b.css && a.js === b.js
}

const PATH_SEGMENT_RE = /^[^\\\u0000-\u001f\u007f]{1,100}$/

/**
 * Whether a folder path for the GitHub export is acceptable. Returns an empty
 * string when it is fine (an empty path means the repository root), otherwise
 * a plain sentence for the dialog. Mirrors the server's validRepoPath checks.
 */
export function deployPathProblem(value) {
  const path = String(value ?? '').trim()
  if (!path) return ''
  if (path.length > 200) return 'Keep the folder path to 200 characters or fewer.'
  if (path.startsWith('/') || path.endsWith('/')) return 'Do not start or end the folder path with a slash.'
  for (const part of path.split('/')) {
    if (!part) return 'Use single slashes between folder names.'
    if (part === '.' || part === '..') return 'Folder names cannot be “.” or “..”.'
    if (!PATH_SEGMENT_RE.test(part)) return 'Folder names cannot contain backslashes or control characters, and each can be at most 100 characters.'
  }
  return ''
}

function cleanDeployment(value) {
  if (!value || typeof value !== 'object') return null
  if (typeof value.fullName !== 'string' || typeof value.commitUrl !== 'string') return null
  const [owner = '', repo = ''] = value.fullName.split('/')
  return {
    id: typeof value.id === 'string' ? value.id : '',
    siteId: typeof value.siteId === 'string' ? value.siteId : '',
    siteName: typeof value.siteName === 'string' ? value.siteName : '',
    repoOwner: owner,
    repoName: repo,
    fullName: value.fullName,
    branch: typeof value.branch === 'string' ? value.branch : '',
    path: typeof value.path === 'string' ? value.path : '',
    commitSha: typeof value.commitSha === 'string' ? value.commitSha : '',
    commitUrl: value.commitUrl,
    createdAt: Number.isFinite(value.createdAt) ? value.createdAt : 0,
  }
}

export function createSiteBuilder({
  site,
  onSave,
  onPublish,
  onUnpublish,
  autoSaveMs = 1200,
  askUnpublish = null,
  listRepos = null,
  onDeploy = null,
  lastDeployment = null,
}) {
  let saved = normalize(site)
  let draft = { ...saved }
  let active = 'html'
  let revision = 0
  let saveTimer = null
  let savePromise = null
  let busy = null
  let destroyed = false
  let previewCount = 0
  let deployment = cleanDeployment(lastDeployment)
  let exportSeq = 0

  /* ------------------------------ Elements ------------------------------- */

  const nameInput = h('input', {
    id: 'sb-name', class: 'input sb-name', type: 'text', maxlength: '60', autocomplete: 'off',
    value: draft.name, 'aria-label': 'Site name', placeholder: 'Site name',
  })
  const statusEl = h('span', { id: 'sb-status', class: 'sb-status', role: 'status', 'aria-live': 'polite', 'data-state': 'saved' }, 'Saved')
  const saveBtn = h('button', { id: 'sb-save-btn', type: 'button', class: 'btn btn-secondary btn-sm' }, 'Save')
  const previewBtn = h('button', { id: 'sb-preview-btn', type: 'button', class: 'btn btn-secondary btn-sm' }, icon('eye', 15), 'Preview')
  const publishBtn = h('button', { id: 'sb-publish-btn', type: 'button', class: 'btn btn-primary btn-sm' }, icon('arrowup', 15), h('span', { class: 'sb-publish-label' }, 'Publish'))
  const unpublishBtn = h('button', { id: 'sb-unpublish-btn', type: 'button', class: 'btn btn-ghost btn-sm' }, 'Unpublish')
  // Export is only offered when the page passes an onDeploy callback; without
  // one (older callers, DOM tests that do not exercise GitHub) no button shows.
  const exportBtn = onDeploy
    ? h('button', { id: 'sb-export-btn', type: 'button', class: 'btn btn-secondary btn-sm', title: 'Push this site to a public GitHub repository as one commit' }, icon('upload', 15), 'Export to GitHub')
    : null
  const errorEl = h('div', { id: 'sb-error', class: 'form-error sb-error', role: 'alert', hidden: true })

  const hintEl = h('p', { id: 'sb-hint', class: 'sb-hint' })
  const countEl = h('span', { id: 'sb-count', class: 'sb-count' })
  const editorLabel = h('label', { class: 'sr-only', for: 'sb-editor', id: 'sb-editor-label' }, 'index.html code')
  const editor = h('textarea', {
    id: 'sb-editor', class: 'sb-code', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', wrap: 'off',
    'aria-describedby': 'sb-hint', maxlength: String(MAX_CHARS),
  })

  const tabs = FILES.map((file) => h('button', {
    type: 'button', role: 'tab', class: 'sb-tab', id: `sb-tab-${file.key}`, 'aria-controls': 'sb-editor',
    'aria-selected': file.key === active ? 'true' : 'false', tabindex: file.key === active ? '0' : '-1',
    dataset: { file: file.key }, onClick: () => setActive(file.key),
  }, file.label))
  const tablist = h('div', { class: 'sb-tabs', role: 'tablist', 'aria-label': 'Site files' }, ...tabs)
  tablist.addEventListener('keydown', (event) => {
    const index = FILES.findIndex((file) => file.key === active)
    let next = -1
    if (event.key === 'ArrowRight') next = (index + 1) % FILES.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + FILES.length) % FILES.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = FILES.length - 1
    if (next === -1) return
    event.preventDefault()
    setActive(FILES[next].key)
    tabs[next].focus()
  })

  const previewState = h('span', { id: 'sb-preview-state', class: 'sb-preview-state', 'data-state': 'saved' }, 'Preview is up to date.')
  const frame = h('iframe', {
    id: 'sb-frame', class: 'sb-frame', title: 'Site preview', sandbox: 'allow-scripts allow-forms allow-modals',
    referrerpolicy: 'no-referrer',
  })
  frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals')

  const liveRow = h('div', { id: 'sb-live', class: 'sb-live', 'aria-live': 'polite' })
  const exportRow = h('div', { id: 'sb-export', class: 'sb-export', 'aria-live': 'polite', hidden: true })

  const el = h('div', { class: 'site-builder', 'data-site-id': saved.id },
    h('div', { class: 'sb-bar' },
      h('div', { class: 'sb-bar-main' },
        h('label', { class: 'sr-only', for: 'sb-name' }, 'Site name'),
        nameInput,
        statusEl,
      ),
      h('div', { class: 'sb-actions' }, saveBtn, previewBtn, exportBtn, publishBtn, unpublishBtn),
    ),
    errorEl,
    liveRow,
    exportRow,
    h('div', { class: 'sb-grid' },
      h('section', { class: 'sb-pane sb-editor-pane', 'aria-label': 'Code editor' },
        h('div', { class: 'sb-pane-head' }, tablist, countEl),
        editorLabel,
        editor,
        hintEl,
      ),
      h('section', { class: 'sb-pane sb-preview-pane', 'aria-label': 'Preview' },
        h('div', { class: 'sb-pane-head' },
          h('span', { class: 'sb-pane-title' }, icon('monitor', 15), 'Preview'),
          previewState,
        ),
        h('div', { class: 'sb-frame-wrap' }, frame),
        h('p', { class: 'sb-preview-note' }, 'Preview and published pages run in a sandbox with no network access, no storage and no access to Sable.'),
      ),
    ),
  )

  /* ------------------------------- State UI ------------------------------ */

  function setStatus(text, state = 'saved') {
    statusEl.textContent = text
    statusEl.dataset.state = state
  }

  function syncPreviewState() {
    const dirtyNow = !sameContent(draft, saved)
    if (dirtyNow) {
      previewState.textContent = 'Preview shows the last saved version — press Preview to refresh it.'
      previewState.dataset.state = 'pending'
    } else {
      previewState.textContent = 'Preview is up to date.'
      previewState.dataset.state = 'saved'
    }
  }

  function syncEditor() {
    editor.value = draft[active]
    const file = FILE_BY_KEY[active]
    hintEl.textContent = `${file.name} · ${file.hint}`
    editorLabel.textContent = `${file.label} code`
    countEl.textContent = `${editor.value.length.toLocaleString('en-US')} / ${MAX_CHARS.toLocaleString('en-US')} characters`
  }

  function setActive(key) {
    if (!FILE_BY_KEY[key] || key === active) return
    active = key
    for (const tab of tabs) {
      const on = tab.dataset.file === active
      tab.setAttribute('aria-selected', on ? 'true' : 'false')
      tab.tabIndex = on ? 0 : -1
    }
    editor.setAttribute('aria-labelledby', `sb-tab-${active}`)
    syncEditor()
  }

  function renderExport() {
    if (!exportRow) return
    if (!deployment) {
      exportRow.hidden = true
      exportRow.replaceChildren()
      return
    }
    exportRow.hidden = false
    const folder = deployment.path ? `/${deployment.path}` : ''
    const parts = [
      h('span', { class: 'sb-live-badge is-exported' }, icon('upload', 13), 'Exported'),
      h('a', {
        href: deployment.commitUrl, target: '_blank', rel: 'noopener noreferrer', class: 'sb-live-link', id: 'sb-export-link',
      }, `${deployment.fullName}${folder}`, icon('arrow-up-right', 13)),
      h('span', { class: 'sb-live-note' }, `${deployment.branch || 'default branch'} @ ${deployment.commitSha.slice(0, 7) || 'commit'} · ${deployment.createdAt ? relativeTime(deployment.createdAt) : 'just now'}`),
    ]
    if (saved.updatedAt && deployment.createdAt && saved.updatedAt > deployment.createdAt) {
      parts.push(h('span', { class: 'sb-live-pending' }, 'Changes were saved after this export. Export again to push them.'))
    }
    exportRow.replaceChildren(...parts)
  }

  function renderLive() {
    renderExport()
    const published = saved.status === 'published' && saved.url
    unpublishBtn.hidden = !published
    publishBtn.replaceChildren(
      icon('arrowup', 15),
      h('span', { class: 'sb-publish-label' }, published ? (saved.hasUnpublishedChanges ? 'Publish changes' : 'Publish') : 'Publish'),
    )
    if (published) {
      const link = h('a', {
        href: saved.url, target: '_blank', rel: 'noopener noreferrer', class: 'sb-live-link', id: 'sb-live-link',
      }, saved.url, icon('arrow-up-right', 13))
      // replaceChildren turns a null argument into the text "null", so build the list first.
      const parts = [
        h('span', { class: 'sb-live-badge' }, icon('check', 13), 'Live'),
        link,
        h('span', { class: 'sb-live-note' }, saved.publishedAt ? `Published ${relativeTime(saved.publishedAt)}` : 'Published'),
      ]
      if (saved.hasUnpublishedChanges) {
        parts.push(h('span', { class: 'sb-live-pending' }, 'Changes saved here are not live until you press Publish changes.'))
      }
      liveRow.replaceChildren(...parts)
    } else {
      liveRow.replaceChildren(
        h('span', { class: 'sb-live-badge is-draft' }, 'Draft'),
        h('span', { class: 'sb-live-note' }, 'Not published yet. Publishing creates a public link that anyone can open, and you can unpublish it at any time.'),
      )
    }
  }

  function showError(message) {
    errorEl.replaceChildren(icon('alert', 16), h('span', null, message))
    errorEl.hidden = false
  }

  function hideError() {
    errorEl.hidden = true
    errorEl.replaceChildren()
  }

  function reloadPreview() {
    previewCount += 1
    frame.src = `/preview/sites/${encodeURIComponent(saved.id)}?v=${previewCount}`
    previewState.textContent = 'Preview is up to date.'
    previewState.dataset.state = 'saved'
  }

  /* -------------------------------- Saving ------------------------------- */

  // A small timing margin keeps the debounce from firing during a flush that
  // takes longer than expected under load (e.g. a 5 ms wait that takes 28 ms).
  // The guard below also reschedules if a timer fires early.
  const AUTOSAVE_JITTER_MS = 15
  function scheduleAutoSave() {
    if (!autoSaveMs || destroyed) return
    clearTimeout(saveTimer)
    const delay = autoSaveMs + AUTOSAVE_JITTER_MS
    const scheduledAt = Date.now()
    saveTimer = setTimeout(() => {
      const elapsed = Date.now() - scheduledAt
      if (elapsed < delay) {
        // Timer fired early: wait the remainder instead of saving.
        saveTimer = setTimeout(() => {
          saveTimer = null
          if (!destroyed && !sameContent(draft, saved)) save()
        }, delay - elapsed)
        return
      }
      saveTimer = null
      if (!destroyed && !sameContent(draft, saved)) save()
    }, delay)
  }

  function syncDirty() {
    const dirtyNow = !sameContent(draft, saved)
    syncPreviewState()
    renderLive()
    return dirtyNow
  }

  async function performSave() {
    clearTimeout(saveTimer)
    saveTimer = null
    if (sameContent(draft, saved)) {
      syncDirty()
      setStatus('Saved', 'saved')
      return true
    }
    const rev = revision
    const payload = { name: draft.name, html: draft.html, css: draft.css, js: draft.js }
    saveBtn.disabled = true
    setStatus('Saving…', 'pending')
    try {
      const updated = await onSave(payload)
      saved = normalize({ ...saved, ...(updated || {}) })
      if (revision === rev) {
        // No edits arrived during the save, so adopt the server's copy (it trims the name).
        draft = { ...draft, name: saved.name }
        nameInput.value = saved.name
      }
      const stillDirty = syncDirty()
      setStatus(stillDirty ? 'Unsaved changes' : 'Saved', stillDirty ? 'pending' : 'saved')
      if (stillDirty) scheduleAutoSave()
      return true
    } catch (error) {
      setStatus('Not saved — try again', 'error')
      showError(error?.message || 'The site could not be saved. Try again in a moment.')
      syncDirty()
      return false
    } finally {
      saveBtn.disabled = false
      syncPreviewState()
    }
  }

  async function save() {
    if (destroyed) return false
    if (savePromise) { try { await savePromise } catch { /* handled in performSave */ } }
    hideError()
    savePromise = performSave()
    try {
      return await savePromise
    } finally {
      savePromise = null
    }
  }

  async function preview() {
    if (destroyed || busy) return false
    hideError()
    const ok = await save()
    if (!ok) return false
    reloadPreview()
    return true
  }

  async function publish() {
    if (destroyed || busy) return false
    hideError()
    busy = 'publish'
    publishBtn.disabled = true
    try {
      const ok = await save()
      if (!ok) return false
      publishBtn.replaceChildren(h('span', { class: 'sb-publish-label' }, 'Publishing…'))
      const updated = await onPublish()
      saved = normalize({ ...saved, ...(updated || {}) })
      syncDirty()
      setStatus('Published', 'saved')
      reloadPreview()
      return true
    } catch (error) {
      setStatus('Publish failed', 'error')
      showError(error?.message || 'The site could not be published. Try again in a moment.')
      return false
    } finally {
      busy = null
      publishBtn.disabled = false
      renderLive()
    }
  }

  async function unpublish() {
    if (destroyed || busy) return false
    if (askUnpublish) {
      const ok = await askUnpublish()
      if (!ok) return false
    }
    hideError()
    busy = 'unpublish'
    unpublishBtn.disabled = true
    try {
      const updated = await onUnpublish()
      if (!updated) return false
      saved = normalize({ ...saved, ...updated })
      syncDirty()
      setStatus('Unpublished', 'saved')
      reloadPreview()
      return true
    } catch (error) {
      setStatus('Unpublish failed', 'error')
      showError(error?.message || 'The site could not be unpublished. Try again in a moment.')
      return false
    } finally {
      busy = null
      unpublishBtn.disabled = false
      renderLive()
    }
  }

  /* ---------------------------- GitHub export ---------------------------- */

  /**
   * Export dialog: pick one of the person's public GitHub repositories and an
   * optional folder, confirm, and the page pushes the saved draft as one commit
   * through onDeploy({ repo, path }). The dialog loads the repository list
   * fresh each time it opens, so a repository created a minute ago shows up.
   */
  function openExportDialog() {
    if (destroyed || !onDeploy || busy) return null
    exportSeq += 1
    const seq = exportSeq
    let repoList = []
    let loading = true
    let submitting = false

    const repoSelect = h('select', { id: 'sb-export-repo', class: 'input', disabled: true })
    const pathInput = h('input', {
      id: 'sb-export-path', class: 'input', type: 'text', maxlength: '200', autocomplete: 'off',
      spellcheck: 'false', placeholder: 'e.g. my-site', value: deployment?.path || '',
    })
    const dialogError = h('div', { id: 'sb-export-error', class: 'form-error', role: 'alert', hidden: true })
    const summary = h('p', { id: 'sb-export-summary', class: 'hint sb-export-summary' })
    const cancelBtn = h('button', { type: 'button', class: 'btn btn-secondary', id: 'sb-export-cancel' }, 'Cancel')
    const submitBtn = h('button', { type: 'submit', id: 'sb-export-submit', class: 'btn btn-primary', disabled: true },
      icon('upload', 16), h('span', { class: 'sb-export-submit-label' }, 'Push to GitHub'))
    let modal = null

    function showDialogError(message) {
      dialogError.replaceChildren(icon('alert', 16), h('span', null, message))
      dialogError.hidden = false
    }

    function hideDialogError() {
      dialogError.hidden = true
      dialogError.replaceChildren()
    }

    function locked(now) {
      cancelBtn.disabled = now
      submitBtn.disabled = now || loading || !repoSelect.value
    }

    function syncSummary() {
      const repo = repoSelect.value
      const path = pathInput.value.trim()
      if (loading) {
        summary.textContent = 'Loading your public GitHub repositories…'
        return
      }
      if (!repo) {
        summary.textContent = 'Pick a public repository to export to.'
        return
      }
      const folder = path ? `/${path}` : ''
      summary.textContent = `Sable will add one commit to ${repo}${folder} on its default branch with index.html, styles.css and app.js.`
    }

    async function loadRepos() {
      loading = true
      repoList = []
      repoSelect.disabled = true
      repoSelect.replaceChildren(h('option', { value: '' }, 'Loading repositories…'))
      locked(true)
      syncSummary()
      try {
        const list = await listRepos()
        if (destroyed || seq !== exportSeq || !modal?.root.isConnected) return
        repoList = Array.isArray(list)
          ? list.filter((item) => item && typeof item.fullName === 'string' && /^[^/\s]+\/[^/\s]+$/.test(item.fullName))
          : []
        loading = false
        if (!repoList.length) {
          repoSelect.replaceChildren(h('option', { value: '' }, 'No public repositories'))
          showDialogError('No public repositories found on your GitHub account. Create a public repository on GitHub, then open this dialog again.')
          // Cancel must stay usable even though there is nothing to push to.
          locked(false)
          syncSummary()
          return
        }
        repoSelect.replaceChildren(...repoList.map((item) => h('option', { value: item.fullName }, item.fullName)))
        // Default to the repository last exported to, when it is still in the list.
        const previous = deployment && repoList.find((item) => item.fullName === deployment.fullName)
        repoSelect.value = previous ? previous.fullName : repoList[0].fullName
        repoSelect.disabled = false
        locked(false)
        syncSummary()
      } catch (error) {
        if (destroyed || seq !== exportSeq || !modal?.root.isConnected) return
        loading = false
        repoSelect.replaceChildren(h('option', { value: '' }, 'Repositories could not be loaded'))
        showDialogError(error?.message || 'GitHub repositories could not be loaded. Try again in a moment.')
        locked(false)
        syncSummary()
      }
    }

    async function submit() {
      if (submitting || loading) return
      const repo = repoSelect.value
      if (!repo) {
        showDialogError('Pick a public repository first.')
        return
      }
      const path = pathInput.value.trim()
      const problem = deployPathProblem(path)
      if (problem) {
        showDialogError(problem)
        pathInput.focus()
        return
      }
      hideDialogError()
      submitting = true
      locked(true)
      submitBtn.replaceChildren(h('span', { class: 'sb-export-submit-label' }, 'Exporting…'))
      let keepOpen = false
      try {
        // Push what is saved: save pending edits first so the commit matches the editor.
        const savedOk = await save()
        if (!savedOk) {
          keepOpen = true
          showDialogError('The site could not be saved, so nothing was exported. Fix the save error and try again.')
          return
        }
        if (destroyed || seq !== exportSeq) return
        busy = 'export'
        const result = cleanDeployment(await onDeploy({ repo, path }))
        if (!result) {
          keepOpen = true
          showDialogError('GitHub accepted the push, but Sable could not read the reply. Check the repository on GitHub before trying again.')
          return
        }
        deployment = result
        renderExport()
        modal?.close()
        toast(`Exported to ${result.fullName}${result.path ? `/${result.path}` : ''}.`, 'success')
      } catch (error) {
        keepOpen = true
        showDialogError(error?.message || 'The site could not be exported. Try again in a moment.')
      } finally {
        busy = null
        if (keepOpen && !destroyed && seq === exportSeq && modal?.root.isConnected) {
          submitting = false
          submitBtn.replaceChildren(icon('upload', 16), h('span', { class: 'sb-export-submit-label' }, 'Push to GitHub'))
          locked(false)
        }
      }
    }

    const form = h('form', { class: 'sb-export-form', novalidate: true, onSubmit: (event) => { event.preventDefault(); submit() } },
      dialogError,
      h('div', { class: 'field' },
        h('label', { for: 'sb-export-repo' }, 'Public repository'),
        repoSelect,
        h('p', { class: 'hint' }, 'Your public GitHub repositories. Sable never creates a repository or writes to a private one.'),
      ),
      h('div', { class: 'field' },
        h('label', { for: 'sb-export-path' }, 'Folder (optional)'),
        pathInput,
        h('p', { class: 'hint' }, 'Leave empty to export to the repository root, or use folder names separated by single slashes.'),
      ),
      summary,
      h('div', { class: 'sb-export-warning' },
        icon('alert', 15),
        h('span', null, 'This adds one commit to the default branch and replaces any index.html, styles.css and app.js already in that folder. It does not turn on GitHub Pages or any other hosting. Sable never deletes or rolls back commits afterwards.'),
      ),
      h('div', { class: 'sb-export-actions' }, cancelBtn, submitBtn),
    )

    modal = openModal({ title: 'Export to GitHub', content: form })
    cancelBtn.addEventListener('click', () => modal.close())
    repoSelect.addEventListener('change', () => { hideDialogError(); locked(false); syncSummary() })
    pathInput.addEventListener('input', () => { hideDialogError(); syncSummary() })
    loadRepos()
    return modal
  }

  /* -------------------------------- Events ------------------------------- */

  nameInput.addEventListener('input', () => {
    draft.name = nameInput.value
    revision += 1
    if (syncDirty()) setStatus('Unsaved changes', 'pending')
    scheduleAutoSave()
  })

  editor.addEventListener('input', () => {
    draft[active] = editor.value
    revision += 1
    countEl.textContent = `${editor.value.length.toLocaleString('en-US')} / ${MAX_CHARS.toLocaleString('en-US')} characters`
    if (syncDirty()) setStatus('Unsaved changes', 'pending')
    scheduleAutoSave()
  })

  saveBtn.addEventListener('click', () => { save() })
  previewBtn.addEventListener('click', () => { preview() })
  publishBtn.addEventListener('click', () => { publish() })
  unpublishBtn.addEventListener('click', () => { unpublish() })
  if (exportBtn) exportBtn.addEventListener('click', () => { openExportDialog() })

  // A preview iframe that finishes loading simply confirms it is current.
  frame.addEventListener('load', () => {
    if (!sameContent(draft, saved)) return
    previewState.textContent = 'Preview is up to date.'
    previewState.dataset.state = 'saved'
  })

  /* ------------------------------- Initial ------------------------------- */

  editor.setAttribute('aria-labelledby', 'sb-tab-html')
  nameInput.value = draft.name
  setActiveValue('html')
  renderLive()
  syncPreviewState()
  frame.src = `/preview/sites/${encodeURIComponent(saved.id)}?v=0`

  function setActiveValue(key) {
    active = key
    for (const tab of tabs) {
      const on = tab.dataset.file === key
      tab.setAttribute('aria-selected', on ? 'true' : 'false')
      tab.tabIndex = on ? 0 : -1
    }
    syncEditor()
  }

  return {
    el,
    elements: {
      name: nameInput, status: statusEl, save: saveBtn, preview: previewBtn, publish: publishBtn,
      unpublish: unpublishBtn, error: errorEl, live: liveRow, tabs, editor, frame, previewState, hint: hintEl,
      export: exportBtn, exportRow,
    },
    save,
    preview,
    publish,
    unpublish,
    exportGithub: openExportDialog,
    getLastDeployment: () => (deployment ? { ...deployment } : null),
    setActive,
    reloadPreview,
    isDirty: () => !sameContent(draft, saved),
    getDraft: () => ({ ...draft }),
    destroy() {
      destroyed = true
      clearTimeout(saveTimer)
      saveTimer = null
    },
  }
}

/** Exported for the sites page and tests: whether the stored draft matches the published snapshot. */
export function siteHasUnpublishedChanges(site) {
  if (!site || site.status !== 'published') return false
  return !!site.hasUnpublishedChanges
}
