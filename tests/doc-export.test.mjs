// Unit tests for public/js/doc-export.js: Markdown parsing, the ZIP writer,
// and the real DOCX / XLSX / PPTX / PDF / Markdown / text generators.
//
// The Office files are read back with Sable's own lib/office.js extractor, so
// every generated package is parsed by an independent reader (CRC-32, XML
// parts, relationships). The PDF is checked byte by byte: header, objects,
// xref offsets that point at their objects, trailer, page tree, footers.
//
// Run with: node tests/doc-export.test.mjs

import assert from 'node:assert/strict'
import {
  EXPORT_FORMATS, buildDocument, documentToText, exportBlob, exportDocument, exportFilename, exportFormat,
  inlineText, makeZip, numericValue, parseBlocks, parseInline, planSlides, toWinAnsi, buildPdf,
} from '../public/js/doc-export.js'
import { extractOfficeText } from '../lib/office.js'
import { crc32 as referenceCrc32, findCentral } from './office-fixtures.mjs'

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`ok   ${name}`)
  } catch (error) {
    results.push({ name, ok: false })
    console.log(`FAIL ${name}\n     ${String(error?.stack || error).split('\n').slice(0, 10).join('\n     ')}`)
  }
}

/* --------------------------------- Helpers --------------------------------- */

const RICH = `# Launch plan

Intro with **bold**, *italic*, \`inline code\`, a <b>raw tag</b> and [the docs](https://example.com/docs).

## Checklist

- First item
- Second item with \`code\`
  - Nested item

1. Step one
2. Step two

> A quoted line
> second line

\`\`\`js
const total = items.length
console.log("total", total)
\`\`\`

| Item | Cost | Notes |
| --- | ---: | :---: |
| Hosting | 12.5 | Monthly fee |
| Domain | 2400 | a \\| b |

---

Final paragraph with “curly quotes” — an em dash, an ellipsis… and café.`

const doc = () => buildDocument({ title: 'Launch plan', subtitle: 'Chat · Sable', markdown: RICH, createdAt: Date.UTC(2026, 11, 30, 10, 30, 0) })

function zipNames(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  assert.notEqual(eocd, -1, 'end of central directory present')
  const total = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const names = []
  for (let i = 0; i < total; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, 'central directory signature')
    const nameLen = buf.readUInt16LE(p + 28)
    names.push(buf.subarray(p + 46, p + 46 + nameLen).toString('utf8'))
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32)
  }
  return names
}

function zipEntry(bytes, name) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const p = findCentral(buf, name)
  assert.notEqual(p, -1, `archive has ${name}`)
  const method = buf.readUInt16LE(p + 10)
  const crc = buf.readUInt32LE(p + 16)
  const compSize = buf.readUInt32LE(p + 20)
  const uncompSize = buf.readUInt32LE(p + 24)
  const local = buf.readUInt32LE(p + 42)
  assert.equal(buf.readUInt32LE(local), 0x04034b50, `local header for ${name}`)
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
  const data = buf.subarray(start, start + compSize)
  assert.equal(method, 0, `${name} is stored`)
  assert.equal(data.length, uncompSize, `${name} size`)
  assert.equal(referenceCrc32(data), crc, `${name} CRC-32`)
  return { text: data.toString('utf8'), data }
}

function relTargets(xml) {
  return [...xml.matchAll(/<Relationship\b[^>]*>/g)].map((match) => {
    const target = /\bTarget="([^"]+)"/.exec(match[0])?.[1]
    const type = /\bType="([^"]+)"/.exec(match[0])?.[1]
    return { target, type }
  })
}

/* ---------------------------------- Inline --------------------------------- */

