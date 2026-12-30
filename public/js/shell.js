// Authenticated workspace shell: sidebar, top bar, account menu and command palette.
import { api } from './api.js'
import { store, clearStore } from './store.js'
import { h, icon, logo, initials, themeToggleButton, toast, debounce, copyText, openModal, confirmDialog } from './ui.js'
import { navigate } from './router.js'
import { attachSwipe, haptic } from './gestures.js'
import { openExportDialog, transcriptDocument } from './export-dialog.js'

const NAV_ITEMS = [
  { key: 'buffy', label: 'Buffy', href: '/app/buffy', iconName: 'sparkles' },
  { key: 'chat', label: 'Chat', href: '/app/chat', iconName: 'chat' },
  { key: 'code', label: 'Code', href: '/app/code', iconName: 'code' },
  { key: 'sites', label: 'Sites', href: '/app/sites', iconName: 'squares' },
  { key: 'deployments', label: 'Deployments', href: '/app/deployments', iconName: 'upload' },
  { key: 'video', label: 'Video', href: '/app/video', iconName: 'video' },
  { key: 'video-projects', label: 'Video projects', href: '/app/video-projects', iconName: 'video' },
  { key: 'video-studio', label: 'Video studio', href: '/app/video-studio', iconName: 'video' },
  { key: 'images', label: 'Images', href: '/app/images', iconName: 'image' },
  { key: 'projects', label: 'Projects', href: '/app/projects', iconName: 'folder' },
  { key: 'models', label: 'Models', href: '/app/models', iconName: 'cpu' },
  { key: 'integrations', label: 'Integrations', href: '/app/integrations', iconName: 'layers' },
  { key: 'settings', label: 'Settings', href: '/app/settings', iconName: 'settings' },
]

const SURFACE_ICON = { buffy: 'sparkles', chat: 'chat', code: 'code' }
const SURFACE_LABEL = { buffy: 'Buffy', chat: 'Chat', code: 'Sable Code' }

/* --------------------------- Recents (conversations) ---------------------- */
// Each row slides left to reveal Rename / Copy / Delete / More. The same actions
// live in an expanded menu reachable from the hover "…" button, right-click, a
// keyboard ContextMenu press or the touch action button. Mouse drags only start
// on the row's link, so selecting text elsewhere is never hijacked, and vertical
// scrolling always wins because rows use `touch-action: pan-y`.

const RECENT_PANEL_WIDTH = 188

let openRow = null // { id, row, panel, swipe }
let rowMenu = null // { el, anchor, forId }

function markRowClosed(entry) {
  entry.panel.inert = true
  entry.panel.setAttribute('aria-hidden', 'true')
  entry.row.classList.remove('panel-open')
  if (openRow === entry) openRow = null
}

function closeRowPanel() {
  if (!openRow) return
  const entry = openRow
  markRowClosed(entry)
  entry.swipe?.reset()
}

function openRowPanel(entry) {
  if (openRow && openRow !== entry) closeRowPanel()
  entry.panel.inert = false
  entry.panel.setAttribute('aria-hidden', 'false')
  entry.row.classList.add('panel-open')
  openRow = entry
  haptic(8)
}

function closeRowMenu({ restoreFocus = true } = {}) {
  if (!rowMenu) return
  const { el, anchor } = rowMenu
  rowMenu = null
  el.remove()
  if (anchor?.classList?.contains('recent-more')) anchor.setAttribute('aria-expanded', 'false')
  if (restoreFocus && anchor instanceof HTMLElement && anchor.isConnected) anchor.focus({ preventScroll: true })
}

// One set of document listeners serves every sidebar the shell ever renders.
document.addEventListener('pointerdown', (event) => {
  if (openRow && !openRow.row.contains(event.target)) closeRowPanel()
  if (rowMenu && !rowMenu.el.contains(event.target)) closeRowMenu({ restoreFocus: false })
}, true)
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return
  if (rowMenu) { event.preventDefault(); closeRowMenu() }
  else if (openRow) closeRowPanel()
})
document.addEventListener('scroll', () => { if (rowMenu) closeRowMenu({ restoreFocus: false }) }, true)
window.addEventListener('resize', () => { if (rowMenu) closeRowMenu({ restoreFocus: false }) })

