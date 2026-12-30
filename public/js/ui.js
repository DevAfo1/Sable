// Shared UI primitives: DOM helper, icons, Markdown renderer, toasts, modals and theme control.

/* ---------------------------------- DOM ---------------------------------- */

function appendChildren(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === '') continue
    if (Array.isArray(child)) appendChildren(el, child)
    else if (child instanceof Node) el.appendChild(child)
    else el.appendChild(document.createTextNode(String(child)))
  }
}

/** Create an element. Props: class, dataset, style (object), on* handlers, boolean properties, attributes. */
export function h(tag, props = null, ...children) {
  const el = document.createElement(tag)
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue
      if (key === 'class') el.className = value
      else if (key === 'dataset') Object.assign(el.dataset, value)
      else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value)
      else if (key === 'value') el.value = value
      else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'required' || key === 'autofocus') el[key] = !!value
      else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value)
      else el.setAttribute(key, value === true ? '' : String(value))
    }
  }
  appendChildren(el, children)
  return el
}

export function frag(...children) {
  const fragment = document.createDocumentFragment()
  appendChildren(fragment, children)
  return fragment
}

/* --------------------------------- Icons --------------------------------- */

const ICONS = {
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  sparkles: '<path d="M12 3.5c.7 4.2 2.8 6.3 7 7-4.2.7-6.3 2.8-7 7-.7-4.2-2.8-6.3-7-7 4.2-.7 6.3-2.8 7-7Z"/><path d="M19 14.5v4M17 16.5h4"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  cpu: '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
  arrowup: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  arrowright: '<path d="M5 12h14M12 5l7 7-7 7"/>',
  reply: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v4"/>',
  bookmark: '<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
  'bookmark-filled': '<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" fill="currentColor"/>',
  tag: '<path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.5"/>',
  pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
  'arrow-up-right': '<path d="M7 17 17 7M7 7h10v10"/>',
  more: '<circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
  paperclip: '<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  trash: '<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6"/>',
  pencil: '<path d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  chevronright: '<path d="m9 18 6-6-6-6"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  play: '<path d="m7 4 13 8-13 8z"/>',
  diff: '<path d="M6 3v12M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 21V9M18 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM6 9h12"/>',
  archive: '<rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4"/>',
  panel: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/>',
  key: '<path d="m21 2-2 2M15.5 7.5l3 3L22 7l-3-3M14.39 9.61a5.5 5.5 0 1 1-7.78 7.78 5.5 5.5 0 0 1 7.78-7.78zM15.5 7.5l-1.11 2.11"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7l10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5"/>',
  squares: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 17.5h7M17.5 14v7"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 8l5-5 5 5M12 3v12"/>',
  terminal: '<path d="m4 17 6-6-6-6M12 19h8"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 7L2 7"/>',
  video: '<rect x="2" y="6" width="14" height="12" rx="2"/><path d="m16 10 6-3v10l-6-3z"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 19v3"/>',
}

export function icon(name, size = 18) {
  const span = document.createElement('span')
  span.className = 'ico'
  span.setAttribute('aria-hidden', 'true')
  span.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ICONS.info}</svg>`
  return span
}

export function brandMark(size = 28) {
  const span = document.createElement('span')
  span.className = 'ico'
  span.setAttribute('aria-hidden', 'true')
  span.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 28 28"><rect width="28" height="28" rx="8" fill="currentColor"/><path d="M14 6.2c.65 4 2.75 6.1 6.8 6.8-4.05.7-6.15 2.8-6.8 6.8-.65-4-2.75-6.1-6.8-6.8 4.05-.7 6.15-2.8 6.8-6.8Z" fill="var(--accent)"/><circle cx="20.6" cy="19.6" r="1.8" fill="var(--accent)"/></svg>`
  return span
}

export function logo({ href = '/', link = true } = {}) {
  const children = [brandMark(28), h('span', null, 'Sable')]
  return link ? h('a', { class: 'brand', href, 'data-link': '', 'aria-label': 'Sable home' }, ...children) : h('span', { class: 'brand' }, ...children)
}

/* ------------------------------- Markdown -------------------------------- */

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
}

/**
 * Render a safe subset of Markdown to HTML. All source text is escaped before
 * formatting; the only raw HTML that can appear is generated below.
 */