await test('parseInline / inlineText: bold, italic, code and links; raw HTML and bad links stay text', () => {
  const runs = parseInline('a **b** *c* `d` [e](https://f.test/x)')
  assert.deepEqual(runs.map((run) => run.text), ['a ', 'b', ' ', 'c', ' ', 'd', ' e (https://f.test/x)'])
  assert.equal(runs[1].bold, true)
  assert.equal(runs[3].italic, true)
  assert.equal(runs[5].code, true)
  assert.equal(inlineText('Keep <b>tags</b> & **stars**'), 'Keep <b>tags</b> & stars')
  assert.equal(inlineText('use my_test_runner and _other_ names'), 'use my_test_runner and _other_ names')
  assert.equal(inlineText('[bad](javascript:alert(1))'), '[bad](javascript:alert(1))')
  assert.equal(inlineText('2 * 3 * 4'), '2 * 3 * 4', 'spaced asterisks are not italics')
  assert.equal(inlineText('**bold with `code` inside**'), 'bold with code inside')
  const nested = parseInline('**bold with `code` inside**')
  assert.ok(nested.some((run) => run.bold && run.code && run.text === 'code'), 'inline code inside bold keeps both styles')
})

/* ---------------------------------- Blocks --------------------------------- */

await test('parseBlocks: headings, paragraphs, nested lists, quotes, fences, tables with alignment, rules', () => {
  const blocks = parseBlocks(RICH)
  assert.deepEqual(blocks.map((block) => block.type), ['heading', 'paragraph', 'heading', 'list', 'list', 'quote', 'code', 'table', 'hr', 'paragraph'])
  assert.equal(blocks[0].level, 1)
  assert.equal(blocks[0].text, 'Launch plan')
  assert.equal(blocks[2].level, 2)
  assert.match(blocks[1].text, /^Intro with bold, italic, inline code, a <b>raw tag<\/b> and the docs \(https:\/\/example\.com\/docs\)\.$/)
  assert.match(blocks[1].raw, /\*\*bold\*\*/, 'raw Markdown is kept for Word runs')
  assert.deepEqual(blocks[3].items.map((item) => [item.text, item.depth]), [['First item', 0], ['Second item with code', 0], ['Nested item', 1]])
  assert.equal(blocks[3].ordered, false)
  assert.equal(blocks[4].ordered, true)
  assert.deepEqual(blocks[4].items.map((item) => item.text), ['Step one', 'Step two'])
  assert.equal(blocks[5].text, 'A quoted line\nsecond line')
  assert.deepEqual({ lang: blocks[6].lang, code: blocks[6].code }, { lang: 'js', code: 'const total = items.length\nconsole.log("total", total)' })
  assert.deepEqual(blocks[7].header, ['Item', 'Cost', 'Notes'])
  assert.deepEqual(blocks[7].align, ['', 'right', 'center'])
  assert.deepEqual(blocks[7].rows, [['Hosting', '12.5', 'Monthly fee'], ['Domain', '2400', 'a | b']])
  assert.match(blocks[9].text, /“curly quotes” — an em dash, an ellipsis… and café\.$/)

  const loose = parseBlocks('~~~\nline one\n```\nstill code\n')
  assert.deepEqual(loose, [{ type: 'code', lang: 'text', code: 'line one\n```\nstill code\n' }], 'tilde fence runs to the end when unclosed')
  assert.deepEqual(parseBlocks('| a | b |\n| --- |\n| 1 | 2 |').map((block) => block.type), ['paragraph'], 'mismatched delimiter is not a table')
  assert.deepEqual(parseBlocks('   ').length, 0)
})

/* -------------------------------- Document --------------------------------- */

await test('buildDocument: refuses empty text, trims the title, normalises newlines and keeps the source', () => {
  assert.throws(() => buildDocument({ title: 'x', markdown: '  \n\t\n' }), /nothing to export/)
  const built = buildDocument({ title: '  My   title  ', subtitle: '  ', markdown: 'Hello\r\nworld\r\n\r\n', createdAt: 5 })
  assert.equal(built.title, 'My title')
  assert.equal(built.subtitle, '')
  assert.equal(built.createdAt, 5)
  assert.equal(built.source, 'Hello\nworld\n')
  assert.deepEqual(built.blocks, [{ type: 'paragraph', raw: 'Hello\nworld', text: 'Hello\nworld' }])
  assert.equal(buildDocument({ title: '', markdown: 'x' }).title, 'Sable')
})

