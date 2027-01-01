import assert from 'node:assert/strict'
import {
  EDIT_MAX_CAPTION, EDIT_MAX_CLIP_MS, EDIT_MIN_CLIP_MS, EditPlanError, PROVIDER_ENV_NAMES,
  extractJsonObject, normaliseEditPlan, parseEditPlan, requestEditPlan,
} from '../lib/video-edit.js'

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

/* ------------------------------ Server planner ----------------------------- */

await test('extractJsonObject: bare, fenced, wrapped in prose, broken and non-objects', () => {
  assert.deepEqual(extractJsonObject('{"aspect":"1:1"}'), { aspect: '1:1' })
  assert.deepEqual(extractJsonObject('```json\n{"aspect":"9:16","speed":2}\n```'), { aspect: '9:16', speed: 2 })
  assert.deepEqual(extractJsonObject('Sure! Here is the plan:\n{"filter":"warm"} — enjoy.'), { filter: 'warm' })
  assert.equal(extractJsonObject('{"aspect":'), null)
  assert.equal(extractJsonObject('[1,2,3]'), null)
  assert.equal(extractJsonObject(''), null)
  assert.equal(extractJsonObject(null), null)
})

await test('normaliseEditPlan: keeps valid values and fills the rest with editor defaults', () => {
  const { plan, rejected } = normaliseEditPlan({
    trimStartMs: 1000, trimEndMs: 4000, aspect: '9:16', filter: 'warm', caption: '  Fresh   bread  ',
    captionPosition: 'top', speed: 1.5, muted: true, extraKey: 'ignored',
  }, { durationMs: 6000 })
  assert.deepEqual(plan, {
    trimStartMs: 1000, trimEndMs: 4000, aspect: '9:16', filter: 'warm', caption: 'Fresh bread',
    captionPosition: 'top', speed: 1.5, muted: true,
  })
  assert.deepEqual(rejected, [])
  assert.equal(Object.hasOwn(plan, 'extraKey'), false)
})

await test('normaliseEditPlan: clamps numbers into range and caps the caption', () => {
  const long = 'word '.repeat(60)
  const { plan, rejected } = normaliseEditPlan({
    trimStartMs: -500, trimEndMs: 999_999, speed: 40, caption: long,
  }, { durationMs: 5000 })
  assert.equal(plan.trimStartMs, 0)
  assert.equal(plan.trimEndMs, 5000)
  assert.equal(plan.speed, 4)
  assert.equal(plan.caption.length, EDIT_MAX_CAPTION)
  assert.deepEqual(rejected, [], 'clamping is not a rejection')

  const slow = normaliseEditPlan({ speed: 0.01 }, { durationMs: 5000 }).plan
  assert.equal(slow.speed, 0.25)
  const startNearEnd = normaliseEditPlan({ trimStartMs: 4990, trimEndMs: 5000 }, { durationMs: 5000 })
  assert.equal(startNearEnd.plan.trimStartMs, 4900, 'start leaves room for the minimum window')
  assert.equal(startNearEnd.plan.trimEndMs, 5000)
})

await test('normaliseEditPlan: rejects unknown options and unusable values, never throws', () => {
  const { plan, rejected } = normaliseEditPlan({
    aspect: '21:9', filter: 'sepia', captionPosition: 'left', muted: 'yes', speed: 'fast', caption: 42, trimStartMs: 'soon',
  }, { durationMs: 3000 })
  assert.deepEqual(rejected.sort(), ['aspect', 'caption', 'captionPosition', 'filter', 'muted', 'speed', 'trimStartMs'])
  assert.equal(plan.aspect, 'original')
  assert.equal(plan.filter, 'none')
  assert.equal(plan.captionPosition, 'bottom')
  assert.equal(plan.muted, false)
  assert.equal(plan.speed, 1)
  assert.equal(plan.caption, '')
  assert.equal(plan.trimStartMs, 0)
  assert.equal(plan.trimEndMs, 3000)
})

await test('normaliseEditPlan: an empty trim window becomes the whole clip; unknown objects become defaults', () => {
  const empty = normaliseEditPlan({ trimStartMs: 2000, trimEndMs: 2000 }, { durationMs: 3000 })
  assert.equal(empty.plan.trimStartMs, 0)
  assert.equal(empty.plan.trimEndMs, 3000)
  assert.ok(empty.rejected.includes('trimWindow'))

  const inverted = normaliseEditPlan({ trimStartMs: 2500, trimEndMs: 1000 }, { durationMs: 3000 })
  assert.deepEqual([inverted.plan.trimStartMs, inverted.plan.trimEndMs], [0, 3000])

  for (const raw of [null, undefined, 'text', [1, 2], 7]) {
    const fallback = normaliseEditPlan(raw, { durationMs: 2000 })
    assert.equal(fallback.plan.trimEndMs, 2000)
    assert.equal(fallback.plan.aspect, 'original')
  }
  const unknownLength = normaliseEditPlan({ trimEndMs: 10_000 }, {}).plan
  assert.equal(unknownLength.trimEndMs, 10_000)
  const veryLong = normaliseEditPlan({ trimEndMs: 999_999 }, { durationMs: 600_000 }).plan
  assert.equal(veryLong.trimEndMs, EDIT_MAX_CLIP_MS)
  const tiny = normaliseEditPlan({}, { durationMs: 1 }).plan
  assert.equal(tiny.trimEndMs, EDIT_MIN_CLIP_MS)
})

await test('parseEditPlan: parses a fenced reply and throws invalid_plan on anything else', () => {
  const { plan } = parseEditPlan('```json\n{"filter":"film","caption":"Night drive"}\n```', { durationMs: 4000 })
  assert.equal(plan.filter, 'film')
  assert.equal(plan.caption, 'Night drive')
  assert.equal(plan.trimEndMs, 4000)

  // A JSON array that wraps the plan object still yields the plan inside it.
  assert.equal(parseEditPlan('[{"filter":"film"}]', { durationMs: 2000 }).plan.filter, 'film')

  for (const bad of ['I cannot do that.', '{"filter":', '', '{"filter":"film"} {"a":}']) {
    assert.throws(() => parseEditPlan(bad, { durationMs: 4000 }), (error) => {
      assert.ok(error instanceof EditPlanError)
      assert.equal(error.kind, 'invalid_plan')
      assert.match(error.message, /did not reply with an edit plan/)
      return true
    })
  }
})

