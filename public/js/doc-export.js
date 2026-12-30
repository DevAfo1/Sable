// Document export for Sable replies and transcripts: real .docx, .xlsx, .pptx,
// .pdf, .md and .txt files built entirely in the browser with no dependencies.
//
// Nothing here is simulated and nothing is uploaded: the Markdown source is
// parsed once into blocks (headings, paragraphs, lists, quotes, code, tables)
// and each format is generated from those blocks. The Office files are real
// OOXML packages (a ZIP of XML parts, stored entries with CRC-32); the PDF is
// a small hand-written PDF 1.4 file using the standard Helvetica, Helvetica
// Bold and Courier fonts, so it covers Latin (WinAnsi) text only and has no
// images. This module has no DOM or network access so it can be tested in Node.

export const EXPORT_FORMATS = [
  {
    id: 'docx', label: 'Word document', ext: 'docx', short: 'Word (.docx)',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    note: 'Headings, paragraphs, lists, quotes, code blocks and tables, styled for Word, Google Docs or LibreOffice.',
  },
  {
    id: 'xlsx', label: 'Excel workbook', ext: 'xlsx', short: 'Excel (.xlsx)',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    note: 'The text on one sheet with its section; every Markdown table becomes its own sheet with a bold header row.',
  },
  {
    id: 'pptx', label: 'PowerPoint slides', ext: 'pptx', short: 'PowerPoint (.pptx)',
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    note: 'A title slide, then one slide per heading with the text under it as bullets. Long sections continue on more slides.',
  },
  {
    id: 'pdf', label: 'PDF', ext: 'pdf', short: 'PDF (.pdf)',
    mime: 'application/pdf',
    note: 'Typeset A4 pages with headings, lists, code and tables. Uses the built-in PDF fonts, so Latin text only; no images.',
  },
  {
    id: 'md', label: 'Markdown', ext: 'md', short: 'Markdown (.md)',
    mime: 'text/markdown',
    note: 'The original Markdown, unchanged.',
  },
  {
    id: 'txt', label: 'Plain text', ext: 'txt', short: 'Plain text (.txt)',
    mime: 'text/plain',
    note: 'Formatting removed, wrapped to a readable width.',
  },
]

const FORMAT_BY_ID = new Map(EXPORT_FORMATS.map((format) => [format.id, format]))

export function exportFormat(id) {
  return FORMAT_BY_ID.get(String(id || '').toLowerCase()) || null
}

/** Lower-case, URL-safe base name for a download. `kind` is "reply" or "transcript". */
export function exportFilename(kind, title, ext) {
  const slug = String(title ?? '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '')
  const safeKind = /^[a-z]+$/.test(kind) ? kind : 'document'
  const safeExt = /^[a-z0-9]+$/.test(ext) ? ext : 'txt'
  return slug ? `sable-${safeKind}-${slug}.${safeExt}` : `sable-${safeKind}.${safeExt}`
}

/* ------------------------------ Inline Markdown ---------------------------- */

function mergeRun(out, text, style) {
  if (!text) return
  const last = out[out.length - 1]
  if (last && !!last.bold === !!style.bold && !!last.italic === !!style.italic && !!last.code === !!style.code) last.text += text
  else out.push({ text, bold: !!style.bold, italic: !!style.italic, code: !!style.code })
}

/**
 * Split inline Markdown into runs of plain, bold, italic and code text. Links
 * keep their label followed by the URL in parentheses. Raw HTML is never
 * interpreted — it stays text, exactly like the chat renderer shows it.
 */
export function parseInline(source, style = {}, out = []) {
  const text = String(source ?? '').replace(/\r\n?/g, '\n')
  let buffer = ''
  let i = 0
  const flush = () => { mergeRun(out, buffer, style); buffer = '' }
  while (i < text.length) {
    const ch = text[i]
    if (ch === '`') {
      const end = text.indexOf('`', i + 1)
      if (end > i + 1) {
        flush()
        mergeRun(out, text.slice(i + 1, end).replace(/\n/g, ' '), { ...style, code: true })
        i = end + 1
        continue
      }
    }
    if (ch === '[') {
      const link = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/.exec(text.slice(i))
      if (link) {
        flush()
        parseInline(link[1], style, out)
        mergeRun(out, ` (${link[2].replace(/\n/g, '')})`, style)
        i += link[0].length
        continue
      }
    }
    if ((ch === '*' || ch === '_') && text[i + 1] === ch) {
      const end = text.indexOf(ch + ch, i + 2)
      if (end > i + 2 && !/\s/.test(text[i + 2])) {
        flush()
        parseInline(text.slice(i + 2, end), { ...style, bold: true }, out)
        i = end + 2
        continue
      }
    }
    if (ch === '*' && (i === 0 || /[\s(]/.test(text[i - 1]))) {
      const end = text.indexOf('*', i + 1)
      if (end > i + 1 && !/\s/.test(text[i + 1])) {
        flush()
        parseInline(text.slice(i + 1, end), { ...style, italic: true }, out)
        i = end + 1
        continue
      }
    }
    buffer += ch
    i += 1
  }
  flush()
  return out
}

/** Inline Markdown reduced to plain text. */
export function inlineText(source) {
  return parseInline(source).map((run) => run.text).join('')
}

/* ------------------------------- Block Markdown ---------------------------- */

function splitTableRow(line) {
  let value = line.trim()
  if (value.startsWith('|')) value = value.slice(1)
  if (value.endsWith('|') && !value.endsWith('\\|')) value = value.slice(0, -1)
  const cells = []
  let cell = ''
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === '\\' && value[i + 1] === '|') { cell += '|'; i++; continue }
    if (ch === '|') { cells.push(cell.trim()); cell = ''; continue }
    cell += ch
  }
  cells.push(cell.trim())
  return cells
}