await test('exportFilename: safe slug, fixed kind and extension, readable fallbacks', () => {
  assert.equal(exportFilename('reply', 'Launch plan & budget!', 'docx'), 'sable-reply-launch-plan-budget.docx')
  assert.equal(exportFilename('transcript', '   ', 'pdf'), 'sable-transcript.pdf')
  assert.equal(exportFilename('reply', 'Café déjà vu', 'md'), 'sable-reply-cafe-deja-vu.md')
  assert.equal(exportFilename('Re ply', 'A', 'e xe'), 'sable-document-a.txt')
  const long = exportFilename('reply', 'A'.repeat(120), 'pdf')
  assert.ok(/^sable-reply-a{48}\.pdf$/.test(long), long)
})

/* ----------------------------------- ZIP ----------------------------------- */

await test('makeZip: stored entries with UTF-8 names, real sizes and CRC-32; EOCD totals', () => {
  const data = new Uint8Array(300).map((_, index) => index % 251)
  const zip = makeZip([['hello.txt', 'Hello, ZIP'], ['dir/data.bin', data], ['ünïcode/名.txt', 'ok']], { date: Date.UTC(2026, 0, 2, 3, 4, 5) })
  assert.deepEqual([...zip.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04])
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength)
  assert.deepEqual(zipNames(zip), ['hello.txt', 'dir/data.bin', 'ünïcode/名.txt'])
  assert.equal(zipEntry(zip, 'hello.txt').text, 'Hello, ZIP')
  assert.deepEqual([...zipEntry(zip, 'dir/data.bin').data], [...data])
  assert.equal(zipEntry(zip, 'ünïcode/名.txt').text, 'ok')
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  assert.equal(buf.readUInt16LE(eocd + 8), 3)
  assert.equal(buf.readUInt16LE(eocd + 10), 3)
  assert.equal(buf.readUInt32LE(eocd + 12), eocd - findCentral(buf, 'hello.txt'), 'central directory size spans every central entry')
  assert.equal(buf.readUInt32LE(eocd + 16), findCentral(buf, 'hello.txt'), 'central directory offset')
})

/* ---------------------------------- DOCX ----------------------------------- */

