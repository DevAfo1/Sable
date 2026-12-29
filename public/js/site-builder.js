// Site builder: edit a site's HTML, CSS and JavaScript beside a sandboxed
// preview. All persistence goes through the callbacks passed in by the page
// (see public/js/pages/sites.js), so this module is also easy to drive in DOM
// tests with fakes.
import { h, icon, relativeTime } from './ui.js'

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

export function createSiteBuilder({
  site,
  onSave,
  onPublish,
  onUnpublish,
  autoSaveMs = 1200,
  askUnpublish = null,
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

  const el = h('div', { class: 'site-builder', 'data-site-id': saved.id },
    h('div', { class: 'sb-bar' },
      h('div', { class: 'sb-bar-main' },
        h('label', { class: 'sr-only', for: 'sb-name' }, 'Site name'),
        nameInput,
        statusEl,
      ),
      h('div', { class: 'sb-actions' }, saveBtn, previewBtn, publishBtn, unpublishBtn),
    ),
    errorEl,
    liveRow,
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

  function renderLive() {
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

  function scheduleAutoSave() {
    if (!autoSaveMs || destroyed) return
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = null
      if (!destroyed && !sameContent(draft, saved)) save()
    }, autoSaveMs)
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
    },
    save,
    preview,
    publish,
    unpublish,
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