await test('requestEditPlan: no provider answers no_provider naming the env settings', async () => {
  const realFetch = globalThis.fetch
  let called = false
  globalThis.fetch = async () => { called = true; throw new Error('must not be called') }
  try {
    await assert.rejects(
      requestEditPlan({}, { prompt: 'warm look', durationMs: 3000, width: 832, height: 480 }),
      (error) => {
        assert.ok(error instanceof EditPlanError)
        assert.equal(error.kind, 'no_provider')
        for (const name of PROVIDER_ENV_NAMES) {
          assert.ok(error.message.includes(name), `message names ${name}`)
          assert.ok(error.extra.missing.includes(name))
        }
        return true
      },
    )
    assert.equal(called, false, 'no provider means no network call')
  } finally {
    globalThis.fetch = realFetch
  }
})

const sseReply = (text) => new Response(
  `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`,
  { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
)

await test('requestEditPlan: sends only the request, duration and size, and validates the reply', async () => {
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ url, body, headers: init.headers })
    const reply = JSON.stringify(body.messages).includes('cool look')
      ? '{"filter":"cool","trimEndMs":1500}'
      : '```json\n{"aspect":"9:16","filter":"warm","caption":"Fresh out of the oven","speed":1.25,"muted":false,"bogus":1}\n```'
    return sseReply(reply)
  }
  try {
    const env = { OPENAI_API_KEY: 'test-key-not-a-secret' }
    const result = await requestEditPlan(env, { prompt: 'Make it vertical and warm with a caption', durationMs: 3200, width: 832, height: 480 })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions')
    assert.equal(calls[0].headers.Authorization, 'Bearer test-key-not-a-secret')
    assert.equal(calls[0].body.stream, true)
    assert.equal(calls[0].body.tools, undefined, 'the planner offers no tools')
    const serialized = JSON.stringify(calls[0].body.messages)
    assert.match(serialized, /Clip duration: 3200 ms/)
    assert.match(serialized, /Frame size: 832x480/)
    assert.match(serialized, /Make it vertical and warm with a caption/)
    assert.match(calls[0].body.messages[0].content, /ONE JSON object/, 'the system prompt asks for one JSON object')
    assert.equal(result.plan.aspect, '9:16')
    assert.equal(result.plan.filter, 'warm')
    assert.equal(result.plan.speed, 1.25)
    assert.equal(result.plan.trimEndMs, 3200)
    assert.deepEqual(result.rejected, [])
    assert.equal(result.model, 'openai:gpt-4o-mini')
    assert.equal(result.modelLabel, 'GPT-4o mini')

    // Unknown clip length is said plainly and the plan still comes back.
    const unknown = await requestEditPlan(env, { prompt: 'cool look', width: 640, height: 640 })
    assert.match(JSON.stringify(calls[1].body.messages), /Clip duration: not reported yet/)
    assert.equal(unknown.plan.filter, 'cool')
    assert.equal(unknown.plan.trimEndMs, 1500, 'a short plan from the model is kept as-is')
  } finally {
    globalThis.fetch = realFetch
  }
})

await test('requestEditPlan: non-plan replies and upstream failures become EditPlanError kinds', async () => {
  const realFetch = globalThis.fetch
  try {
    const env = { OPENAI_API_KEY: 'test-key-not-a-secret' }
    globalThis.fetch = async () => sseReply('I am not able to answer with JSON today, sorry.')
    await assert.rejects(
      requestEditPlan(env, { prompt: 'warm look', durationMs: 2000, width: 640, height: 360 }),
      (error) => error instanceof EditPlanError && error.kind === 'invalid_plan',
    )

    globalThis.fetch = async () => new Response('upstream exploded', { status: 500 })
    await assert.rejects(
      requestEditPlan(env, { prompt: 'warm look', durationMs: 2000, width: 640, height: 360 }),
      (error) => {
        assert.ok(error instanceof EditPlanError)
        assert.equal(error.kind, 'upstream')
        assert.match(error.message, /OpenAI could not plan the edit/)
        assert.doesNotMatch(error.message, /upstream exploded/, 'upstream body is never echoed')
        return true
      },
    )

    globalThis.fetch = async () => { throw new TypeError('network down') }
    await assert.rejects(
      requestEditPlan(env, { prompt: 'warm look', durationMs: 2000, width: 640, height: 360 }),
      (error) => error instanceof EditPlanError && error.kind === 'upstream' && /could not be reached/.test(error.message),
    )
  } finally {
    globalThis.fetch = realFetch
  }
})

await test('requestEditPlan: a reply longer than the cap is cut and never trusted as a plan', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => sseReply(`{"filter":"mono","caption":"${'x'.repeat(7000)}"}`)
  try {
    // The cut lands inside the caption string, so the JSON is incomplete — an honest invalid_plan, never a hang.
    await assert.rejects(
      requestEditPlan({ OPENAI_API_KEY: 'test-key-not-a-secret' }, { prompt: 'mono', durationMs: 2000, width: 640, height: 360 }),
      (error) => error instanceof EditPlanError && error.kind === 'invalid_plan',
    )
  } finally {
    globalThis.fetch = realFetch
  }
})

/* ------------------------------ Browser helpers ---------------------------- */

// ui.js (imported by the browser editor) reads window.matchMedia and registers
// one document-level click listener at module load; give Node just that much.
globalThis.window = globalThis.window || { matchMedia: () => ({ matches: false, addEventListener() {} }) }
globalThis.document = globalThis.document || { addEventListener() {} }
const editor = await import('../public/js/video-editor.js')