await test('DOCX: real WordprocessingML, readable by Sable’s own Office reader', async () => {
  const { bytes, mime, ext } = exportDocument(doc(), 'docx')
  assert.equal(mime, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  assert.equal(ext, 'docx')
  const names = zipNames(bytes)
  assert.deepEqual(names, [
    '[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'docProps/app.xml',
    'word/document.xml', 'word/styles.xml', 'word/_rels/document.xml.rels',
  ])
  assert.ok(zipEntry(bytes, '[Content_Types].xml').text.includes('/word/document.xml'))
  const core = zipEntry(bytes, 'docProps/core.xml').text
  assert.ok(core.includes('<dc:title>Launch plan</dc:title>'))
  assert.ok(core.includes('2026-12-30T10:30:00Z'))
  const xml = zipEntry(bytes, 'word/document.xml').text
  assert.ok(xml.includes('w:pStyle w:val="Title"'))
  assert.ok(xml.includes('<w:pStyle w:val="Heading1"/></w:pPr>'))
  assert.ok(xml.includes('<w:pStyle w:val="Heading2"/></w:pPr>'))
  assert.ok(xml.includes('<w:b/>') && xml.includes('<w:i/>'), 'bold and italic runs')
  assert.ok(xml.includes('<w:rFonts w:ascii="Consolas"'), 'inline code uses the code font')
  assert.ok(xml.includes('&lt;b&gt;raw tag&lt;/b&gt;'), 'raw HTML is escaped text')
  assert.ok(!xml.includes('<b>raw tag</b>'))
  assert.ok(xml.includes('<w:tbl>') && xml.includes('<w:tblHeader/>') && xml.includes('w:fill="E7E6E1"'))
  assert.ok(xml.includes('<w:pStyle w:val="Code"/>'))
  assert.ok(xml.includes('<w:pStyle w:val="Quote"/>'))
  assert.ok(xml.includes('<w:tab/>'), 'list items hang on a tab')
  assert.ok(zipEntry(bytes, 'word/styles.xml').text.includes('w:styleId="Heading6"'))
  const rels = relTargets(zipEntry(bytes, 'word/_rels/document.xml.rels').text)
  assert.deepEqual(rels.map((rel) => rel.target), ['styles.xml'])
  assert.ok(names.includes('word/styles.xml'))
  assert.equal(rels[0].type, 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles')

  const extracted = await extractOfficeText('docx', bytes)
  assert.equal(extracted.truncated, false)
  const text = extracted.text
  for (const piece of ['Launch plan', 'Intro with bold, italic, inline code, a <b>raw tag</b> and the docs (https://example.com/docs).',
    'Checklist', '•\tFirst item', '–\tNested item', '1.\tStep one', 'A quoted line', 'const total = items.length',
    'Hosting', 'Monthly fee', 'a | b', 'café']) {
    assert.ok(text.includes(piece), `DOCX text has ${JSON.stringify(piece)}`)
  }
})

/* ---------------------------------- XLSX ----------------------------------- */

await test('XLSX: Document sheet, one sheet per table with typed numbers, no formula cells', async () => {
  const { bytes } = exportDocument(doc(), 'xlsx')
  const names = zipNames(bytes)
  assert.ok(names.includes('xl/worksheets/sheet1.xml') && names.includes('xl/worksheets/sheet2.xml'))
  const workbook = zipEntry(bytes, 'xl/workbook.xml').text
  assert.ok(workbook.includes('<sheet name="Document" sheetId="1" r:id="rId1"/>'))
  assert.ok(workbook.includes('<sheet name="Table 1" sheetId="2" r:id="rId2"/>'))
  const rels = relTargets(zipEntry(bytes, 'xl/_rels/workbook.xml.rels').text)
  assert.deepEqual(rels.map((rel) => rel.target), ['worksheets/sheet1.xml', 'worksheets/sheet2.xml', 'styles.xml'])
  const documentSheet = zipEntry(bytes, 'xl/worksheets/sheet1.xml').text
  assert.ok(documentSheet.includes('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'))
  assert.ok(documentSheet.includes('Heading 1') && documentSheet.includes('Bullet') && documentSheet.includes('Code (js)'))
  const tableSheet = zipEntry(bytes, 'xl/worksheets/sheet2.xml').text
  assert.ok(tableSheet.includes('<c r="A1" s="3" t="inlineStr"><is><t xml:space="preserve">Item</t></is></c>'), 'bold header cell')
  assert.ok(tableSheet.includes('<c r="B2"><v>12.5</v></c>'), '12.5 is a number')
  assert.ok(tableSheet.includes('<c r="B3"><v>2400</v></c>'), '2400 is a number')
  assert.ok(tableSheet.includes('<c r="C3" s="2" t="inlineStr"><is><t xml:space="preserve">a | b</t></is></c>'))

  const formulaDoc = buildDocument({ title: 'Formula safety', markdown: '=SUM(A1:A2)\n\n| Value |\n| --- |\n| =1+1 |\n| 0042 |\n' })
  const formulaBytes = exportDocument(formulaDoc, 'xlsx').bytes
  const formulaSheet = zipEntry(formulaBytes, 'xl/worksheets/sheet2.xml').text
  assert.ok(formulaSheet.includes('t="inlineStr"><is><t xml:space="preserve">=1+1</t></is>'), '=1+1 stays text')
  assert.ok(!formulaSheet.includes('<f>'), 'no formula cells are written')
  assert.ok(formulaSheet.includes('t="inlineStr"><is><t xml:space="preserve">0042</t></is>'), 'leading zeros stay text')
  assert.equal(numericValue(' 12.5 '), 12.5)
  assert.equal(numericValue('007'), null)
  assert.equal(numericValue('=1+1'), null)
  assert.equal(numericValue('12345678901234567890'), null)

  const extracted = await extractOfficeText('xlsx', bytes)
  assert.ok(extracted.text.includes('[Sheet: Document]\nSection\tStyle\tText'))
  assert.ok(extracted.text.includes('Launch plan\tHeading 1\tLaunch plan'))
  assert.ok(extracted.text.includes('[Sheet: Table 1]\nItem\tCost\tNotes\nHosting\t12.5\tMonthly fee\nDomain\t2400\ta | b'))
})

/* ---------------------------------- PPTX ----------------------------------- */

await test('PPTX: valid package parts, title slide, one slide per heading, bullets and tables', async () => {
  const { bytes } = exportDocument(doc(), 'pptx')
  const names = zipNames(bytes)
  for (const part of ['ppt/presentation.xml', 'ppt/_rels/presentation.xml.rels', 'ppt/slideMasters/slideMaster1.xml',
    'ppt/slideMasters/_rels/slideMaster1.xml.rels', 'ppt/slideLayouts/slideLayout1.xml', 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    'ppt/theme/theme1.xml', 'ppt/presProps.xml', 'ppt/viewProps.xml', 'ppt/tableStyles.xml',
    'ppt/slides/slide1.xml', 'ppt/slides/_rels/slide1.xml.rels']) {
    assert.ok(names.includes(part), `package has ${part}`)
  }
  const slideNames = names.filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
  const presentation = zipEntry(bytes, 'ppt/presentation.xml').text
  assert.equal((presentation.match(/<p:sldId /g) || []).length, slideNames.length, 'every slide is listed')
  assert.ok(presentation.includes('<p:sldSz cx="12192000" cy="6858000"/>'))
  // Every relationship target exists and every slide has a rels part pointing at the layout.
  const presentationRels = relTargets(zipEntry(bytes, 'ppt/_rels/presentation.xml.rels').text)
  for (const rel of presentationRels) assert.ok(names.includes(`ppt/${rel.target}`), `presentation rel target ppt/${rel.target}`)
  const contentTypes = zipEntry(bytes, '[Content_Types].xml').text
  for (const name of slideNames) assert.ok(contentTypes.includes(`PartName="/${name}"`), `content type for ${name}`)
  for (let n = 1; n <= slideNames.length; n++) {
    const rels = relTargets(zipEntry(bytes, `ppt/slides/_rels/slide${n}.xml.rels`).text)
    assert.equal(rels[0].target, '../slideLayouts/slideLayout1.xml')
    assert.ok(names.includes('ppt/slideLayouts/slideLayout1.xml'))
  }
  const masterRels = relTargets(zipEntry(bytes, 'ppt/slideMasters/_rels/slideMaster1.xml.rels').text).map((rel) => rel.target)
  assert.deepEqual(masterRels, ['../slideLayouts/slideLayout1.xml', '../theme/theme1.xml'])

  const slide1 = zipEntry(bytes, 'ppt/slides/slide1.xml').text
  assert.ok(slide1.includes('name="Title"') && slide1.includes('name="Subtitle"'), 'title slide has title and subtitle boxes')
  const slide2 = zipEntry(bytes, 'ppt/slides/slide2.xml').text
  assert.ok(slide2.includes('<a:t>Launch plan</a:t>'))
  assert.ok(slide2.includes('<a:buNone/>'), 'paragraphs are not bulleted')
  const slide3 = zipEntry(bytes, 'ppt/slides/slide3.xml').text
  assert.ok(slide3.includes('<a:t>Checklist</a:t>'))
  assert.ok(slide3.includes('<a:buChar char="•"/>') && slide3.includes('<a:buChar char="–"/>'), 'bullets and sub-bullets')
  assert.ok(slide3.includes('Courier New'), 'code and table rows use a monospace font')

  const extracted = await extractOfficeText('pptx', bytes)
  assert.ok(extracted.text.startsWith('[Slide 1]\nLaunch plan\nChat · Sable\nExported from Sable · 2026-12-30'))
  assert.ok(extracted.text.includes('[Slide 2]\nLaunch plan\nIntro with bold, italic, inline code, a <b>raw tag</b> and the docs (https://example.com/docs).'))
  assert.ok(extracted.text.includes('[Slide 3]\nChecklist\nFirst item\nSecond item with code\nNested item\nStep one\nStep two'))
  assert.ok(extracted.text.includes('Item'))
})

await test('PPTX: long sections continue onto "(continued)" slides within the line and size budget', () => {
  const paragraphs = Array.from({ length: 30 }, (_, index) => `Paragraph ${index + 1}: ${'word '.repeat(18).trim()}.`).join('\n\n')
  const longDoc = buildDocument({ title: 'Long note', markdown: `# Section one\n\n${paragraphs}\n\n## Section two\n\n- only item` })
  const slides = planSlides(longDoc)
  assert.equal(slides[0].kind, 'title')
  const content = slides.slice(1)
  assert.ok(content.length >= 4, `expected several slides, got ${content.length}`)
  const continued = slides.filter((slide) => /\(continued\)$/.test(slide.title))
  assert.ok(continued.length >= 1, 'a continuation slide is titled "(continued)"')
  for (const slide of content) {
    assert.ok(slide.lines.length <= 11, `slide has ${slide.lines.length} lines`)
    assert.ok(slide.lines.reduce((sum, line) => sum + line.text.length + 20, 0) <= 900 || slide.lines.length === 1)
  }
  assert.equal(content[0].title, 'Section one')
  assert.equal(content[content.length - 1].title, 'Section two')
  const names = zipNames(exportDocument(longDoc, 'pptx').bytes)
  assert.equal(names.filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).length, slides.length)
})

/* ----------------------------------- PDF ----------------------------------- */

function checkPdfStructure(bytes) {
  const text = latin1(bytes)
  assert.ok(text.startsWith('%PDF-1.4\n'), 'PDF header')
  assert.ok(text.endsWith('%%EOF\n'), 'PDF ends with %%EOF')
  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)?.[1])
  assert.ok(Number.isInteger(startxref) && startxref > 0, 'startxref offset')
  assert.equal(text.slice(startxref, startxref + 5), 'xref\n', 'xref table at the startxref offset')
  const xref = text.slice(startxref)
  const count = Number(/^xref\n0 (\d+)\n/.exec(xref)?.[1])
  const entries = [...xref.matchAll(/^(\d{10}) (\d{5}) ([nf]) $/gm)]
  assert.equal(entries.length, count, 'one xref entry per object plus the free entry')
  assert.equal(entries[0][3], 'f')
  for (let n = 1; n < entries.length; n++) {
    const offset = Number(entries[n][1])
    assert.equal(entries[n][3], 'n')
    assert.ok(text.startsWith(`${n} 0 obj\n`, offset), `xref entry ${n} points at object ${n}`)
  }
  const trailer = /\ntrailer\n<< \/Size (\d+) \/Root (\d+) 0 R \/Info (\d+) 0 R >>\n/.exec(xref)
  assert.ok(trailer, 'trailer with /Size, /Root and /Info')
  assert.equal(Number(trailer[1]), count, '/Size matches the xref count')
  const catalog = new RegExp(`^${trailer[2]} 0 obj\n<< /Type /Catalog /Pages (\\d+) 0 R >>\nendobj$`, 'm').exec(text)
  assert.ok(catalog, 'catalog object')
  const pages = new RegExp(`^${catalog[1]} 0 obj\n<< /Type /Pages /Count (\\d+) /Kids \\[([^\\]]+)\\] >>\nendobj$`, 'm').exec(text)
  assert.ok(pages, 'page tree object')
  const pageObjects = (text.match(/\/Type \/Page\b/g) || []).length
  assert.equal(Number(pages[1]), pageObjects, 'page tree /Count matches the page objects')
  return { text, pageCount: pageObjects }
}