const TABLE_DELIMITER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
const FENCE_LINE = /^\s{0,3}(`{3,}|~{3,})\s*([A-Za-z0-9_+.#-]*)\s*$/
const HEADING_LINE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const HR_LINE = /^\s{0,3}((-{3,})|(\*{3,})|(_{3,}))\s*$/
const LIST_LINE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const QUOTE_LINE = /^\s{0,3}>\s?(.*)$/

function isTableStart(lines, index) {
  const head = lines[index]
  const delimiter = lines[index + 1]
  if (head === undefined || delimiter === undefined) return false
  if (!head.includes('|') || !delimiter.includes('-')) return false
  return TABLE_DELIMITER.test(delimiter) && splitTableRow(delimiter).length === splitTableRow(head).length
}

function tableAlignments(delimiter) {
  return splitTableRow(delimiter).map((cell) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    return left && right ? 'center' : right ? 'right' : left ? 'left' : ''
  })
}

function startsBlock(lines, index) {
  const line = lines[index]
  return FENCE_LINE.test(line) || HEADING_LINE.test(line) || HR_LINE.test(line)
    || LIST_LINE.test(line) || QUOTE_LINE.test(line) || isTableStart(lines, index)
}

/**
 * Parse the Markdown subset Sable renders (and pipe tables) into blocks:
 * heading, paragraph, list, quote, code, table and hr. Inline formatting is
 * reduced to plain text in `text`; the raw Markdown stays in `raw` so Word
 * export can keep bold, italic and inline code.
 */
export function parseBlocks(markdown) {
  const lines = String(markdown ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')
  const blocks = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }

    const fence = FENCE_LINE.exec(line)
    if (fence) {
      const marker = fence[1][0]
      const closing = new RegExp(`^\\s{0,3}${marker === '`' ? '`' : '~'}{${fence[1].length},}\\s*$`)
      const code = []
      i++
      while (i < lines.length && !closing.test(lines[i])) { code.push(lines[i]); i++ }
      if (i < lines.length) i++
      blocks.push({ type: 'code', lang: fence[2] || 'text', code: code.join('\n') })
      continue
    }

    const heading = HEADING_LINE.exec(line)
    if (heading) {
      const raw = heading[2].trim()
      blocks.push({ type: 'heading', level: heading[1].length, raw, text: inlineText(raw) })
      i++
      continue
    }

    if (HR_LINE.test(line)) { blocks.push({ type: 'hr' }); i++; continue }

    if (isTableStart(lines, i)) {
      const header = splitTableRow(line).map((cell) => inlineText(cell))
      const align = tableAlignments(lines[i + 1])
      const rows = []
      i += 2
      while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !LIST_LINE.test(lines[i]) && !QUOTE_LINE.test(lines[i])) {
        const cells = splitTableRow(lines[i]).map((cell) => inlineText(cell))
        while (cells.length < header.length) cells.push('')
        rows.push(cells.slice(0, header.length))
        i++
      }
      blocks.push({ type: 'table', header, rows, align })
      continue
    }

    const list = LIST_LINE.exec(line)
    if (list) {
      const ordered = /\d/.test(list[2])
      const items = []
      while (i < lines.length) {
        const entry = LIST_LINE.exec(lines[i])
        if (!entry || /\d/.test(entry[2]) !== ordered) break
        const indent = entry[1].replace(/\t/g, '  ').length
        const raw = entry[3].trim()
        items.push({ depth: indent >= 2 ? (indent >= 4 ? 2 : 1) : 0, raw, text: inlineText(raw) })
        i++
        // An indented non-list line continues the item above it.
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !LIST_LINE.test(lines[i]) && !startsBlock(lines, i)) {
          const extra = lines[i].trim()
          const last = items[items.length - 1]
          last.raw += ` ${extra}`
          last.text = inlineText(last.raw)
          i++
        }
      }
      blocks.push({ type: 'list', ordered, items })
      continue
    }

    const quote = QUOTE_LINE.exec(line)
    if (quote) {
      const parts = []
      while (i < lines.length) {
        const entry = QUOTE_LINE.exec(lines[i])
        if (!entry) break
        parts.push(entry[1].trim())
        i++
      }
      const raw = parts.filter(Boolean).join('\n')
      blocks.push({ type: 'quote', raw, text: inlineText(raw) })
      continue
    }

    const paragraph = [line.trim()]
    i++
    while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) { paragraph.push(lines[i].trim()); i++ }
    const raw = paragraph.join('\n')
    blocks.push({ type: 'paragraph', raw, text: inlineText(raw) })
  }
  return blocks
}

/**
 * Turn Markdown into the shared document model every exporter reads.
 * `title` goes into the file's metadata (and the slide deck / PDF heading);
 * `markdown` is the body. Throws when there is nothing to export.
 */
export function buildDocument({ title = 'Sable', subtitle = '', markdown = '', createdAt = Date.now() } = {}) {
  const blocks = parseBlocks(markdown)
  if (!blocks.length) throw new Error('There is nothing to export yet.')
  const cleanTitle = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || 'Sable'
  const cleanSubtitle = String(subtitle ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
  const source = String(markdown).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\n*$/, '\n')
  return { title: cleanTitle, subtitle: cleanSubtitle, blocks, source, createdAt: Number.isFinite(createdAt) ? createdAt : Date.now() }
}

/* --------------------------------- Helpers --------------------------------- */

const utf8 = new TextEncoder()

function wellFormed(value) {
  const text = String(value ?? '')
  return typeof text.toWellFormed === 'function' ? text.toWellFormed() : text
}

export function xmlEscape(value) {
  return wellFormed(value)
    // Control characters XML 1.0 forbids.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[char]))
}

function concatBytes(parts) {
  let size = 0
  for (const part of parts) size += part.length
  const out = new Uint8Array(size)
  let offset = 0
  for (const part of parts) { out.set(part, offset); offset += part.length }
  return out
}

function utcStamp(ms, { iso = true } = {}) {
  const d = new Date(ms)
  const pad = (n, width = 2) => String(n).padStart(width, '0')
  if (iso) return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}Z`
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
}

function displayDate(ms) {
  return new Date(ms).toISOString().slice(0, 10)
}

/* ----------------------------------- ZIP ----------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function dosDateTime(ms) {
  const d = new Date(ms)
  const year = Math.min(Math.max(d.getUTCFullYear(), 1980), 2107)
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  }
}

/**
 * Build a ZIP archive of stored (uncompressed) entries with UTF-8 names and
 * real CRC-32 checksums. Office files are validated by their readers, so the
 * local headers, central directory and end record all carry the same values.
 * `files` is a list of [name, string | Uint8Array].
 */
export function makeZip(files, { date = Date.now() } = {}) {
  const stamp = dosDateTime(date)
  const parts = []
  const central = []
  let offset = 0
  for (const [name, content] of files) {
    const nameBytes = utf8.encode(name)
    const raw = typeof content === 'string' ? utf8.encode(wellFormed(content)) : content
    if (raw.length > 0xfffffffe) throw new Error('That file is too large to package.')
    const sum = crc32(raw)
    const local = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, 0x0800, true)
    lv.setUint16(8, 0, true)
    lv.setUint16(10, stamp.time, true)
    lv.setUint16(12, stamp.date, true)
    lv.setUint32(14, sum, true)
    lv.setUint32(18, raw.length, true)
    lv.setUint32(22, raw.length, true)
    lv.setUint16(26, nameBytes.length, true)
    lv.setUint16(28, 0, true)
    local.set(nameBytes, 30)
    parts.push(local, raw)

    const record = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(record.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, 0, true)
    cv.setUint16(12, stamp.time, true)
    cv.setUint16(14, stamp.date, true)
    cv.setUint32(16, sum, true)
    cv.setUint32(20, raw.length, true)
    cv.setUint32(24, raw.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    record.set(nameBytes, 46)
    central.push(record)
    offset += local.length + raw.length
    if (offset > 0xfffffffe) throw new Error('That file is too large to package.')
  }
  const cdSize = central.reduce((total, part) => total + part.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, files.length, true)
  ev.setUint16(10, files.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)
  return concatBytes([...parts, ...central, eocd])
}

/* ------------------------------ Package metadata --------------------------- */

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const NS_RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const REL_CORE = 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties'
const REL_OFFICE_DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument'
const REL_EXTENDED = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties'

function rootRels(target) {
  return `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="${REL_OFFICE_DOC}" Target="${target}"/>`
    + `<Relationship Id="rId2" Type="${REL_CORE}" Target="docProps/core.xml"/>`
    + `<Relationship Id="rId3" Type="${REL_EXTENDED}" Target="docProps/app.xml"/>`
    + '</Relationships>'
}

function coreProps(doc, kind) {
  return `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`
    + `<dc:title>${xmlEscape(doc.title)}</dc:title>`
    + `<dc:subject>${xmlEscape(doc.subtitle || kind)}</dc:subject>`
    + '<dc:creator>Sable</dc:creator>'
    + '<cp:lastModifiedBy>Sable</cp:lastModifiedBy>'
    + `<dcterms:created xsi:type="dcterms:W3CDTF">${utcStamp(doc.createdAt)}</dcterms:created>`
    + `<dcterms:modified xsi:type="dcterms:W3CDTF">${utcStamp(doc.createdAt)}</dcterms:modified>`
    + '</cp:coreProperties>'
}