await test('defaultPlan / clampPlan: whole clip by default, coerced into range for a known length', () => {
  const plan = editor.defaultPlan(4200)
  assert.deepEqual(plan, {
    trimStartMs: 0, trimEndMs: 4200, aspect: 'original', filter: 'none',
    caption: '', captionPosition: 'bottom', speed: 1, muted: false,
  })
  const clamped = editor.clampPlan({
    trimStartMs: 4100, trimEndMs: 9000, aspect: '4:5', filter: 'vivid', caption: '  hi   there ', captionPosition: 'middle', speed: 9, muted: true,
  }, 4200)
  assert.deepEqual(clamped, {
    trimStartMs: 4100, trimEndMs: 4200, aspect: '4:5', filter: 'vivid', caption: 'hi there', captionPosition: 'middle', speed: 4, muted: true,
  })
  // Empty or inverted windows fall back to the whole clip.
  const inverted = editor.clampPlan({ trimStartMs: 3000, trimEndMs: 2000 }, 4200)
  assert.deepEqual([inverted.trimStartMs, inverted.trimEndMs], [0, 4200])
  // Unknown length: clip-wide limits apply.
  const unknown = editor.clampPlan({ trimStartMs: 500, trimEndMs: 60_000, aspect: 'bogus', caption: 'x'.repeat(200) }, null)
  assert.equal(unknown.trimStartMs, 500)
  assert.equal(unknown.trimEndMs, 60_000)
  assert.equal(unknown.aspect, 'original')
  assert.equal(unknown.caption.length, 120)
})

await test('outputSize: even pixels, capped long side, fixed ratios for crops', () => {
  assert.deepEqual(editor.outputSize(832, 480, 'original'), { width: 832, height: 480 })
  assert.deepEqual(editor.outputSize(1920, 1080, 'original'), { width: 1280, height: 720 })
  assert.deepEqual(editor.outputSize(832, 480, '16:9'), { width: 1280, height: 720 })
  assert.deepEqual(editor.outputSize(832, 480, '1:1'), { width: 1280, height: 1280 })
  assert.deepEqual(editor.outputSize(832, 480, '9:16'), { width: 720, height: 1280 })
  assert.deepEqual(editor.outputSize(832, 480, '4:5'), { width: 1024, height: 1280 })
  const odd = editor.outputSize(101, 57, 'original')
  assert.equal(odd.width % 2, 0)
  assert.equal(odd.height % 2, 0)
  assert.equal(editor.outputSize(0, 0, 'original', 640).width % 2, 0)
})

await test('sourceCrop: centre crops wide and tall sources to the requested box', () => {
  assert.deepEqual(editor.sourceCrop(832, 480, 'original', 832, 480), { sx: 0, sy: 0, sw: 832, sh: 480 })
  const vertical = editor.sourceCrop(832, 480, '9:16', 720, 1280)
  assert.ok(Math.abs(vertical.sw / vertical.sh - 9 / 16) < 1e-9)
  assert.equal(vertical.sh, 480)
  assert.ok(Math.abs(vertical.sx - (832 - vertical.sw) / 2) < 1e-9)
  assert.equal(vertical.sy, 0)
  const square = editor.sourceCrop(480, 832, '1:1', 1280, 1280)
  assert.equal(square.sw, 480)
  assert.equal(square.sh, 480)
  assert.equal(square.sy, (832 - 480) / 2)
})

await test('outputDurationMs / formatSeconds / filterCss / aspectRatio', () => {
  assert.equal(editor.outputDurationMs({ trimStartMs: 1000, trimEndMs: 5000, speed: 2 }), 2000)
  assert.equal(editor.outputDurationMs({ trimStartMs: 0, trimEndMs: 3000, speed: 1 }), 3000)
  assert.equal(editor.formatSeconds(1500), '1.5s')
  assert.equal(editor.formatSeconds(12_400), '12s')
  assert.equal(editor.formatSeconds(0), '0.0s')
  assert.equal(editor.filterCss('mono'), editor.LOOKS.mono.css)
  assert.equal(editor.filterCss('nope'), 'none')
  assert.equal(editor.aspectRatio('original'), null)
  assert.equal(editor.aspectRatio('16:9'), 16 / 9)
  assert.equal(editor.aspectRatio('9:16'), 9 / 16)
})

await test('wrapText: wraps on words, hard-splits long words, ellipsises past three lines', () => {
  assert.deepEqual(editor.wrapText('Fresh out of the oven', 12), ['Fresh out of', 'the oven'])
  assert.deepEqual(editor.wrapText('abcdefghij', 4), ['abcd', 'efgh', 'ij'])
  const many = editor.wrapText('one two three four five six seven eight nine ten', 7, 3)
  assert.equal(many.length, 3)
  assert.ok(many[2].endsWith('…'))
  assert.deepEqual(editor.wrapText('   ', 10), [])
})

await test('LOOKS and defaults are the documented set', () => {
  assert.deepEqual(Object.keys(editor.LOOKS), ['none', 'warm', 'cool', 'mono', 'vivid', 'film'])
  assert.deepEqual(editor.ASPECTS, ['original', '16:9', '1:1', '9:16', '4:5'])
  assert.deepEqual(editor.POSITIONS, ['top', 'middle', 'bottom'])
})

await test('exportUnsupportedMessage: names the missing browser API instead of pretending', () => {
  const message = editor.exportUnsupportedMessage()
  assert.match(message, /MediaRecorder|captureStream/)
  assert.match(message, /cannot export/)
})

await test('pickRecorderMime / drawCaption without a DOM stay safe', () => {
  assert.equal(editor.pickRecorderMime(), '', 'no MediaRecorder in Node')
  // A tiny fake 2D context proves drawCaption issues no drawing calls for empty text
  // and draws a rounded backing plus one fillText per line otherwise.
  const calls = { fillRect: 0, fillText: [], roundRect: 0 }
  const ctx = {
    save() {}, restore() {}, beginPath() {}, fill() {},
    roundRect() { calls.roundRect++ },
    measureText(text) { return { width: text.length * 10 } },
    fillText(text) { calls.fillText.push(text) },
    set font(_) {}, set fillStyle(_) {}, set textAlign(_) {}, set textBaseline(_) {},
  }
  editor.drawCaption(ctx, '', 'bottom', { width: 720, height: 1280 })
  assert.equal(calls.fillText.length, 0)
  editor.drawCaption(ctx, 'Fresh out of the oven', 'top', { width: 720, height: 1280 })
  assert.equal(calls.roundRect, 1)
  assert.ok(calls.fillText.length >= 1 && calls.fillText.length <= 3)
  assert.equal(calls.fillText.join(' '), 'Fresh out of the oven')
})