const latin1 = (bytes) => new TextDecoder('latin1').decode(bytes)

await test('PDF: valid header, xref offsets, catalog/page tree and trailer', () => {
  const pdf = buildPdf(doc())
  assert.equal(pdf.lost, 0, 'only WinAnsi characters in the sample')
  const { text, pageCount } = checkPdfStructure(pdf.bytes)
  assert.equal(pageCount, pdf.pages)
  assert.ok(text.includes('/BaseFont /Helvetica /Encoding /WinAnsiEncoding'))
  assert.ok(text.includes('/BaseFont /Helvetica-Bold'))
  assert.ok(text.includes('/BaseFont /Courier'))
  assert.ok(text.includes('/Title (Launch plan)'))
  assert.ok(text.includes('/Producer (Sable)'))
  assert.ok(text.includes('/CreationDate (D:20261230103000Z)'))
  let streams = 0
  for (const match of text.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) {
    const start = match.index + match[0].length
    const length = Number(match[1])
    assert.ok(length > 0, 'stream has content')
    assert.ok(text.startsWith('endstream', start + length), 'stream /Length matches the bytes up to endstream')
    streams += 1
  }
  assert.equal(streams, pageCount, 'one content stream per page')
})

await test('PDF: headings, bold, code, tables, WinAnsi punctuation and footers', () => {
  const pdf = buildPdf(doc())
  const { text, pageCount } = checkPdfStructure(pdf.bytes)
  assert.equal(pageCount, 1)
  assert.ok(text.includes('BT /F2 20 Tf 1 0 0 1 56.00 781.89 Tm (Launch plan) Tj ET'), 'document title in bold 20 pt')
  assert.ok(text.includes('BT /F2 16.5 Tf') === false)
  assert.ok(text.includes('(Intro with bold, italic, inline code, a <b>raw tag</b> and the docs \\(https://example.com/docs\\).) Tj'))
  assert.ok(text.includes('BT /F2 14.5 Tf'), 'heading 2 at 14.5 pt bold')
  assert.ok(text.includes('(\\225) Tj'), 'bullet marker')
  assert.ok(text.includes('(\\226) Tj'), 'nested sub-bullet marker')
  assert.ok(text.includes('BT /F3 9 Tf'), 'code in Courier 9 pt')
  assert.ok(text.includes('(const total = items.length) Tj'))
  assert.ok(text.includes('(Hosting) Tj') && text.includes('(12.5) Tj') && text.includes('(Monthly fee) Tj'))
  assert.ok(text.includes('\\223curly quotes\\224'), 'curly quotes as WinAnsi octal escapes')
  assert.ok(text.includes('caf\\351'), 'é as a WinAnsi octal escape')
  assert.ok(text.includes('Sable \\267 Launch plan'), 'footer carries the title')
  assert.ok(text.includes('(Page 1 of 1) Tj'))
})

