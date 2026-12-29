// Real ZIP/OOXML fixtures for the Office extraction tests. Each fixture is a
// valid archive built in memory, so tests exercise the production ZIP reader
// (stored and deflate entries, CRC-32, document-type checks) with no library.
import zlib from 'node:zlib'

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
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** Build a ZIP archive. `deflate` compresses entries with method 8, otherwise method 0 (stored). */
export function makeZip(files, { deflate = false } = {}) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name, 'utf8')
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const data = deflate ? zlib.deflateRawSync(raw) : raw
    const method = deflate ? 8 : 0
    const crc = crc32(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(local, nameBuf, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)
    offset += 30 + nameBuf.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, eocd])
}

/** Offset of the central-directory record for `name`, or -1. */
export function findCentral(buf, name) {
  let p = buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  for (;;) {
    if (p < 0 || buf.readUInt32LE(p) !== 0x02014b50) return -1
    const nameLen = buf.readUInt16LE(p + 28)
    if (buf.subarray(p + 46, p + 46 + nameLen).toString('utf8') === name) return p
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32)
  }
}

export function docxFixture({ deflate = false, body = null, extra = [] } = {}) {
  const paragraphs = body ?? [
    '<w:p><w:r><w:t>Launch date: 14 March</w:t></w:r></w:p>',
    '<w:p><w:r><w:t xml:space="preserve">Budget cap: </w:t></w:r><w:r><w:t>2,400</w:t></w:r><w:r><w:tab/><w:t>GBP</w:t></w:r></w:p>',
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Owner</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Tobi &amp; Co</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
    '<w:p><w:r><w:delText>Removed line</w:delText></w:r></w:p>',
  ]
  return makeZip([
    ['[Content_Types].xml', '<Types/>'],
    ['word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${paragraphs.join('')}</w:body></w:document>`],
    ...extra,
  ], { deflate })
}

export function xlsxFixture({ deflate = false } = {}) {
  return makeZip([
    ['xl/workbook.xml', '<workbook><sheets><sheet name="Budget &amp; Plan" sheetId="1" r:id="rId1"/><sheet name="Notes" sheetId="2" r:id="rId2"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="worksheet" Target="/xl/worksheets/sheet2.xml"/></Relationships>'],
    ['xl/sharedStrings.xml', '<sst><si><t>Item</t></si><si><r><t>Quiet </t></r><r><t>Harbor</t></r></si><si><t>Total</t><rPh><t>ignored</t></rPh></si></sst>'],
    ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Cost</t></is></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>12.5</v></c><c r="C2"><v>2400</v></c><c r="D2" t="b"><v>1</v></c></row><row r="3"><c r="A3" t="s"><v>2</v></c><c r="C3"><f>SUM(C2:C2)</f><v>2400</v></c></row></sheetData></worksheet>'],
    ['xl/worksheets/sheet2.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="str"><v>Approve by 18 November</v></c></row></sheetData></worksheet>'],
  ], { deflate })
}

export function pptxFixture({ deflate = false } = {}) {
  return makeZip([
    ['ppt/presentation.xml', '<p:presentation/>'],
    ['ppt/slides/slide2.xml', '<p:sld><a:p><a:r><a:t>Second slide: budget</a:t></a:r></a:p><a:p><a:r><a:t>Cap 2,400</a:t></a:r></a:p></p:sld>'],
    ['ppt/slides/slide1.xml', '<p:sld><a:p><a:r><a:t>Quiet Harbor launch</a:t></a:r><a:br/><a:r><a:t>14 March</a:t></a:r></a:p></p:sld>'],
    ['ppt/notesSlides/notesSlide1.xml', '<p:notes><a:p><a:fld type="slidenum"><a:t>1</a:t></a:fld></a:p><a:p><a:r><a:t>Remember the invite list</a:t></a:r></a:p></p:notes>'],
  ], { deflate })
}