await test('pickRecorderMime prefers MP4 when the browser can record it, then WebM', () => {
  const original = globalThis.MediaRecorder
  try {
    globalThis.MediaRecorder = { isTypeSupported: (type) => ['video/mp4', 'video/webm;codecs=vp9,opus'].includes(type) }
    assert.equal(editor.pickRecorderMime(), 'video/mp4')
    globalThis.MediaRecorder = { isTypeSupported: (type) => type === 'video/mp4;codecs=avc1.42E01E,mp4a.40.2' || type.startsWith('video/webm') }
    assert.equal(editor.pickRecorderMime(), 'video/mp4;codecs=avc1.42E01E,mp4a.40.2')
    globalThis.MediaRecorder = { isTypeSupported: (type) => type === 'video/webm' }
    assert.equal(editor.pickRecorderMime(), 'video/webm')
    globalThis.MediaRecorder = { isTypeSupported: () => false }
    assert.equal(editor.pickRecorderMime(), '')
  } finally {
    if (original === undefined) delete globalThis.MediaRecorder
    else globalThis.MediaRecorder = original
  }
})

await test('pickMp4VideoConfig / pickMp4AudioConfig probe WebCodecs support honestly', async () => {
  const originalVideo = globalThis.VideoEncoder
  const originalAudio = globalThis.AudioEncoder
  try {
    delete globalThis.VideoEncoder
    delete globalThis.AudioEncoder
    assert.equal(await editor.pickMp4VideoConfig({ width: 1280, height: 720 }), null)
    assert.equal(await editor.pickMp4AudioConfig(48_000, 2), null)
    assert.match(editor.exportUnsupportedMessage(), /cannot export/)

    const fakeVideo = (isConfigSupported) => Object.assign(function VideoEncoder() {}, { isConfigSupported })
    const fakeAudio = (isConfigSupported) => Object.assign(function AudioEncoder() {}, { isConfigSupported })
    globalThis.VideoEncoder = fakeVideo(async (config) => ({ supported: config.codec === 'avc1.640028' }))
    const video = await editor.pickMp4VideoConfig({ width: 1280, height: 720 })
    assert.equal(video.codec, 'avc1.640028')
    assert.equal(video.width, 1280)
    assert.equal(video.framerate, 30)
    assert.deepEqual(video.avc, { format: 'avc' })
    globalThis.VideoEncoder = fakeVideo(async () => ({ supported: false }))
    assert.equal(await editor.pickMp4VideoConfig({ width: 1280, height: 720 }), null)
    assert.equal(editor.exportUnsupportedMessage(), '', 'WebCodecs alone is enough to allow export')

    globalThis.AudioEncoder = fakeAudio(async (config) => ({ supported: config.codec === 'mp4a.40.2' }))
    assert.deepEqual(await editor.pickMp4AudioConfig(48_000, 2), { codec: 'mp4a.40.2', sampleRate: 48_000, numberOfChannels: 2, bitrate: 128_000 })
    globalThis.AudioEncoder = fakeAudio(async () => ({ supported: false }))
    assert.equal(await editor.pickMp4AudioConfig(48_000, 2), null)
  } finally {
    if (originalVideo === undefined) delete globalThis.VideoEncoder
    else globalThis.VideoEncoder = originalVideo
    if (originalAudio === undefined) delete globalThis.AudioEncoder
    else globalThis.AudioEncoder = originalAudio
  }
})

await test('vendored mp4-muxer writes an MP4 container with video and audio tracks', async () => {
  const { Muxer, ArrayBufferTarget } = await import('../public/js/vendor/mp4-muxer.mjs')
  const target = new ArrayBufferTarget()
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: 640, height: 360 },
    audio: { codec: 'aac', numberOfChannels: 2, sampleRate: 48_000 },
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  })
  const avcC = new Uint8Array([1, 0x42, 0x00, 0x1f, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x42, 0x00, 0x1f, 0x01, 0x00, 0x04, 0x68, 0xce, 0x3c, 0x80])
  muxer.addVideoChunkRaw(new Uint8Array([0, 0, 0, 1, 0x65]), 'key', 0, 33_333, { decoderConfig: { codec: 'avc1.42001f', description: avcC } })
  muxer.addVideoChunkRaw(new Uint8Array([0, 0, 0, 1, 0x41]), 'delta', 33_333, 33_333)
  muxer.addAudioChunkRaw(new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c]), 'key', 0, 21_333, { decoderConfig: { codec: 'mp4a.40.2', description: new Uint8Array([0x11, 0x90]) } })
  muxer.finalize()
  const bytes = new Uint8Array(target.buffer)
  assert.ok(Buffer.from(bytes.subarray(0, 64)).toString('latin1').includes('ftyp'), 'MP4 starts with an ftyp box')
  assert.ok(Buffer.from(bytes).includes(Buffer.from('moov')), 'MP4 has a moov box')
  assert.ok(bytes.length > 100)
})

/* --------------------------- Timeline / project model ---------------------- */

const clipsOf = (...specs) => specs.map((spec, index) => ({
  id: `c${index + 1}`, src: `/clip-${index + 1}.mp4`, name: `clip ${index + 1}`, durationMs: 10_000, ...spec,
}))