function appProps(application) {
  return `${XML_HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">`
    + `<Application>${xmlEscape(application)}</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop><LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc><HyperlinksChanged>false</HyperlinksChanged></Properties>`
}

/* ----------------------------------- PDF ----------------------------------- */

// WinAnsi (code page 1252) code points for the punctuation that does not live
// in Latin-1. Anything outside Latin-1 and this table becomes "?".
const WIN_ANSI_EXTRA = new Map(Object.entries({
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87,
  0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e,
  0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97,
  0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
}).map(([code, byte]) => [Number(code), byte]))

/** Map a string to WinAnsi bytes. Returns { bytes, lost } where `lost` counts replaced characters. */
export function toWinAnsi(value) {
  const text = wellFormed(value)
  const bytes = []
  let lost = 0
  for (const ch of text) {
    const code = ch.codePointAt(0)
    if (code === 0x0a) { bytes.push(0x0a); continue }
    if (code === 0x09) { bytes.push(0x20); continue }
    if (code >= 0x20 && code <= 0x7e) { bytes.push(code); continue }
    if (code >= 0xa0 && code <= 0xff) { bytes.push(code); continue }
    if (WIN_ANSI_EXTRA.has(code)) { bytes.push(WIN_ANSI_EXTRA.get(code)); continue }
    lost++
    bytes.push(0x3f)
  }
  return { bytes, lost }
}

// Rough advance widths (in 1/1000 em) for the standard fonts. The PDF uses
// these only to wrap lines; viewers use the real Helvetica/Courier metrics.
function charWidth(code, bold, mono) {
  if (mono) return 600
  if (code === 0x20) return 278
  if ('iljtfrI.,;:\'!|'.includes(String.fromCharCode(code))) return bold ? 300 : 278
  if ('mwMW'.includes(String.fromCharCode(code))) return bold ? 900 : 833
  if (code >= 0x30 && code <= 0x39) return 556
  if (code >= 0x41 && code <= 0x5a) return bold ? 722 : 690
  if (code >= 0x61 && code <= 0x7a) return bold ? 570 : 530
  return bold ? 600 : 560
}

function textWidth(text, size, bold, mono) {
  const { bytes } = toWinAnsi(text)
  let em = 0
  for (const byte of bytes) em += charWidth(byte, bold, mono)
  return (em / 1000) * size
}

/** Break WinAnsi bytes into lines no wider than `width` points at `size`. */
function wrapWinAnsi(bytes, size, width, bold, mono) {
  const lines = []
  let line = []
  let lineWidth = 0
  const pushLine = () => { lines.push(line); line = []; lineWidth = 0 }
  let i = 0
  while (i < bytes.length) {
    const byte = bytes[i]
    if (byte === 0x0a) { pushLine(); i++; continue }
    // Keep a word together when it fits on a fresh line.
    if (byte !== 0x20) {
      let j = i
      let wordWidth = 0
      while (j < bytes.length && bytes[j] !== 0x20 && bytes[j] !== 0x0a) { wordWidth += charWidth(bytes[j], bold, mono); j++ }
      wordWidth = (wordWidth / 1000) * size
      const spaceWidth = line.length ? (charWidth(0x20, bold, mono) / 1000) * size : 0
      const fits = lineWidth + spaceWidth + wordWidth <= width
      if (line.length && !fits) { pushLine() }
      if (line.length && fits) { line.push(0x20); lineWidth += spaceWidth }
      for (let k = i; k < j; k++) {
        const w = (charWidth(bytes[k], bold, mono) / 1000) * size
        if (lineWidth + w > width && line.length) { pushLine() }
        line.push(bytes[k]); lineWidth += w
      }
      i = j
      continue
    }
    i++
  }
  if (line.length) pushLine()
  return lines
}

function pdfString(bytes) {
  let out = '('
  for (const byte of bytes) {
    if (byte === 0x5c || byte === 0x28 || byte === 0x29) out += `\\${String.fromCharCode(byte)}`
    else if (byte < 0x20 || byte > 0x7e) out += `\\${byte.toString(8).padStart(3, '0')}`
    else out += String.fromCharCode(byte)
  }
  return out + ')'
}

// PDF text operators are plain ASCII once non-ASCII bytes are octal-escaped.
function latin1Bytes(text) {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff
  return out
}

const PDF_PAGE_WIDTH = 595.28
const PDF_PAGE_HEIGHT = 841.89
const PDF_MARGIN_X = 56
const PDF_MARGIN_TOP = 60
const PDF_MARGIN_BOTTOM = 62

/**
 * Lay the document out as an A4 PDF using the standard Type 1 fonts
 * (Helvetica, Helvetica-Bold and Courier, WinAnsi encoding). Returns
 * { bytes, pages, lost } where `lost` counts characters outside WinAnsi that
 * were written as "?".
 */