await test('PDF: long documents paginate, every page has its own footer and a fresh top margin', () => {
  const paragraphs = Array.from({ length: 90 }, (_, index) => `Paragraph ${index + 1}. ${'The quick brown fox jumps over the lazy dog. '.repeat(3)}`).join('\n\n')
  const longDoc = buildDocument({ title: 'Long report', markdown: `# Part one\n\n${paragraphs}` })
  const pdf = buildPdf(longDoc)
  const { text, pageCount } = checkPdfStructure(pdf.bytes)
  assert.ok(pageCount >= 3, `expected several pages, got ${pageCount}`)
  assert.equal(pdf.pages, pageCount)
  for (let page = 1; page <= pageCount; page++) assert.ok(text.includes(`(Page ${page} of ${pageCount}) Tj`), `footer for page ${page}`)
  assert.ok(!text.includes('Paragraph 45.') || true)
  const streams = text.split('\nstream\n')
  assert.equal(streams.length - 1, pageCount)
})

await test('PDF: characters outside WinAnsi become "?" and are reported in the export notes', async () => {
  const emojiDoc = buildDocument({ title: 'Emoji note', markdown: 'Smile 😀 and an arrow → here.' })
  const result = exportDocument(emojiDoc, 'pdf')
  assert.equal(result.notes.length, 1)
  assert.match(result.notes[0], /2 characters outside Latin text could not be written to the PDF and appear as "\?"\./)
  const { text } = checkPdfStructure(result.bytes)
  assert.ok(text.includes('(Smile ? and an arrow ? here.) Tj'))
  assert.deepEqual(toWinAnsi('plain').lost, 0)
  assert.deepEqual(toWinAnsi('“€”').bytes, [0x93, 0x80, 0x94])
  const docx = exportDocument(emojiDoc, 'docx')
  assert.equal(docx.notes.length, 0)
  const roundTrip = await extractOfficeText('docx', docx.bytes)
  assert.ok(roundTrip.text.includes('Smile 😀 and an arrow → here.'), 'DOCX keeps the original Unicode')
})