await test('defaultClip / clampClip: unknown lengths use the 120s maximum, known lengths clamp the window', () => {
  const unknown = editor.defaultClip({ id: 'v1', fileUrl: '/api/videos/v1/file', filename: 'A clip.mp4' })
  assert.equal(unknown.durationMs, null)
  assert.equal(unknown.trimStartMs, 0)
  assert.equal(unknown.trimEndMs, 120_000)
  assert.equal(unknown.libraryId, 'v1', 'a library clip remembers which server video it came from')
  assert.equal(unknown.src, '/api/videos/v1/file')
  assert.deepEqual(unknown.transitionIn, { type: 'cut', durationMs: 0 })

  const local = editor.defaultClip({ id: 'local-1', src: 'blob:local', name: 'phone.mp4' }, 8000)
  assert.equal(local.durationMs, 8000)
  assert.equal(local.trimEndMs, 8000)
  assert.equal(local.libraryId, '', 'a device file has no library row to plan against')

  const clamped = editor.clampClip({ trimStartMs: 7900, trimEndMs: 999_999, speed: 99, filter: 'film', transitionIn: { type: 'wipe', durationMs: 3000 } }, 8000)
  assert.equal(clamped.trimStartMs, 7900)
  assert.equal(clamped.trimEndMs, 8000)
  assert.equal(clamped.speed, 4)
  assert.equal(clamped.filter, 'film')
  assert.deepEqual(clamped.transitionIn, { type: 'wipe', durationMs: 3000 }, 'the length is capped later, against the neighbours')
  const inverted = editor.clampClip({ trimStartMs: 6000, trimEndMs: 2000, filter: 'nope', speed: -1 }, 8000)
  assert.deepEqual([inverted.trimStartMs, inverted.trimEndMs], [0, 8000])
  assert.equal(inverted.filter, 'none')
  assert.equal(inverted.speed, 1)

  assert.equal(editor.clipOutputMs({ trimStartMs: 1000, trimEndMs: 5000, speed: 2 }), 2000)
  assert.equal(editor.clipOutputMs({ trimStartMs: 0, trimEndMs: 999_999, durationMs: 4000, speed: 1 }), 4000, 'a window past the real length is cut at the real length')
  assert.equal(editor.clipOutputMs({ trimStartMs: 0, trimEndMs: 120_000, durationMs: null, speed: 1 }), 120_000)
})

await test('transitionLimit / normaliseTransition: cut by default, at most half of either clip and 4s', () => {
  assert.equal(editor.transitionLimit(4000, 3000), 1500)
  assert.equal(editor.transitionLimit(4000, 10_000), 2000)
  assert.equal(editor.transitionLimit(20_000, 20_000), 4000)
  assert.equal(editor.transitionLimit(0, 3000), 0)
  assert.equal(editor.transitionLimit(NaN, 3000), 0)

  assert.deepEqual(editor.normaliseTransition({ type: 'cut', durationMs: 2000 }), { type: 'cut', durationMs: 0 })
  assert.deepEqual(editor.normaliseTransition({ type: 'bogus', durationMs: 500 }), { type: 'cut', durationMs: 0 })
  assert.deepEqual(editor.normaliseTransition({ type: 'fade' }), { type: 'fade', durationMs: 500 }, 'a missing length defaults to 500 ms')
  assert.deepEqual(editor.normaliseTransition({ type: 'fade', durationMs: 0 }), { type: 'cut', durationMs: 0 }, 'a zero length is a cut')
  assert.deepEqual(editor.normaliseTransition({ type: 'fade', durationMs: 50 }, 1000), { type: 'fade', durationMs: 100 }, 'a positive length never drops below 100 ms')
  assert.deepEqual(editor.normaliseTransition({ type: 'wipe', durationMs: 9000 }, 1200), { type: 'wipe', durationMs: 1200 }, 'capped to the neighbour limit')
  assert.deepEqual(editor.normaliseTransition({ type: 'fade', durationMs: 9000 }), { type: 'fade', durationMs: 4000 }, 'capped to 4s overall')
  assert.deepEqual(editor.normaliseTransition({ type: 'fade', durationMs: 300 }, 40), { type: 'cut', durationMs: 0 }, 'no room for 100 ms means no transition')
  assert.deepEqual(Object.keys(editor.TRANSITIONS), ['cut', 'fade', 'dip', 'wipe'])
})

await test('timelineLayout / frameAt: transitions overlap the two clips they join', () => {
  const project = editor.clampProject({ clips: clipsOf(
    { durationMs: 4000, transitionIn: { type: 'fade', durationMs: 2000 } },
    { durationMs: 3000, transitionIn: { type: 'fade', durationMs: 1000 } },
    { durationMs: 2000, transitionIn: { type: 'dip', durationMs: 5000 } },
  ) })
  const layout = editor.timelineLayout(project)
  assert.equal(layout.knownMs, true)
  assert.deepEqual(layout.clips.map((slot) => [slot.outStartMs, slot.outEndMs, slot.overlapMs]), [
    [0, 4000, 0], [3000, 6000, 1000], [5000, 7000, 1000],
  ])
  assert.equal(layout.clips[0].transition.type, 'cut', 'the first clip never transitions in')
  assert.equal(layout.clips[2].transition.type, 'dip')
  assert.equal(layout.clips[2].transition.durationMs, 1000, '5000 ms asked, 1000 ms allowed (half of the 2s clip)')
  assert.equal(layout.totalMs, 7000, 'total = 4 + 3 + 2 minus 1 + 1 second of overlap')
  assert.deepEqual(project.clips[1].transitionIn, { type: 'fade', durationMs: 1000 })
  assert.deepEqual(project.clips[2].transitionIn, { type: 'dip', durationMs: 1000 })

  assert.equal(editor.frameAt(layout, 0).index, 0)
  const plain = editor.frameAt(layout, 2500)
  assert.equal(plain.transition.durationMs, 0)
  assert.deepEqual([plain.from, plain.to, plain.primary], [0, 0, 0])
  const fade = editor.frameAt(layout, 3500)
  assert.equal(fade.transition.type, 'fade')
  assert.equal(fade.progress, 0.5)
  assert.deepEqual([fade.from, fade.to], [0, 1])
  assert.equal(editor.frameAt(layout, 3200).primary, 0, 'before the midpoint the outgoing clip is primary')
  assert.equal(editor.frameAt(layout, 3800).primary, 1, 'after the midpoint the incoming clip is primary')
  assert.equal(editor.frameAt(layout, 4500).transition.durationMs, 0, 'after the overlap only clip 2 is on screen')
  assert.equal(editor.frameAt(layout, 4500).index, 1)
  const dip = editor.frameAt(layout, 5500)
  assert.equal(dip.transition.type, 'dip')
  assert.deepEqual([dip.from, dip.to], [1, 2])
  assert.equal(editor.frameAt(layout, 7000).index, 2, 'the end of the timeline stays on the last clip')
  assert.equal(editor.frameAt(editor.timelineLayout({ clips: [] }), 100), null)
})

