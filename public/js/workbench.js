// Sable Code workbench: a JavaScript editor that autosaves one draft per
// account, runs it in the browser Web Worker sandbox (public/js/sandbox.js)
// and shows line diffs — "changes since last run" and "suggested code vs your
// scratchpad" for code blocks in Sable Code replies.
//
// Nothing here sends code to a model or to Sable's servers for execution: the
// only network call is saving the draft text.
import { h, icon, toast } from './ui.js'
import { diffLines, collapseDiff } from './diff.js'
import { runJavaScript, RUN_TIMEOUT_MS, MAX_CODE_CHARS } from './sandbox.js'
import { createRepoBrowser } from './repo-browser.js'

export const INDENT = '  '
export const SAVE_DELAY_MS = 600
const DIFF_CONTEXT = 3

/**
 * Tab / Shift+Tab handling for the editor. With an empty selection Tab inserts
 * one indent at the caret and Shift+Tab removes one indent level from the
 * current line; with a selection every touched line is indented or outdented.
 * Returns { value, start, end } for the textarea.
 */
export function transformIndent(value, start, end, outdent = false) {
  const text = String(value ?? '')
  const caretStart = Math.max(0, Math.min(start, text.length))
  const caretEnd = Math.max(caretStart, Math.min(end, text.length))

  if (caretStart === caretEnd && !outdent) {
    return {
      value: text.slice(0, caretStart) + INDENT + text.slice(caretEnd),
      start: caretStart + INDENT.length,
      end: caretStart + INDENT.length,
    }
  }

  const from = text.lastIndexOf('\n', caretStart - 1) + 1
  // A selection that stops at the very start of a line does not touch that line.
  const scanEnd = caretEnd > caretStart && text[caretEnd - 1] === '\n' ? caretEnd - 1 : caretEnd
  const newline = text.indexOf('\n', scanEnd)
  const to = newline === -1 ? text.length : newline
  const lines = text.slice(from, to).split('\n')

  if (caretStart === caretEnd) {
    const prefix = /^(\t| {1,2})/.exec(lines[0] || '')
    if (!prefix) return { value: text, start: caretStart, end: caretEnd }
    const removed = prefix[0].length
    lines[0] = lines[0].slice(removed)
    const nextStart = Math.max(from, caretStart - removed)
    return { value: text.slice(0, from) + lines.join('\n') + text.slice(to), start: nextStart, end: nextStart }
  }

  let firstDelta = 0
  let totalDelta = 0
  const changed = lines.map((line, index) => {
    if (!outdent) {
      totalDelta += INDENT.length
      return INDENT + line
    }
    const prefix = /^(\t| {1,2})/.exec(line)
    const removed = prefix ? prefix[0].length : 0
    if (index === 0) firstDelta = removed
    totalDelta += removed
    return line.slice(removed)
  })

  // Indenting keeps the selection anchored on its first character; outdenting
  // moves it back by the whitespace removed before it.
  const nextStart = outdent ? Math.max(from, caretStart - firstDelta) : caretStart
  const nextEnd = outdent ? Math.max(nextStart, caretEnd - totalDelta) : caretEnd + totalDelta
  return { value: text.slice(0, from) + changed.join('\n') + text.slice(to), start: nextStart, end: nextEnd }
}

