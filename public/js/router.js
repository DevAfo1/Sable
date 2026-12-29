// History-based router with safe link interception.
import { setMeta } from './ui.js'

let renderCurrent = async () => {}

export function initRouter(render) {
  renderCurrent = render
}

function isInternalLink(anchor) {
  if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return false
  if (anchor.dataset.external !== undefined) return false
  const href = anchor.getAttribute('href')
  return !!href && href.startsWith('/') && !href.startsWith('//')
}

export function navigate(to, { replace = false } = {}) {
  const current = location.pathname + location.search
  if (to === current && !location.hash) {
    window.dispatchEvent(new Event('sable:navigate'))
    return
  }
  if (replace) history.replaceState(null, '', to)
  else history.pushState(null, '', to)
  renderCurrent()
}

export function startRouter() {
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const anchor = event.target.closest?.('a[href]')
    if (!isInternalLink(anchor)) return
    const href = anchor.getAttribute('href')
    // Let plain hash links on the same page scroll natively.
    if (href.startsWith('#')) return
    event.preventDefault()
    const url = new URL(anchor.href, location.origin)
    navigate(url.pathname + url.search + url.hash)
  })

  window.addEventListener('popstate', () => renderCurrent())
  window.addEventListener('sable:navigate', () => renderCurrent())
  renderCurrent()
}

/** Update the document title (the route table owns the default). */
export function setTitle(title, description) {
  setMeta(title, description)
}