export function renderMarkdown(source) {
  const blocks = []
  let text = String(source ?? '').replace(/\r\n?/g, '\n')
  text = text.replace(/```([A-Za-z0-9_+-]*)[ \t]*\n?([\s\S]*?)```/g, (_, lang, code) => {
    blocks.push({ lang: lang || 'text', code })
    return `\n\u0000${blocks.length - 1}\u0000\n`
  })
  const lines = escapeHtml(text).split('\n')
  const out = []

  const inline = (value) => {
    const codes = []
    let s = value.replace(/`([^`]+)`/g, (_, code) => {
      codes.push(code)
      return `\u0001${codes.length - 1}\u0001`
    })
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer nofollow">$1</a>')
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    s = s.replace(/\u0001(\d+)\u0001/g, (_, index) => `<code>${codes[Number(index)]}</code>`)
    return s
  }

  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }

    const codeRef = /^\u0000(\d+)\u0000$/.exec(line.trim())
    if (codeRef) {
      const block = blocks[Number(codeRef[1])]
      out.push(
        `<div class="codeblock"><div class="codeblock-head"><span>${escapeHtml(block.lang)}</span>` +
        `<button type="button" class="copy-code">Copy</button></div>` +
        `<pre><code>${escapeHtml(block.code.replace(/\n$/, ''))}</code></pre></div>`,
      )
      i++
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      const level = Math.min(6, heading[1].length + 1)
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`)
      i++
      continue
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) { out.push('<hr>'); i++; continue }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*[-*+]\s+/, ''))}</li>`)
        i++
      }
      out.push(`<ul>${items.join('')}</ul>`)
      continue
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*\d+[.)]\s+/, ''))}</li>`)
        i++
      }
      out.push(`<ol>${items.join('')}</ol>`)
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      const parts = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        parts.push(inline(lines[i].replace(/^\s*>\s?/, '')))
        i++
      }
      out.push(`<blockquote>${parts.join('<br>')}</blockquote>`)
      continue
    }
    const paragraph = [line]
    i++
    while (
      i < lines.length && lines[i].trim() &&
      !/^(#{1,6})\s|^\s*[-*+]\s|^\s*\d+[.)]\s|^\s*>\s?|^```|^\u0000\d+\u0000$|^(-{3,}|\*{3,}|_{3,})$/.test(lines[i])
    ) {
      paragraph.push(lines[i])
      i++
    }
    out.push(`<p>${paragraph.map(inline).join('<br>')}</p>`)
  }
  return out.join('')
}

/* ------------------------------ Interactions ----------------------------- */

export async function copyText(text, successMessage = 'Copied to clipboard.') {
  try {
    await navigator.clipboard.writeText(text)
    toast(successMessage, 'success')
  } catch {
    toast('Copying is not available in this browser. Select the text and copy it manually.', 'error')
  }
}

export function toast(message, tone = 'info', { duration = 4200, action = null } = {}) {
  const container = document.getElementById('toasts')
  if (!container) return { dismiss() {} }
  let timer = 0
  const dismiss = () => {
    clearTimeout(timer)
    if (!item.isConnected) return
    item.classList.add('toast-leaving')
    setTimeout(() => item.remove(), 250)
  }
  const item = h('div', { class: `toast toast-${tone}${action ? ' toast-has-action' : ''}`, role: tone === 'error' ? 'alert' : 'status' },
    icon(tone === 'success' ? 'check' : tone === 'error' ? 'alert' : 'info', 16),
    h('span', { class: 'toast-text' }, message),
    action ? h('button', {
      type: 'button', class: 'toast-action',
      onClick: () => { dismiss(); action.onClick() },
    }, action.label) : null,
  )
  if (action) {
    // Keep undo toasts up long enough to be noticed, then let them go.
    item.addEventListener('mouseenter', () => clearTimeout(timer))
    item.addEventListener('focusin', () => clearTimeout(timer))
  }
  container.appendChild(item)
  timer = setTimeout(dismiss, duration)
  return { dismiss }
}

let modalCount = 0
let lastFocused = null