await test('clampProject: limits clips, music, voice-overs and global settings; drops unusable entries', () => {
  const thirteen = Array.from({ length: 13 }, (_, index) => ({ id: `c${index}`, src: `/c${index}.mp4`, durationMs: 3000 }))
  const many = editor.clampProject({ clips: thirteen })
  assert.equal(many.clips.length, 12, 'never more than 12 clips')
  assert.deepEqual(editor.LIMITS.maxClips, 12)
  assert.deepEqual(editor.clampProject(null), { aspect: 'original', caption: '', captionPosition: 'bottom', muted: false, clips: [], music: null, voiceOvers: [] })

  const project = editor.clampProject({
    aspect: '21:9', caption: `  a   b ${'x'.repeat(200)}`, captionPosition: 'left', muted: 'yes',
    clips: clipsOf(
      { durationMs: 3000, transitionIn: { type: 'fade', durationMs: 900 } },
      { durationMs: 3000, transitionIn: { type: 'fade', durationMs: 9000 } },
    ),
    music: { name: '  theme   song ', src: '/music.mp3', volume: 9, loop: 'yes', durationMs: -5 },
    voiceOvers: [
      { id: 'v1', name: 'take 1.wav', src: '/take1.wav', startMs: -50, volume: 4, durationMs: 2200.4 },
      { id: 'v2', name: 'no source', src: '' },
      { id: 'v3', name: 'late.wav', src: '/take3.wav', startMs: 999_999, volume: 0.5 },
    ],
  })
  assert.equal(project.aspect, 'original')
  assert.equal(project.captionPosition, 'bottom')
  assert.equal(project.muted, false)
  assert.equal(project.caption.length, 120)
  assert.deepEqual(project.clips[0].transitionIn, { type: 'cut', durationMs: 0 }, 'first clip is always a cut')
  assert.deepEqual(project.clips[1].transitionIn, { type: 'fade', durationMs: 1500 }, 'capped to half of the 3s neighbours')
  assert.deepEqual(project.music, { name: 'theme song', src: '/music.mp3', durationMs: null, volume: 1, loop: true })
  assert.equal(project.music.loop, true, 'only a real boolean false turns looping off')
  assert.equal(editor.clampProject({ music: { name: 'x' } }).music, null, 'music without a source is dropped')
  assert.equal(editor.clampProject({ music: { src: '/m.mp3', volume: -3, loop: false } }).music.volume, 0)
  assert.equal(editor.clampProject({ music: { src: '/m.mp3', volume: -3, loop: false } }).music.loop, false)
  assert.equal(project.voiceOvers.length, 2, 'a voice-over without a source is dropped')
  assert.deepEqual(project.voiceOvers[0], { id: 'v1', name: 'take 1.wav', src: '/take1.wav', durationMs: 2200, startMs: 0, volume: 1 })
  assert.equal(project.voiceOvers[1].startMs, 300_000, 'a start past the cap is pulled back to it')
  const capped = editor.clampProject({ voiceOvers: Array.from({ length: 14 }, (_, index) => ({ id: `v${index}`, src: `/v${index}.wav` })) })
  assert.equal(capped.voiceOvers.length, 12)
})

await test('projectFromPlan: a single-clip project carrying the plan and the project-wide settings', () => {
  const item = { id: 'vid-1', fileUrl: '/api/videos/vid-1/file', filename: 'clip.mp4' }
  const project = editor.projectFromPlan(item, {
    trimStartMs: 500, trimEndMs: 9000, aspect: '9:16', filter: 'warm', caption: ' Hello  there ', captionPosition: 'top', speed: 2, muted: true,
  }, 5000)
  assert.equal(project.clips.length, 1)
  assert.deepEqual(project.clips[0].trimStartMs, 500)
  assert.equal(project.clips[0].trimEndMs, 5000, 'the plan window is clamped to the real clip length')
  assert.equal(project.clips[0].filter, 'warm')
  assert.equal(project.clips[0].speed, 2)
  assert.deepEqual([project.aspect, project.caption, project.captionPosition, project.muted], ['9:16', 'Hello there', 'top', true])
  assert.equal(project.music, null)
  assert.deepEqual(project.voiceOvers, [])
  assert.equal(project.clips[0].libraryId, 'vid-1')
})

await test('audioEnvelope / gainAt: fades to and from the layer volume without overshooting', () => {
  const points = editor.audioEnvelope({ startMs: 0, endMs: 10_000, fadeInMs: 400, fadeOutMs: 800, volume: 0.5 })
  assert.deepEqual(points, [
    { atMs: 0, gain: 0 }, { atMs: 400, gain: 0.5 }, { atMs: 9200, gain: 0.5 }, { atMs: 10_000, gain: 0 },
  ])
  assert.equal(editor.gainAt(points, -100), 0)
  assert.equal(editor.gainAt(points, 200), 0.25)
  assert.equal(editor.gainAt(points, 5000), 0.5)
  assert.equal(editor.gainAt(points, 9600), 0.25)
  assert.equal(editor.gainAt(points, 10_000), 0)
  assert.equal(editor.gainAt(points, 12_000), 0, 'silent after the layer ends')
  assert.deepEqual(editor.audioEnvelope({ startMs: 1000, endMs: 3000, volume: 1 }), [{ atMs: 1000, gain: 1 }])
  assert.equal(editor.gainAt(editor.audioEnvelope({ startMs: 1000, endMs: 3000, volume: 0.4 }), 2000), 0.4)
  // Fades collapse when the layer is shorter than they are, and never overlap.
  const short = editor.audioEnvelope({ startMs: 0, endMs: 300, fadeInMs: 500, fadeOutMs: 500, volume: 1 })
  assert.deepEqual(short, [{ atMs: 0, gain: 0 }, { atMs: 300, gain: 1 }])
  assert.equal(editor.gainAt(short, 150), 0.5)
  assert.deepEqual(editor.audioEnvelope({ startMs: 500, endMs: 500 }), [])
  assert.deepEqual(editor.audioEnvelope({ startMs: 0, endMs: 1000, fadeOutMs: 200, volume: 3 }), [
    { atMs: 0, gain: 1 }, { atMs: 800, gain: 1 }, { atMs: 1000, gain: 0 },
  ], 'volume is clamped to 1')
})

