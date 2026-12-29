// Server-side text extraction for Word (.docx), Excel (.xlsx) and PowerPoint (.pptx).
//
// An Office Open XML file is a ZIP archive of XML parts. This module reads the
// archive in memory (stored or deflate entries, with CRC and size limits), pulls
// the visible text out of the document parts and returns plain text. The
// original file, images, charts, formatting and macros are never sent to a
// model, and nothing here is AI-generated or OCR: a scanned, image-only
// document yields no text and is refused by the caller.

export class OfficeError extends Error {
  constructor(message) {
    super(message)
    this.name = 'OfficeError'
  }
}

export const OFFICE_TYPES = {
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', label: 'Word' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', label: 'Excel' },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', label: 'PowerPoint' },
}

const MAX_ENTRIES = 4000
const MAX_ENTRY_BYTES = 8 * 1024 * 1024
const MAX_TOTAL_UNCOMPRESSED = 32 * 1024 * 1024
const MAX_TEXT_CHARS = 200_000
const MAX_SHEETS = 60
const MAX_SLIDES = 300

/* --------------------------------- ZIP ------------------------------------ */

const SIG_LOCAL = 0x04034b50
const SIG_CENTRAL = 0x02014b50
const SIG_EOCD = 0x06054b50
const utf8Decoder = new TextDecoder('utf-8')

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (offset) => view.getUint16(offset, true)
  const u32 = (offset) => view.getUint32(offset, true)

  // The end-of-central-directory record is within the last 22 + 65,535 bytes.
  let eocd = -1
  const stop = Math.max(0, bytes.length - 65_557)
  for (let i = bytes.length - 22; i >= stop; i--) {
    if (u32(i) === SIG_EOCD) { eocd = i; break }
  }
  if (eocd < 0) throw new OfficeError('is not a valid ZIP archive')
  const total = u16(eocd + 10)
  const cdSize = u32(eocd + 12)
  const cdOffset = u32(eocd + 16)
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new OfficeError('uses a ZIP64 layout that Sable cannot read')
  }
  if (total > MAX_ENTRIES) throw new OfficeError('contains too many parts to read safely')
  if (cdOffset + cdSize > bytes.length) throw new OfficeError('is damaged or incomplete')

  const entries = new Map()
  let p = cdOffset
  const end = cdOffset + cdSize
  for (let i = 0; i < total; i++) {
    if (p + 46 > end || u32(p) !== SIG_CENTRAL) throw new OfficeError('is damaged or incomplete')
    const flags = u16(p + 8)
    const method = u16(p + 10)
    const crc = u32(p + 16)
    const compSize = u32(p + 20)
    const uncompSize = u32(p + 24)
    const nameLen = u16(p + 28)
    const extraLen = u16(p + 30)
    const commentLen = u16(p + 32)
    const localOffset = u32(p + 42)
    if (p + 46 + nameLen + extraLen + commentLen > end) throw new OfficeError('is damaged or incomplete')
    const name = utf8Decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen)).replace(/\\/g, '/')
    entries.set(name, { name, flags, method, crc, compSize, uncompSize, localOffset })
    p += 46 + nameLen + extraLen + commentLen
  }
  return { bytes, view, entries, totalUncompressed: 0 }
}

async function inflateRaw(data, limit) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const reader = stream.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        try { await reader.cancel() } catch { /* already closed */ }
        throw new OfficeError('contains a part that is too large to read safely')
      }
      chunks.push(value)
    }
  } catch (error) {
    if (error instanceof OfficeError) throw error
    throw new OfficeError('is damaged or incomplete')
  }
  const out = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength }
  return out
}

/** Read and verify one ZIP entry. The CRC and uncompressed size must match. */
async function readEntry(zip, name, optional = false) {
  const entry = zip.entries.get(name)
  if (!entry) {
    if (optional) return null
    throw new OfficeError(`is missing the required part ${name}`)
  }
  if (entry.flags & 1) throw new OfficeError('is encrypted or password-protected, which is not supported')
  if (entry.method !== 0 && entry.method !== 8) throw new OfficeError('uses a compression method Sable cannot read')
  if (entry.uncompSize > MAX_ENTRY_BYTES || entry.compSize > MAX_ENTRY_BYTES) {
    throw new OfficeError('contains a part that is too large to read safely')
  }
  const { bytes, view } = zip
  const local = entry.localOffset
  if (local + 30 > bytes.length || view.getUint32(local, true) !== SIG_LOCAL) throw new OfficeError('is damaged or incomplete')
  const nameLen = view.getUint16(local + 26, true)
  const extraLen = view.getUint16(local + 28, true)
  const start = local + 30 + nameLen + extraLen
  const end = start + entry.compSize
  if (end > bytes.length) throw new OfficeError('is damaged or incomplete')
  const compressed = bytes.subarray(start, end)
  const raw = entry.method === 0 ? compressed.slice() : await inflateRaw(compressed, MAX_ENTRY_BYTES)
  if (raw.length !== entry.uncompSize || crc32(raw) !== entry.crc) throw new OfficeError('is damaged or incomplete')
  zip.totalUncompressed += raw.length
  if (zip.totalUncompressed > MAX_TOTAL_UNCOMPRESSED) throw new OfficeError('contains too much data to read safely')
  return raw
}