export function openModal({ title, content, footer = null, wide = false, onClose = null }) {
  if (!modalCount) lastFocused = document.activeElement
  modalCount++
  const titleId = `modal-title-${modalCount}`
  const previouslyFocused = document.activeElement

  const close = () => {
    if (!overlay.isConnected) return
    overlay.remove()
    document.removeEventListener('keydown', onKeydown, true)
    modalCount = Math.max(0, modalCount - 1)
    if (!modalCount) document.body.classList.remove('modal-open')
    onClose?.()
    if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) previouslyFocused.focus()
    else if (lastFocused instanceof HTMLElement && lastFocused.isConnected) lastFocused.focus()
  }

  const focusables = () =>
    [...overlay.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      .filter((el) => el.offsetParent !== null)

  const onKeydown = (event) => {
    if (event.key === 'Escape') { event.preventDefault(); close(); return }
    if (event.key !== 'Tab') return
    const items = focusables()
    if (!items.length) return
    const first = items[0]
    const last = items[items.length - 1]
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  }

  const body = typeof content === 'string' ? h('p', { class: 'modal-text' }, content) : content
  const overlay = h('div', {
    class: 'modal-overlay',
    onMousedown: (event) => { if (event.target === overlay) close() },
  },
    h('div', { class: `modal${wide ? ' modal-wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('div', { class: 'modal-head' },
        h('h2', { id: titleId, class: 'modal-title' }, title),
        h('button', { type: 'button', class: 'btn btn-ghost btn-icon', 'aria-label': 'Close dialog', onClick: close }, icon('x', 18)),
      ),
      h('div', { class: 'modal-body' }, body),
      footer ? h('div', { class: 'modal-foot' }, footer) : null,
    ),
  )

  document.body.appendChild(overlay)
  document.body.classList.add('modal-open')
  document.addEventListener('keydown', onKeydown, true)
  setTimeout(() => {
    const preferred = overlay.querySelector('[autofocus], input:not([type="hidden"]), textarea, select') || focusables()[0]
    preferred?.focus()
  }, 30)
  return { close, root: overlay }
}

export function confirmDialog({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value, close) => {
      if (settled) return
      settled = true
      resolve(value)
      close()
    }
    const cancel = h('button', { type: 'button', class: 'btn btn-secondary' }, cancelLabel)
    const confirm = h('button', { type: 'button', class: `btn ${danger ? 'btn-danger' : 'btn-primary'}` }, confirmLabel)
    const modal = openModal({
      title,
      content: message,
      footer: [cancel, confirm],
      onClose: () => { if (!settled) { settled = true; resolve(false) } },
    })
    cancel.addEventListener('click', () => finish(false, modal.close))
    confirm.addEventListener('click', () => finish(true, modal.close))
  })
}

/* --------------------------------- Theme --------------------------------- */

const media = window.matchMedia('(prefers-color-scheme: dark)')

function currentPref() {
  const pref = document.documentElement.dataset.themePref
  return pref === 'light' || pref === 'dark' ? pref : 'system'
}

function resolvedFor(pref) {
  return pref === 'system' ? (media.matches ? 'dark' : 'light') : pref
}

function syncThemeControls() {
  const pref = currentPref()
  const resolved = resolvedFor(pref)
  document.querySelectorAll('[data-theme-toggle]').forEach((button) => {
    button.replaceChildren(icon(resolved === 'dark' ? 'sun' : 'moon', 18))
    const label = `Switch to ${resolved === 'dark' ? 'light' : 'dark'} theme`
    button.setAttribute('aria-label', label)
    button.setAttribute('title', label)
  })
  const themeMeta = document.querySelector('meta[name="theme-color"]')
  if (themeMeta) themeMeta.setAttribute('content', resolved === 'dark' ? '#0f0f0d' : '#f6f4ef')
}

export function applyTheme(pref) {
  const next = ['light', 'dark', 'system'].includes(pref) ? pref : 'system'
  try { localStorage.setItem('sable-theme', next) } catch { /* storage blocked */ }
  document.documentElement.dataset.themePref = next
  document.documentElement.dataset.theme = resolvedFor(next)
  syncThemeControls()
}

export function themeToggleButton() {
  const resolved = resolvedFor(currentPref())
  const label = `Switch to ${resolved === 'dark' ? 'light' : 'dark'} theme`
  return h('button', {
    type: 'button',
    class: 'btn btn-ghost btn-icon',
    'data-theme-toggle': '',
    'aria-label': label,
    title: label,
    onClick: () => {
      const pref = currentPref()
      applyTheme(resolvedFor(pref) === 'dark' ? 'light' : 'dark')
    },
  }, icon(resolved === 'dark' ? 'sun' : 'moon', 18))
}

if (typeof media.addEventListener === 'function') {
  media.addEventListener('change', () => {
    if (currentPref() === 'system') {
      document.documentElement.dataset.theme = resolvedFor('system')
      syncThemeControls()
    }
  })
}

/* ------------------------------- Formatting ------------------------------ */

export function formatDate(ms, { time = false } = {}) {
  if (!ms) return '—'
  const options = { month: 'short', day: 'numeric', year: 'numeric' }
  if (time) Object.assign(options, { hour: 'numeric', minute: '2-digit' })
  return new Intl.DateTimeFormat(undefined, options).format(new Date(ms))
}

export function relativeTime(ms) {
  if (!ms) return '—'
  const seconds = Math.round((Date.now() - ms) / 1000)
  if (seconds < 45) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days}d ago`
  return formatDate(ms)
}

export function formatNumber(value) {
  return new Intl.NumberFormat().format(value || 0)
}

export function initials(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean)
  if (!words.length) return 'S'
  return (words[0][0] + (words[1]?.[0] || '')).toUpperCase()
}

export function setMeta(title, description) {
  document.title = title
  if (description) {
    const tag = document.querySelector('meta[name="description"]')
    if (tag) tag.setAttribute('content', description)
  }
}

export function debounce(fn, wait = 200) {
  let timer = null
  return (...args) => {
    clearTimeout(timer)
    timer = setTimeout(() => fn(...args), wait)
  }
}

export function passwordStrength(password) {
  const value = String(password || '')
  let score = 0
  if (value.length >= 10) score++
  if (value.length >= 14) score++
  if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score++
  if (/\d/.test(value) && /[^A-Za-z0-9]/.test(value)) score++
  if (value.length < 10) score = 0
  const labels = ['Too short', 'Weak', 'Fair', 'Good', 'Strong']
  return { score, label: value ? labels[score] : '' }
}

/* Clicking a "Copy" button inside any rendered code block copies its text. */
document.addEventListener('click', (event) => {
  const button = event.target.closest?.('.copy-code')
  if (!button) return
  const code = button.closest('.codeblock')?.querySelector('code')
  if (!code) return
  copyText(code.textContent || '', 'Code copied.')
})

/* Keep theme toggle buttons in sync after any page render. */
export function syncTheme() { syncThemeControls() }