export function buildPdf(doc) {
  const usable = PDF_PAGE_WIDTH - PDF_MARGIN_X * 2
  const pages = []
  let ops = null
  let y = 0
  let lost = 0
  const startPage = () => { ops = []; pages.push(ops); y = PDF_MARGIN_TOP }
  const room = (height) => { if (y + height > PDF_PAGE_HEIGHT - PDF_MARGIN_BOTTOM) startPage() }
  const draw = (bytes, x, font, size) => {
    ops.push(`BT /${font} ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${(PDF_PAGE_HEIGHT - y).toFixed(2)} Tm ${pdfString(bytes)} Tj ET`)
  }
  const line = (bytes, { font = 'F1', size = 11, x = PDF_MARGIN_X, gap = 5.5 } = {}) => {
    room(size + gap)
    draw(bytes, x, font, size)
    y += size + gap
  }
  const para = (text, { size = 11, font = 'F1', x = PDF_MARGIN_X, gap = 5.5, bold = false, mono = false, indent = 0 } = {}) => {
    const { bytes, lost: missing } = toWinAnsi(text)
    lost += missing
    const lines = wrapWinAnsi(bytes, size, usable - (x + indent - PDF_MARGIN_X), bold, mono)
    for (const part of lines) line(part, { font, size, x: x + indent, gap })
  }
  const rule = () => {
    room(14)
    ops.push(`q 0.78 0.78 0.78 RG 0.6 w ${PDF_MARGIN_X.toFixed(2)} ${(PDF_PAGE_HEIGHT - y - 3).toFixed(2)} m ${(PDF_PAGE_WIDTH - PDF_MARGIN_X).toFixed(2)} ${(PDF_PAGE_HEIGHT - y - 3).toFixed(2)} l S Q`)
    y += 13
  }
  const headingSize = (level) => ({ 1: 17, 2: 14.5, 3: 13, 4: 12, 5: 11, 6: 10.5 }[level] || 11)

  startPage()
  para(doc.title, { size: 20, font: 'F2', gap: 7, bold: true })
  const meta = [doc.subtitle, `Exported from Sable · ${displayDate(doc.createdAt)}`].filter(Boolean).join(' · ')
  para(meta, { size: 9.5, gap: 6 })
  y += 6
  rule()

  for (const block of doc.blocks) {
    if (block.type === 'heading') {
      const size = headingSize(block.level)
      y += size >= 13 ? 9 : 6
      room(size * 3)
      para(block.text, { size, font: 'F2', gap: 4, bold: true })
      y += 4
    } else if (block.type === 'paragraph') {
      for (const part of block.text.split('\n')) para(part, { gap: 5.5 })
      y += 5
    } else if (block.type === 'list') {
      let number = 0
      for (const item of block.items) {
        if (block.ordered) number += 1
        const indent = 6 + item.depth * 18
        const marker = block.ordered ? `${number}.` : item.depth ? '–' : '•'
        const markerBytes = toWinAnsi(marker).bytes
        const { bytes, lost: missing } = toWinAnsi(item.text)
        lost += missing
        const textX = PDF_MARGIN_X + indent + 22
        const lines = wrapWinAnsi(bytes, 11, usable - (indent + 22), false, false)
        room(16.5)
        draw(markerBytes, PDF_MARGIN_X + indent, 'F1', 11)
        if (!lines.length) { y += 16.5; continue }
        draw(lines[0], textX, 'F1', 11)
        y += 11 + 5.5
        for (const part of lines.slice(1)) line(part, { x: textX, gap: 5.5 })
      }
      y += 4
    } else if (block.type === 'quote') {
      const { bytes, lost: missing } = toWinAnsi(block.text)
      lost += missing
      const lines = wrapWinAnsi(bytes, 10.5, usable - 18, false, false)
      for (const part of lines) {
        room(15.5)
        ops.push(`q 0.72 0.72 0.72 RG 1.6 w ${(PDF_MARGIN_X + 3).toFixed(2)} ${(PDF_PAGE_HEIGHT - y + 1).toFixed(2)} m ${(PDF_MARGIN_X + 3).toFixed(2)} ${(PDF_PAGE_HEIGHT - y - 10.5).toFixed(2)} l S Q`)
        draw(part, PDF_MARGIN_X + 14, 'F1', 10.5)
        y += 10.5 + 5
      }
      y += 5
    } else if (block.type === 'code') {
      y += 3
      const { bytes, lost: missing } = toWinAnsi(block.code)
      lost += missing
      const lines = wrapWinAnsi(bytes, 9, usable - 16, false, true)
      for (const part of lines) {
        room(13)
        ops.push(`q 0.94 0.94 0.93 rg ${PDF_MARGIN_X.toFixed(2)} ${(PDF_PAGE_HEIGHT - y - 2.4).toFixed(2)} ${usable.toFixed(2)} 12.4 re f Q`)
        draw(part, PDF_MARGIN_X + 8, 'F3', 9)
        y += 12.4
      }
      y += 8
    } else if (block.type === 'table') {
      const columns = Math.max(1, block.header.length)
      const gap = 10
      const columnWidth = (usable - gap * (columns - 1)) / columns
      const drawRow = (cells, bold) => {
        const wrapped = cells.map((cell, index) => {
          const { bytes, lost: missing } = toWinAnsi(cell ?? '')
          lost += missing
          return wrapWinAnsi(bytes, 9.5, columnWidth, bold, false)
        })
        const height = Math.max(1, ...wrapped.map((lines) => lines.length))
        room(height * 13 + 4)
        for (let lineIndex = 0; lineIndex < height; lineIndex++) {
          for (let col = 0; col < columns; col++) {
            const part = wrapped[col][lineIndex]
            if (!part || !part.length) continue
            ops.push(`BT /${bold ? 'F2' : 'F1'} 9.5 Tf 1 0 0 1 ${(PDF_MARGIN_X + col * (columnWidth + gap)).toFixed(2)} ${(PDF_PAGE_HEIGHT - y).toFixed(2)} Tm ${pdfString(part)} Tj ET`)
          }
          y += 13
        }
      }
      y += 3
      drawRow(block.header, true)
      ops.push(`q 0.7 0.7 0.7 RG 0.5 w ${PDF_MARGIN_X.toFixed(2)} ${(PDF_PAGE_HEIGHT - y + 3).toFixed(2)} m ${(PDF_PAGE_WIDTH - PDF_MARGIN_X).toFixed(2)} ${(PDF_PAGE_HEIGHT - y + 3).toFixed(2)} l S Q`)
      y += 6
      for (const row of block.rows) drawRow(row, false)
      y += 7
    } else if (block.type === 'hr') {
      rule()
    }
  }

  // Footers: "Sable · title" on the left, "Page X of Y" on the right.
  const totalPages = pages.length
  const footerLabel = wrapWinAnsi(toWinAnsi(`Sable · ${doc.title}`).bytes, 8.5, usable - 80, false, false)[0] || []
  const footerY = (36).toFixed(2)
  for (let index = 0; index < pages.length; index++) {
    const pageLabel = toWinAnsi(`Page ${index + 1} of ${totalPages}`).bytes
    const pageWidth = textWidth(`Page ${index + 1} of ${totalPages}`, 8.5, false, false)
    pages[index].push(
      'q 0.45 0.45 0.45 rg\n'
      + `BT /F1 8.5 Tf 1 0 0 1 ${PDF_MARGIN_X.toFixed(2)} ${footerY} Tm ${pdfString(footerLabel)} Tj ET\n`
      + `BT /F1 8.5 Tf 1 0 0 1 ${(PDF_PAGE_WIDTH - PDF_MARGIN_X - pageWidth).toFixed(2)} ${footerY} Tm ${pdfString(pageLabel)} Tj ET\nQ`,
    )
  }

  // Objects: 1 catalog, 2 page tree, 3–8 fonts, then a content stream and a
  // page object per page, then the Info dictionary.
  const objects = []
  const add = (body) => { objects.push(body); return objects.length }
  const catalogId = add(null)
  const pagesId = add(null)
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
  const f3 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>')
  const fontsId = add(`<< /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R /F3 ${f3} 0 R >> >>`)
  const pageIds = []
  for (const pageOps of pages) {
    const content = latin1Bytes(pageOps.join('\n') + '\n')
    objects.push({ content })
    const streamId = objects.length
    pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PDF_PAGE_WIDTH} ${PDF_PAGE_HEIGHT}] /Resources ${fontsId} 0 R /Contents ${streamId} 0 R >>`))
  }
  objects[pagesId - 1] = `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`
  const infoId = add(`<< /Title ${pdfString(toWinAnsi(doc.title).bytes)} /Producer (Sable) /Creator (Sable document export) /CreationDate (D:${utcStamp(doc.createdAt, { iso: false })}) >>`)

  const chunks = []
  const offsets = []
  let position = 0
  const push = (data) => {
    const bytes = typeof data === 'string' ? latin1Bytes(data) : data
    chunks.push(bytes)
    position += bytes.length
  }
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')
  for (let index = 0; index < objects.length; index++) {
    offsets.push(position)
    const body = objects[index]
    push(`${index + 1} 0 obj\n`)
    if (body && typeof body === 'object' && body.content) {
      push(`<< /Length ${body.content.length} >>\nstream\n`)
      push(body.content)
      push('endstream\n')
    } else {
      push(`${body}\n`)
    }
    push('endobj\n')
  }
  const xrefStart = position
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) xref += `${String(offset).padStart(10, '0')} 00000 n \n`
  push(xref)
  push(`trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`)

  return { bytes: concatBytes(chunks), pages: totalPages, lost }
}

/* ---------------------------------- DOCX ----------------------------------- */

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

const DOCX_STYLES = `${XML_HEAD}<w:styles xmlns:w="${W_NS}">`
  + '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault>'
  + '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
  + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
  + '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="60"/></w:pPr><w:rPr><w:b/><w:sz w:val="52"/><w:szCs w:val="52"/></w:rPr></w:style>'
  + '<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:color w:val="595959"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:style>'
  + ['36', '30', '26', '24', '22', '21'].map((size, index) => {
    const level = index + 1
    const color = level <= 2 ? '1F3864' : level <= 4 ? '2F5496' : '404040'
    const extra = level >= 5 ? '<w:i/>' : ''
    return `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${level === 1 ? 320 : level === 2 ? 260 : 200}" w:after="100"/><w:outlineLvl w:val="${index}"/></w:pPr><w:rPr>${extra}<w:b/><w:color w:val="${color}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`
  }).join('')
  + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="60"/></w:pPr></w:style>'
  + '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="BFBFBF"/></w:pBdr><w:spacing w:after="140"/><w:ind w:left="360" w:right="240"/></w:pPr><w:rPr><w:i/><w:color w:val="404040"/></w:rPr></w:style>'
  + '<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F2F2F0"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="120" w:right="120"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:color w:val="333333"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>'
  + '</w:styles>'

function docxRun(run) {
  const props = []
  if (run.code) props.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>')
  if (run.bold) props.push('<w:b/>')
  if (run.italic) props.push('<w:i/>')
  if (run.code) props.push('<w:sz w:val="19"/><w:szCs w:val="19"/>')
  const rPr = props.length ? `<w:rPr>${props.join('')}</w:rPr>` : ''
  return `<w:r>${rPr}<w:t xml:space="preserve">${xmlEscape(run.text)}</w:t></w:r>`
}

function docxRuns(raw) {
  const runs = parseInline(raw)
  const out = []
  for (const run of runs) {
    const parts = run.text.split('\n')
    parts.forEach((part, index) => {
      if (index > 0) out.push('<w:r><w:br/></w:r>')
      if (part) out.push(docxRun({ ...run, text: part }))
    })
  }
  return out.join('')
}

function docxParagraph(runs, style = null, extraPPr = '') {
  const pPr = style || extraPPr ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${extraPPr}</w:pPr>` : ''
  return `<w:p>${pPr}${runs}</w:p>`
}