/** What Enter should insert at the caret: the current indentation, plus one level after an opening bracket. */
export function newlineIndent(text, caret) {
  const lineStart = text.lastIndexOf('\n', caret - 1) + 1
  const beforeCaret = text.slice(lineStart, caret)
  const indent = /^[ \t]*/.exec(beforeCaret)[0]
  const opensBlock = /[{[(]$/.test(beforeCaret.trimEnd())
  return `\n${indent}${opensBlock ? INDENT : ''}`
}

/**
 * Add a "Diff with scratchpad" button to every fenced code block in a rendered
 * Sable Code reply, next to the existing Copy button.
 */
export function enhanceCodeBlocks(container, { onDiff } = {}) {
  if (!container || typeof onDiff !== 'function') return 0
  let count = 0
  for (const block of container.querySelectorAll('.codeblock')) {
    const head = block.querySelector('.codeblock-head')
    const code = block.querySelector('pre code')
    const copy = head?.querySelector('.copy-code')
    if (!head || !code || !copy || head.querySelector('.codeblock-tools')) continue
    const tools = h('div', { class: 'codeblock-tools' },
      h('button', {
        type: 'button',
        class: 'codeblock-action',
        title: 'Compare this code with your workbench scratchpad',
        onClick: () => onDiff(code.textContent || ''),
      }, 'Diff with scratchpad'),
    )
    head.insertBefore(tools, copy)
    tools.appendChild(copy)
    count++
  }
  return count
}

/**
 * Build the workbench panel.
 *
 * options.draft        saved draft text (default '')
 * options.onSave       async (content) => saves the draft; throws on failure
 * options.saveDelayMs  autosave debounce (default 600 ms)
 * options.run          runner (default runJavaScript); tests pass a fake
 * options.startOpen    open the panel immediately (default false)
 * options.repoClient   GitHub browser API client (default: the real /api/repos routes; tests pass a fake)
 */
export function createWorkbench({ draft = '', onSave = async () => {}, saveDelayMs = SAVE_DELAY_MS, run = runJavaScript, startOpen = false, repoClient = null } = {}) {
  let savedContent = String(draft ?? '')
  let lastRunContent = null
  let running = null
  let saveTimer = null
  let saving = false
  let pendingSave = false
  let diffSpec = null
  let open = !!startOpen
  let lastOutputCount = 0

  /* ------------------------------- Elements ------------------------------- */

  const gutter = h('pre', { class: 'wb-gutter', 'aria-hidden': 'true' }, '1')
  const code = h('textarea', {
    class: 'wb-code',
    id: 'wb-code',
    spellcheck: 'false',
    autocapitalize: 'off',
    autocomplete: 'off',
    autocorrect: 'off',
    wrap: 'off',
    'aria-label': 'JavaScript draft',
    title: 'Tab indents and Shift+Tab outdents. Press Esc to move focus to the Run button.',
    placeholder: '// Write JavaScript here, then press Run.\n// console.log(...) prints to the output below.',
  })
  code.value = savedContent

  const runBtn = h('button', { type: 'button', class: 'btn btn-primary btn-sm', id: 'wb-run', onClick: () => startRun() }, icon('play', 14), 'Run')
  const stopBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-sm', id: 'wb-stop', onClick: () => running?.stop() }, icon('stop', 14), 'Stop')
  stopBtn.hidden = true
  const diffBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', id: 'wb-diff-btn', onClick: () => openRunDiff() }, icon('diff', 14), 'Changes since last run')
  const clearBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', id: 'wb-clear', onClick: () => { resetOutput(); outputEmpty.textContent = 'Output cleared. Press Run to execute the code again.' } }, 'Clear output')
  const importBtn = h('button', {
    type: 'button', class: 'btn btn-ghost btn-sm', id: 'wb-import-btn', 'aria-expanded': 'false', 'aria-controls': 'wb-repos',
    title: 'Browse your public GitHub repositories and compare a file with your scratchpad',
    onClick: () => toggleRepos(),
  }, icon('folder', 14), 'Import from GitHub')
  const saveStatus = h('span', { class: 'wb-save', id: 'wb-save', role: 'status', 'aria-live': 'polite' })

  const editor = h('div', { class: 'wb-editor' }, gutter, code)

  const diffTitle = h('span', { class: 'wb-diff-title' })
  const diffStats = h('span', { class: 'wb-diff-stats' })
  const diffApplyBtn = h('button', { type: 'button', class: 'btn btn-primary btn-sm', id: 'wb-diff-apply', onClick: () => applyDiff() }, 'Apply')
  const diffCloseBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', id: 'wb-diff-close', onClick: () => closeDiff() }, 'Close')
  const diffLinesEl = h('div', { class: 'wb-diff-lines' })
  const diffNote = h('p', { class: 'wb-diff-note' })
  const diffEl = h('div', { class: 'wb-diff', id: 'wb-diff', role: 'region', 'aria-label': 'Code changes', hidden: true },
    h('div', { class: 'wb-diff-head' }, h('div', { class: 'wb-diff-titles' }, diffTitle, diffStats), h('div', { class: 'wb-diff-actions' }, diffApplyBtn, diffCloseBtn)),
    diffLinesEl,
    diffNote,
  )

  const outputEl = h('div', { class: 'wb-output', id: 'wb-output', role: 'log', 'aria-live': 'polite' })
  const outputEmpty = h('div', { class: 'wb-empty' }, 'Press Run to execute the code in your browser. Output appears here.')
  outputEl.appendChild(outputEmpty)
  const elapsedEl = h('span', { class: 'wb-elapsed', id: 'wb-elapsed' })
  const outputWrap = h('div', { class: 'wb-output-wrap' },
    h('div', { class: 'wb-output-head' }, h('span', { class: 'wb-output-title' }, 'Output'), elapsedEl),
    outputEl,
  )

  const note = h('p', { class: 'wb-note' },
    'JavaScript only, and nothing leaves this browser tab: the code runs in a sandboxed Web Worker with no access to this page, your cookies or the network. ',
    `Runs stop after ${Math.round(RUN_TIMEOUT_MS / 1000)} seconds or when the output limit is reached. The draft is saved to your account; it is not sent to a model unless you type, paste or attach it in a message.`,
  )

  const toggleBtn = h('button', {
    type: 'button', class: 'wb-toggle', id: 'wb-toggle', 'aria-expanded': open ? 'true' : 'false', 'aria-controls': 'wb-body',
    onClick: () => (open ? close() : openPanel()),
  },
    icon('terminal', 16),
    h('span', { class: 'wb-toggle-title' }, 'Workbench'),
    h('span', { class: 'wb-toggle-meta' }, 'JavaScript · runs in your browser'),
    h('span', { class: 'wb-chevron' }, icon('chevron', 16)),
  )

  // Importing is always two steps: pick a file, then review the diff and press
  // Apply. Picking a file never changes the scratchpad on its own.
  const browser = createRepoBrowser({
    client: repoClient,
    onPick: (file) => openRepoDiff(file),
    onClose: () => importBtn.setAttribute('aria-expanded', 'false'),
  })

  const body = h('div', { class: 'wb-body', id: 'wb-body', hidden: !open },
    h('div', { class: 'wb-toolbar' }, h('div', { class: 'wb-toolbar-main' }, runBtn, stopBtn, diffBtn, clearBtn, importBtn), saveStatus),
    editor,
    browser.el,
    diffEl,
    outputWrap,
    note,
  )

  const el = h('section', { class: 'wb', id: 'code-workbench', 'aria-label': 'Code workbench' }, toggleBtn, body)

  /* ------------------------------- Draft UX ------------------------------- */

  function syncGutter() {
    const count = code.value.split('\n').length
    if (count === lastOutputCount) return
    lastOutputCount = count
    let text = '1'
    for (let n = 2; n <= count; n++) text += `\n${n}`
    gutter.textContent = text
  }

  function setSaveStatus(state, text) {
    saveStatus.dataset.state = state
    saveStatus.textContent = text
  }

  function scheduleSave() {
    if (saveTimer !== null) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => { saveTimer = null; saveNow() }, saveDelayMs)
    setSaveStatus('pending', 'Unsaved changes…')
    updateDiffButton()
  }

  async function saveNow() {
    if (saveTimer !== null) { clearTimeout(saveTimer); saveTimer = null }
    if (saving) { pendingSave = true; return }
    const content = code.value
    if (content === savedContent) {
      setSaveStatus(content ? 'saved' : 'empty', content ? 'Draft saved' : 'Draft is empty')
      return
    }
    if (content.length > MAX_CODE_CHARS) {
      setSaveStatus('error', 'Not saved: drafts can be at most 100,000 characters.')
      return
    }
    saving = true
    setSaveStatus('saving', 'Saving…')
    try {
      await onSave(content)
      savedContent = content
      if (code.value === content) setSaveStatus(content ? 'saved' : 'empty', content ? 'Draft saved' : 'Draft is empty')
      else scheduleSave()
    } catch (error) {
      setSaveStatus('error', `Not saved: ${error?.message || 'the server could not be reached'}`)
    } finally {
      saving = false
      if (pendingSave) { pendingSave = false; saveNow() }
    }
  }

  /* ------------------------------- Diff panel ------------------------------ */

  function updateDiffButton() {
    const hasRun = lastRunContent !== null
    diffBtn.disabled = !!running || !hasRun || code.value === lastRunContent
    diffBtn.title = !hasRun
      ? 'Run the code first — this compares the editor with the code from that run.'
      : code.value === lastRunContent
        ? 'No changes since the last run.'
        : 'Show what changed since the last run.'
  }

  function renderDiff() {
    if (!diffSpec) return
    const diff = diffLines(diffSpec.from(), diffSpec.to())
    diffTitle.textContent = diffSpec.label
    const identical = diff.added === 0 && diff.removed === 0
    diffStats.textContent = identical ? 'No differences' : `+${diff.added} −${diff.removed}`
    diffStats.dataset.empty = identical ? 'true' : 'false'
    let rows
    if (identical) {
      rows = [h('div', { class: 'wb-diff-line wb-diff-gap' }, diffSpec.sameText || 'Both versions are identical.')]
    } else {
      rows = collapseDiff(diff, { context: DIFF_CONTEXT }).map((line) => {
        if (line.type === 'gap') {
          return h('div', { class: 'wb-diff-line wb-diff-gap' }, `⋯ ${line.count} unchanged line${line.count === 1 ? '' : 's'}`)
        }
        const mark = line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '
        return h('div', { class: `wb-diff-line wb-diff-${line.type}` },
          h('span', { class: 'wb-diff-mark', 'aria-hidden': 'true' }, mark),
          h('span', { class: 'wb-diff-text' }, line.text || ' '),
        )
      })
    }
    diffLinesEl.replaceChildren(...rows)
    const notes = []
    if (diff.truncated) notes.push('Only the first 2,000 lines of each version are compared.')
    if (diff.coarse) notes.push('The changed region is large, so it is shown as a removed block followed by an added block.')
    if (diffSpec.note) notes.push(diffSpec.note)
    diffNote.textContent = notes.join(' ')
    diffNote.hidden = notes.length === 0
    diffApplyBtn.hidden = !diffSpec.apply
    if (diffSpec.apply) diffApplyBtn.textContent = diffSpec.applyLabel || 'Apply'
  }

  function setDiff(spec) {
    diffSpec = spec
    diffEl.hidden = false
    renderDiff()
  }

  function closeDiff() {
    diffSpec = null
    diffEl.hidden = true
    diffLinesEl.replaceChildren()
    diffNote.textContent = ''
  }

  function applyDiff() {
    if (!diffSpec?.apply) return
    const spec = diffSpec
    const text = spec.to()
    spec.apply(text)
    closeDiff()
    toast(spec.appliedMessage || 'Editor updated.', 'success')
    code.focus()
  }

  function openRunDiff() {
    if (running || lastRunContent === null) return
    openPanel()
    setDiff({
      mode: 'run',
      label: 'Changes since last run',
      sameText: 'The editor matches the code from the last run.',
      from: () => lastRunContent ?? '',
      to: () => code.value,
      note: 'The comparison updates as you edit. It becomes empty when the editor matches the last run.',
    })
  }

  function openDiffForSuggestion(suggested, { label = 'Suggested code vs your scratchpad' } = {}) {
    const text = String(suggested ?? '')
    openPanel()
    setDiff({
      mode: 'suggestion',
      label,
      sameText: 'The suggested code is identical to your scratchpad — nothing to replace.',
      from: () => code.value,
      to: () => text,
      applyLabel: code.value.trim() ? 'Replace scratchpad' : 'Insert into scratchpad',
      appliedMessage: code.value.trim() ? 'Scratchpad replaced with the suggested code.' : 'Suggested code inserted into the scratchpad.',
      apply: (next) => setEditorContent(next),
    })
    diffEl.scrollIntoView?.({ block: 'nearest' })
  }

  /** A file picked in the GitHub browser is shown as a diff first; Apply copies it into the editor. */
  function openRepoDiff(file) {
    const text = String(file?.text ?? '')
    const where = file?.fullName || [file?.owner, file?.repo].filter(Boolean).join('/')
    const filePath = file?.path || file?.name || 'file'
    const name = file?.name || filePath.split('/').pop() || 'file'
    const notes = [`From ${where} · ${filePath}${file?.ref ? ` (${file.ref})` : ''}.`]
    if (file?.truncated) notes.push('This file is longer than 100,000 characters; only the first 100,000 were fetched.')
    openPanel()
    setDiff({
      mode: 'repo',
      label: 'GitHub file vs your scratchpad',
      sameText: 'The file on GitHub matches your scratchpad exactly.',
      from: () => code.value,
      to: () => text,
      applyLabel: code.value.trim() ? 'Replace scratchpad' : 'Insert into scratchpad',
      appliedMessage: code.value.trim() ? `Scratchpad replaced with ${name} from GitHub.` : `${name} from GitHub inserted into the scratchpad.`,
      note: notes.join(' '),
      apply: (next) => setEditorContent(next),
    })
    diffEl.scrollIntoView?.({ block: 'nearest' })
  }

  /** Open or close the GitHub repository browser inside the workbench body. */
  function toggleRepos() {
    if (browser.isOpen()) {
      browser.close()
      return
    }
    openPanel()
    browser.open()
    importBtn.setAttribute('aria-expanded', 'true')
  }

  /* --------------------------------- Editor -------------------------------- */

  function setEditorContent(text) {
    code.value = text
    syncGutter()
    scheduleSave()
  }

  /* -------------------------------- Output --------------------------------- */

  function resetOutput() {
    outputEl.replaceChildren(outputEmpty)
    outputEmpty.hidden = false
    elapsedEl.textContent = ''
  }

  function appendLine(kind, text) {
    outputEmpty.hidden = true
    const line = h('div', { class: `wb-line wb-line-${kind}` }, text)
    outputEl.appendChild(line)
    outputEl.scrollTop = outputEl.scrollHeight
  }

  function setRunning(active) {
    runBtn.disabled = active
    stopBtn.hidden = !active
    clearBtn.disabled = active
    updateDiffButton()
  }

  function finishRun(event, sawOutput, sawError) {
    running = null
    setRunning(false)
    const { reason, ms } = event
    if (reason === 'complete') {
      if (!sawOutput) appendLine('muted', `Finished in ${ms} ms with no output.`)
      elapsedEl.textContent = `Finished in ${ms} ms`
    } else if (reason === 'error') {
      if (!sawError) appendLine('error', 'The code stopped with an error.')
      elapsedEl.textContent = `Stopped with an error after ${ms} ms`
    } else if (reason === 'timeout') {
      appendLine('muted', `Stopped after ${Math.round(RUN_TIMEOUT_MS / 1000)} seconds: the run took too long.`)
      elapsedEl.textContent = 'Stopped: time limit reached'
    } else if (reason === 'limit') {
      elapsedEl.textContent = 'Stopped: output limit reached'
    } else if (reason === 'stopped') {
      appendLine('muted', `Stopped by you after ${ms} ms.`)
      elapsedEl.textContent = 'Stopped'
    } else if (reason === 'unavailable') {
      elapsedEl.textContent = 'The sandbox could not start'
    } else {
      if (!sawError) appendLine('error', 'The sandbox stopped unexpectedly. Try running the code again.')
      elapsedEl.textContent = `Stopped after ${ms} ms`
    }
    updateDiffButton()
  }

  function startRun() {
    if (running) return
    const source = code.value
    if (!source.trim()) {
      resetOutput()
      outputEmpty.textContent = 'Nothing to run yet. Write some JavaScript in the editor first.'
      code.focus()
      return
    }
    if (source.length > MAX_CODE_CHARS) {
      resetOutput()
      appendLine('error', 'This draft is too large to run (the limit is 100,000 characters). Trim it and try again.')
      return
    }
    closeDiff()
    resetOutput()
    lastRunContent = source
    setRunning(true)
    let sawOutput = false
    let sawError = false
    let settled = false
    let handle
    try {
      handle = run(source, {
        onEvent: (event) => {
          if (settled) return
          if (event.type === 'output') {
            sawOutput = true
            const kind = ['warn', 'error', 'info'].includes(event.level) ? event.level : event.level === 'debug' ? 'muted' : 'log'
            appendLine(kind, event.text)
          } else if (event.type === 'error') {
            sawError = true
            appendLine('error', event.text)
          } else if (event.type === 'done') {
            settled = true
            finishRun(event, sawOutput, sawError)
          }
        },
      })
    } catch (error) {
      // A runner that fails before it starts must not leave the panel stuck in
      // the "running" state.
      settled = true
      appendLine('error', `The code could not run: ${error?.message || 'the sandbox failed to start'}`)
      finishRun({ reason: 'crashed', ms: 0 }, sawOutput, true)
    }
    // A runner may finish synchronously (for example a fake in tests); only
    // keep the handle while the run is still in progress.
    if (!settled) running = handle
  }

  /* ------------------------------- Events ---------------------------------- */

  code.addEventListener('input', () => {
    syncGutter()
    scheduleSave()
    if (diffSpec) renderDiff()
  })
  code.addEventListener('scroll', () => { gutter.scrollTop = code.scrollTop })
  code.addEventListener('blur', () => { if (saveTimer !== null || code.value !== savedContent) saveNow() })
  code.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return
    // Tab and Shift+Tab stay inside the editor for indentation, so Escape is
    // the keyboard way out: it moves focus to Run (or Stop while running).
    if (event.key === 'Escape') {
      event.preventDefault()
      ;(running ? stopBtn : runBtn).focus()
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      const next = transformIndent(code.value, code.selectionStart, code.selectionEnd, event.shiftKey)
      code.value = next.value
      code.selectionStart = next.start
      code.selectionEnd = next.end
      syncGutter()
      scheduleSave()
      if (diffSpec) renderDiff()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const start = code.selectionStart
      const end = code.selectionEnd
      const insert = newlineIndent(code.value, start)
      code.value = code.value.slice(0, start) + insert + code.value.slice(end)
      const caret = start + insert.length
      code.selectionStart = caret
      code.selectionEnd = caret
      syncGutter()
      scheduleSave()
      if (diffSpec) renderDiff()
    }
  })

  /* -------------------------------- Public --------------------------------- */

  function openPanel() {
    if (open) return
    open = true
    body.hidden = false
    toggleBtn.setAttribute('aria-expanded', 'true')
    el.classList.add('is-open')
    syncGutter()
  }

  function close() {
    open = false
    body.hidden = true
    toggleBtn.setAttribute('aria-expanded', 'false')
    el.classList.remove('is-open')
    browser.close()
  }

  function destroy() {
    if (saveTimer !== null) { clearTimeout(saveTimer); saveTimer = null }
    try { running?.stop() } catch { /* ignore */ }
    running = null
    browser.reset()
  }

  // Initial paint.
  syncGutter()
  el.classList.toggle('is-open', open)
  updateDiffButton()
  setSaveStatus(savedContent ? 'saved' : 'empty', savedContent ? 'Draft saved' : 'Draft is empty')

  return {
    el,
    close,
    toggle: () => (open ? close() : openPanel()),
    isOpen: () => open,
    focus: () => code.focus(),
    openDiffForSuggestion,
    flush: () => saveNow(),
    destroy,
    getContent: () => code.value,
    elements: { code, runBtn, stopBtn, diffBtn, clearBtn, importBtn, saveStatus, outputEl, diffEl, diffLinesEl, elapsedEl, toggleBtn, body, repos: browser.el },
  }
}