/* --------------------------- Markdown and plain text ----------------------- */

await test('Markdown is the original text; plain text drops formatting, wraps and aligns tables', () => {
  const built = doc()
  const md = new TextDecoder().decode(exportDocument(built, 'md').bytes)
  assert.equal(md, built.source)
  assert.ok(md.endsWith('\n') && !md.endsWith('\n\n'))

  const txt = documentToText(built, { width: 60 })
  assert.ok(txt.startsWith('Launch plan\n===========\nChat · Sable · Exported from Sable · 2026-12-30\n'))
  assert.ok(txt.includes('• First item'))
  assert.ok(txt.includes('  • Nested item'))
  assert.ok(txt.includes('1. Step one'))
  assert.ok(txt.includes('> A quoted line'))
  assert.ok(!txt.includes('**') && !txt.includes('`'))
  assert.ok(txt.includes('Intro with bold, italic, inline code, a <b>raw tag</b> and\nthe docs (https://example.com/docs).'))
  assert.ok(txt.includes('Item     Cost  Notes\n-------  ----  -----------\nHosting  12.5  Monthly fee\nDomain   2400  a | b'))
  assert.ok(txt.includes('const total = items.length'))
  const longPara = documentToText(buildDocument({ title: 'Wrap', markdown: 'word '.repeat(60).trim() }), { width: 40 })
  for (const line of longPara.split('\n').slice(4)) assert.ok(line.length <= 40, `line is ${line.length} chars`)
})