function docxTableCell(text, width, header) {
  const shd = header ? '<w:shd w:val="clear" w:color="auto" w:fill="E7E6E1"/>' : ''
  const runs = text ? `<w:r><w:rPr>${header ? '<w:b/>' : ''}<w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>` : ''
  return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${shd}</w:tcPr><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>${runs}</w:p></w:tc>`
}

function docxTable(block) {
  const cols = Math.max(1, block.header.length)
  const width = Math.floor(9026 / cols)
  const edge = (side, size) => `<w:${side} w:val="single" w:sz="${size}" w:space="0" w:color="BFBFBF"/>`
  const borders = edge('top', 4) + edge('left', 4) + edge('bottom', 4) + edge('right', 4) + edge('insideH', 4) + edge('insideV', 4)
  const row = (cells, header) => `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${cells.map((cell) => docxTableCell(cell ?? '', width, header)).join('')}</w:tr>`
  return '<w:tbl><w:tblPr><w:tblW w:w="9026" w:type="dxa"/><w:tblBorders>' + borders + '</w:tblBorders>'
    + '<w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="90" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar></w:tblPr>'
    + '<w:tblGrid>' + `<w:gridCol w:w="${width}"/>`.repeat(cols) + '</w:tblGrid>'
    + row(block.header, true) + block.rows.map((cells) => row(cells, false)).join('') + '</w:tbl>'
}

/** Build a real WordprocessingML (.docx) package from a document. */
export function buildDocx(doc) {
  const body = []
  body.push(docxParagraph(docxRuns(doc.title), 'Title'))
  const meta = [doc.subtitle, `Exported from Sable · ${displayDate(doc.createdAt)}`].filter(Boolean).join(' · ')
  body.push(docxParagraph(docxRuns(meta), 'Subtitle'))

  for (const block of doc.blocks) {
    if (block.type === 'heading') {
      body.push(docxParagraph(docxRuns(block.raw), `Heading${Math.min(6, Math.max(1, block.level))}`))
    } else if (block.type === 'paragraph') {
      body.push(docxParagraph(docxRuns(block.raw)))
    } else if (block.type === 'list') {
      let number = 0
      for (const item of block.items) {
        if (block.ordered) number += 1
        const left = 720 + item.depth * 360
        const marker = block.ordered ? `${number}.` : item.depth ? '–' : '•'
        const extra = `<w:tabs><w:tab w:val="left" w:pos="${left}"/></w:tabs><w:ind w:left="${left}" w:hanging="360"/>`
        const prefix = `<w:r><w:t>${xmlEscape(marker)}</w:t><w:tab/></w:r>`
        body.push(docxParagraph(prefix + docxRuns(item.raw), 'ListParagraph', extra))
      }
    } else if (block.type === 'quote') {
      body.push(docxParagraph(docxRuns(block.raw), 'Quote'))
    } else if (block.type === 'code') {
      for (const codeLine of block.code.split('\n')) {
        const runs = codeLine ? `<w:r><w:t xml:space="preserve">${xmlEscape(codeLine)}</w:t></w:r>` : ''
        body.push(docxParagraph(runs, 'Code'))
      }
      body.push(docxParagraph(''))
    } else if (block.type === 'table') {
      body.push(docxTable(block))
      body.push(docxParagraph(''))
    } else if (block.type === 'hr') {
      body.push(docxParagraph('', null, '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>'))
    }
  }

  const documentXml = `${XML_HEAD}<w:document xmlns:w="${W_NS}"><w:body>${body.join('')}`
    + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>'
    + '</w:body></w:document>'

  const contentTypes = `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
    + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
    + '</Types>'

  const documentRels = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    + '</Relationships>'

  return makeZip([
    ['[Content_Types].xml', contentTypes],
    ['_rels/.rels', rootRels('word/document.xml')],
    ['docProps/core.xml', coreProps(doc, 'Word document')],
    ['docProps/app.xml', appProps('Sable')],
    ['word/document.xml', documentXml],
    ['word/styles.xml', DOCX_STYLES],
    ['word/_rels/document.xml.rels', documentRels],
  ], { date: doc.createdAt })
}
/* ---------------------------------- XLSX ----------------------------------- */

const S_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const MAX_CELL_CHARS = 32_767
const MAX_TABLE_SHEETS = 30

function cellText(value) {
  const text = wellFormed(value ?? '')
  return text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS - 1)}…` : text
}

/** A number Excel should treat as a number, or null for text. */
export function numericValue(text) {
  const trimmed = String(text ?? '').trim()
  if (!/^-?(0|[1-9]\d{0,12})(\.\d{1,8})?$/.test(trimmed)) return null
  return trimmed.length <= 15 ? Number(trimmed) : null
}

function colLetters(index) {
  let n = index + 1
  let letters = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    letters = String.fromCharCode(65 + rem) + letters
    n = Math.floor((n - 1) / 26)
  }
  return letters
}

const XLSX_STYLES = `${XML_HEAD}<styleSheet xmlns="${S_NS}">`
  + '<fonts count="2"><font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>'
  + '<font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font></fonts>'
  + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
  + '<fill><patternFill patternType="solid"><fgColor rgb="FFE7E6E1"/><bgColor indexed="64"/></patternFill></fill></fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="4">'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'
  + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'
  + '</cellXfs>'
  + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
  + '</styleSheet>'

function xlsxCell(ref, value, style = 0) {
  const s = style ? ` s="${style}"` : ''
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"${s}><v>${value}</v></c>`
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(cellText(value))}</t></is></c>`
}

function xlsxSheet({ rows, widths = [], frozenHeader = false }) {
  const cols = widths.length
    ? `<cols>${widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('')}</cols>`
    : ''
  const views = frozenHeader
    ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>'
  const body = rows.map((row, rowIndex) => {
    const cells = (row.cells || row).map((cell, colIndex) => xlsxCell(`${colLetters(colIndex)}${rowIndex + 1}`, cell.value, cell.style)).join('')
    return `<row r="${rowIndex + 1}">${cells}</row>`
  }).join('')
  return `${XML_HEAD}<worksheet xmlns="${S_NS}">${views}${cols}<sheetData>${body}</sheetData></worksheet>`
}

function sheetName(base, used) {
  let name = String(base).replace(/[\[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Sheet'
  if (/^'.*'$/.test(name)) name = name.slice(1, -1)
  let candidate = name
  let counter = 2
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${counter})`
    candidate = `${name.slice(0, 31 - suffix.length).trimEnd()}${suffix}`
    counter++
  }
  used.add(candidate.toLowerCase())
  return candidate
}