/** Tell the open chat page that its conversation changed (rename, pin, archive). */
function announceConversation(conversation) {
  window.dispatchEvent(new CustomEvent('sable:conversation-updated', { detail: { conversation } }))
}

async function reloadRecents(container) {
  try {
    const data = await api('/api/conversations')
    if (!container.isConnected) return
    container._conversations = data.conversations
    paintRecents(container, container._activeId)
  } catch { /* keep the list we already have */ }
}

function renameConversation(conversation, container) {
  const input = h('input', { class: 'input', id: 'side-rename-input', type: 'text', value: conversation.title, maxlength: '100', required: true, autocomplete: 'off' })
  const saveBtn = h('button', { type: 'button', class: 'btn btn-primary' }, 'Save title')
  const cancelBtn = h('button', { type: 'button', class: 'btn btn-secondary', onClick: () => modal.close() }, 'Cancel')
  let modal
  const save = async () => {
    const title = input.value.trim()
    if (!title) { input.focus(); return }
    saveBtn.disabled = true
    try {
      const data = await api(`/api/conversations/${encodeURIComponent(conversation.id)}`, { method: 'PATCH', body: { title } })
      modal.close()
      toast('Conversation renamed.', 'success')
      announceConversation(data.conversation)
      await reloadRecents(container)
    } catch (error) {
      saveBtn.disabled = false
      toast(error.message || 'Could not rename the conversation.', 'error')
    }
  }
  saveBtn.addEventListener('click', save)
  const form = h('form', { onSubmit: (event) => { event.preventDefault(); save() } },
    h('div', { class: 'field' }, h('label', { for: 'side-rename-input' }, 'Conversation title'), input),
  )
  modal = openModal({ title: 'Rename conversation', content: form, footer: [cancelBtn, saveBtn] })
  setTimeout(() => input.select(), 40)
}

async function copyTranscript(conversation, anchor) {
  try {
    const data = await api(`/api/conversations/${encodeURIComponent(conversation.id)}/transcript`)
    await copyText(data.transcript, 'Full transcript copied.')
    anchor?.focus?.({ preventScroll: true })
  } catch (error) {
    toast(error.message || 'Could not copy the transcript.', 'error')
  }
}

async function exportTranscript(conversation, anchor) {
  try {
    const data = await api(`/api/conversations/${encodeURIComponent(conversation.id)}/transcript`)
    anchor?.focus?.({ preventScroll: true })
    openExportDialog({
      kind: 'transcript',
      doc: transcriptDocument(data),
      intro: 'Every message in this conversation is included with its author and time. The file is built in your browser and saved straight to your device — nothing is uploaded.',
    })
  } catch (error) {
    toast(error.message || 'Could not prepare the transcript.', 'error')
  }
}

// After a menu action closes and the list repaints, keep keyboard focus in the
// sidebar instead of dropping it onto <body>.
function restoreRowFocus(container, id) {
  if (!container.isConnected) return
  const active = document.activeElement
  if (active && active !== document.body && active.isConnected) return
  const rows = [...container.querySelectorAll('.recent-row')]
  const row = rows.find((el) => el.dataset.conversationId === id)
  const target = row?.querySelector('.recent-more')
    || container.querySelector('.side-archived-toggle')
    || container.querySelector('.recent-row .recent-more')
  target?.focus?.({ preventScroll: true })
}

async function patchConversation(conversation, patch, message, container) {
  try {
    const data = await api(`/api/conversations/${encodeURIComponent(conversation.id)}`, { method: 'PATCH', body: patch })
    toast(message, 'success')
    announceConversation(data.conversation)
    await reloadRecents(container)
    restoreRowFocus(container, data.conversation.id)
  } catch (error) {
    toast(error.message || 'Could not update the conversation.', 'error')
  }
}

