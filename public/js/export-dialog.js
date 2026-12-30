// Export dialog for replies and conversation transcripts. The chosen file is
// built in the browser (public/js/doc-export.js) and downloaded straight to the
// device; nothing is uploaded and no server rendering is involved.
import { h, openModal, toast } from './ui.js'
import { EXPORT_FORMATS, buildDocument, exportBlob, exportFilename } from './doc-export.js'

function downloadBlob(blob, filename) {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('This browser cannot start a download from a generated file. Try another browser.')
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  link.style.display = 'none'
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
    setTimeout(() => { try { URL.revokeObjectURL(url) } catch { /* already revoked */ } }, 4000)
  }
}

/** Build one file from a document and download it. Returns { filename, notes }. */
export function saveDocument(doc, formatId, kind = 'reply') {
  const result = exportBlob(doc, formatId)
  const filename = exportFilename(kind, doc.title, result.ext)
  downloadBlob(result.blob, filename)
  return { filename, notes: result.notes }
}

/**
 * Build the export document from a transcript response
 * ({ title, transcript, messageCount }). The transcript text starts with the
 * conversation title; that line is dropped because the document already
 * carries the title as its title.
 */
export function transcriptDocument(data) {
  const title = String(data?.title ?? '').replace(/\s+/g, ' ').trim() || 'Conversation'
  const lines = String(data?.transcript ?? '').replace(/\r\n?/g, '\n').split('\n')
  if (lines[0]?.trim() === title) {
    lines.shift()
    while (lines.length && !lines[0].trim()) lines.shift()
  }
  const count = Number.isFinite(data?.messageCount) ? data.messageCount : null
  const subtitle = count === null ? 'Full transcript · Sable' : `Full transcript · ${count} message${count === 1 ? '' : 's'} · Sable`
  return buildDocument({ title, subtitle, markdown: lines.join('\n') })
}

/**
 * Open the format picker for a document built with buildDocument().
 * `kind` is "reply" or "transcript" and only names the downloaded file.
 */
export function openExportDialog({ kind = 'reply', doc, intro = '' }) {
  const heading = kind === 'transcript' ? 'Export transcript' : 'Export reply'
  let selected = EXPORT_FORMATS[0].id
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true })
  const downloadBtn = h('button', { type: 'button', class: 'btn btn-primary', id: 'export-download' }, `Download .${EXPORT_FORMATS[0].ext}`)
  const cancel = h('button', { type: 'button', class: 'btn btn-secondary', id: 'export-cancel' }, 'Cancel')

  const options = h('div', { class: 'export-options', role: 'radiogroup', 'aria-label': 'File format' },
    ...EXPORT_FORMATS.map((format, index) => h('label', { class: 'export-option' },
      h('input', {
        type: 'radio', name: 'export-format', value: format.id, checked: index === 0,
        onChange: () => { selected = format.id; downloadBtn.textContent = `Download .${format.ext}`; error.hidden = true },
      }),
      h('span', { class: 'export-option-body' },
        h('span', { class: 'export-option-title' }, format.short),
        h('span', { class: 'export-option-note' }, format.note),
      ),
    )),
  )
  const content = h('div', { class: 'export-dialog' },
    h('p', { class: 'export-intro' }, intro || 'A copy is built in your browser and saved straight to your device. Nothing is uploaded.'),
    error,
    options,
    h('p', { class: 'hint export-hint' }, 'Word, Excel and PowerPoint files open in Microsoft Office, Google Docs, Sheets and Slides, and LibreOffice. The PDF uses the built-in PDF fonts, so non-Latin scripts appear as “?”.'),
  )

  const modal = openModal({ title: heading, content, footer: [cancel, downloadBtn], wide: true })
  cancel.addEventListener('click', () => modal.close())
  downloadBtn.addEventListener('click', () => {
    error.hidden = true
    downloadBtn.disabled = true
    try {
      const { filename, notes } = saveDocument(doc, selected, kind)
      modal.close()
      toast(notes.length ? `Saved ${filename}. ${notes.join(' ')}` : `Saved ${filename}.`, 'success', { duration: notes.length ? 8000 : 4200 })
    } catch (failure) {
      downloadBtn.disabled = false
      error.textContent = failure?.message || 'Could not build the file.'
      error.hidden = false
    }
  })
  return modal
}