/**
 * Build a real SpreadsheetML (.xlsx) workbook. The "Document" sheet lists
 * every block with its section and kind; each Markdown table gets its own
 * sheet with a bold, frozen header row, typed numbers and readable columns.
 */
export function buildXlsx(doc) {
  const used = new Set(['document'])
  const sheetDefs = []

  const documentRows = [[
    { value: 'Section', style: 1 }, { value: 'Style', style: 1 }, { value: 'Text', style: 1 },
  ]]
  let section = doc.title
  let tableNumber = 0
  let tableSheets = 0
  const pendingSheets = []

  for (const block of doc.blocks) {
    const push = (style, text) => documentRows.push([{ value: section, style: 2 }, { value: style, style: 2 }, { value: text, style: 2 }])
    if (block.type === 'heading') {
      push(`Heading ${block.level}`, block.text)
      section = block.text || section
    } else if (block.type === 'paragraph') {
      push('Paragraph', block.text)
    } else if (block.type === 'list') {
      for (const item of block.items) push(block.ordered ? 'Numbered item' : 'Bullet', `${'    '.repeat(item.depth)}${item.text}`)
    } else if (block.type === 'quote') {
      push('Quote', block.text)
    } else if (block.type === 'code') {
      push(`Code (${block.lang || 'text'})`, block.code)
    } else if (block.type === 'table') {
      tableNumber += 1
      if (tableSheets < MAX_TABLE_SHEETS) {
        tableSheets += 1
        const name = sheetName(`Table ${tableNumber}`, used)
        pendingSheets.push({ name, block })
        push('Table', `${block.header.join(' | ')} — ${block.rows.length} row${block.rows.length === 1 ? '' : 's'} on sheet "${name}"`)
      } else {
        push('Table', [block.header.join(' | '), ...block.rows.map((row) => row.join(' | '))].join('\n'))
      }
    }
  }
  if (documentRows.length === 1) documentRows.push([{ value: doc.title, style: 2 }, { value: 'Paragraph', style: 2 }, { value: doc.subtitle || '', style: 2 }])
  sheetDefs.push({ name: 'Document', xml: xlsxSheet({ rows: documentRows, widths: [30, 16, 90], frozenHeader: true }) })

  for (const { name, block } of pendingSheets) {
    const rows = [{ cells: block.header.map((cell) => ({ value: cell, style: 3 })) }]
    for (const row of block.rows) {
      rows.push({ cells: row.map((cell) => {
        const number = numericValue(cell)
        return number === null ? { value: cell, style: 2 } : { value: number, style: 0 }
      }) })
    }
    const widths = block.header.map((_, index) => {
      let longest = 8
      for (const row of [block.header, ...block.rows]) longest = Math.max(longest, String(row[index] ?? '').length)
      return Math.min(60, Math.max(10, longest + 2))
    })
    sheetDefs.push({ name, xml: xlsxSheet({ rows, widths, frozenHeader: true }) })
  }

  const sheetTags = sheetDefs.map((sheet, index) => `<sheet name="${xmlEscape(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')
  const workbook = `${XML_HEAD}<workbook xmlns="${S_NS}" xmlns:r="${NS_RELS}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheetTags}</sheets></workbook>`
  const relTags = sheetDefs.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')
  const stylesRel = `<Relationship Id="rId${sheetDefs.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
  const workbookRels = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relTags}${stylesRel}</Relationships>`

  const contentTypes = `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + sheetDefs.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
    + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
    + '</Types>'

  return makeZip([
    ['[Content_Types].xml', contentTypes],
    ['_rels/.rels', rootRels('xl/workbook.xml')],
    ['docProps/core.xml', coreProps(doc, 'Excel workbook')],
    ['docProps/app.xml', appProps('Sable')],
    ['xl/workbook.xml', workbook],
    ['xl/_rels/workbook.xml.rels', workbookRels],
    ['xl/styles.xml', XLSX_STYLES],
    ...sheetDefs.map((sheet, index) => [`xl/worksheets/sheet${index + 1}.xml`, sheet.xml]),
  ], { date: doc.createdAt })
}

/* ---------------------------------- PPTX ----------------------------------- */

const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const P_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const REL_PML = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

const PPTX_SLIDE_CX = 12192000
const PPTX_SLIDE_CY = 6858000

const EMPTY_TREE = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
  + '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'

const PPTX_THEME = `${XML_HEAD}<a:theme xmlns:a="${A_NS}" name="Sable"><a:themeElements>`
  + '<a:clrScheme name="Sable">'
  + '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>'
  + '<a:dk2><a:srgbClr val="1F3864"/></a:dk2><a:lt2><a:srgbClr val="F2F2F0"/></a:lt2>'
  + '<a:accent1><a:srgbClr val="2F5496"/></a:accent1><a:accent2><a:srgbClr val="C55A11"/></a:accent2><a:accent3><a:srgbClr val="7F7F7F"/></a:accent3>'
  + '<a:accent4><a:srgbClr val="BF9000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6>'
  + '<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink>'
  + '</a:clrScheme>'
  + '<a:fontScheme name="Sable"><a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>'
  + '<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>'
  + '<a:fmtScheme name="Sable">'
  + '<a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>'
  + '<a:lnStyleLst>'
  + '<a:ln w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>'
  + '<a:ln w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>'
  + '<a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>'
  + '</a:lnStyleLst>'
  + '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>'
  + '<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>'
  + '</a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>'

const PPTX_MASTER = `${XML_HEAD}<p:sldMaster xmlns:a="${A_NS}" xmlns:r="${NS_RELS}" xmlns:p="${P_NS}">`
  + `<p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${EMPTY_TREE}</p:spTree></p:cSld>`
  + '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
  + '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>'
  + '<p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles>'
  + '</p:sldMaster>'

const PPTX_LAYOUT = `${XML_HEAD}<p:sldLayout xmlns:a="${A_NS}" xmlns:r="${NS_RELS}" xmlns:p="${P_NS}" type="blank" preserve="1">`
  + `<p:cSld name="Blank"><p:spTree>${EMPTY_TREE}</p:spTree></p:cSld>`
  + '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>'
  + '</p:sldLayout>'

const PPTX_PRES_PROPS = `${XML_HEAD}<p:presentationPr xmlns:a="${A_NS}" xmlns:r="${NS_RELS}" xmlns:p="${P_NS}"/>`
const PPTX_VIEW_PROPS = `${XML_HEAD}<p:viewPr xmlns:a="${A_NS}" xmlns:r="${NS_RELS}" xmlns:p="${P_NS}"/>`
const PPTX_TABLE_STYLES = `${XML_HEAD}<a:tblStyleLst xmlns:a="${A_NS}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`

function pptxTextBox(shapeId, name, { x, y, cx, cy, anchor = 't' }, paragraphs) {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${shapeId}" name="${xmlEscape(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`
    + `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>`
    + `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paragraphs.join('')}</p:txBody></p:sp>`
}

function pptxTitleParagraph(text, size = 3000) {
  return `<a:p><a:pPr algn="l"/><a:r><a:rPr lang="en-GB" sz="${size}" b="1" dirty="0"><a:solidFill><a:srgbClr val="1F3864"/></a:solidFill><a:latin typeface="Calibri Light"/></a:rPr><a:t>${xmlEscape(text)}</a:t></a:r></a:p>`
}

function pptxLineParagraph(line) {
  const runProps = (extra = '') => `<a:rPr lang="en-GB" sz="${line.kind === 'sub' ? 1600 : line.kind === 'code' ? 1200 : 1700}"${extra} dirty="0"/>`
  let text = line.text
  let pPr = '<a:spcBef><a:spcPts val="600"/></a:spcBef>'
  let rPr = runProps()
  if (line.kind === 'bullet') pPr += '<a:buFont typeface="Arial"/><a:buChar char="•"/>'
  else if (line.kind === 'sub') pPr = '<a:spcBef><a:spcPts val="400"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="–"/>'
  else if (line.kind === 'quote') {
    pPr += '<a:buNone/>'
    rPr = `<a:rPr lang="en-GB" sz="1700" i="1" dirty="0"><a:solidFill><a:srgbClr val="595959"/></a:solidFill></a:rPr>`
  } else if (line.kind === 'code') {
    pPr = '<a:spcBef><a:spcPts val="100"/></a:spcBef><a:buNone/>'
    rPr = '<a:rPr lang="en-GB" sz="1200" dirty="0"><a:solidFill><a:srgbClr val="333333"/></a:solidFill><a:latin typeface="Courier New"/></a:rPr>'
  } else if (line.kind === 'plainBold') {
    pPr += '<a:buNone/>'
    rPr = `<a:rPr lang="en-GB" sz="1700" b="1" dirty="0"><a:latin typeface="Calibri Light"/></a:rPr>`
  } else pPr += '<a:buNone/>'
  const marL = line.kind === 'sub' ? 857250 : line.kind === 'bullet' ? 285750 : 0
  const indent = line.kind === 'bullet' || line.kind === 'sub' ? -285750 : 0
  return `<a:p><a:pPr marL="${marL}" indent="${indent}">${pPr}</a:pPr><a:r>${rPr}<a:t>${xmlEscape(text)}</a:t></a:r></a:p>`
}

function pptxSlideXml(slide, isTitleSlide) {
  if (isTitleSlide) {
    const title = pptxTextBox(2, 'Title', { x: 685800, y: 2057400, cx: 10820400, cy: 1371600, anchor: 'b' }, [pptxTitleParagraph(slide.title, 4000)])
    const subtitleLines = slide.subtitle.map((text, index) => `<a:p><a:pPr algn="l"/><a:r><a:rPr lang="en-GB" sz="${index === 0 ? 2000 : 1400}" dirty="0"><a:solidFill><a:srgbClr val="595959"/></a:solidFill></a:rPr><a:t>${xmlEscape(text)}</a:t></a:r></a:p>`)
    const subtitle = pptxTextBox(3, 'Subtitle', { x: 685800, y: 3600000, cx: 10820400, cy: 1371600 }, subtitleLines)
    return `${XML_HEAD}<p:sld xmlns:a="${A_NS}" xmlns:r="${NS_RELS}" xmlns:p="${P_NS}"><p:cSld><p:spTree>${EMPTY_TREE}${title}${subtitle}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`
  }
  const title = pptxTextBox(2, 'Title', { x: 457200, y: 320000, cx: 11277600, cy: 1000000, anchor: 'b' }, [pptxTitleParagraph(slide.title || ' ', 2800)])
  const paragraphs = slide.lines.length ? slide.lines.map(pptxLineParagraph) : ['<a:p><a:endParaRPr lang="en-GB"/></a:p>']
  const body = pptxTextBox(3, 'Content', { x: 457200, y: 1520000, cx: 11277600, cy: 4900000 }, paragraphs)
  return `${XML_HEAD}<p:sld xmlns:a="${A_NS}" xmlns:r="${NS_RELS}" xmlns:p="${P_NS}"><p:cSld><p:spTree>${EMPTY_TREE}${title}${body}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`
}

const SLIDE_BUDGET = 900
const SLIDE_MAX_LINES = 11

function wrapHard(text, width) {
  const words = String(text).split(/\s+/).filter(Boolean)
  if (!words.length) return ['']
  const lines = []
  let line = ''
  for (const word of words) {
    if (!line) line = word
    else if (line.length + 1 + word.length <= width) line += ` ${word}`
    else { lines.push(line); line = word }
  }
  if (line) lines.push(line)
  return lines
}

/** Split the document into slides: a title slide, then one slide per heading. */
export function planSlides(doc) {
  const meta = [doc.subtitle, `Exported from Sable · ${displayDate(doc.createdAt)}`].filter(Boolean)
  const slides = [{ kind: 'title', title: doc.title, subtitle: meta }]
  let current = null
  let used = 0
  let lineCount = 0
  let continuationTitle = doc.title

  const startSlide = (title, continuity = false) => {
    current = { kind: 'content', title, lines: [], continued: continuity }
    slides.push(current)
    used = 0
    lineCount = 0
  }
  const ensureSlide = () => {
    if (!current) startSlide(continuationTitle)
  }
  const addLine = (line) => {
    ensureSlide()
    const weight = line.text.length + 20
    if (lineCount >= SLIDE_MAX_LINES || (used > 0 && used + weight > SLIDE_BUDGET)) {
      startSlide(`${current.title || continuationTitle} (continued)`, true)
    }
    current.lines.push(line)
    used += weight
    lineCount += 1
  }

  for (const block of doc.blocks) {
    if (block.type === 'heading') {
      if (block.level <= 2) {
        continuationTitle = block.text || doc.title
        startSlide(block.text || doc.title)
      } else {
        addLine({ kind: 'plainBold', text: block.text })
      }
    } else if (block.type === 'paragraph') {
      for (const part of block.text.split('\n')) {
        if (part.trim()) addLine({ kind: 'plain', text: part })
      }
    } else if (block.type === 'list') {
      for (const item of block.items) addLine({ kind: item.depth ? 'sub' : 'bullet', text: item.text })
    } else if (block.type === 'quote') {
      for (const part of block.text.split('\n')) addLine({ kind: 'quote', text: `“${part}”` })
    } else if (block.type === 'code') {
      for (const codeLine of block.code.split('\n')) {
        const pieces = codeLine.length > 84 ? wrapHard(codeLine, 84) : [codeLine]
        for (const piece of pieces) addLine({ kind: 'code', text: piece || ' ' })
      }
    } else if (block.type === 'table') {
      const columns = block.header.length
      const gap = 12
      const width = Math.max(8, Math.floor((usableChars(columns) - gap * (columns - 1)) / columns))
      const rowText = (cells) => cells.map((cell) => {
        const text = String(cell ?? '')
        return text.length > width ? `${text.slice(0, width - 1)}…` : text.padEnd(width)
      }).join(' '.repeat(gap)).trimEnd()
      addLine({ kind: 'code', text: rowText(block.header) })
      for (const row of block.rows) addLine({ kind: 'code', text: rowText(row) })
    }
  }
  if (slides.length === 1) slides.push({ kind: 'content', title: doc.title, lines: [], continued: false })
  return slides
}

function usableChars(columns) {
  // Characters that fit across the body box at 12 pt Courier New; fewer columns
  // get proportionally more room each.
  return Math.min(104, Math.max(48, columns * 18))
}

/** Build a real PresentationML (.pptx) package from a document. */
export function buildPptx(doc) {
  const slides = planSlides(doc)
  const files = []
  const slideOverrides = slides.map((_, index) => `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('')

  const contentTypes = `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
    + '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>'
    + '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>'
    + '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>'
    + '<Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>'
    + '<Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>'
    + '<Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>'
    + slideOverrides
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
    + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
    + '</Types>'

  const slideIds = slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`).join('')
  const presentation = `${XML_HEAD}<p:presentation xmlns:a="${A_NS}" xmlns:r="${NS_RELS}" xmlns:p="${P_NS}" saveSubsetFonts="1">`
    + '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
    + `<p:sldIdLst>${slideIds}</p:sldIdLst>`
    + `<p:sldSz cx="${PPTX_SLIDE_CX}" cy="${PPTX_SLIDE_CY}"/><p:notesSz cx="6858000" cy="9144000"/>`
    + '</p:presentation>'

  const extraRelStart = slides.length + 2
  const presentationRels = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="${REL_PML}/slideMaster" Target="slideMasters/slideMaster1.xml"/>`
    + slides.map((_, index) => `<Relationship Id="rId${index + 2}" Type="${REL_PML}/slide" Target="slides/slide${index + 1}.xml"/>`).join('')
    + `<Relationship Id="rId${extraRelStart}" Type="${REL_PML}/presProps" Target="presProps.xml"/>`
    + `<Relationship Id="rId${extraRelStart + 1}" Type="${REL_PML}/viewProps" Target="viewProps.xml"/>`
    + `<Relationship Id="rId${extraRelStart + 2}" Type="${REL_PML}/theme" Target="theme/theme1.xml"/>`
    + `<Relationship Id="rId${extraRelStart + 3}" Type="${REL_PML}/tableStyles" Target="tableStyles.xml"/>`
    + '</Relationships>'

  const masterRels = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="${REL_PML}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`
    + `<Relationship Id="rId2" Type="${REL_PML}/theme" Target="../theme/theme1.xml"/>`
    + '</Relationships>'
  const layoutRels = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="${REL_PML}/slideMaster" Target="../slideMasters/slideMaster1.xml"/>`
    + '</Relationships>'
  const slideRels = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="${REL_PML}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`
    + '</Relationships>'

  files.push(
    ['[Content_Types].xml', contentTypes],
    ['_rels/.rels', rootRels('ppt/presentation.xml')],
    ['docProps/core.xml', coreProps(doc, 'PowerPoint presentation')],
    ['docProps/app.xml', appProps('Sable')],
    ['ppt/presentation.xml', presentation],
    ['ppt/_rels/presentation.xml.rels', presentationRels],
    ['ppt/presProps.xml', PPTX_PRES_PROPS],
    ['ppt/viewProps.xml', PPTX_VIEW_PROPS],
    ['ppt/tableStyles.xml', PPTX_TABLE_STYLES],
    ['ppt/theme/theme1.xml', PPTX_THEME],
    ['ppt/slideMasters/slideMaster1.xml', PPTX_MASTER],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', masterRels],
    ['ppt/slideLayouts/slideLayout1.xml', PPTX_LAYOUT],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', layoutRels],
  )
  slides.forEach((slide, index) => {
    files.push([`ppt/slides/slide${index + 1}.xml`, pptxSlideXml(slide, slide.kind === 'title')])
    files.push([`ppt/slides/_rels/slide${index + 1}.xml.rels`, slideRels])
  })
  return makeZip(files, { date: doc.createdAt })
}

/* ------------------------------ Markdown / text ---------------------------- */

/** The original Markdown, normalised to end with one newline. */
export function buildMarkdown(doc) {
  return String(doc.source ?? '').replace(/\r\n?/g, '\n').replace(/\n*$/, '\n')
}

function wrapText(text, width, prefixFirst = '', prefixRest = prefixFirst) {
  const words = String(text).split(/\s+/).filter(Boolean)
  if (!words.length) return [prefixFirst.trimEnd()]
  const lines = []
  let line = ''
  let prefix = prefixFirst
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word
    if (line && prefix.length + candidate.length > width) {
      lines.push(prefix + line)
      prefix = prefixRest
      line = word
    } else line = candidate
  }
  lines.push(prefix + line)
  return lines
}

/** Plain text with the formatting removed and long lines wrapped. */
export function documentToText(doc, { width = 88 } = {}) {
  const out = [doc.title, '='.repeat(Math.min(72, Math.max(3, doc.title.length)))]
  const meta = [doc.subtitle, `Exported from Sable · ${displayDate(doc.createdAt)}`].filter(Boolean).join(' · ')
  if (meta) out.push(meta)
  out.push('')
  for (const block of doc.blocks) {
    if (block.type === 'heading') {
      out.push(...wrapText(block.text, width), '')
    } else if (block.type === 'paragraph') {
      for (const part of block.text.split('\n')) out.push(...wrapText(part, width))
      out.push('')
    } else if (block.type === 'list') {
      let number = 0
      for (const item of block.items) {
        if (block.ordered) number += 1
        const marker = block.ordered ? `${number}.` : '•'
        const pad = '  '.repeat(item.depth)
        out.push(...wrapText(item.text, width, `${pad}${marker} `, `${pad}${' '.repeat(marker.length + 1)}`))
      }
      out.push('')
    } else if (block.type === 'quote') {
      for (const part of block.text.split('\n')) out.push(...wrapText(part, width - 2, '> ', '> '))
      out.push('')
    } else if (block.type === 'code') {
      const rule = '-'.repeat(Math.min(width, 24))
      out.push(rule, ...block.code.split('\n'), rule, '')
    } else if (block.type === 'table') {
      const widths = block.header.map((_, index) => Math.max(3, ...block.header.map((cell, i) => (i === index ? cell.length : 0)), ...block.rows.map((row) => String(row[index] ?? '').length)))
      const rowText = (row) => row.map((cell, index) => String(cell ?? '').padEnd(widths[index])).join('  ').trimEnd()
      out.push(rowText(block.header), widths.map((w) => '-'.repeat(Math.max(3, w))).join('  '))
      for (const row of block.rows) out.push(rowText(row))
      out.push('')
    } else if (block.type === 'hr') {
      out.push('-'.repeat(Math.min(width, 32)), '')
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}

/* --------------------------------- Dispatch -------------------------------- */

/**
 * Generate the file for a format id. Returns { bytes, mime, ext, format, notes }
 * where `notes` lists anything the user should know (for example characters
 * the PDF's Latin fonts could not show).
 */
export function exportDocument(doc, formatId) {
  const format = exportFormat(formatId)
  if (!format) throw new Error(`Unsupported export format: ${formatId}`)
  if (!doc || !Array.isArray(doc.blocks) || !doc.blocks.length) throw new Error('There is nothing to export yet.')
  const notes = []
  let bytes
  if (format.id === 'docx') bytes = buildDocx(doc)
  else if (format.id === 'xlsx') bytes = buildXlsx(doc)
  else if (format.id === 'pptx') bytes = buildPptx(doc)
  else if (format.id === 'pdf') {
    const pdf = buildPdf(doc)
    bytes = pdf.bytes
    if (pdf.lost > 0) notes.push(`${pdf.lost} character${pdf.lost === 1 ? '' : 's'} outside Latin text could not be written to the PDF and appear as "?".`)
  } else if (format.id === 'md') bytes = utf8.encode(buildMarkdown(doc))
  else bytes = utf8.encode(documentToText(doc))
  return { bytes, mime: format.mime, ext: format.ext, format, notes }
}

/** Generate a Blob ready to download, with the same notes as exportDocument. */
export function exportBlob(doc, formatId) {
  const result = exportDocument(doc, formatId)
  const blob = new Blob([result.bytes], { type: result.mime })
  return { ...result, blob }
}