async function deleteConversation(conversation, container) {
  const ok = await confirmDialog({
    title: 'Delete this conversation?',
    message: 'It disappears from your list straight away. You can undo for a few seconds; after that every message in the thread is removed permanently.',
    confirmLabel: 'Delete conversation',
    danger: true,
  })
  if (!ok) return
  try {
    await api(`/api/conversations/${encodeURIComponent(conversation.id)}`, { method: 'DELETE' })
  } catch (error) {
    toast(error.message || 'Could not delete the conversation.', 'error')
    return
  }
  const wasActive = container._activeId === conversation.id
  container._conversations = container._conversations.filter((item) => item.id !== conversation.id)
  paintRecents(container, wasActive ? null : container._activeId)
  if (wasActive) navigate(`/app/${conversation.surface}`)
  toast('Conversation deleted.', 'success', {
    duration: 8000,
    action: {
      label: 'Undo',
      onClick: async () => {
        try {
          const data = await api(`/api/conversations/${encodeURIComponent(conversation.id)}/restore`, { method: 'POST' })
          toast('Conversation restored.', 'success')
          if (wasActive) navigate(`/app/${data.conversation.surface}/${data.conversation.id}`)
          else await reloadRecents(container)
        } catch (error) {
          toast(error.message || 'That conversation could not be restored.', 'error')
        }
      },
    },
  })
}

function openRowMenu(conversation, container, anchor, x = null, y = null) {
  const sameAnchor = rowMenu && rowMenu.forId === conversation.id && rowMenu.anchor === anchor
  closeRowMenu({ restoreFocus: false })
  if (sameAnchor) return

  const paused = (fn, options = {}) => () => { closeRowMenu({ restoreFocus: false }); fn(options) }
  const item = (iconName, label, onClick, danger = false) => h('button', {
    type: 'button', class: `menu-item${danger ? ' danger' : ''}`, role: 'menuitem', onClick,
  }, icon(iconName, 16), h('span', { class: 'grow' }, label))

  const menu = h('div', { class: 'ctx-menu recent-menu', role: 'menu', 'aria-label': `Actions for ${conversation.title}` },
    item('pin', conversation.pinned ? 'Unpin' : 'Pin to top', paused(() => patchConversation(conversation, { pinned: !conversation.pinned }, conversation.pinned ? 'Conversation unpinned.' : 'Conversation pinned to the top of Recents.', container))),
    item('archive', conversation.archived ? 'Unarchive' : 'Archive', paused(() => patchConversation(conversation, { archived: !conversation.archived }, conversation.archived ? 'Conversation restored to Recents.' : 'Conversation archived. Find it under Archived below Recents.', container))),
    h('div', { class: 'menu-sep' }),
    item('pencil', 'Rename', paused(() => renameConversation(conversation, container))),
    item('copy', 'Copy full transcript', paused(() => copyTranscript(conversation, anchor))),
    item('download', 'Export transcript…', paused(() => exportTranscript(conversation, anchor))),
    h('div', { class: 'menu-sep' }),
    item('trash', 'Delete conversation', paused(() => deleteConversation(conversation, container)), true),
    h('p', { class: 'ctx-foot' }, 'Esc to close · ↑↓ to move'),
  )
  document.body.appendChild(menu)

  const bounds = menu.getBoundingClientRect()
  const rect = anchor?.getBoundingClientRect?.()
  let left = x
  let top = y
  if (typeof left !== 'number' || typeof top !== 'number') {
    left = rect ? rect.left : 12
    top = rect ? rect.bottom + 4 : 12
    if (rect && top + bounds.height > window.innerHeight - 8) top = Math.max(8, rect.top - bounds.height - 4)
  }
  menu.style.left = `${Math.max(8, Math.min(left, window.innerWidth - bounds.width - 8))}px`
  menu.style.top = `${Math.max(8, Math.min(top, window.innerHeight - bounds.height - 8))}px`
  rowMenu = { el: menu, anchor, forId: conversation.id }
  anchor?.classList?.contains('recent-more') && anchor.setAttribute('aria-expanded', 'true')

  menu.addEventListener('keydown', (event) => {
    const items = [...menu.querySelectorAll('.menu-item')]
    const index = items.indexOf(document.activeElement)
    if (event.key === 'ArrowDown') { event.preventDefault(); items[(index + 1 + items.length) % items.length]?.focus() }
    else if (event.key === 'ArrowUp') { event.preventDefault(); items[(index - 1 + items.length) % items.length]?.focus() }
    else if (event.key === 'Escape') { event.preventDefault(); closeRowMenu() }
    else if (event.key === 'Tab') closeRowMenu({ restoreFocus: false })
  })
  requestAnimationFrame(() => menu.querySelector('.menu-item')?.focus({ preventScroll: true }))
}

