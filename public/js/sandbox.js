// Main-thread side of the Sable Code sandbox: starts the Web Worker, streams
// its output to the workbench and enforces the time, line and character limits
// by terminating the worker. The worker itself is public/js/sandbox-worker.js.
import { RUN_TIMEOUT_MS, MAX_OUTPUT_LINES, MAX_OUTPUT_CHARS, MAX_OUTPUT_LINE_CHARS } from './sandbox-format.js'

export { RUN_TIMEOUT_MS, MAX_OUTPUT_LINES, MAX_OUTPUT_CHARS, MAX_OUTPUT_LINE_CHARS }

export const SANDBOX_WORKER_URL = '/js/sandbox-worker.js'
export const MAX_CODE_CHARS = 100_000

const LEVELS = new Set(['log', 'info', 'warn', 'error', 'debug'])

function defaultWorker() {
  return new Worker(SANDBOX_WORKER_URL, { type: 'module', name: 'sable-sandbox' })
}

function clock() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()
}

/**
 * Run JavaScript in the sandbox worker.
 *
 * onEvent receives:
 *   { type: 'output', level: 'log'|'info'|'warn'|'error'|'debug', text }
 *   { type: 'error', text }
 *   { type: 'done', reason: 'complete'|'failed'|'timeout'|'limit'|'stopped'|'crashed'|'unavailable', ms }
 *
 * Returns { stop(), done } — done resolves with the final reason.
 * `createWorker` exists so tests can substitute a fake Worker.
 */
export function runJavaScript(code, { timeoutMs = RUN_TIMEOUT_MS, onEvent = () => {}, createWorker = defaultWorker } = {}) {
  const startedAt = clock()
  let worker = null
  let finished = false
  let timer = null
  let lines = 0
  let chars = 0
  let resolveDone
  const done = new Promise((resolve) => { resolveDone = resolve })

  const finish = (reason, extra = {}) => {
    if (finished) return
    finished = true
    if (timer !== null) clearTimeout(timer)
    try { worker?.terminate() } catch { /* ignore */ }
    worker = null
    const ms = extra.ms ?? Math.max(0, Math.round(clock() - startedAt))
    onEvent({ type: 'done', reason, ms })
    resolveDone(reason)
  }

  const emitOutput = (level, text) => {
    lines += 1
    chars += text.length
    if (lines > MAX_OUTPUT_LINES || chars > MAX_OUTPUT_CHARS) {
      onEvent({
        type: 'output',
        level: 'info',
        text: `Output limit reached (${MAX_OUTPUT_LINES} lines or ${MAX_OUTPUT_CHARS.toLocaleString('en-US')} characters). The run was stopped.`,
      })
      finish('limit')
      return
    }
    onEvent({ type: 'output', level: LEVELS.has(level) ? level : 'log', text })
  }

  try {
    worker = createWorker()
  } catch {
    onEvent({ type: 'error', text: 'The sandbox could not start. Code runs in a Web Worker from this site; check that your browser allows workers here.' })
    finish('unavailable')
    return { stop: () => {}, done }
  }

  worker.onmessage = (event) => {
    const message = event?.data
    if (finished || !message || typeof message !== 'object') return
    if (message.type === 'output') {
      emitOutput(message.level, String(message.text ?? '').slice(0, MAX_OUTPUT_LINE_CHARS))
    } else if (message.type === 'error') {
      onEvent({ type: 'error', text: String(message.text ?? 'The code stopped with an error.').slice(0, MAX_OUTPUT_LINE_CHARS) })
    } else if (message.type === 'done') {
      const ms = Number.isFinite(message.ms) ? Math.max(0, Math.round(message.ms)) : undefined
      finish(message.failed ? 'error' : 'complete', { ms })
    }
  }
  worker.onerror = (event) => {
    if (finished) return
    event?.preventDefault?.()
    const detail = typeof event?.message === 'string' && event.message ? event.message : 'the sandbox stopped unexpectedly'
    onEvent({ type: 'error', text: `The code could not run: ${detail}` })
    finish('crashed')
  }
  worker.onmessageerror = () => {
    if (finished) return
    onEvent({ type: 'error', text: 'The sandbox sent output that could not be read.' })
    finish('crashed')
  }

  const limit = Number.isFinite(timeoutMs) ? Math.max(50, Math.floor(timeoutMs)) : RUN_TIMEOUT_MS
  timer = setTimeout(() => {
    finish('timeout', { ms: limit })
  }, limit)

  try {
    worker.postMessage({ type: 'run', code: String(code) })
  } catch {
    onEvent({ type: 'error', text: 'The code could not be handed to the sandbox.' })
    finish('crashed')
  }

  return {
    stop() { finish('stopped') },
    done,
  }
}
