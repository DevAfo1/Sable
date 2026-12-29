import assert from 'node:assert/strict'
import { OfficeError, extractOfficeText } from '../lib/office.js'
import { makeZip, findCentral, docxFixture, xlsxFixture, pptxFixture } from './office-fixtures.mjs'

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`ok   ${name}`)
  } catch (error) {
    results.push({ name, ok: false })
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 6).join('\n     ')}`)
  }
}

await test('docx: paragraphs, table cells, tabs and entities are extracted; deleted tracked text is not', async () => {
  const { text, truncated } = await extractOfficeText('docx', docxFixture())
  assert.equal(truncated, false)
  assert.match(text, /Launch date: 14 March/)
  assert.match(text, /Budget cap: 2,400\tGBP/)
  assert.match(text, /Owner\tTobi & Co/)
  assert.doesNotMatch(text, /Removed line/, 'deleted tracked-change text is left out')
})

await test('docx: deflate entries, headers, footers and footnotes are read and labelled', async () => {
  const zip = docxFixture({
    deflate: true,
    extra: [
      ['word/header1.xml', '<w:hdr><w:p><w:r><w:t>Confidential header</w:t></w:r></w:p></w:hdr>'],
      ['word/footer1.xml', '<w:ftr><w:p><w:r><w:t>Footer page</w:t></w:r></w:p></w:ftr>'],
      ['word/footnotes.xml', '<w:footnotes><w:footnote><w:p><w:r><w:t>Footnote text</w:t></w:r></w:p></w:footnote></w:footnotes>'],
    ],
  })
  const { text } = await extractOfficeText('docx', zip)
  assert.match(text, /\[Header 1\]\nConfidential header/)
  assert.match(text, /\[Footer 1\]\nFooter page/)
  assert.match(text, /\[Footnotes\]\nFootnote text/)
})

await test('xlsx: shared strings, inline strings, numbers, booleans, formula results and sheet names are extracted', async () => {
  for (const deflate of [false, true]) {
    const { text } = await extractOfficeText('xlsx', xlsxFixture({ deflate }))
    assert.match(text, /\[Sheet: Budget & Plan\]/)
    assert.match(text, /Item\t\tCost/)
    assert.match(text, /Quiet Harbor\t12\.5\t2400\tTRUE/)
    assert.match(text, /Total\t\t2400/)
    assert.match(text, /\[Sheet: Notes\]\nApprove by 18 November/)
    assert.doesNotMatch(text, /ignored/, 'phonetic runs in shared strings are skipped')
  }
})

await test('pptx: slides are numbered in order, speaker notes are included and slide-number fields are dropped', async () => {
  for (const deflate of [false, true]) {
    const { text } = await extractOfficeText('pptx', pptxFixture({ deflate }))
    assert.ok(text.indexOf('[Slide 1]') < text.indexOf('[Slide 2]'), 'slides are ordered numerically, not alphabetically')
    assert.match(text, /\[Slide 1\]\nQuiet Harbor launch\n14 March/)
    assert.match(text, /\[Slide 1 speaker notes\]\nRemember the invite list/)
    assert.match(text, /\[Slide 2\]\nSecond slide: budget\nCap 2,400/)
    assert.doesNotMatch(text, /\[Slide 1 speaker notes\]\n1/, 'the slide-number field is not treated as note text')
  }
})

await test('long documents are truncated to the requested limit with a visible marker', async () => {
  const long = docxFixture({ body: [`<w:p><w:r><w:t>${'word '.repeat(80)}</w:t></w:r></w:p>`] })
  const { text, truncated } = await extractOfficeText('docx', long, { maxChars: 120 })
  assert.equal(truncated, true)
  assert.ok(text.length <= 120, `length ${text.length} stays within the limit`)
  assert.ok(text.endsWith('[The extracted text was truncated here.]'))
})

await test('wrong document type, non-ZIP data, encryption, corruption and zip bombs are refused with clear reasons', async () => {
  const refuse = async (ext, bytes, pattern, options) => {
    await assert.rejects(() => extractOfficeText(ext, bytes, options), (error) => {
      assert.ok(error instanceof OfficeError, `expected OfficeError, got ${error}`)
      assert.match(error.message, pattern)
      return true
    })
  }
  await refuse('docx', new TextEncoder().encode('not a zip at all'), /not a valid ZIP archive/)
  await refuse('docx', xlsxFixture(), /missing the required part word\/document\.xml/, 'an Excel file renamed to .docx is refused')
  await refuse('xlsx', docxFixture(), /missing the Excel workbook part/)
  await refuse('pptx', docxFixture(), /missing the PowerPoint presentation part/)
  await refuse('pptx', makeZip([['ppt/presentation.xml', '<p:presentation/>']]), /has no readable slide text/)
  await refuse('xlsx', makeZip([['xl/workbook.xml', '<workbook><sheets/></workbook>']]), /has no readable cell text/)

  // An image-only Word document: valid archive, no text.
  const emptyDocx = docxFixture({ body: ['<w:p><w:r><w:drawing/></w:r></w:p>'] })
  await assert.rejects(() => extractOfficeText('docx', emptyDocx), /has no text|no readable/)

  // Corrupt one byte of the stored document part: CRC check must catch it.
  const good = docxFixture()
  const broken = Buffer.from(good)
  const at = broken.indexOf(Buffer.from('Launch date'))
  broken[at] ^= 0x20
  await refuse('docx', broken, /damaged or incomplete/)

  // Encrypted flag set on the central directory entry for the document part.
  const encrypted = Buffer.from(good)
  const encryptedEntry = findCentral(encrypted, 'word/document.xml')
  assert.ok(encryptedEntry > 0, 'central directory entry found')
  encrypted.writeUInt16LE(1, encryptedEntry + 8)
  await refuse('docx', encrypted, /encrypted or password-protected/)

  // A zip bomb: the document part claims 9 MB uncompressed (limit is 8 MB per entry).
  const bomb = Buffer.from(good)
  const docEntry = findCentral(bomb, 'word/document.xml')
  assert.ok(docEntry > 0, 'central directory entry found')
  bomb.writeUInt32LE(9 * 1024 * 1024, docEntry + 24)
  await refuse('docx', bomb, /too large to read safely/)

  // A deflated entry whose real output is larger than it claims is caught by the size/CRC check.
  const realBomb = makeZip([['word/document.xml', `<w:document>${'<w:p><w:r><w:t>' + 'x'.repeat(200) + '</w:t></w:r></w:p>'.repeat(1)}</w:document>`]], { deflate: true })
  const ratio = Buffer.from(realBomb)
  const ratioEntry = findCentral(ratio, 'word/document.xml')
  ratio.writeUInt32LE(10, ratioEntry + 24)
  await refuse('docx', ratio, /damaged or incomplete|too large to read safely/)

  // ZIP64 markers are refused rather than misread.
  const zip64 = Buffer.from(good)
  const eocd = zip64.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  zip64.writeUInt16LE(0xffff, eocd + 10)
  await refuse('docx', zip64, /ZIP64/)
})

const failed = results.filter((result) => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} office checks passed`)
if (failed.length) process.exit(1)