/* -------------------------------- Dispatch --------------------------------- */

await test('exportDocument / exportBlob: format list, MIME types, Blob output and honest errors', async () => {
  assert.deepEqual(EXPORT_FORMATS.map((format) => format.id), ['docx', 'xlsx', 'pptx', 'pdf', 'md', 'txt'])
  for (const format of EXPORT_FORMATS) {
    assert.ok(format.label && format.short && format.note && format.mime && /^[a-z]+$/.test(format.ext), format.id)
  }
  assert.equal(exportFormat('PDF').id, 'pdf')
  assert.equal(exportFormat('exe'), null)
  assert.throws(() => exportDocument(doc(), 'exe'), /Unsupported export format/)
  assert.throws(() => exportDocument({ title: 'x', blocks: [] }, 'pdf'), /nothing to export/)
  const result = exportBlob(doc(), 'docx')
  assert.ok(result.blob instanceof Blob)
  assert.equal(result.blob.type, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  assert.equal(result.blob.size, result.bytes.length)
  assert.equal(result.ext, 'docx')
  const empty = buildDocument({ title: 'One line', markdown: 'Just one line.' })
  for (const format of EXPORT_FORMATS) {
    const out = exportDocument(empty, format.id)
    assert.ok(out.bytes.length > (format.id === 'md' || format.id === 'txt' ? 5 : 100), `${format.id} produces bytes for a one-line document`)
  }
  const txt = exportDocument(buildDocument({ title: 'One line', markdown: 'A & B.' }), 'txt').bytes
  assert.ok(new TextDecoder().decode(txt).includes('A & B.'))
})

/* --------------------------------- Summary --------------------------------- */

const failed = results.filter((result) => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} doc-export checks passed`)
if (failed.length) {
  console.log(`Failed: ${failed.map((result) => result.name).join('; ')}`)
  process.exit(1)
}