function recentRow(conversation, container) {
  const isActive = conversation.id === container._activeId
  const title = conversation.title
  const href = `/app/${conversation.surface}/${conversation.id}`
  const entry = { id: conversation.id, row: null, panel: null, swipe: null }

  const panelItems = [
    { action: 'rename', iconName: 'pencil', label: 'Rename' },
    { action: 'copy', iconName: 'copy', label: 'Copy' },
    { action: 'delete', iconName: 'trash', label: 'Delete', danger: true },
    { action: 'more', iconName: 'more', label: 'More' },
  ]
  const panel = h('div', { class: 'recent-panel', role: 'group', 'aria-label': `Actions for ${title}` },
    ...panelItems.map((item) => h('button', {
      type: 'button', class: `recent-panel-btn${item.danger ? ' danger' : ''}`, 'data-action': item.action,
      'aria-label': `${item.label}: ${title}`, title: item.label,
    }, icon(item.iconName, 16), h('span', { class: 'recent-panel-label' }, item.label))))
  panel.inert = true
  panel.setAttribute('aria-hidden', 'true')

  const link = h('a', {
    class: `recent-item${isActive ? ' active' : ''}`,
    href, 'data-link': '', title, 'aria-current': isActive ? 'page' : null,
    'aria-label': `${SURFACE_LABEL[conversation.surface] || 'Chat'} conversation: ${title}${conversation.pinned ? ', pinned' : ''}${conversation.archived ? ', archived' : ''}`,
  },
    icon(SURFACE_ICON[conversation.surface] || 'chat', 15),
    h('span', { class: 'text' }, title),
    conversation.pinned ? h('span', { class: 'recent-pin', title: 'Pinned', 'aria-hidden': 'true' }, icon('pin', 12)) : null,
  )
  const more = h('button', {
    type: 'button', class: 'recent-more', 'aria-label': `More actions for ${title}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: 'More actions',
    onClick: (event) => {
      event.preventDefault()
      event.stopPropagation()
      closeRowPanel()
      openRowMenu(conversation, container, more)
    },
  }, icon('more', 15))
  const slide = h('div', { class: 'recent-slide' }, link, more)
  const row = h('div', { class: 'recent-row', 'data-conversation-id': conversation.id }, panel, slide)
  entry.row = row
  entry.panel = panel

  panel.addEventListener('click', (event) => {
    const button = event.target.closest?.('.recent-panel-btn')
    if (!button) return
    event.preventDefault()
    event.stopPropagation()
    const rect = button.getBoundingClientRect()
    const action = button.dataset.action
    closeRowPanel()
    if (action === 'rename') renameConversation(conversation, container)
    else if (action === 'copy') copyTranscript(conversation, link)
    else if (action === 'delete') deleteConversation(conversation, container)
    else if (action === 'more') openRowMenu(conversation, container, more, rect.left, rect.bottom + 4)
  })

  row.addEventListener('contextmenu', (event) => {
    if (event.target.closest?.('.recent-panel-btn')) return
    event.preventDefault()
    closeRowPanel()
    openRowMenu(conversation, container, null, event.clientX, event.clientY)
  })
  row.addEventListener('keydown', (event) => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    event.preventDefault()
    closeRowPanel()
    openRowMenu(conversation, container, event.target.closest?.('.recent-more') || row)
  })

  entry.swipe = attachSwipe(row, {
    threshold: 56,
    rightMax: 0,
    leftMax: RECENT_PANEL_WIDTH,
    mouseHandle: '.recent-item',
    ignoreInteractive: false,
    getRest: () => (openRow && openRow.id === conversation.id ? -RECENT_PANEL_WIDTH : 0),
    canRight: () => false,
    canLeft: () => true,
    onStart: () => {
      if (openRow && openRow !== entry) closeRowPanel()
      closeRowMenu({ restoreFocus: false })
    },
    resolve: (offset) => {
      if (offset <= -RECENT_PANEL_WIDTH * 0.45) {
        openRowPanel(entry)
        return -RECENT_PANEL_WIDTH
      }
      return 0
    },
    onRest: (target) => {
      if (target === 0) markRowClosed(entry)
      else openRowPanel(entry)
    },
  })

  return row
}

function fillRecents(container, conversations, activeId) {
  container._conversations = Array.isArray(conversations) ? conversations : []
  paintRecents(container, activeId)
}

function paintRecents(container, activeId) {
  container._activeId = activeId ?? null
  closeRowPanel()
  closeRowMenu({ restoreFocus: false })

  const usable = (container._conversations || []).filter((item) => item.messageCount !== 0 || item.id === activeId)
  const active = usable.filter((item) => !item.archived).slice(0, 8)
  const archived = usable.filter((item) => item.archived)

  const nodes = active.length
    ? active.map((item) => recentRow(item, container))
    : [h('p', { class: 'side-empty' }, 'Conversations appear here after your first message.')]

  if (archived.length) {
    const open = !!container._archivedOpen
    const toggle = h('button', {
      type: 'button', class: 'side-archived-toggle', 'aria-expanded': String(open), 'aria-controls': 'side-archived-list',
      onClick: () => {
        container._archivedOpen = !container._archivedOpen
        paintRecents(container, container._activeId)
        container.querySelector('.side-archived-toggle')?.focus({ preventScroll: true })
      },
    },
      icon(open ? 'chevron' : 'chevronright', 13),
      h('span', { class: 'grow' }, 'Archived'),
      h('span', { class: 'side-count', 'aria-label': `${archived.length} archived` }, String(archived.length)),
    )
    nodes.push(toggle)
    if (open) {
      nodes.push(h('div', { class: 'side-archived', id: 'side-archived-list' }, ...archived.map((item) => recentRow(item, container))))
    }
  }
  container.replaceChildren(...nodes)
}

export async function refreshRecents(workspaceEl, activeId = null) {
  const container = workspaceEl?.querySelector?.('[data-recents]')
  if (!container) return
  try {
    const data = await api('/api/conversations')
    if (!container.isConnected) return
    fillRecents(container, data.conversations, activeId)
  } catch { /* sidebar refresh is best-effort */ }
}

export async function workspaceShell({
  active = '',
  title = '',
  sub = '',
  actions = [],
  children = null,
  activeConversationId = null,
  recents = undefined,
}) {
  let conversations = recents
  if (conversations === undefined) {
    try { conversations = (await api('/api/conversations')).conversations } catch { conversations = [] }
  }

  const recentsEl = h('div', { class: 'side-recents', 'data-recents': '' })
  fillRecents(recentsEl, conversations, activeConversationId)

  const sidebar = h('aside', { class: 'sidebar', id: 'workspace-sidebar', 'aria-label': 'Workspace' },
    h('div', { class: 'side-head' },
      logo(),
      h('button', { type: 'button', class: 'btn btn-ghost btn-icon btn-sm side-close', 'aria-label': 'Close navigation', onClick: () => closeSidebar() }, icon('x', 18)),
    ),
    h('a', { class: 'btn btn-primary side-new', href: '/app/buffy', 'data-link': '' }, icon('plus', 17), 'New chat'),
    h('button', { type: 'button', class: 'side-search', onClick: () => openPalette() },
      icon('search', 16), h('span', { class: 'grow' }, 'Search'), h('kbd', null, '⌘K'),
    ),
    h('nav', { class: 'side-nav', 'aria-label': 'Workspace sections' },
      ...NAV_ITEMS.map((item) => h('a', {
        class: `side-link${active === item.key ? ' active' : ''}`,
        href: item.href,
        'data-link': '',
        'aria-current': active === item.key ? 'page' : null,
      }, icon(item.iconName, 17), item.label)),
    ),
    h('p', { class: 'side-label' }, 'Recent'),
    recentsEl,
    h('div', { class: 'side-spacer' }),
    h('div', { class: 'side-foot' },
      h('div', { class: 'user-menu', id: 'user-menu', hidden: true },
        h('a', { class: 'menu-item', href: '/app/settings', 'data-link': '' }, icon('settings', 16), h('span', { class: 'grow' }, 'Settings')),
        h('button', { type: 'button', class: 'menu-item danger', onClick: signOut }, icon('logout', 16), h('span', { class: 'grow' }, 'Sign out')),
      ),
      h('button', { type: 'button', class: 'user-button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': 'user-menu', onClick: toggleUserMenu },
        h('span', { class: 'avatar', 'aria-hidden': 'true' }, initials(store.user?.displayName)),
        h('span', { class: 'user-meta' },
          h('span', { class: 'user-name' }, store.user?.displayName || 'Your account'),
          h('span', { class: 'user-mail' }, store.user?.email || ''),
        ),
        icon('chevron', 15),
      ),
    ),
  )

  const scrim = h('div', { class: 'sidebar-scrim', onClick: () => closeSidebar() })

  const titleEl = h('span', { class: 'topbar-title' })
  if (title instanceof Node) titleEl.appendChild(title)
  else titleEl.textContent = title || ''

  const topbar = h('header', { class: 'topbar' },
    h('div', { class: 'topbar-left' },
      h('button', { type: 'button', class: 'btn btn-ghost btn-icon topbar-menu', 'aria-label': 'Open navigation', 'aria-controls': 'workspace-sidebar', 'aria-expanded': 'false', onClick: openSidebar }, icon('menu', 20)),
      titleEl,
      sub ? h('span', { class: 'topbar-sub' }, sub) : null,
    ),
    h('div', { class: 'topbar-right' }, ...actions, h('span', { class: 'topbar-sep', 'aria-hidden': 'true' }), themeToggleButton()),
  )

  const main = h('div', { class: 'main' }, topbar, children)
  const workspace = h('div', { class: 'workspace' }, sidebar, scrim, main)

  function openSidebar() {
    sidebar.classList.add('open')
    scrim.classList.add('show')
    topbar.querySelector('.topbar-menu')?.setAttribute('aria-expanded', 'true')
  }
  function closeSidebar() {
    sidebar.classList.remove('open')
    scrim.classList.remove('show')
    topbar.querySelector('.topbar-menu')?.setAttribute('aria-expanded', 'false')
  }

  sidebar.addEventListener('click', (event) => {
    if (event.target.closest?.('a')) closeSidebar()
  })

  function toggleUserMenu() {
    const menu = sidebar.querySelector('#user-menu')
    const button = sidebar.querySelector('.user-button')
    const open = menu.hasAttribute('hidden')
    if (open) menu.removeAttribute('hidden')
    else menu.setAttribute('hidden', '')
    button?.setAttribute('aria-expanded', String(open))
  }

  async function signOut() {
    try { await api('/api/auth/logout', { method: 'POST' }) } catch { /* clear locally regardless */ }
    clearStore()
    closePalette()
    toast('You have been signed out.', 'success')
    navigate('/login', { replace: true })
  }

  // Outside clicks close the account menu; the listener removes itself once this shell is gone.
  document.addEventListener('click', (event) => {
    if (!workspace.isConnected) return
    const foot = sidebar.querySelector('.side-foot')
    if (foot && !foot.contains(event.target)) {
      sidebar.querySelector('#user-menu')?.setAttribute('hidden', '')
      sidebar.querySelector('.user-button')?.setAttribute('aria-expanded', 'false')
    }
  })

  document.addEventListener('keydown', (event) => {
    if (!workspace.isConnected) return
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault()
      openPalette()
    } else if (event.key === 'Escape') {
      closeSidebar()
    }
  })

  return workspace
}

/* ----------------------------- Command palette ---------------------------- */

let paletteEl = null

function closePalette() {
  paletteEl?.remove()
  paletteEl = null
}

function openPalette() {
  if (paletteEl) return
  const input = h('input', { type: 'text', placeholder: 'Search conversations or jump to…', 'aria-label': 'Search conversations and pages', autocomplete: 'off', spellcheck: 'false' })
  const results = h('div', { class: 'palette-results', role: 'listbox', 'aria-label': 'Search results' })
  const overlay = h('div', { class: 'palette-overlay', onMousedown: (event) => { if (event.target === overlay) closePalette() } },
    h('div', { class: 'palette', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Command palette' },
      h('div', { class: 'palette-input-row' }, icon('search', 18), input, h('kbd', null, 'Esc')),
      results,
      h('div', { class: 'palette-foot' }, h('span', null, '↑↓ to move'), h('span', null, '↵ to open'), h('span', null, 'Esc to close')),
    ),
  )
  paletteEl = overlay
  document.body.appendChild(overlay)
  input.focus()

  let items = []
  let activeIndex = 0
  let seq = 0

  const QUICK = NAV_ITEMS.map((item) => ({ iconName: item.iconName, title: item.label, sub: 'Workspace page', href: item.href }))

  function render(groupLabel, list) {
    items = list
    activeIndex = 0
    if (!list.length) {
      results.replaceChildren(h('p', { class: 'palette-empty' }, 'No conversations matched. Try another word, or clear the search to jump to a page.'))
      return
    }
    results.replaceChildren(
      h('p', { class: 'palette-group' }, groupLabel),
      ...list.map((item, index) => h('button', {
        type: 'button', class: `palette-item${index === 0 ? ' active' : ''}`, role: 'option', 'aria-selected': String(index === 0),
        onClick: () => go(item.href),
        onMouseenter: () => setActive(index),
      },
        icon(item.iconName, 17),
        h('span', { class: 'grow' }, h('span', { class: 'title', style: { display: 'block' } }, item.title), item.sub ? h('span', { class: 'sub', style: { display: 'block' } }, item.sub) : null),
        h('span', { class: 'enter' }, '↵'),
      )),
    )
  }

  function setActive(index) {
    activeIndex = index
    results.querySelectorAll('.palette-item').forEach((el, i) => {
      el.classList.toggle('active', i === index)
      el.setAttribute('aria-selected', String(i === index))
    })
    results.querySelectorAll('.palette-item')[index]?.scrollIntoView({ block: 'nearest' })
  }

  function go(href) {
    closePalette()
    navigate(href)
  }

  render('Jump to', QUICK)

  const search = debounce(async () => {
    const query = input.value.trim()
    const mySeq = ++seq
    if (!query) { render('Jump to', QUICK); return }
    const lowered = query.toLowerCase()
    const pages = QUICK.filter((item) => item.title.toLowerCase().includes(lowered))
    let conversations = []
    try {
      const data = await api(`/api/conversations?q=${encodeURIComponent(query)}`)
      conversations = data.conversations.filter((item) => item.messageCount !== 0 && !item.archived).slice(0, 8).map((item) => ({
        iconName: SURFACE_ICON[item.surface] || 'chat',
        title: item.title,
        sub: `${SURFACE_LABEL[item.surface] || 'Chat'} · ${item.snippet || 'No preview'}`.slice(0, 120),
        href: `/app/${item.surface}/${item.id}`,
      }))
    } catch { /* keep page matches only */ }

    // Global search across projects, code files and sites.
    let globalItems = []
    if (query.length >= 2) {
      try {
        const g = await api(`/api/search?q=${encodeURIComponent(query)}`)
        const r = g.results || {}
        for (const p of (r.projects || []).slice(0, 5)) globalItems.push({ iconName: 'folder', title: p.title, sub: 'Project', href: `/app/projects/${p.id}` })
        for (const f of (r.files || []).slice(0, 5)) globalItems.push({ iconName: 'code', title: f.title, sub: 'Code file', href: '/app/code' })
        for (const st of (r.sites || []).slice(0, 5)) globalItems.push({ iconName: 'globe', title: st.title, sub: 'Site', href: `/app/sites/${st.id}` })
      } catch { /* keep conversation matches only */ }
    }

    if (mySeq !== seq || !paletteEl) return
    render(pages.length || conversations.length || globalItems.length ? (pages.length ? 'Pages' : 'Results') : 'Conversations', [...pages, ...conversations, ...globalItems])
  }, 170)

  input.addEventListener('input', search)
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); if (items.length) setActive((activeIndex + 1) % items.length) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); if (items.length) setActive((activeIndex - 1 + items.length) % items.length) }
    else if (event.key === 'Enter') { event.preventDefault(); const item = items[activeIndex]; if (item) go(item.href) }
    else if (event.key === 'Escape') { event.preventDefault(); closePalette() }
  })
}
