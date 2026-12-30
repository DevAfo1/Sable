// Buffy, Chat & Code: persistent conversations with streaming replies, swipe gestures,
// message references and conversation actions.
import { api, streamChat, ApiError } from '../api.js'
import { ensureModels, ensurePreferences, store } from '../store.js'
import { h, icon, renderMarkdown, copyText, toast, relativeTime, initials, openModal, confirmDialog } from '../ui.js'
import { workspaceShell, refreshRecents } from '../shell.js'
import { navigate } from '../router.js'
import { attachSwipe, haptic, prefersReducedMotion } from '../gestures.js'
import { createWorkbench, enhanceCodeBlocks } from '../workbench.js'
import { createWorkspace } from '../workspace.js'
import { openExportDialog, transcriptDocument } from '../export-dialog.js'
import { buildDocument } from '../doc-export.js'

const ATTACHMENT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'csv', 'json', 'log', 'yml', 'yaml', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'go',
  'rs', 'java', 'c', 'h', 'cpp', 'css', 'html', 'xml', 'sql', 'sh', 'toml', 'ini',
])
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }
// Office files are uploaded as-is; the server extracts their text before any model sees them.
const OFFICE_TYPES = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
const ACCEPT = [...ATTACHMENT_EXTENSIONS].map((ext) => `.${ext}`).join(',')
  + ',text/plain,text/markdown,text/csv,application/json,.pdf,application/pdf,.png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif'
  + ',.docx,.xlsx,.pptx,' + Object.values(OFFICE_TYPES).join(',')
const MAX_ATTACHMENTS = 3
const MAX_ATTACHMENT_CHARS = 40_000
const MAX_ATTACHMENT_TOTAL = 90_000
const MAX_MEDIA_BYTES = 4 * 1024 * 1024
const MAX_MEDIA_TOTAL_BYTES = 8 * 1024 * 1024
const MAX_OFFICE_BYTES = 8 * 1024 * 1024
const MAX_OFFICE_TOTAL_BYTES = 16 * 1024 * 1024
const MAX_REFERENCES = 5

// Real files bundled with the app so the attachment picker can be tried (and
// browser-tested) without choosing something from the device. Choosing one
// fetches the file, wraps it in a File and hands it to the same hidden input
// and change handler the device picker uses. No provider call is involved.
export const SAMPLE_FILES = [
  { key: 'image', label: 'Sample chart', note: 'PNG · 640×400 bar chart', icon: 'image', path: '/samples/sample-chart.png', name: 'sample-chart.png', type: 'image/png' },
  { key: 'pdf', label: 'Sample brief', note: 'PDF · one-page launch brief', icon: 'file', path: '/samples/sample-brief.pdf', name: 'sample-brief.pdf', type: 'application/pdf' },
  { key: 'docx', label: 'Sample memo', note: 'DOCX · one-page Word memo', icon: 'file', path: '/samples/sample-memo.docx', name: 'sample-memo.docx', type: OFFICE_TYPES.docx },
  { key: 'notes', label: 'Sample notes', note: 'Text · launch notes', icon: 'book', path: '/samples/sample-notes.txt', name: 'sample-notes.txt', type: 'text/plain' },
]

export function extensionOf(name) {
  return name.includes('.') ? name.split('.').pop().toLowerCase() : ''
}

/** text, image, pdf, office or null for a file name the composer does not accept. */
export function kindOfFile(name) {
  const ext = extensionOf(name)
  if (ATTACHMENT_EXTENSIONS.has(ext)) return 'text'
  if (Object.hasOwn(IMAGE_TYPES, ext)) return 'image'
  if (Object.hasOwn(OFFICE_TYPES, ext)) return 'office'
  return ext === 'pdf' ? 'pdf' : null
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes % (1024 * 1024) === 0 ? 0 : 1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** Convert raw bytes to standard base64 without overflowing the call stack. */
export function bytesToBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/** Early client-side check of the real file signature; the server repeats it. */
export function validFileSignature(ext, bytes) {
  const ascii = (start, length) => String.fromCharCode(...bytes.subarray(start, start + length))
  const starts = (sig) => sig.every((value, index) => bytes[index] === value)
  if (ext === 'png') return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (ext === 'jpg' || ext === 'jpeg') return starts([0xff, 0xd8, 0xff])
  if (ext === 'gif') return ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a'
  if (ext === 'webp') return bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP'
  if (ext === 'pdf') return bytes.length >= 5 && ascii(0, 5) === '%PDF-'
  // Office Open XML files are ZIP archives; the server then checks the document type and extracts text.
  if (Object.hasOwn(OFFICE_TYPES, ext)) return starts([0x50, 0x4b, 0x03, 0x04]) || starts([0x50, 0x4b, 0x05, 0x06])
  return false
}

function attachmentIcon(file) {
  return file.kind === 'image' ? 'image' : 'file'
}

function attachmentKindLabel(file) {
  if (file.kind === 'pdf') return 'PDF'
  if (file.kind === 'image') return 'Image'
  if (file.kind === 'office') {
    const ext = String(file.ext || extensionOf(file.name || '')).toUpperCase()
    return OFFICE_TYPES[ext.toLowerCase()] ? ext : 'Office'
  }
  return null
}
const SWIPE_THRESHOLD = 56

const SURFACES = {
  buffy: {
    assistant: 'Buffy',
    tagline: 'Personal assistant',
    iconName: 'sparkles',
    emptyTitle: 'What’s on your mind?',
    emptyText: 'Buffy helps you plan, draft, summarize and think out loud. Replies stream from the model you choose, and every thread stays private to your workspace.',
    placeholder: 'Ask Buffy anything…',
    suggestions: [
      ['Plan my week', 'Help me plan my week around three priorities: …'],
      ['Turn notes into a summary', 'Summarize these notes into five bullet points and one next step: …'],
      ['Draft a difficult email', 'Help me draft a polite email to a client about a delayed deadline…'],
      ['Make a decision clearer', 'I’m deciding between two options. Ask me questions to help me choose.'],
    ],
  },
  chat: {
    assistant: 'Sable',
    tagline: 'Productivity chat',
    iconName: 'chat',
    emptyTitle: 'A clean desk for focused work.',
    emptyText: 'Draft, analyze and synthesize in a thread you can organize into projects. Attach text files, images, a PDF, or Word, Excel or PowerPoint files — images and PDFs need a model that supports them; Office files are read as extracted text — and switch models whenever you like.',
    placeholder: 'Write a message…',
    suggestions: [
      ['Outline a proposal', 'Outline a one-page proposal for…'],
      ['Compare two approaches', 'Compare two approaches to… and recommend one.'],
      ['Polish my writing', 'Rewrite the following paragraph to be clearer and more concise: …'],
      ['Extract action items', 'Extract action items and owners from these meeting notes: …'],
    ],
  },
  code: {
    assistant: 'Sable Code',
    tagline: 'Coding partner',
    iconName: 'terminal',
    emptyTitle: 'What are we building?',
    emptyText: 'Sable Code helps you write, review, explain and debug code. Open the Workbench below to draft JavaScript and run it in a sandbox in your browser — code is never executed on Sable’s servers, and the draft is only sent to a model if you put it in a message. You can also paste a snippet or attach files here, reference earlier messages, and pick the model you want.',
    placeholder: 'Describe what you’re building, or paste some code…',
    suggestions: [
      ['Review a function', 'Review this function for bugs and edge cases, then show the corrected version: …'],
      ['Explain an error', 'I’m getting this error. Explain the likely cause and the smallest fix: …'],
      ['Refactor safely', 'Refactor this code for readability without changing its behaviour: …'],
      ['Write tests', 'Write unit tests for this function, including edge cases: …'],
    ],
  },
}

function modelById(models, id) {
  return models.find((model) => model.id === id) || null
}

function contextLabel(size) {
  if (!size) return '—'
  if (size >= 1_000_000) return `${Math.round(size / 1_000_000)}M tokens`
  if (size >= 1000) return `${Math.round(size / 1000)}k tokens`
  return `${size} tokens`
}

function excerptOf(text, max = 150) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!flat) return '(no text)'
  return flat.length > max ? flat.slice(0, max).trimEnd() + '…' : flat
}

function missingConversation(surface) {
  return h('div', { class: 'error-state' },
    h('span', { class: 'empty-mark' }, icon('alert', 24)),
    h('h1', null, 'Conversation not found'),
    h('p', null, 'It may have been deleted, or the link is incomplete. Your other conversations are safe.'),
    h('div', { class: 'hero-actions', style: { justifyContent: 'center' } },
      h('a', { class: 'btn btn-primary', href: `/app/${surface}`, 'data-link': '' }, 'Start a new conversation'),
      h('a', { class: 'btn btn-secondary', href: '/app/projects', 'data-link': '' }, 'Go to projects'),
    ),
  )
}

