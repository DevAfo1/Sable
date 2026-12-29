// Sandboxed JavaScript runner for the Sable Code workbench.
//
// Runs as a dedicated module Web Worker (/js/sandbox-worker.js). The draft is
// imported as a short-lived blob module, so the app never needs 'unsafe-eval'
// or 'unsafe-inline' in its Content Security Policy.
//
// Isolation, in layers:
//   1. A Web Worker has no DOM, no document, no cookies and no web storage.
//   2. Network and messaging globals (fetch, XMLHttpRequest, WebSocket,
//      EventSource, importScripts, Worker, BroadcastChannel, caches, indexedDB,
//      WebTransport, postMessage, close) are replaced on the global and on the
//      prototype that owns them, so user code cannot call them.
//   3. The page CSP keeps connect-src to this site and script-src to this site
//      plus blob:, so third-party requests and imports are refused by the
//      browser as well.
//   4. The main thread terminates this worker on finish, on Stop, after
//      RUN_TIMEOUT_MS or when the output caps are reached (public/js/sandbox.js).
//
// This is a real sandbox for everyday code and infinite loops; it is not a
// claim of protection against browser engine bugs.
import { describeError, formatValue, MAX_OUTPUT_LINE_CHARS } from './sandbox-format.js'

// Capture the real messaging function before user code can reach the global.
const post = self.postMessage.bind(self)

function blocked(name) {
  return function blockedGlobal() {
    throw new Error(`${name} is not available in the Sable sandbox.`)
  }
}

/** Replace a global wherever it lives (own property or on the prototype chain). */
function disableGlobal(name) {
  let target = self
  for (let depth = 0; target && depth < 6; depth++) {
    if (Object.prototype.hasOwnProperty.call(target, name)) {
      try {
        Object.defineProperty(target, name, { value: blocked(name), writable: false, configurable: false })
      } catch {
        try { target[name] = blocked(name) } catch { /* ignore */ }
      }
      return
    }
    target = Object.getPrototypeOf(target)
  }
}

for (const name of [
  'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'WebTransport',
  'importScripts', 'Worker', 'SharedWorker', 'BroadcastChannel', 'caches',
  'indexedDB', 'postMessage', 'close',
]) disableGlobal(name)
try {
  Object.defineProperty(navigator, 'sendBeacon', { value: blocked('navigator.sendBeacon'), configurable: false, writable: false })
} catch { /* not present in this browser */ }

let started = false

self.onmessage = async (event) => {
  const data = event.data
  if (started || !data || data.type !== 'run' || typeof data.code !== 'string') return
  started = true
  const begin = performance.now()
  const emit = (message) => post(message)

  const sandboxConsole = {}
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    sandboxConsole[level] = (...args) => {
      let text = ''
      try {
        text = args.map((arg) => formatValue(arg)).join(' ')
      } catch {
        text = '[unprintable value]'
      }
      emit({ type: 'output', level, text })
    }
  }
  sandboxConsole.table = sandboxConsole.log
  sandboxConsole.dir = sandboxConsole.log
  sandboxConsole.clear = () => emit({ type: 'output', level: 'info', text: 'console.clear() was called.' })
  try {
    Object.defineProperty(self, 'console', { value: sandboxConsole, configurable: true, writable: true })
  } catch {
    try { self.console = sandboxConsole } catch { /* ignore */ }
  }

  self.addEventListener('unhandledrejection', (reasonEvent) => {
    try { reasonEvent.preventDefault?.() } catch { /* ignore */ }
    emit({ type: 'error', text: `Unhandled promise rejection: ${describeError(reasonEvent.reason)}` })
  })

  try {
    const url = URL.createObjectURL(new Blob([data.code], { type: 'text/javascript' }))
    try {
      await import(url)
    } finally {
      URL.revokeObjectURL(url)
    }
    // Let microtasks and zero-delay timers that are already queued flush, then
    // finish. Anything still pending after that is cancelled with the worker.
    await new Promise((resolve) => setTimeout(resolve, 0))
    emit({ type: 'done', ms: Math.max(0, Math.round(performance.now() - begin)), failed: false })
  } catch (error) {
    emit({ type: 'error', text: describeError(error) })
    emit({ type: 'done', ms: Math.max(0, Math.round(performance.now() - begin)), failed: true })
  }
}