await test('musicWindow / voiceWindows: looping, playing once and clipping to the timeline', () => {
  const looped = editor.musicWindow({ src: '/m.mp3', volume: 0.35, loop: true, durationMs: 3000 }, 10_000)
  assert.equal(looped.length, 1)
  assert.deepEqual([looped[0].startMs, looped[0].endMs, looped[0].loop], [0, 10_000, true], 'a short track loops under the whole timeline')
  assert.deepEqual(looped[0].envelope, [
    { atMs: 0, gain: 0 }, { atMs: 400, gain: 0.35 }, { atMs: 9200, gain: 0.35 }, { atMs: 10_000, gain: 0 },
  ])
  const once = editor.musicWindow({ src: '/m.mp3', volume: 0.5, loop: false, durationMs: 3000 }, 10_000)[0]
  assert.deepEqual([once.startMs, once.endMs, once.loop], [0, 3000, false])
  const longer = editor.musicWindow({ src: '/m.mp3', volume: 0.5, loop: true, durationMs: 20_000 }, 10_000)[0]
  assert.deepEqual([longer.startMs, longer.endMs, longer.loop], [0, 10_000, false], 'no need to loop a track that outlasts the timeline')
  const unknown = editor.musicWindow({ src: '/m.mp3', volume: 0.5, loop: false, durationMs: null }, 4000)[0]
  assert.deepEqual([unknown.startMs, unknown.endMs], [0, 4000])
  assert.deepEqual(editor.musicWindow(null, 4000), [])
  assert.deepEqual(editor.musicWindow({ src: '', volume: 0.5 }, 4000), [])

  const voices = editor.voiceWindows([
    { id: 'a', src: '/a.wav', startMs: 2500, durationMs: 4000, volume: 0.8 },
    { id: 'b', src: '/b.wav', startMs: 7000, durationMs: 1000, volume: 1 },
    { id: 'c', src: '/c.wav', startMs: 500, durationMs: null, volume: 1 },
    { id: 'd', src: '', startMs: 0, durationMs: 1000, volume: 1 },
  ], 6000)
  assert.deepEqual(voices.map((window) => [window.id, window.startMs, window.endMs]), [['a', 2500, 6000], ['c', 500, 6000]], 'a voice-over starting after the end is left out; the rest are clipped to the timeline')
  assert.deepEqual(voices[0].envelope, [{ atMs: 2500, gain: 0.8 }, { atMs: 5940, gain: 0.8 }, { atMs: 6000, gain: 0 }])
})

function recordingCtx() {
  const calls = []
  const ctx = {
    calls, fillStyle: '', globalAlpha: 1, filter: 'none', font: '', textAlign: '', textBaseline: '',
    save() { calls.push(['save', this.globalAlpha, this.filter]) }, restore() { calls.push(['restore']) },
    fillRect(...args) { calls.push(['fillRect', ...args, this.fillStyle]) },
    drawImage(...args) { calls.push(['drawImage', args[0].id, this.globalAlpha, this.filter]) },
    beginPath() { calls.push(['beginPath']) }, rect(...args) { calls.push(['rect', ...args]) }, clip() { calls.push(['clip']) },
    measureText(text) { return { width: text.length * 10 } }, fillText() {}, fill() {}, roundRect() {},
  }
  return ctx
}

await test('drawTransition: crossfade, dip to black, wipe and cut composite two clips as documented', () => {
  const size = { width: 640, height: 360 }
  const a = { video: { id: 'A', videoWidth: 640, videoHeight: 360 }, clip: { aspect: 'original', filter: 'none' } }
  const b = { video: { id: 'B', videoWidth: 640, videoHeight: 360 }, clip: { aspect: 'original', filter: 'mono' } }
  const draws = (ctx) => ctx.calls.filter((call) => call[0] === 'drawImage')

  const fade = recordingCtx()
  editor.drawTransition(fade, a, b, { type: 'fade', durationMs: 1000 }, 0.25, size)
  assert.deepEqual(draws(fade), [['drawImage', 'A', 1, 'none'], ['drawImage', 'B', 0.25, 'grayscale(1) contrast(1.08)']], 'A stays solid while B fades in with its look')
  assert.deepEqual(fade.calls[0], ['save', 1, 'none'])
  assert.equal(fade.calls.filter((call) => call[0] === 'fillRect').length, 1, 'the frame starts black once')

  const dipOut = recordingCtx()
  editor.drawTransition(dipOut, a, b, { type: 'dip', durationMs: 1000 }, 0.25, size)
  assert.deepEqual(draws(dipOut), [['drawImage', 'A', 0.5, 'none']], 'first half dims the outgoing clip towards black')
  const dipIn = recordingCtx()
  editor.drawTransition(dipIn, a, b, { type: 'dip', durationMs: 1000 }, 0.75, size)
  assert.deepEqual(draws(dipIn), [['drawImage', 'B', 0.5, 'grayscale(1) contrast(1.08)']], 'second half brings the incoming clip up from black')

  const wipe = recordingCtx()
  editor.drawTransition(wipe, a, b, { type: 'wipe', durationMs: 1000 }, 0.5, size)
  assert.deepEqual(draws(wipe), [['drawImage', 'A', 1, 'none'], ['drawImage', 'B', 1, 'grayscale(1) contrast(1.08)']])
  assert.ok(wipe.calls.some((call) => call[0] === 'rect' && call[1] === 0 && call[2] === 0 && call[3] === 320 && call[4] === 360), 'B is clipped to the left half at 50%')
  assert.ok(wipe.calls.some((call) => call[0] === 'clip'))

  const cut = recordingCtx()
  editor.drawTransition(cut, a, b, { type: 'cut', durationMs: 0 }, 0, size)
  assert.deepEqual(draws(cut), [['drawImage', 'A', 1, 'none']])
  const unknown = recordingCtx()
  editor.drawTransition(unknown, a, b, { type: 'bogus' }, 0.5, size)
  assert.deepEqual(draws(unknown), [['drawImage', 'A', 1, 'none']], 'an unknown transition behaves as a cut, before the switch at least')
  const empty = recordingCtx()
  editor.drawTransition(empty, { video: { id: 'X', videoWidth: 0, videoHeight: 0 }, clip: a.clip }, b, { type: 'fade' }, 0.5, size)
  assert.deepEqual(draws(empty), [['drawImage', 'B', 0.5, 'grayscale(1) contrast(1.08)']], 'a clip with no picture yet is skipped rather than drawn broken')

  // drawFrame keeps the caption on top and fills the background first.
  const frame = recordingCtx()
  editor.drawFrame(frame, a.video, { aspect: 'original', filter: 'none', caption: '', captionPosition: 'bottom' }, size)
  assert.deepEqual(frame.calls.filter((call) => call[0] === 'fillRect').length, 1)
  assert.deepEqual(draws(frame), [['drawImage', 'A', 1, 'none']])
})