export async function chatPage({ surface, id }) {
  const meta = SURFACES[surface]
  if (!meta) return null
  const user = store.user

  const [modelsData, prefs, skillsData] = await Promise.all([
    ensureModels(), ensurePreferences(), api('/api/skills').catch(() => ({ skills: [] })),
  ])
  // Read-only integration actions the assistant may call; each entry says
  // whether its provider is set up and connected for this account.
  const skillsCatalog = Array.isArray(skillsData?.skills) ? skillsData.skills : []
  const models = modelsData.models
  const configured = modelsData.configured
  const available = () => models.filter((model) => model.available)

  let conversation = null
  let messages = []
  let conversationSkills = []
  if (id) {
    let data
    try {
      data = await api(`/api/conversations/${encodeURIComponent(id)}`)
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return missingConversation(surface)
      throw error
    }
    conversation = data.conversation
    messages = data.messages
    conversationSkills = Array.isArray(data.skills) ? data.skills : []
    if (conversation.surface !== surface) {
      navigate(`/app/${conversation.surface}/${conversation.id}`, { replace: true })
      return null
    }
  }

  let projectId = conversation?.projectId || null
  let projectName = null
  if (!conversation) {
    const requestedProject = new URLSearchParams(location.search).get('project')
    if (requestedProject) {
      try {
        const data = await api(`/api/projects/${encodeURIComponent(requestedProject)}`)
        projectId = data.project.id
        projectName = data.project.name
      } catch { projectId = null }
    }
  }

  let selectedModel = conversation?.model || prefs.defaultModel || 'auto'
  if (!conversation && selectedModel !== 'auto') {
    const candidate = modelById(models, selectedModel)
    if (!candidate || !candidate.available) selectedModel = 'auto'
  }

  /* ------------------------------- State ---------------------------------- */
  let streaming = false
  let abortCtrl = null
  let pendingAttachments = []
  let pendingReferences = []
  let workspaceEl = null
  let textarea = null
  let sendBtn = null
  let attachBtn = null
  let composerEl = null
  let attachMenu = null
  let composerAttachments = null
  let refsBar = null
  let refsStatus = null
  let bannerEl = null
  let bannerText = null
  let titleNode = null
  let workbench = null
  let workspace = null
  let frame = 0
  let assistantDraft = null
  let chatScroll = null
  let chatInner = null
  let openPanelId = null
  let openMenuEl = null
  // Skills enabled for this conversation. For a brand-new chat the set is held
  // here and sent when the conversation is created with the first message.
  let enabledSkills = new Set(conversationSkills)
  let skillsBtn = null
  let skillsMenu = null
  let skillsWrap = null
  let skillsCountEl = null
  const messageEls = new Map()
  const messageSwipe = new Map()

  function authorFor(message) {
    return message.role === 'user' ? (user?.displayName || 'You') : meta.assistant
  }

  /* ----------------------------- Model picker ----------------------------- */
  const modelLabelEl = h('span', { class: 'label' }, 'Auto')
  const modelBtn = h('button', {
    type: 'button', class: 'model-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'Choose a model',
    onClick: (event) => { event.stopPropagation(); toggleModelMenu() },
  }, icon('cpu', 15), modelLabelEl, icon('chevron', 14))
  const modelMenu = h('div', { class: 'menu', role: 'menu', 'aria-label': 'Models', hidden: true })
  const modelWrap = h('div', { class: 'menu-wrap' }, modelBtn, modelMenu)

  function selectedUnavailable() {
    if (selectedModel === 'auto') return null
    const entry = modelById(models, selectedModel)
    return entry && !entry.available ? entry : null
  }

  function renderModelButton() {
    let label
    if (selectedModel === 'auto') {
      const first = available()[0]
      label = first ? `Auto · ${first.label}` : 'No model connected'
    } else {
      const entry = modelById(models, selectedModel)
      label = `${entry?.label || selectedModel}${entry && !entry.available ? ' · needs key' : ''}`
    }
    modelLabelEl.textContent = label
    modelBtn.title = label
  }

  function renderModelMenu() {
    const menuItem = ({ iconName, title, sub, selected = false, disabled = false, onClick }) => h('button', {
      type: 'button', class: 'menu-item', role: 'menuitemradio', 'aria-checked': String(selected), disabled, onClick,
    },
      icon(iconName, 16),
      h('span', { class: 'grow' }, title, sub ? h('small', null, sub) : null),
      selected ? h('span', { class: 'checkmark' }, icon('check', 15)) : null,
    )
    const first = available()[0]
    modelMenu.replaceChildren(
      h('p', { class: 'menu-head' }, 'Model for this conversation'),
      menuItem({
        iconName: 'zap', title: 'Auto',
        sub: first ? `Starts with ${first.label} and fails over` : 'No provider connected yet',
        selected: selectedModel === 'auto', onClick: () => chooseModel('auto'),
      }),
      h('div', { class: 'menu-sep' }),
      ...models.map((entry) => menuItem({
        iconName: 'cpu',
        title: entry.label,
        sub: entry.available ? `${entry.providerName} · ${contextLabel(entry.contextWindow)} · ${entry.coding} for code` : `Needs ${entry.requirement} on the server`,
        selected: selectedModel === entry.id,
        disabled: !entry.available,
        onClick: () => chooseModel(entry.id),
      })),
      h('p', { class: 'menu-note' }, 'You can also ', h('a', { class: 'link-accent', href: '/app/models', 'data-link': '', onClick: (event) => { event.stopPropagation(); closeMenus() } }, 'open model setup'), ' to see which server secrets are missing.'),
    )
  }

  function closeAttachMenu() {
    if (attachMenu) attachMenu.setAttribute('hidden', '')
    attachBtn?.setAttribute('aria-expanded', 'false')
  }

  function closeSkillsMenu() {
    if (skillsMenu) skillsMenu.setAttribute('hidden', '')
    skillsBtn?.setAttribute('aria-expanded', 'false')
  }

  function closeMenus() {
    modelMenu.setAttribute('hidden', '')
    modelBtn.setAttribute('aria-expanded', 'false')
    const menu = document.getElementById('conversation-menu')
    if (menu) menu.setAttribute('hidden', '')
    document.getElementById('conversation-menu-btn')?.setAttribute('aria-expanded', 'false')
    closeAttachMenu()
    closeSkillsMenu()
  }

  function toggleModelMenu(force) {
    const willOpen = typeof force === 'boolean' ? force : modelMenu.hasAttribute('hidden')
    closeMenus()
    if (!willOpen) return
    renderModelMenu()
    modelMenu.removeAttribute('hidden')
    modelBtn.setAttribute('aria-expanded', 'true')
  }

  function toggleAttachMenu(force) {
    if (!attachMenu) return
    const willOpen = typeof force === 'boolean' ? force : attachMenu.hasAttribute('hidden')
    if (streaming) return
    if (willOpen) {
      // Opening the attach menu closes the other menus without closing itself.
      modelMenu.setAttribute('hidden', '')
      modelBtn.setAttribute('aria-expanded', 'false')
      const menu = document.getElementById('conversation-menu')
      if (menu) menu.setAttribute('hidden', '')
      document.getElementById('conversation-menu-btn')?.setAttribute('aria-expanded', 'false')
    }
    if (willOpen) attachMenu.removeAttribute('hidden')
    else attachMenu.setAttribute('hidden', '')
    attachBtn.setAttribute('aria-expanded', String(willOpen))
  }

  async function chooseModel(next) {
    if (streaming) {
      toast('Wait for the current reply to finish before switching models.', 'info')
      return
    }
    closeMenus()
    if (next === selectedModel) return
    selectedModel = next
    renderModelButton()
    updateBanner()
    syncSend()
    if (conversation) {
      try {
        const data = await api(`/api/conversations/${conversation.id}`, { method: 'PATCH', body: { model: next } })
        conversation.model = data.conversation.model
      } catch (error) {
        toast(error.message || 'Could not save the model choice.', 'error')
      }
    }
  }

  document.addEventListener('click', (event) => {
    if (!workspaceEl?.isConnected) return
    const target = event.target
    if (attachMenu && !attachMenu.hasAttribute('hidden') && !target.closest?.('#composer-attach-wrap')) closeAttachMenu()
    if (skillsMenu && !skillsMenu.hasAttribute('hidden') && !target.closest?.('#composer-skills-wrap')) closeSkillsMenu()
    if (!modelWrap.contains(target) && !target.closest?.('#conversation-menu-wrap')) {
      modelMenu.setAttribute('hidden', '')
      modelBtn.setAttribute('aria-expanded', 'false')
      const menu = document.getElementById('conversation-menu')
      if (menu) menu.setAttribute('hidden', '')
      document.getElementById('conversation-menu-btn')?.setAttribute('aria-expanded', 'false')
    }
  })

  /* -------------------------- Conversation actions -------------------------- */
  titleNode = h('span', null, conversation?.title || (surface === 'code' ? 'New chat with Sable Code' : surface === 'buffy' ? 'New chat with Buffy' : 'New chat'))

  function syncTopbarTitle() {
    if (!conversation || !workspaceEl) return
    // Keep the same text node the shell was given (so later updates still land),
    // unless something replaced it while the conversation was loading.
    titleNode.textContent = conversation.title
    const topbarTitle = workspaceEl.querySelector('.topbar-title')
    if (topbarTitle && !topbarTitle.contains(titleNode)) topbarTitle.replaceChildren(titleNode)
    document.title = `${conversation.title} · Sable`
  }

  // Sidebar actions (rename, pin, archive) on the conversation that is open here.
  window.addEventListener('sable:conversation-updated', (event) => {
    if (!workspaceEl?.isConnected) return
    const updated = event.detail?.conversation
    if (!conversation || !updated || updated.id !== conversation.id) return
    Object.assign(conversation, updated)
    syncTopbarTitle()
    renderConversationMenu()
  })

  function renameConversation() {
    if (!conversation) return
    closeMenus()
    const input = h('input', { class: 'input', id: 'rename-input', type: 'text', value: conversation.title, maxlength: '100', required: true })
    let modal
    const save = async () => {
      const title = input.value.trim()
      if (!title) { input.focus(); return }
      saveBtn.disabled = true
      try {
        const data = await api(`/api/conversations/${conversation.id}`, { method: 'PATCH', body: { title } })
        conversation.title = data.conversation.title
        modal.close()
        syncTopbarTitle()
        toast('Conversation renamed.', 'success')
        refreshRecents(workspaceEl, conversation.id)
      } catch (error) {
        saveBtn.disabled = false
        toast(error.message || 'Could not rename the conversation.', 'error')
      }
    }
    const cancelBtn = h('button', { type: 'button', class: 'btn btn-secondary', onClick: () => modal.close() }, 'Cancel')
    const saveBtn = h('button', { type: 'button', class: 'btn btn-primary', onClick: save }, 'Save title')
    const form = h('form', { onSubmit: (event) => { event.preventDefault(); save() } },
      h('div', { class: 'field' }, h('label', { for: 'rename-input' }, 'Conversation title'), input),
    )
    modal = openModal({ title: 'Rename conversation', content: form, footer: [cancelBtn, saveBtn] })
    setTimeout(() => input.select(), 40)
  }

  async function undoDeleteConversation(target) {
    try {
      await api(`/api/conversations/${encodeURIComponent(target.id)}/restore`, { method: 'POST' })
      toast('Conversation restored.', 'success')
      if (location.pathname === `/app/${surface}` && !conversation && !streaming) {
        navigate(`/app/${target.surface}/${target.id}`)
      } else {
        refreshRecents(document.querySelector('.workspace'), conversation?.id || null)
      }
    } catch (error) {
      toast(error.message || 'That conversation could not be restored.', 'error')
    }
  }

  async function deleteConversation() {
    if (!conversation) return
    closeMenus()
    const ok = await confirmDialog({
      title: 'Delete this conversation?',
      message: 'It disappears from your list straight away. You can undo for a few seconds; after that every message in the thread is removed permanently.',
      confirmLabel: 'Delete conversation', danger: true,
    })
    if (!ok) return
    const target = { ...conversation }
    try {
      await api(`/api/conversations/${target.id}`, { method: 'DELETE' })
      conversation = null
      navigate(`/app/${surface}`, { replace: true })
      refreshRecents(document.querySelector('.workspace'), null)
      toast('Conversation deleted.', 'success', { duration: 8000, action: { label: 'Undo', onClick: () => undoDeleteConversation(target) } })
    } catch (error) {
      toast(error.message || 'Could not delete the conversation.', 'error')
    }
  }

  async function patchConversation(patch, successMessage) {
    if (!conversation) return
    closeMenus()
    try {
      const data = await api(`/api/conversations/${conversation.id}`, { method: 'PATCH', body: patch })
      Object.assign(conversation, data.conversation)
      refreshRecents(workspaceEl, conversation.id)
      if (successMessage) toast(successMessage, 'success')
    } catch (error) {
      toast(error.message || 'Could not update the conversation.', 'error')
    }
  }

  async function togglePinned() {
    if (!conversation) return
    const next = !conversation.pinned
    await patchConversation({ pinned: next }, next ? 'Conversation pinned to the top of Recents.' : 'Conversation unpinned.')
  }

  async function toggleArchived() {
    if (!conversation) return
    const next = !conversation.archived
    await patchConversation({ archived: next }, next ? 'Conversation archived. Find it under Archived in the sidebar.' : 'Conversation restored to Recents.')
  }

  async function copyTranscript() {
    if (!conversation) return
    closeMenus()
    try {
      const data = await api(`/api/conversations/${conversation.id}/transcript`)
      await copyText(data.transcript, 'Full transcript copied.')
    } catch (error) {
      toast(error.message || 'Could not copy the transcript.', 'error')
    }
  }

  async function exportTranscript() {
    if (!conversation) return
    closeMenus()
    try {
      const data = await api(`/api/conversations/${conversation.id}/transcript`)
      openExportDialog({
        kind: 'transcript',
        doc: transcriptDocument(data),
        intro: 'Every message in this conversation is included with its author and time. The file is built in your browser and saved straight to your device — nothing is uploaded.',
      })
    } catch (error) {
      toast(error.message || 'Could not prepare the transcript.', 'error')
    }
  }

  function exportReply(message) {
    closeAllPanels()
    if (!message?.content?.trim()) { toast('This reply has no text to export.', 'info'); return }
    try {
      const doc = buildDocument({
        title: conversation?.title || 'Sable reply',
        subtitle: `${meta.assistant ? `Reply from ${meta.assistant}` : 'Reply'} · Sable`,
        markdown: message.content,
      })
      openExportDialog({
        kind: 'reply',
        doc,
        intro: 'This reply is turned into a document in your browser and saved straight to your device. Nothing is uploaded.',
      })
    } catch (error) {
      toast(error.message || 'Could not prepare this reply for export.', 'error')
    }
  }

  function renderConversationMenu() {
    const menu = document.getElementById('conversation-menu')
    if (!menu || !conversation) return
    menu.replaceChildren(
      h('button', { type: 'button', class: 'menu-item', role: 'menuitem', onClick: togglePinned }, icon('pin', 16), h('span', { class: 'grow' }, conversation.pinned ? 'Unpin conversation' : 'Pin conversation')),
      h('button', { type: 'button', class: 'menu-item', role: 'menuitem', onClick: toggleArchived }, icon('archive', 16), h('span', { class: 'grow' }, conversation.archived ? 'Unarchive conversation' : 'Archive conversation')),
      h('button', { type: 'button', class: 'menu-item', role: 'menuitem', onClick: copyTranscript }, icon('copy', 16), h('span', { class: 'grow' }, 'Copy full transcript')),
      h('button', { type: 'button', class: 'menu-item', role: 'menuitem', onClick: exportTranscript }, icon('download', 16), h('span', { class: 'grow' }, 'Export transcript…')),
      h('div', { class: 'menu-sep' }),
      h('button', { type: 'button', class: 'menu-item', role: 'menuitem', onClick: renameConversation }, icon('pencil', 16), h('span', { class: 'grow' }, 'Rename')),
      h('button', { type: 'button', class: 'menu-item danger', role: 'menuitem', onClick: deleteConversation }, icon('trash', 16), h('span', { class: 'grow' }, 'Delete conversation')),
      projectId ? h('div', { class: 'menu-sep' }) : null,
      projectId ? h('a', { class: 'menu-item', href: `/app/projects/${projectId}`, 'data-link': '', onClick: closeMenus }, icon('folder', 16), h('span', { class: 'grow' }, 'Open linked project')) : null,
    )
  }

  const convMenu = conversation
    ? h('div', { class: 'menu-wrap', id: 'conversation-menu-wrap' },
      h('button', {
        type: 'button', class: 'btn btn-ghost btn-icon', id: 'conversation-menu-btn', 'aria-label': 'Conversation options', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
        onClick: (event) => {
          event.stopPropagation()
          const menu = document.getElementById('conversation-menu')
          const willOpen = menu.hasAttribute('hidden')
          closeMenus()
          if (willOpen) { renderConversationMenu(); menu.removeAttribute('hidden'); event.currentTarget.setAttribute('aria-expanded', 'true') }
        },
      }, icon('more', 18)),
      h('div', { class: 'menu', id: 'conversation-menu', role: 'menu', hidden: true }),
    )
    : null

  /* -------------------------------- Chat UI -------------------------------- */

  chatScroll = h('div', { class: 'chat-scroll' })
  chatInner = h('div', { class: 'chat-inner' })
  chatScroll.appendChild(chatInner)
  chatInner.setAttribute('aria-live', 'polite')

  function scrollToEnd(force = false) {
    const nearBottom = chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight < 180
    if (force || nearBottom) requestAnimationFrame(() => { chatScroll.scrollTop = chatScroll.scrollHeight })
  }

  function assistantModelBadge(message) {
    if (!message.model) return null
    const entry = modelById(models, message.model)
    return h('span', { class: 'badge' }, entry?.label || message.model)
  }

  function attachmentsRow(attachments) {
    if (!attachments?.length) return null
    return h('div', { class: 'msg-attachments' }, ...attachments.map((file) => h('span', { class: 'chip' },
      icon(attachmentIcon(file), 14),
      h('span', { class: 'chip-name' }, file.name),
      attachmentKindLabel(file) ? h('span', { class: 'chip-kind' }, attachmentKindLabel(file)) : null,
    )))
  }

  function buildAssistantBody(container, message, streamingNow) {
    if (!message.content) {
      if (streamingNow) container.replaceChildren(h('div', { class: 'typing', 'aria-label': 'Assistant is typing' }, h('span'), h('span'), h('span')))
      else container.replaceChildren()
      return
    }
    container.innerHTML = renderMarkdown(message.content)
    // In Sable Code, each fenced code block can be compared with (and applied
    // to) the workbench scratchpad. Only complete replies get the button.
    if (surface === 'code' && !streamingNow && workbench) {
      enhanceCodeBlocks(container, { onDiff: (blockCode) => workbench.openDiffForSuggestion(blockCode) })
    }
    if (streamingNow) container.appendChild(h('span', { class: 'stream-caret', 'aria-hidden': 'true' }))
  }

  function actionsRow(message) {
    const row = h('div', { class: 'msg-actions' })
    if (message.content) {
      row.appendChild(h('button', { type: 'button', class: 'btn btn-ghost', onClick: () => copyText(message.content, 'Reply copied.') }, icon('copy', 14), 'Copy'))
      if (message.role !== 'user') {
        row.appendChild(h('button', { type: 'button', class: 'btn btn-ghost', 'data-action': 'export', onClick: () => exportReply(message) }, icon('download', 14), 'Export'))
      }
    }
    if (message.status === 'error') {
      row.appendChild(h('span', { class: 'msg-error-note' }, icon('alert', 14), message.meta?.error || 'This reply was interrupted.'))
    }
    return row
  }

  /* --------------------------- Message interactions ------------------------ */

  function closeContextMenu() {
    if (!openMenuEl) return
    openMenuEl.remove()
    openMenuEl = null
  }

  function setPanel(article, open) {
    const panel = article.querySelector('.msg-swipe-panel')
    if (!panel) return
    panel.inert = !open
    panel.setAttribute('aria-hidden', String(!open))
    article.classList.toggle('panel-open', open)
  }

  function closeOtherPanels(exceptId = null) {
    for (const [msgId, controls] of messageSwipe) {
      if (msgId === exceptId) continue
      const el = messageEls.get(msgId)
      if (openPanelId === msgId || el?.classList.contains('panel-open')) {
        setPanel(el, false)
        if (controls.isDragging() || el?.classList.contains('is-swiping')) continue
        controls.reset()
      }
    }
    if (openPanelId !== exceptId) openPanelId = null
  }

  function closeAllPanels() {
    closeOtherPanels(null)
    closeContextMenu()
  }

  function focusComposer() {
    if (streaming || !textarea || textarea.disabled) return
    try { textarea.focus({ preventScroll: true }) } catch { textarea.focus() }
  }

  function addReference(message) {
    if (!message || message.deleted) { toast('That message was deleted and cannot be referenced.', 'info'); return }
    if (String(message.id).startsWith('temp-') || message.status === 'streaming') {
      toast('Wait until the message has finished sending before referencing it.', 'info')
      return
    }
    if (pendingReferences.some((ref) => ref.id === message.id)) {
      toast('That message is already in your references.', 'info')
      focusComposer()
      return
    }
    if (pendingReferences.length >= MAX_REFERENCES) {
      toast(`You can reference up to ${MAX_REFERENCES} messages in one reply.`, 'error')
      return
    }
    pendingReferences.push({
      id: message.id, role: message.role, author: authorFor(message), createdAt: message.createdAt || Date.now(),
      excerpt: excerptOf(message.content, 150),
    })
    renderReferencesBar()
    haptic(10)
    refsStatus.textContent = `Referencing ${authorFor(message)}: ${excerptOf(message.content, 60)}. ${pendingReferences.length} of ${MAX_REFERENCES} references.`
    focusComposer()
    const el = messageEls.get(message.id)
    if (el) {
      el.classList.add('msg-referenced')
      setTimeout(() => el.classList.remove('msg-referenced'), 900)
    }
  }

  function removeReference(refId) {
    pendingReferences = pendingReferences.filter((ref) => ref.id !== refId)
    renderReferencesBar()
    refsStatus.textContent = pendingReferences.length ? `${pendingReferences.length} reference${pendingReferences.length === 1 ? '' : 's'} remaining.` : 'No references selected.'
    focusComposer()
  }

  function renderReferencesBar() {
    if (!refsBar) return
    refsBar.replaceChildren(
      ...(pendingReferences.length ? [
        h('div', { class: 'refs-head' },
          icon('reply', 13),
          h('span', { class: 'refs-title' }, `Referencing ${pendingReferences.length} message${pendingReferences.length === 1 ? '' : 's'} — quoted word for word to the model`),
          h('button', { type: 'button', class: 'refs-clear', onClick: () => { pendingReferences = []; renderReferencesBar(); refsStatus.textContent = 'No references selected.'; focusComposer() } }, 'Clear all'),
        ),
      ] : []),
      ...pendingReferences.map((ref) => h('div', { class: 'ref-chip', 'data-ref-id': ref.id },
        h('span', { class: 'ref-chip-bar', 'aria-hidden': 'true' }),
        h('span', { class: 'ref-chip-text' },
          h('strong', null, ref.author),
          h('span', { class: 'ref-chip-excerpt' }, ref.excerpt),
        ),
        h('button', {
          type: 'button', class: 'chip-x', 'aria-label': `Cancel reference to ${ref.author}’s message`, title: 'Cancel reference',
          onClick: () => removeReference(ref.id),
        }, icon('x', 12)),
      )),
    )
    refsBar.hidden = pendingReferences.length === 0
    composerEl?.classList.toggle('has-refs', pendingReferences.length > 0)
  }

  function jumpToMessage(messageId) {
    const target = messages.find((item) => item.id === messageId)
    if (!target || target.deleted) {
      toast('The original message was deleted, so there is nothing to jump to.', 'info')
      return
    }
    const el = messageEls.get(messageId)
    if (!el) { toast('That message is not available in this conversation view.', 'info'); return }
    closeAllPanels()
    const reduce = prefersReducedMotion()
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' })
    el.classList.remove('msg-highlight')
    void el.offsetWidth
    el.classList.add('msg-highlight')
    setTimeout(() => el.classList.remove('msg-highlight'), 2200)
    try { el.focus({ preventScroll: true }) } catch { /* not focusable */ }
  }

  function referencesRow(message) {
    const refs = message.meta?.references
    if (!Array.isArray(refs) || !refs.length) return null
    return h('div', { class: 'msg-refs', 'aria-label': 'Referenced messages' }, ...refs.map((ref) => {
      const target = messages.find((item) => item.id === ref.id)
      const missing = !target || target.deleted
      return h('button', {
        type: 'button', class: `msg-ref${missing ? ' is-missing' : ''}`,
        title: missing ? 'The original message was deleted' : 'Jump to the referenced message',
        'aria-label': `Referenced message from ${ref.author}${missing ? ' (deleted)' : ''}: ${ref.excerpt}. ${missing ? '' : 'Jump to the original.'}`,
        onClick: () => jumpToMessage(ref.id),
      },
        icon('reply', 13),
        h('span', { class: 'msg-ref-meta' },
          h('strong', null, ref.author),
          h('span', null, missing ? 'Original message deleted' : relativeTime(ref.createdAt)),
        ),
        h('span', { class: 'msg-ref-excerpt' }, ref.excerpt),
      )
    }))
  }

  /** Short outcome label for one skill call: running, done with a count, refused or failed. */
  function skillCallStatus(call) {
    if (call.status === 'running') return 'Running…'
    if (call.status === 'ok') {
      if (typeof call.itemCount !== 'number') return 'Done'
      return `${call.itemCount} item${call.itemCount === 1 ? '' : 's'}`
    }
    if (call.status === 'refused') return 'Refused'
    return 'Failed'
  }

  function skillCallRow(call) {
    const status = call.status || 'running'
    const iconName = status === 'ok' ? 'check' : status === 'running' ? 'clock' : 'alert'
    return h('li', { class: `skill-call is-${status}`, 'data-skill': call.skill || '', 'data-status': status },
      h('span', { class: 'skill-call-icon', 'aria-hidden': 'true' }, icon(iconName, 13)),
      h('span', { class: 'skill-call-main' },
        h('span', { class: 'skill-call-name' },
          call.skillName || call.skill || 'Skill',
          call.providerName && call.providerName !== 'Unknown' ? h('span', { class: 'skill-call-provider' }, ` · ${call.providerName}`) : null,
        ),
        h('span', { class: 'skill-call-input' }, call.input ? `Input: “${call.input}”` : 'Input: none'),
        status === 'running'
          ? h('span', { class: 'skill-call-live' }, `Checking ${call.providerName || 'the service'}…`)
          : call.error ? h('span', { class: 'skill-call-error' }, call.error) : null,
      ),
      h('span', { class: 'skill-call-status' }, skillCallStatus(call)),
    )
  }

  /** The "Skills used in this reply" panel: which skill ran, with what input, and how it ended. */
  function skillCallsBlock(calls) {
    if (!Array.isArray(calls) || !calls.length) return null
    return h('div', { class: 'msg-skills', 'aria-label': 'Skills used in this reply' },
      h('div', { class: 'msg-skills-head' }, icon('layers', 13), `Skills used (${calls.length})`),
      h('ul', { class: 'skill-calls' }, ...calls.map(skillCallRow)),
    )
  }

  function skillCallsRow(message) {
    return skillCallsBlock(message.skillCalls)
  }

  function renderSkillCalls(host, calls) {
    if (!host) return
    const block = skillCallsBlock(calls)
    host.replaceChildren(...(block ? [block] : []))
  }

  function tagsRow(message) {
    if (!message.tags?.length) return null
    return h('div', { class: 'msg-tags', 'aria-label': 'Tags' }, ...message.tags.map((tag) => h('span', { class: 'tag-pill' }, icon('tag', 11), tag)))
  }

  function flagsNode(message) {
    return [
      ...(message.editedAt ? [h('span', { class: 'msg-edited', title: 'This message was edited' }, '· edited')] : []),
      ...(message.bookmarked ? [h('span', { class: 'msg-flag' }, icon('bookmark-filled', 12), 'Bookmarked')] : []),
    ]
  }

  async function toggleBookmark(message) {
    closeAllPanels()
    const next = !message.bookmarked
    try {
      await api(`/api/messages/${encodeURIComponent(message.id)}/bookmark`, { method: 'POST', body: { bookmarked: next } })
      message.bookmarked = next
      refreshMessageMeta(message)
      haptic(next ? 10 : 4)
      toast(next ? 'Message bookmarked.' : 'Bookmark removed.', 'success')
    } catch (error) {
      toast(error.message || 'Could not update the bookmark.', 'error')
    }
  }

  function editTags(message) {
    closeAllPanels()
    const input = h('input', {
      class: 'input', id: 'tag-input', type: 'text', value: (message.tags || []).join(', '),
      placeholder: 'idea, follow-up, launch', autocomplete: 'off', maxlength: '240',
    })
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true })
    const cancel = h('button', { type: 'button', class: 'btn btn-secondary', onClick: () => modal.close() }, 'Cancel')
    const save = h('button', { type: 'button', class: 'btn btn-primary' }, 'Save tags')
    let busy = false
    async function submit() {
      if (busy) return
      error.hidden = true
      const tags = input.value.split(',').map((tag) => tag.trim()).filter(Boolean)
      if (tags.length > 8) { error.textContent = 'Use up to 8 tags.'; error.hidden = false; input.focus(); return }
      busy = true
      save.disabled = true
      save.replaceChildren('Saving…')
      try {
        const data = await api(`/api/messages/${encodeURIComponent(message.id)}/tags`, { method: 'POST', body: { tags } })
        message.tags = data.tags
        refreshMessageMeta(message)
        modal.close()
        toast(data.tags.length ? `Tags saved: ${data.tags.join(', ')}.` : 'Tags cleared.', 'success')
      } catch (failure) {
        busy = false
        save.disabled = false
        save.replaceChildren('Save tags')
        error.textContent = failure.message || 'Could not save the tags.'
        error.hidden = false
      }
    }
    const form = h('form', { onSubmit: (event) => { event.preventDefault(); submit() } },
      error,
      h('div', { class: 'field', style: { marginBottom: 0 } },
        h('label', { for: 'tag-input' }, 'Tags for this message'),
        input,
        h('span', { class: 'hint' }, 'Separate tags with commas. Up to 8 tags, 24 characters each. Leave empty to clear them.'),
      ),
    )
    const modal = openModal({ title: 'Tag message', content: form, footer: [cancel, save] })
    setTimeout(() => input.focus(), 40)
  }

  function editMessage(message) {
    if (message.role !== 'user') { toast('Only your own messages can be edited.', 'info'); return }
    closeAllPanels()
    const previous = message.content
    const input = h('textarea', { class: 'input textarea', id: 'edit-message-input', rows: '5', maxlength: '12000', required: true })
    input.value = previous
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true })
    const cancel = h('button', { type: 'button', class: 'btn btn-secondary', onClick: () => modal.close() }, 'Cancel')
    const save = h('button', { type: 'button', class: 'btn btn-primary' }, 'Save changes')
    let busy = false
    async function submit() {
      if (busy) return
      error.hidden = true
      const content = input.value.trim()
      if (!content) { error.textContent = 'A message cannot be empty. Delete it instead if you no longer want it.'; error.hidden = false; input.focus(); return }
      if (content === previous) { modal.close(); return }
      busy = true
      save.disabled = true
      save.replaceChildren('Saving…')
      try {
        const data = await api(`/api/messages/${encodeURIComponent(message.id)}`, { method: 'PATCH', body: { content } })
        Object.assign(message, data.message)
        refreshMessageMeta(message)
        modal.close()
        toast('Message updated. Earlier replies are not rewritten; future questions see the edited text.', 'success')
      } catch (failure) {
        busy = false
        save.disabled = false
        save.replaceChildren('Save changes')
        error.textContent = failure.message || 'Could not save the edit.'
        error.hidden = false
      }
    }
    const form = h('form', { onSubmit: (event) => { event.preventDefault(); submit() } },
      error,
      h('div', { class: 'field', style: { marginBottom: 0 } }, h('label', { for: 'edit-message-input' }, 'Message'), input),
      h('p', { class: 'hint', style: { marginTop: '8px' } }, 'Edited messages get a small “edited” marker. Earlier replies are not regenerated.'),
    )
    const modal = openModal({ title: 'Edit message', content: form, footer: [cancel, save] })
    setTimeout(() => { input.focus(); input.setSelectionRange(input.value.length, input.value.length) }, 40)
  }

  async function deleteMessage(message) {
    closeAllPanels()
    const mine = message.role === 'user'
    const ok = await confirmDialog({
      title: mine ? 'Delete this message?' : 'Delete this reply?',
      message: mine
        ? 'The message text is removed for good. A reply that referenced it will show that it was deleted. This cannot be undone.'
        : 'The reply text is removed for good and future questions will not see it. This cannot be undone.',
      confirmLabel: mine ? 'Delete message' : 'Delete reply', danger: true,
    })
    if (!ok) return
    try {
      await api(`/api/messages/${encodeURIComponent(message.id)}`, { method: 'DELETE' })
      message.deleted = true
      message.content = ''
      message.meta = null
      message.tags = []
      message.bookmarked = false
      message.editedAt = null
      pendingReferences = pendingReferences.filter((ref) => ref.id !== message.id)
      renderReferencesBar()
      const el = messageEls.get(message.id)
      if (el) {
        messageSwipe.get(message.id)?.destroy?.()
        messageSwipe.delete(message.id)
        const replacement = messageNode(message)
        el.replaceWith(replacement)
      }
      toast(mine ? 'Message deleted.' : 'Reply deleted.', 'success')
    } catch (error) {
      toast(error.message || 'Could not delete the message.', 'error')
    }
  }

  function messageActions(message) {
    if (!message || message.deleted || String(message.id).startsWith('temp-') || message.status === 'streaming') return []
    const actions = [
      { name: 'reference', hint: 'R', iconName: 'reply', label: 'Reference this message', run: () => addReference(message) },
    ]
    if (message.content) {
      actions.push({ name: 'copy', hint: 'C', iconName: 'copy', label: 'Copy message', run: () => { closeAllPanels(); copyText(message.content, 'Message copied.') } })
      if (message.role !== 'user') {
        actions.push({ name: 'export', hint: 'X', iconName: 'download', label: 'Export reply…', run: () => exportReply(message) })
      }
    }
    actions.push({
      name: 'bookmark', hint: 'B', iconName: message.bookmarked ? 'bookmark-filled' : 'bookmark',
      label: message.bookmarked ? 'Remove bookmark' : 'Bookmark message', run: () => toggleBookmark(message),
    })
    actions.push({ name: 'tags', hint: 'T', iconName: 'tag', label: message.tags?.length ? 'Edit tags' : 'Add tags', run: () => editTags(message) })
    if (message.role === 'user') {
      actions.push({ name: 'edit', hint: 'E', iconName: 'pencil', label: 'Edit message', run: () => editMessage(message) })
    }
    actions.push({ name: 'delete', hint: 'Del', iconName: 'trash', label: 'Delete message', danger: true, run: () => deleteMessage(message) })
    return actions
  }

  function refreshMessageMeta(message) {
    const el = messageEls.get(message.id)
    if (!el) return
    const flags = el.querySelector('[data-flags]')
    if (flags) flags.replaceChildren(...flagsNode(message))
    const body = el.querySelector('.msg-body')
    if (body && message.role === 'user' && !message.deleted) body.textContent = message.content
    const existingTags = el.querySelector('.msg-tags')
    const nextTags = tagsRow(message)
    if (nextTags) {
      if (existingTags) existingTags.replaceWith(nextTags)
      else el.querySelector('.msg-main')?.appendChild(nextTags)
    } else existingTags?.remove()
    // Swipe panel and hover bar buttons reflect the new state.
    el.querySelectorAll('[data-action]').forEach((button) => {
      const action = messageActions(message).find((entry) => entry.name === button.dataset.action)
      if (!action) return
      button.replaceChildren(icon(action.iconName, button.dataset.compact === '1' ? 17 : 16), h('span', { class: button.dataset.compact === '1' ? 'sr-only' : null }, action.label))
      button.setAttribute('aria-label', action.label)
    })
  }

  function openContextMenu(x, y, message) {
    const actions = messageActions(message)
    if (!actions.length) return
    closeAllPanels()
    closeMenus()
    const menu = h('div', { class: 'ctx-menu', role: 'menu', 'aria-label': `Actions for message from ${authorFor(message)}` })
    for (const action of actions) {
      menu.appendChild(h('button', {
        type: 'button', class: `menu-item${action.danger ? ' danger' : ''}`, role: 'menuitem',
        onClick: () => { closeContextMenu(); action.run() },
      }, icon(action.iconName, 16), h('span', { class: 'grow' }, action.label), h('kbd', null, action.hint)))
    }
    menu.appendChild(h('p', { class: 'ctx-foot' }, 'Esc to close · ↑↓ to move'))
    document.body.appendChild(menu)
    const bounds = menu.getBoundingClientRect()
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - bounds.width - 8))}px`
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - bounds.height - 8))}px`
    openMenuEl = menu
    menu.addEventListener('keydown', (event) => {
      const items = [...menu.querySelectorAll('.menu-item')]
      const index = items.indexOf(document.activeElement)
      if (event.key === 'ArrowDown') { event.preventDefault(); items[(index + 1 + items.length) % items.length]?.focus() }
      else if (event.key === 'ArrowUp') { event.preventDefault(); items[(index - 1 + items.length) % items.length]?.focus() }
      else if (event.key === 'Escape') { event.preventDefault(); closeContextMenu() }
      else if (event.key === 'Tab') { closeContextMenu() }
    })
    requestAnimationFrame(() => menu.querySelector('.menu-item')?.focus({ preventScroll: true }))
  }

  function openMenuForMessage(article, message) {
    if (openMenuEl) { closeContextMenu(); return }
    const rect = article.getBoundingClientRect()
    openContextMenu(rect.left + 20, Math.min(rect.top + 28, window.innerHeight - 120), message)
  }

  function focusAdjacentMessage(article, delta) {
    const nodes = [...chatInner.querySelectorAll('.msg[tabindex="0"]')]
    const index = nodes.indexOf(article)
    const next = nodes[index + delta]
    if (next) next.focus()
    else if (index !== -1 && delta < 0) textarea?.focus()
  }

  function messageNode(message) {
    const mine = message.role === 'user'
    const deleted = !!message.deleted
    const temp = String(message.id).startsWith('temp-')
    const streamingNow = message.status === 'streaming'
    const swipable = !deleted && !temp && !streamingNow
    const panelWidth = Math.min(204, Math.max(172, Math.round((window.innerWidth || 1024) * 0.5)))

    const body = h('div', { class: 'msg-body' })
    if (deleted) body.textContent = 'This message was deleted.'
    else if (mine) body.textContent = message.content
    else buildAssistantBody(body, message, streamingNow)

    const main = h('div', { class: 'msg-main' },
      h('div', { class: 'msg-who' },
        h('strong', null, authorFor(message)),
        mine ? null : assistantModelBadge(message),
        h('span', null, relativeTime(message.createdAt || Date.now())),
        h('span', { class: 'msg-flags', 'data-flags': '' }, ...(deleted ? [] : flagsNode(message))),
      ),
      deleted ? null : referencesRow(message),
      body,
      deleted ? null : skillCallsRow(message),
      deleted ? null : tagsRow(message),
      mine && !deleted ? attachmentsRow(message.meta?.attachments) : null,
    )

    const avatar = h('span', { class: 'msg-avatar', 'aria-hidden': 'true', title: swipable ? 'Drag sideways for actions' : null },
      mine ? initials(user?.displayName) : icon(meta.iconName, 16))
    const slide = h('div', { class: 'msg-slide' }, avatar, main)

    const article = h('article', {
      class: `msg ${mine ? 'msg-user' : 'msg-assistant'}${deleted ? ' msg-tombstone' : ''}`,
      'data-message-id': message.id,
      'data-role': message.role,
      id: !temp ? `message-${message.id}` : null,
      tabindex: swipable ? '0' : null,
      'aria-label': swipable
        ? `${authorFor(message)}${mine ? '' : ', AI'}: ${excerptOf(deleted ? '' : message.content, 90) || 'no text'}. Press R to reference or Enter for actions.`
        : null,
      style: swipable ? { '--panel-w': `${panelWidth}px` } : null,
    })

    if (swipable) {
      const indicator = h('div', { class: 'msg-swipe-indicator', 'aria-hidden': 'true' },
        h('span', { class: 'msg-swipe-indicator-icon' }, icon('reply', 17)),
        h('span', { class: 'msg-swipe-indicator-label' }, 'Reference'),
      )
      const panelButtons = messageActions(message).map((action) => h('button', {
        type: 'button', class: `msg-panel-btn${action.danger ? ' danger' : ''}`, 'data-action': action.name,
        'aria-label': action.label, title: action.label, onClick: () => { closeAllPanels(); action.run() },
      }, icon(action.iconName, 17), h('span', { class: 'msg-panel-label' }, action.label.replace(' this message', '').replace(' message', '').replace('Remove ', ''))))
      const panel = h('div', { class: 'msg-swipe-panel', role: 'group', 'aria-label': 'Message actions', 'aria-hidden': 'true' }, ...panelButtons)
      panel.inert = true
      article.append(indicator, panel)
    }
    article.appendChild(slide)

    const quickActions = swipable ? messageActions(message).filter((action) => ['reference', 'copy', 'bookmark', 'delete'].includes(action.name)) : []
    if (swipable) {
      const moreActions = messageActions(message).filter((action) => ['tags', 'edit', 'delete'].includes(action.name))
      const quick = h('div', { class: 'msg-quick', role: 'toolbar', 'aria-label': 'Message shortcuts' },
        ...messageActions(message).filter((action) => action.name === 'reference' || action.name === 'copy').map((action) => h('button', {
          type: 'button', class: 'msg-quick-btn', 'data-action': action.name, 'aria-label': action.label, title: `${action.label} (${action.hint})`,
          onClick: () => { closeAllPanels(); action.run() },
        }, icon(action.iconName, 15))),
        h('button', {
          type: 'button', class: 'msg-quick-btn', 'aria-label': 'More message actions', title: 'More actions', 'aria-haspopup': 'menu',
          onClick: (event) => openMenuForMessage(article, message),
        }, icon('more', 15)),
      )
      void quickActions
      void moreActions
      article.appendChild(quick)
    }

    article.addEventListener('contextmenu', (event) => {
      if (!messageActions(message).length) return
      // Long-press on touch and right-click on desktop both land here.
      if (event.target.closest?.('a[href]')) return
      event.preventDefault()
      const rect = article.getBoundingClientRect()
      openContextMenu(event.clientX || rect.left + 24, event.clientY || rect.top + 24, message)
    })

    article.addEventListener('keydown', (event) => {
      if (event.target !== article) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (messageActions(message).length) {
        const key = event.key.toLowerCase()
        const byKey = { r: 'reference', c: 'copy', x: 'export', b: 'bookmark', t: 'tags', e: 'edit' }
        const wanted = byKey[key]
        if (wanted) {
          const action = messageActions(message).find((entry) => entry.name === wanted)
          if (action) { event.preventDefault(); action.run(); return }
        }
        if (key === 'enter' || key === ' ' || key === 'm' || key === 'delete') {
          event.preventDefault()
          openMenuForMessage(article, message)
          return
        }
        if (key === 'escape') { event.preventDefault(); closeAllPanels(); return }
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        focusAdjacentMessage(article, event.key === 'ArrowDown' ? 1 : -1)
      }
    })

    if (swipable) {
      const swipe = attachSwipe(article, {
        threshold: SWIPE_THRESHOLD,
        rightMax: 92,
        leftMax: panelWidth,
        mouseHandle: '.msg-avatar',
        ignoreInteractive: true,
        getRest: () => (openPanelId === message.id ? -panelWidth : 0),
        canRight: () => !streaming,
        canLeft: () => true,
        onStart: (direction) => {
          closeOtherPanels(message.id)
          closeContextMenu()
          closeMenus()
          article.classList.add('swiping')
          if (direction === 'right') article.classList.add('swipe-right')
        },
        onMove: (offset) => {
          const right = Math.max(0, offset)
          const ratio = Math.min(1, right / SWIPE_THRESHOLD)
          indicator.style.opacity = String(ratio)
          const armed = right >= SWIPE_THRESHOLD && offset > 0
          indicator.classList.toggle('armed', armed)
          article.classList.toggle('ref-armed', armed)
          if (armed && article.dataset.armed !== '1') { article.dataset.armed = '1'; haptic(14) }
          else if (!armed && article.dataset.armed === '1') delete article.dataset.armed
        },
        resolve: (offset) => {
          if (offset >= SWIPE_THRESHOLD) {
            // Committed right swipe: enter reference mode, then spring back.
            openPanelId = null
            addReference(message)
            return 0
          }
          if (offset <= -panelWidth * 0.55) {
            openPanelId = message.id
            setPanel(article, true)
            haptic(8)
            return -panelWidth
          }
          openPanelId = null
          return 0
        },
        onRest: (target) => {
          article.classList.remove('swiping', 'swipe-right', 'ref-armed')
          delete article.dataset.armed
          indicator.style.opacity = '0'
          indicator.classList.remove('armed')
          if (target === 0) setPanel(article, false)
        },
        onCancel: () => {
          article.classList.remove('swipe-right', 'ref-armed')
          delete article.dataset.armed
        },
      })
      messageSwipe.set(message.id, swipe)
    }

    messageEls.set(message.id, article)
    return article
  }

  function emptyState() {
    const scoped = projectName ? [h('span', { class: 'badge badge-accent' }, icon('folder', 13), `Project · ${projectName}`)] : []
    return h('div', { class: 'chat-empty' },
      h('span', { class: 'empty-mark' }, icon(meta.iconName, 24)),
      h('h2', null, meta.emptyTitle),
      h('p', null, meta.emptyText),
      scoped.length ? h('div', { class: 'scope-row' }, ...scoped) : null,
      h('div', { class: 'suggest-grid' },
        ...meta.suggestions.map(([title, prompt]) => h('button', {
          type: 'button', class: 'suggest-card',
          onClick: () => {
            if (!textarea) return
            textarea.value = prompt
            autoGrow()
            textarea.focus()
            textarea.setSelectionRange(prompt.length, prompt.length)
          },
        }, h('strong', null, title), h('span', null, prompt))),
      ),
    )
  }

  function renderHistory() {
    chatInner.replaceChildren()
    messageEls.clear()
    messageSwipe.clear()
    openPanelId = null
    if (!messages.length) { chatInner.appendChild(emptyState()); return }
    const fragment = document.createDocumentFragment()
    for (const message of messages) fragment.appendChild(messageNode(message))
    chatInner.appendChild(fragment)
  }

  /* --------------------------------- Skills --------------------------------- */

  /** Plain-language availability line for one skill in the picker. */
  function skillPickerNote(skill) {
    if (!skill.configured) return `Needs ${skill.missing.join(', ')} on the server`
    if (!skill.connected) return `Connect ${skill.providerName} on the Integrations page to use it`
    return skill.providerSummary || skill.description
  }

  function renderSkillsButton() {
    if (!skillsBtn) return
    const count = enabledSkills.size
    skillsCountEl.textContent = count ? String(count) : ''
    skillsCountEl.hidden = count === 0
    const label = count ? `Skills: ${count} on` : 'Skills: none on'
    skillsBtn.title = `${label} in this conversation`
    skillsBtn.setAttribute('aria-label', label)
    skillsBtn.classList.toggle('is-on', count > 0)
  }

  function renderSkillsMenu() {
    if (!skillsMenu) return
    const rows = [
      h('p', { class: 'menu-head' }, 'Skills in this conversation'),
      h('p', { class: 'menu-note skills-note' }, skillsCatalog.length
        ? 'On skills run by themselves when the assistant needs them. Every call is listed on the reply with the input it used.'
        : 'This deployment does not offer any skills yet, so there is nothing to switch on here.'),
    ]
    let lastProvider = null
    for (const skill of skillsCatalog) {
      if (skill.provider !== lastProvider) {
        lastProvider = skill.provider
        rows.push(h('p', { class: 'skills-group', 'aria-hidden': 'true' }, skill.providerName))
      }
      const on = enabledSkills.has(skill.id)
      rows.push(h('button', {
        type: 'button', class: `menu-item skill-toggle${on ? ' is-on' : ''}`, role: 'menuitemcheckbox', 'aria-checked': String(on),
        'data-skill': skill.id, disabled: !skill.available, title: skill.description || skill.name,
        onClick: (event) => { event.stopPropagation(); toggleSkill(skill.id) },
      },
        icon(skill.providerIcon || 'layers', 16),
        h('span', { class: 'grow' },
          h('span', { class: 'skill-toggle-name' }, skill.name),
          h('small', null, skillPickerNote(skill)),
        ),
        on ? h('span', { class: 'checkmark' }, icon('check', 15)) : null,
      ))
    }
    rows.push(h('p', { class: 'menu-note' },
      'Connections and permissions live on the ',
      h('a', { class: 'link-accent', href: '/app/integrations', 'data-link': '', onClick: (event) => { event.stopPropagation(); closeMenus() } }, 'Integrations page'),
      '.',
    ))
    skillsMenu.replaceChildren(...rows)
  }

  async function toggleSkill(skillId) {
    if (streaming) { toast('Wait for the current reply to finish before changing skills.', 'info'); return }
    const skill = skillsCatalog.find((entry) => entry.id === skillId)
    if (!skill || !skill.available) return
    const previous = new Set(enabledSkills)
    const next = new Set(enabledSkills)
    if (next.has(skillId)) next.delete(skillId)
    else next.add(skillId)
    enabledSkills = next
    renderSkillsButton()
    renderSkillsMenu()
    if (!conversation) return
    try {
      const data = await api(`/api/conversations/${encodeURIComponent(conversation.id)}`, { method: 'PATCH', body: { skills: [...next] } })
      if (Array.isArray(data?.skills)) {
        enabledSkills = new Set(data.skills)
        renderSkillsButton()
        renderSkillsMenu()
      }
    } catch (error) {
      // Put the switch back the way it was and say why.
      enabledSkills = previous
      renderSkillsButton()
      renderSkillsMenu()
      toast(error.message || 'Could not save the skill selection.', 'error')
    }
  }

  function toggleSkillsMenu(force) {
    if (!skillsMenu) return
    const willOpen = typeof force === 'boolean' ? force : skillsMenu.hasAttribute('hidden')
    if (streaming) return
    if (willOpen) {
      // Opening the skills menu closes the other menus without closing itself.
      modelMenu.setAttribute('hidden', '')
      modelBtn.setAttribute('aria-expanded', 'false')
      const menu = document.getElementById('conversation-menu')
      if (menu) menu.setAttribute('hidden', '')
      document.getElementById('conversation-menu-btn')?.setAttribute('aria-expanded', 'false')
      closeAttachMenu()
      renderSkillsMenu()
      skillsMenu.removeAttribute('hidden')
    } else {
      skillsMenu.setAttribute('hidden', '')
    }
    skillsBtn.setAttribute('aria-expanded', String(willOpen))
  }

  /* -------------------------------- Composer -------------------------------- */

  skillsCountEl = h('span', { class: 'skills-count', hidden: true })
  skillsBtn = h('button', {
    type: 'button', class: 'btn btn-ghost btn-icon composer-skills-btn', id: 'composer-skills-btn',
    'aria-label': 'Skills: none on', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': 'composer-skills-menu',
    title: 'Skills in this conversation',
    onClick: (event) => { event.stopPropagation(); toggleSkillsMenu() },
  }, icon('layers', 18), skillsCountEl)
  skillsMenu = h('div', { class: 'menu skills-menu', id: 'composer-skills-menu', role: 'menu', 'aria-label': 'Skills', hidden: true })
  skillsWrap = h('div', { class: 'menu-wrap', id: 'composer-skills-wrap', onKeydown: (event) => {
    if (event.key === 'Escape' && skillsMenu && !skillsMenu.hasAttribute('hidden')) {
      event.preventDefault()
      closeSkillsMenu()
      skillsBtn.focus()
    }
  } }, skillsBtn, skillsMenu)

  textarea = h('textarea', { id: 'composer-input', rows: '1', placeholder: meta.placeholder, 'aria-label': 'Message', enterkeyhint: 'send', maxlength: '12000' })
  composerAttachments = h('div', { class: 'composer-attachments', hidden: true })
  const composerWarning = h('p', { class: 'composer-warning', role: 'status', hidden: true }, icon('alert', 14), h('span'))
  refsBar = h('div', { class: 'composer-refs', hidden: true })
  refsStatus = h('span', { class: 'sr-only', role: 'status', 'aria-live': 'polite' })
  const fileInput = h('input', { type: 'file', id: 'composer-file-input', hidden: true, multiple: true, accept: ACCEPT, tabindex: '-1', onChange: handleFiles })
  attachBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-icon', id: 'composer-attach-btn', 'aria-label': 'Attach files', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': 'composer-attach-menu', title: 'Attach text files, images (PNG, JPEG, WebP, GIF), a PDF, or Word, Excel or PowerPoint files (.docx, .xlsx, .pptx). Up to 3 files; images and PDFs up to 4 MB each, Office files up to 8 MB each.', onClick: (event) => { event.stopPropagation(); toggleAttachMenu() } }, icon('paperclip', 18))
  attachMenu = h('div', { class: 'menu attach-menu', id: 'composer-attach-menu', role: 'menu', 'aria-label': 'Attach files', hidden: true },
    h('button', {
      type: 'button', class: 'menu-item', role: 'menuitem', id: 'attach-choose-files',
      onClick: () => { closeAttachMenu(); fileInput.click() },
    }, icon('paperclip', 16), h('span', { class: 'grow' }, 'Choose files…', h('small', null, 'Text, image, PDF or Office file from this device'))),
    h('p', { class: 'menu-head' }, 'Or try a bundled sample'),
    ...SAMPLE_FILES.map((sample) => h('button', {
      type: 'button', class: 'menu-item', role: 'menuitem', 'data-attach-sample': sample.key, id: `attach-sample-${sample.key}`,
      onClick: () => chooseSample(sample.key),
    }, icon(sample.icon, 16), h('span', { class: 'grow' }, sample.label, h('small', null, sample.note)))),
    h('p', { class: 'menu-note' }, 'Sample files are real files that go through the same picker checks as a file from your device. Send stays disabled until a model provider is connected.'),
  )
  const attachWrap = h('div', { class: 'menu-wrap', id: 'composer-attach-wrap', onKeydown: (event) => {
    if (event.key === 'Escape' && attachMenu && !attachMenu.hasAttribute('hidden')) {
      event.preventDefault()
      attachBtn.focus()
      closeAttachMenu()
    }
  } }, attachBtn, attachMenu)
  sendBtn = h('button', { type: 'button', class: 'btn btn-primary btn-icon composer-send', 'aria-label': 'Send message', onClick: () => { if (streaming) stopStreaming(); else sendMessage() } }, icon('arrowup', 17))

  bannerEl = h('div', { class: 'provider-inline', role: 'status', hidden: true },
    icon('alert', 17),
    h('span', { class: 'grow', id: 'provider-banner-text' }),
    h('a', { class: 'btn btn-secondary btn-sm', href: '/app/models', 'data-link': '' }, 'Model setup'),
  )
  bannerText = bannerEl.querySelector('#provider-banner-text')

  function updateBanner() {
    if (!configured) {
      bannerText.replaceChildren(h('strong', null, 'No model provider is connected. '), 'Add a provider key to your deployment, then reload this page. Conversations and projects still work without one.')
      bannerEl.hidden = false
      return
    }
    const blocked = selectedUnavailable()
    if (blocked) {
      bannerText.replaceChildren(h('strong', null, `${blocked.label} needs ${blocked.requirement}. `), 'Pick another model or Auto to send messages.')
      bannerEl.hidden = false
      return
    }
    bannerEl.hidden = true
  }

  function pendingMediaKinds() {
    return [...new Set(pendingAttachments.filter((file) => file.kind === 'image' || file.kind === 'pdf').map((file) => file.kind))]
  }

  function mediaWords(kinds) {
    if (kinds.length === 2) return 'images or PDFs'
    return kinds[0] === 'pdf' ? 'PDFs' : 'images'
  }

  /** Plain-language reason the current model choice cannot read the pending images/PDFs. */
  function attachmentSupportProblem() {
    const kinds = pendingMediaKinds()
    if (!kinds.length || !configured || selectedUnavailable()) return null
    const accepts = (model) => kinds.every((kind) => (model.modalities || []).includes(kind))
    if (selectedModel === 'auto' && available().some(accepts)) return null
    if (selectedModel !== 'auto' && accepts(modelById(models, selectedModel) || {})) return null
    const words = mediaWords(kinds)
    const capable = models.filter(accepts)
    const ready = capable.filter((model) => model.available).map((model) => model.label)
    const missing = capable.filter((model) => !model.available).map((model) => `${model.label} (needs ${model.requirement})`)
    if (selectedModel === 'auto') {
      return `None of the connected models can read ${words}. Connect ${missing.join(' or ') || 'a model that supports them'}, or remove the attachment.`
    }
    const label = modelById(models, selectedModel)?.label || 'This model'
    return ready.length
      ? `${label} cannot read ${words}. Switch to ${ready.join(' or ')}, or remove the attachment.`
      : `${label} cannot read ${words}. Connect ${missing.join(' or ') || 'a model that supports them'}, or remove the attachment.`
  }

  function updateAttachmentSupport() {
    const problem = streaming ? null : attachmentSupportProblem()
    composerWarning.hidden = !problem
    if (problem) composerWarning.lastElementChild.textContent = problem
  }

  function canSend() {
    if (streaming) return true
    if (!configured) return false
    if (selectedUnavailable()) return false
    if (attachmentSupportProblem()) return false
    return true
  }

  function syncSend() {
    updateAttachmentSupport()
    sendBtn.classList.toggle('is-stop', streaming)
    sendBtn.disabled = !canSend()
    sendBtn.replaceChildren(icon(streaming ? 'stop' : 'arrowup', 17))
    sendBtn.setAttribute('aria-label', streaming ? 'Stop generating' : 'Send message')
    sendBtn.title = streaming ? 'Stop generating' : 'Send message'
    attachBtn.disabled = streaming
    if (skillsBtn) skillsBtn.disabled = streaming
    if (streaming) {
      closeAttachMenu()
      closeSkillsMenu()
    }
  }

  function autoGrow() {
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`
  }

  function renderAttachmentChips() {
    composerAttachments.replaceChildren(...pendingAttachments.map((file, index) => h('span', { class: 'chip' },
      file.kind === 'image'
        ? h('img', { class: 'chip-thumb', src: `data:${file.mime};base64,${file.data}`, alt: '' })
        : icon(attachmentIcon(file), 14),
      h('span', { class: 'chip-name' }, file.name),
      h('span', { class: 'chip-kind' }, file.kind === 'text' ? 'Text' : attachmentKindLabel(file)),
      h('button', { type: 'button', class: 'chip-x', 'aria-label': `Remove ${file.name}`, onClick: () => { pendingAttachments.splice(index, 1); renderAttachmentChips() } }, icon('x', 12)),
    )))
    composerAttachments.hidden = pendingAttachments.length === 0
    syncSend()
  }

  async function handleFiles() {
    const chosen = [...(fileInput.files || [])]
    fileInput.value = ''
    if (!chosen.length) return
    await ingestFiles(chosen)
  }

  /**
   * Fetch a bundled sample, wrap it in a real File and hand it to the hidden
   * input so its change event runs the exact same path as the device picker.
   */
  async function chooseSample(key) {
    const sample = SAMPLE_FILES.find((item) => item.key === key)
    if (!sample || streaming) return
    closeAttachMenu()
    if (pendingAttachments.length >= MAX_ATTACHMENTS) {
      toast(`You can attach up to ${MAX_ATTACHMENTS} files per message.`, 'error')
      textarea.focus()
      return
    }
    let response
    try {
      response = await fetch(sample.path, { credentials: 'same-origin' })
    } catch {
      toast(`${sample.label} could not be loaded. Check your connection and try again.`, 'error')
      return
    }
    if (!response.ok) {
      toast(`${sample.label} could not be loaded (${response.status}).`, 'error')
      return
    }
    let file
    try {
      file = new File([await response.blob()], sample.name, { type: sample.type })
    } catch {
      toast(`${sample.label} could not be read.`, 'error')
      return
    }
    try {
      const transfer = new DataTransfer()
      transfer.items.add(file)
      fileInput.files = transfer.files
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    } catch {
      // Very old browsers without DataTransfer: feed the same File in directly.
      await ingestFiles([file])
    }
  }

  async function ingestFiles(chosen) {
    let room = MAX_ATTACHMENTS - pendingAttachments.length
    if (room <= 0) { toast(`You can attach up to ${MAX_ATTACHMENTS} files per message.`, 'error'); return }
    if (chosen.length > room) toast(`Only the first ${room} file(s) were added — the limit is ${MAX_ATTACHMENTS} per message.`, 'info')
    for (const file of chosen.slice(0, room)) {
      const ext = extensionOf(file.name)
      const kind = kindOfFile(file.name)
      const name = file.name.slice(0, 120)
      if (!kind) { toast(`${file.name} is not a supported file. Attach text files, PNG, JPEG, WebP or GIF images, a PDF, or a Word, Excel or PowerPoint file (.docx, .xlsx, .pptx).`, 'error'); continue }
      if (kind === 'text') {
        if (file.size > 400_000) { toast(`${file.name} is too large. Keep text attachments under 40,000 characters.`, 'error'); continue }
        let text
        try { text = await file.text() } catch { toast(`${file.name} could not be read.`, 'error'); continue }
        if (text.length > MAX_ATTACHMENT_CHARS) { toast(`${file.name} has more than ${MAX_ATTACHMENT_CHARS.toLocaleString()} characters.`, 'error'); continue }
        const total = pendingAttachments.reduce((sum, item) => sum + (item.kind === 'text' ? item.text.length : 0), 0) + text.length
        if (total > MAX_ATTACHMENT_TOTAL) { toast('Those files exceed the 90,000 character total. Remove one and try again.', 'error'); continue }
        pendingAttachments.push({ name, kind: 'text', text })
        room--
        continue
      }
      if (kind === 'office') {
        // Office files are uploaded as-is; the server checks the document type and extracts text.
        if (file.size > MAX_OFFICE_BYTES) { toast(`${file.name} is larger than 8 MB. Word, Excel and PowerPoint files can be at most 8 MB each.`, 'error'); continue }
        const officeTotal = pendingAttachments.reduce((sum, item) => sum + (item.kind === 'office' ? item.bytes : 0), 0) + file.size
        if (officeTotal > MAX_OFFICE_TOTAL_BYTES) { toast('Office files can total at most 16 MB per message. Remove one and try again.', 'error'); continue }
        let officeBuffer
        try { officeBuffer = await file.arrayBuffer() } catch { toast(`${file.name} could not be read.`, 'error'); continue }
        const officeBytes = new Uint8Array(officeBuffer)
        if (!validFileSignature(ext, officeBytes)) {
          toast(`${file.name} is not a valid ${ext.toUpperCase()} file. Its contents do not match its extension.`, 'error')
          continue
        }
        pendingAttachments.push({ name, kind: 'office', ext, mime: OFFICE_TYPES[ext], bytes: officeBytes.length, data: bytesToBase64(officeBuffer) })
        room--
        continue
      }
      // Images and PDFs travel as base64 bytes and are sent as native model inputs.
      if (file.size > MAX_MEDIA_BYTES) { toast(`${file.name} is larger than 4 MB. Images and PDFs can be at most 4 MB each.`, 'error'); continue }
      const mediaTotal = pendingAttachments.reduce((sum, item) => sum + (item.kind === 'text' ? 0 : item.kind === 'office' ? 0 : item.bytes), 0) + file.size
      if (mediaTotal > MAX_MEDIA_TOTAL_BYTES) { toast('Images and PDFs can total at most 8 MB per message. Remove one and try again.', 'error'); continue }
      let buffer
      try { buffer = await file.arrayBuffer() } catch { toast(`${file.name} could not be read.`, 'error'); continue }
      const bytes = new Uint8Array(buffer)
      if (!validFileSignature(ext, bytes)) {
        toast(`${file.name} is not a valid ${kind === 'pdf' ? 'PDF file' : `${ext.toUpperCase()} image`}. Its contents do not match its extension.`, 'error')
        continue
      }
      pendingAttachments.push({
        name, kind, mime: kind === 'pdf' ? 'application/pdf' : IMAGE_TYPES[ext], bytes: bytes.length, data: bytesToBase64(buffer),
      })
      room--
    }
    renderAttachmentChips()
    textarea.focus()
  }

  textarea.addEventListener('input', autoGrow)
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault()
      if (!streaming) sendMessage()
    }
  })

  composerEl = h('div', { class: 'composer' },
    refsBar,
    composerAttachments,
    textarea,
    h('div', { class: 'composer-row' },
      h('div', { class: 'composer-tools' }, skillsWrap, attachWrap, fileInput, refsStatus),
      sendBtn,
    ),
  )
  const composerDock = h('div', { class: 'composer-dock' },
    h('div', { class: 'composer-inner' },
      bannerEl,
      composerEl,
      composerWarning,
      h('p', { class: 'composer-hint' },
        h('span', { class: 'desktop-only' }, 'Enter to send · Shift+Enter for a new line · '), 'Swipe a message right to reference it',
      ),
    ),
  )

  // Sable Code only: the workbench (JavaScript editor, in-browser sandbox,
  // diffs). The draft is fetched before the conversation renders so code-block
  // "Diff with scratchpad" buttons and the panel open with the saved text.
  if (surface === 'code') {
    let savedDraft = ''
    try {
      const data = await api('/api/code/draft')
      if (typeof data?.draft?.content === 'string') savedDraft = data.draft.content
    } catch {
      // The workbench still works without a loaded draft; saving reports its own error.
    }
    workbench = createWorkbench({
      draft: savedDraft,
      startOpen: savedDraft.length > 0,
      onSave: async (content) => { await api('/api/code/draft', { method: 'PUT', body: { content } }) },
    })
    workspace = createWorkspace()
  }

  const pageBody = h('div', { class: 'chat-page' }, chatScroll, workbench ? workbench.el : null, workspace ? workspace.el : null, composerDock)

  // Scrolling or tapping elsewhere dismisses open panels and menus.
  chatScroll.addEventListener('scroll', () => { closeAllPanels() }, { passive: true })
  document.addEventListener('pointerdown', (event) => {
    if (!workspaceEl?.isConnected) return
    if (openMenuEl && !openMenuEl.contains(event.target)) closeContextMenu()
    if (!event.target.closest?.('.msg')) closeOtherPanels(null)
  })
  window.addEventListener('resize', () => closeAllPanels())

  /* ------------------------------ Streaming -------------------------------- */

  function stopStreaming() {
    abortCtrl?.abort()
  }

  function makeStreamingNode(message) {
    const body = h('div', { class: 'msg-body' })
    const skillsHost = h('div', { class: 'msg-skills-host' })
    const who = h('div', { class: 'msg-who' }, h('strong', null, meta.assistant), h('span', { class: 'who-model' }), h('span', null, 'now'))
    const main = h('div', { class: 'msg-main' }, who, body, skillsHost)
    const el = h('article', { class: 'msg msg-assistant', 'data-role': 'assistant' },
      h('span', { class: 'msg-avatar', 'aria-hidden': 'true' }, icon(meta.iconName, 16)),
      main,
    )
    buildAssistantBody(body, message, true)
    return { el, body, who, skillsHost }
  }

  function scheduleStreamRender() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const draft = assistantDraft
      if (!draft) return
      buildAssistantBody(draft.body, draft.message, draft.message.status === 'streaming')
      renderSkillCalls(draft.skillsHost, draft.message.skillCalls)
      scrollToEnd()
    })
  }

  function finalizeDraft(done) {
    const draft = assistantDraft
    if (!draft) return
    assistantDraft = null
    const message = draft.message
    if (done) {
      if (done.assistantMessageId) message.id = done.assistantMessageId
      if (done.model) message.model = done.model
      message.status = done.status || 'complete'
      if (done.error) message.meta = { ...(message.meta || {}), error: done.error }
      // The server's log is the record of what ran; it replaces the live rows.
      if (Array.isArray(done.skillCalls)) message.skillCalls = done.skillCalls
      message.createdAt = done.createdAt || message.createdAt
      const modelTag = done.label ? h('span', { class: 'badge' }, done.label) : assistantModelBadge(message)
      draft.who.querySelector('.who-model')?.replaceWith(modelTag)
    } else {
      message.status = 'error'
    }
    // A call still marked running when the stream ended never reported back.
    if (Array.isArray(message.skillCalls)) {
      message.skillCalls = message.skillCalls.map((call) => call.status === 'running'
        ? { ...call, status: 'error', error: 'This skill call did not report back before the reply ended.' }
        : call)
    }
    const body = message.content ? message.meta?.error || (message.status === 'error' ? 'This reply was interrupted.' : null) : null
    if (message.status === 'error' && !message.content) {
      buildAssistantBody(draft.body, { content: '', status: 'error' }, false)
      message.meta = { ...(message.meta || {}), error: message.meta?.error || 'This reply was interrupted before any text arrived.' }
    } else {
      buildAssistantBody(draft.body, message, false)
    }
    renderSkillCalls(draft.skillsHost, message.skillCalls)
    draft.el.querySelector('.msg-actions')?.remove()
    draft.el.querySelector('.msg-main')?.appendChild(actionsRow(message))
    void body
    // Swap the streaming bubble for a fully interactive message row.
    if (message.id && message.content) {
      const replacement = messageNode(message)
      draft.el.replaceWith(replacement)
      scrollToEnd()
    }
  }

  async function sendMessage() {
    if (streaming) return
    const content = textarea.value.trim()
    const files = pendingAttachments.slice()
    const references = pendingReferences.slice()
    if (!content && !files.length) { textarea.focus(); return }
    if (!configured) { toast('Connect a model provider before sending a message.', 'error'); return }
    const blocked = selectedUnavailable()
    if (blocked) { toast(`${blocked.label} is not connected. Pick another model or Auto.`, 'error'); return }

    closeAllPanels()
    const metaObject = {}
    if (files.length) metaObject.attachments = files.map((file) => ({ name: file.name, kind: file.kind }))
    if (references.length) {
      metaObject.references = references.map((ref) => ({ id: ref.id, role: ref.role, author: ref.author, createdAt: ref.createdAt, excerpt: ref.excerpt }))
    }
    const tempUser = {
      id: `temp-${Date.now()}`, role: 'user', content, createdAt: Date.now(), status: 'complete',
      meta: Object.keys(metaObject).length ? metaObject : null,
    }
    if (!messages.length) chatInner.replaceChildren()
    messages.push(tempUser)
    const tempUserNode = messageNode(tempUser)
    chatInner.appendChild(tempUserNode)

    const assistant = { id: null, role: 'assistant', content: '', status: 'streaming', model: null, createdAt: Date.now(), skillCalls: [] }
    const streamNode = makeStreamingNode(assistant)
    assistantDraft = { message: assistant, ...streamNode }
    messages.push(assistant)
    chatInner.appendChild(streamNode.el)

    textarea.value = ''
    autoGrow()
    pendingAttachments = []
    pendingReferences = []
    renderAttachmentChips()
    renderReferencesBar()
    streaming = true
    abortCtrl = new AbortController()
    syncSend()
    scrollToEnd(true)

    let convId = conversation?.id
    let createdConversation = false
    let sawMeta = false
    try {
      if (!conversation) {
        // Skills switched on before the first message travel with the new conversation.
        const createBody = { surface, model: selectedModel, projectId: projectId || undefined }
        if (enabledSkills.size) createBody.skills = [...enabledSkills]
        const data = await api('/api/conversations', { method: 'POST', body: createBody })
        conversation = data.conversation
        convId = conversation.id
        createdConversation = true
        if (Array.isArray(data.skills)) {
          enabledSkills = new Set(data.skills)
          renderSkillsButton()
        }
        history.replaceState(null, '', `/app/${surface}/${conversation.id}`)
        refreshRecents(workspaceEl, conversation.id)
      }
      const payload = { content, model: selectedModel, attachments: files }
      if (references.length) payload.references = references.map((ref) => ref.id)
      await streamChat(convId, payload, {
        signal: abortCtrl.signal,
        onMeta: (info) => {
          sawMeta = true
          const draft = assistantDraft
          if (draft) {
            draft.message.model = info.model
            draft.who.querySelector('.who-model')?.replaceWith(h('span', { class: 'badge' }, info.fallback ? `${info.label} · fallback` : info.label))
          }
          if (info.userMessageId) {
            tempUser.id = info.userMessageId
            tempUserNode.id = `message-${info.userMessageId}`
            tempUserNode.dataset.messageId = info.userMessageId
            if (messageEls.get(tempUser.id)) messageEls.delete(tempUser.id)
          }
          if (info.title && conversation) {
            conversation.title = info.title
            syncTopbarTitle()
          }
        },
        onDelta: (payloadDelta) => {
          const draft = assistantDraft
          if (!draft || typeof payloadDelta.text !== 'string') return
          draft.message.content += payloadDelta.text
          scheduleStreamRender()
        },
        onSkillStart: (info) => {
          const draft = assistantDraft
          if (!draft || !info) return
          if (!Array.isArray(draft.message.skillCalls)) draft.message.skillCalls = []
          draft.message.skillCalls.push({
            id: info.callId, skill: info.skill, skillName: info.skillName, provider: info.provider,
            providerName: info.providerName, input: info.input ?? null, status: 'running', itemCount: null, error: null,
          })
          scheduleStreamRender()
        },
        onSkillResult: (info) => {
          const draft = assistantDraft
          if (!draft || !info) return
          if (!Array.isArray(draft.message.skillCalls)) draft.message.skillCalls = []
          const index = draft.message.skillCalls.findIndex((call) => call.id === info.id)
          if (index >= 0) draft.message.skillCalls[index] = info
          else draft.message.skillCalls.push(info)
          scheduleStreamRender()
        },
        onDone: (done) => {
          finalizeDraft(done)
        },
      })
    } catch (error) {
      const draft = assistantDraft
      const wasAborted = error?.name === 'AbortError' || abortCtrl?.signal.aborted
      if (draft) {
        if (wasAborted && draft.message.content) {
          finalizeDraft({ status: 'error', error: 'Stopped. The reply above is only partial.', model: draft.message.model })
        } else if (wasAborted || !sawMeta) {
          // Nothing was saved on the server: remove both optimistic bubbles and restore the draft.
          draft.el.remove()
          tempUserNode.remove()
          messages = messages.filter((item) => item !== draft.message && item !== tempUser)
          if (!messages.length) chatInner.appendChild(emptyState())
          if (!wasAborted) {
            textarea.value = content
            pendingAttachments = files
            pendingReferences = references
            renderAttachmentChips()
            renderReferencesBar()
            autoGrow()
            toast(error.message || 'The message could not be sent.', 'error')
            if (error?.status === 409) {
              updateBanner()
              if (error.data?.code === 'reference_unavailable') {
                // Drop references the server says are gone and say exactly which ones.
                const unavailable = new Set((error.data.missing || []).map((item) => item.id))
                if (unavailable.size) {
                  pendingReferences = pendingReferences.filter((ref) => !unavailable.has(ref.id))
                  renderReferencesBar()
                  refsStatus.textContent = 'A referenced message is no longer available and was removed from your references.'
                }
              }
            }
          }
        } else {
          finalizeDraft({ status: 'error', error: 'The connection was interrupted before the reply finished.' })
        }
      } else if (!wasAborted) {
        toast(error.message || 'Something went wrong while sending.', 'error')
      }
      if (createdConversation && conversation) refreshRecents(workspaceEl, conversation.id)
    } finally {
      streaming = false
      abortCtrl = null
      syncSend()
      scrollToEnd()
      if (conversation) refreshRecents(workspaceEl, conversation.id)
    }
  }

  /* ------------------------------- Assemble -------------------------------- */

  renderHistory()
  renderModelButton()
  renderSkillsButton()
  updateBanner()
  syncSend()
  autoGrow()

  workspaceEl = await workspaceShell({
    active: surface,
    title: titleNode,
    sub: meta.tagline,
    actions: [modelWrap, convMenu].filter(Boolean),
    activeConversationId: conversation?.id || null,
    children: pageBody,
  })
  if (messages.length) document.title = `${conversation?.title || meta.assistant} · Sable`

  // Initial scroll to the latest message, and focus the composer on desktop when there is a provider.
  requestAnimationFrame(() => {
    chatScroll.scrollTop = chatScroll.scrollHeight
    if (!messages.length) chatScroll.scrollTop = 0
  })
  if (window.matchMedia('(min-width: 921px)').matches && configured) textarea.focus()

  return workspaceEl
}