async function readTextEntry(zip, name, optional = false) {
  const raw = await readEntry(zip, name, optional)
  return raw ? new TextDecoder('utf-8').decode(raw) : null
}

/* --------------------------------- XML ------------------------------------ */

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decodeXml(value) {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    return Object.hasOwn(NAMED_ENTITIES, body) ? NAMED_ENTITIES[body] : match
  })
}

function tidy(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Apply a token regex to Word-style XML: text runs plus paragraph/tab/break markers. */
function wordTokens(xml, textTag) {
  const pattern = new RegExp(`<${textTag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${textTag}>|<\\/${textTag.slice(0, -1)}p\\s*>|<w:tab\\s*\\/>|<w:br\\b[^>]*\\/?>|<\\/w:tc\\s*>|<\\/w:tr\\s*>`, 'g')
  let out = ''
  let match
  while ((match = pattern.exec(xml))) {
    const token = match[0]
    if (match[1] !== undefined) out += decodeXml(match[1])
    else if (token.startsWith('</w:tc')) {
      // A paragraph ends inside a table cell too; keep the cell on one tab-separated line.
      if (out.endsWith('\n')) out = out.slice(0, -1)
      out += '\t'
    } else if (token.startsWith('</w:tr')) {
      out = out.replace(/[\t\n]+$/, '') + '\n'
    } else if (token.startsWith('<w:tab')) out += '\t'
    else out += '\n'
  }
  return out
}

/* --------------------------------- DOCX ----------------------------------- */

async function extractDocx(zip) {
  const main = await readTextEntry(zip, 'word/document.xml')
  const sections = [{ label: null, text: wordTokens(main, 'w:t') }]
  const extra = [...zip.entries.keys()].filter((name) => /^word\/(header|footer|footnotes|endnotes|comments)\d*\.xml$/.test(name)).sort()
  for (const name of extra) {
    const xml = await readTextEntry(zip, name, true)
    if (!xml) continue
    const base = name.slice('word/'.length, -4)
    const label = base.startsWith('header') ? `Header ${base.replace('header', '')}`.trim()
      : base.startsWith('footer') ? `Footer ${base.replace('footer', '')}`.trim()
        : base.charAt(0).toUpperCase() + base.slice(1)
    sections.push({ label, text: wordTokens(xml, 'w:t') })
  }
  if (!sections[0].text.trim() && !sections.some((section) => section.text.trim())) {
    throw new OfficeError('has no readable text in it (scanned or image-only Word documents are not converted by OCR)')
  }
  return sections
    .map((section) => ({ label: section.label, text: tidy(section.text) }))
    .filter((section) => section.text)
    .map((section) => (section.label ? `[${section.label}]\n${section.text}` : section.text))
    .join('\n\n')
}

/* --------------------------------- XLSX ----------------------------------- */

function attr(tag, name) {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(tag)
  return match ? decodeXml(match[1]) : ''
}

function columnIndex(ref) {
  const letters = /^([A-Z]+)/i.exec(ref)
  if (!letters) return -1
  let index = 0
  for (const ch of letters[1].toUpperCase()) index = index * 26 + (ch.charCodeAt(0) - 64)
  return index - 1
}

async function extractXlsx(zip) {
  const workbook = await readTextEntry(zip, 'xl/workbook.xml', true)
  if (!workbook) throw new OfficeError('is missing the Excel workbook part (xl/workbook.xml)')
  const relsXml = await readTextEntry(zip, 'xl/_rels/workbook.xml.rels', true) || ''
  const targets = new Map()
  for (const tag of relsXml.match(/<Relationship\b[^>]*>/g) || []) {
    const id = attr(tag, 'Id')
    let target = attr(tag, 'Target')
    if (!id || !target || /^https?:/i.test(target)) continue
    target = target.replace(/^\//, '')
    if (!target.startsWith('xl/')) target = `xl/${target.replace(/^\.\//, '')}`
    targets.set(id, target)
  }

  const sharedXml = await readTextEntry(zip, 'xl/sharedStrings.xml', true)
  const shared = []
  if (sharedXml) {
    for (const block of sharedXml.match(/<si\b[^>]*>[\s\S]*?<\/si>/g) || []) {
      const clean = block.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')
      let value = ''
      for (const run of clean.match(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g) || []) {
        const text = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/.exec(run)
        if (text) value += decodeXml(text[1])
      }
      shared.push(value)
    }
  }

  const sections = []
  const sheetTags = (workbook.match(/<sheet\b[^>]*>/g) || []).slice(0, MAX_SHEETS)
  const listed = []
  for (const tag of sheetTags) {
    const name = attr(tag, 'name')
    const rid = attr(tag, 'r:id')
    const path = targets.get(rid)
    if (name && path && zip.entries.has(path)) listed.push({ name, path })
  }
  // Files without a usable workbook relationship still expose xl/worksheets/*.xml.
  if (!listed.length) {
    const sheets = [...zip.entries.keys()].filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).sort()
    sheets.slice(0, MAX_SHEETS).forEach((path, index) => listed.push({ name: `Sheet${index + 1}`, path }))
  }

  for (const sheet of listed) {
    const xml = await readTextEntry(zip, sheet.path, true)
    if (!xml) continue
    const lines = []
    for (const row of xml.match(/<row\b[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g) || []) {
      const cells = []
      for (const cell of row.match(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || []) {
        const open = cell.slice(0, cell.indexOf('>') + 1)
        const type = attr(open, 't')
        const inner = cell.slice(open.length)
        const valueMatch = /<v>([\s\S]*?)<\/v>/.exec(inner)
        const rawValue = valueMatch ? decodeXml(valueMatch[1]) : ''
        let value
        if (type === 's') value = shared[Number(rawValue)] ?? ''
        else if (type === 'inlineStr') {
          value = ''
          for (const run of inner.match(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g) || []) {
            const text = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/.exec(run)
            if (text) value += decodeXml(text[1])
          }
        } else if (type === 'b') value = rawValue === '1' ? 'TRUE' : 'FALSE'
        else value = rawValue
        const column = columnIndex(attr(open, 'r'))
        if (column >= 0 && column < 256) cells[column] = value
        else cells.push(value)
      }
      const line = Array.from(cells, (value) => (value ?? '')).join('\t').replace(/\t+$/g, '')
      if (line.trim()) lines.push(line)
    }
    const text = tidy(lines.join('\n'))
    if (text) sections.push(`[Sheet: ${sheet.name}]\n${text}`)
  }
  if (!sections.length) throw new OfficeError('has no readable cell text')
  return sections.join('\n\n')
}

/* --------------------------------- PPTX ----------------------------------- */

function presentationTokens(xml) {
  // Speaker-note slides carry slide-number fields; drop those before reading text.
  const cleaned = xml.replace(/<a:fld\b[\s\S]*?<\/a:fld>/g, '')
  let out = ''
  const pattern = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<\/a:p\s*>|<a:br\b[^>]*\/?>|<a:tab\s*\/>/g
  let match
  while ((match = pattern.exec(cleaned))) {
    if (match[1] !== undefined) out += decodeXml(match[1])
    else if (match[0].startsWith('<a:tab')) out += '\t'
    else out += '\n'
  }
  return out
}

async function extractPptx(zip) {
  if (!zip.entries.has('ppt/presentation.xml')) throw new OfficeError('is missing the PowerPoint presentation part (ppt/presentation.xml)')
  const slides = [...zip.entries.keys()]
    .map((name) => ({ name, match: /^ppt\/slides\/slide(\d+)\.xml$/.exec(name) }))
    .filter((item) => item.match)
    .sort((a, b) => Number(a.match[1]) - Number(b.match[1]))
    .slice(0, MAX_SLIDES)
  const notes = new Map()
  for (const name of zip.entries.keys()) {
    const match = /^ppt\/notesSlides\/notesSlide(\d+)\.xml$/.exec(name)
    if (match) notes.set(Number(match[1]), name)
  }
  const sections = []
  for (const slide of slides) {
    const number = Number(slide.match[1])
    const xml = await readTextEntry(zip, slide.name, true)
    const text = tidy(presentationTokens(xml || ''))
    if (text) sections.push(`[Slide ${number}]\n${text}`)
    const notePath = notes.get(number)
    if (notePath) {
      const noteXml = await readTextEntry(zip, notePath, true)
      const noteText = tidy(presentationTokens(noteXml || ''))
      if (noteText) sections.push(`[Slide ${number} speaker notes]\n${noteText}`)
    }
  }
  if (!sections.length) throw new OfficeError('has no readable slide text')
  return sections.join('\n\n')
}

/* -------------------------------- Public ---------------------------------- */

/**
 * Extract plain text from an Office file. `ext` must be docx, xlsx or pptx and
 * name the expected document type, so a spreadsheet renamed to .docx is refused.
 * Returns `{ text, truncated }`; text never exceeds `maxChars` characters.
 */
export async function extractOfficeText(ext, bytes, { maxChars = MAX_TEXT_CHARS } = {}) {
  if (!Object.hasOwn(OFFICE_TYPES, ext)) throw new OfficeError('is not a Word, Excel or PowerPoint file')
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes)
  const zip = readZip(bytes)
  let text
  if (ext === 'docx') text = await extractDocx(zip)
  else if (ext === 'xlsx') text = await extractXlsx(zip)
  else text = await extractPptx(zip)
  text = tidy(text)
  if (text.length > maxChars) {
    const marker = '\n[The extracted text was truncated here.]'
    text = text.slice(0, Math.max(0, maxChars - marker.length)).trimEnd() + marker
    return { text, truncated: true }
  }
  return { text, truncated: false }
}

export const OFFICE_EXTRACTION_LIMITS = { MAX_ENTRIES, MAX_ENTRY_BYTES, MAX_TOTAL_UNCOMPRESSED, MAX_TEXT_CHARS }