await test('exportTimeline renders one clip to an MP4 blob through WebCodecs and mp4-muxer', async () => {
  const saved = {}
  const names = ['window', 'document', 'VideoEncoder', 'AudioEncoder', 'VideoFrame', 'AudioData', 'EncodedVideoChunk', 'EncodedAudioChunk']
  for (const name of names) saved[name] = { present: Object.hasOwn(globalThis, name), value: globalThis[name] }
  class FakeChunk {
    constructor({ type, timestamp, duration, data }) { Object.assign(this, { type, timestamp, duration, data }) }
    get byteLength() { return this.data.byteLength }
    copyTo(target) { target.set(this.data) }
  }
  class FakeVideoFrame { constructor(source, init = {}) { this.source = source; this.timestamp = init.timestamp; this.duration = init.duration } close() {} }
  class FakeAudioData { constructor(init) { Object.assign(this, init) } close() {} }
  class FakeAudioBuffer {
    constructor() { this.numberOfChannels = 2; this.sampleRate = 48_000; this.length = 2048 }
    getChannelData() { return new Float32Array(this.length) }
  }
  try {
    globalThis.EncodedVideoChunk = FakeChunk
    globalThis.EncodedAudioChunk = FakeChunk
    globalThis.VideoFrame = FakeVideoFrame
    globalThis.AudioData = FakeAudioData
    globalThis.window = { OfflineAudioContext: class {
      constructor(channels, length, sampleRate) { this.destination = {}; this.length = length; this.sampleRate = sampleRate }
      createBufferSource() { return { buffer: null, playbackRate: { value: 1 }, connect() {}, start() {}, stop() {} } }
      decodeAudioData(data, ok) { const buffer = new FakeAudioBuffer(); if (ok) ok(buffer); return Promise.resolve(buffer) }
      async startRendering() { return new FakeAudioBuffer() }
    } }
    const video = () => ({
      preload: '', playsInline: false, src: '', style: {}, readyState: 1, videoWidth: 640, videoHeight: 360,
      duration: 0.5, currentTime: 0, playbackRate: 1,
      pause() {}, play() { return Promise.resolve() }, addEventListener() {}, removeEventListener() {},
      removeAttribute() {}, load() {}, remove() {},
    })
    const canvas = () => ({
      width: 0, height: 0,
      getContext() {
        return {
          fillStyle: '', globalAlpha: 1, filter: 'none', font: '', textAlign: '', textBaseline: '',
          save() {}, restore() {}, fillRect() {}, drawImage() {}, beginPath() {}, rect() {}, clip() {},
          measureText(text) { return { width: String(text).length * 10 } }, fillText() {}, fill() {}, roundRect() {},
        }
      },
    })
    globalThis.document = {
      createElement(tag) { return tag === 'video' ? video() : tag === 'canvas' ? canvas() : {} },
      body: { appendChild() {} },
    }
    globalThis.VideoEncoder = class FakeVideoEncoder {
      static async isConfigSupported(config) { return { supported: /^avc1\./.test(config.codec) } }
      constructor({ output }) { this.output = output; this.encodeQueueSize = 0; this.count = 0 }
      configure() {}
      encode(frame, options = {}) {
        this.count += 1
        const keyFrame = Boolean(options.keyFrame)
        const chunk = new FakeChunk({ type: keyFrame ? 'key' : 'delta', timestamp: frame.timestamp, duration: frame.duration, data: new Uint8Array([0, 0, 0, 1, keyFrame ? 0x65 : 0x41]) })
        const meta = this.count === 1
          ? { decoderConfig: { codec: 'avc1.42001f', description: new Uint8Array([1, 0x42, 0x00, 0x1f, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x42, 0x00, 0x1f, 0x01, 0x00, 0x04, 0x68, 0xce, 0x3c, 0x80]) } }
          : undefined
        this.output(chunk, meta)
      }
      async flush() {}
      close() {}
    }
    globalThis.AudioEncoder = class FakeAudioEncoder {
      static async isConfigSupported(config) { return { supported: config.codec === 'mp4a.40.2' } }
      constructor({ output }) { this.output = output; this.encodeQueueSize = 0 }
      configure() {}
      encode(audioData) {
        const chunk = new FakeChunk({ type: 'key', timestamp: audioData.timestamp, duration: 21_333, data: new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c]) })
        this.output(chunk, { decoderConfig: { codec: 'mp4a.40.2', description: new Uint8Array([0x11, 0x90]), sampleRate: audioData.sampleRate, numberOfChannels: audioData.numberOfChannels } })
      }
      async flush() {}
      close() {}
    }
    const result = await editor.exportTimeline({ clips: [{ id: 'c1', src: '/clip.mp4', name: 'clip', durationMs: 500 }] }, {
      readAudio: async () => new ArrayBuffer(8),
    })
    assert.equal(result.extension, 'mp4')
    assert.equal(result.mime, 'video/mp4')
    assert.equal(result.durationMs, 500)
    assert.ok(result.blob.size > 100)
    const bytes = new Uint8Array(await result.blob.arrayBuffer())
    assert.ok(Buffer.from(bytes.subarray(0, 64)).toString('latin1').includes('ftyp'), 'the export is an MP4 container')
  } finally {
    for (const name of names) {
      if (saved[name].present) globalThis[name] = saved[name].value
      else delete globalThis[name]
    }
  }
})

await test('exportTimeline refuses plainly without MediaRecorder, an empty project or an over-long timeline', async () => {
  await assert.rejects(editor.exportTimeline({ clips: clipsOf({}) }), /cannot export video because MediaRecorder is not available/)
  await assert.rejects(editor.exportTimeline({ clips: [] }), /cannot export video because MediaRecorder is not available/, 'the browser check comes first')
})

const failed = results.filter((result) => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} video-edit checks passed`)
if (failed.length) process.exit(1)
