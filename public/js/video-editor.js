// Browser video editor for finished Sable clips: a multi-clip timeline with
// transitions, background music and voice-over.
//
// Nothing here is simulated: every control changes a real project, "Plan with
// AI" asks the user's own connected model for the selected clip's settings
// (POST /api/videos/:id/edit-plan — the clip itself is never uploaded), and
// "Export clip" renders the whole timeline in the browser and downloads the
// result. Video frames are encoded to H.264 with WebCodecs and audio is mixed
// offline and encoded to AAC when the browser supports it; the vendored
// mp4-muxer library writes the MP4 file. Browsers without WebCodecs H.264 fall
// back to canvas + MediaRecorder (MP4 if the browser records it, otherwise
// WebM) with audio through WebAudio. When the browser can do neither, the
// export button says exactly that instead of pretending. Nothing about the
// project is uploaded or stored on the server.
import { api } from './api.js'
import { h, icon, openModal, toast } from './ui.js'
import { Muxer, ArrayBufferTarget } from './vendor/mp4-muxer.mjs'

const MIN_CLIP_MS = 500
const MAX_CLIP_MS = 120_000
const MIN_WINDOW_MS = 100
const MIN_SPEED = 0.25
const MAX_SPEED = 4
const MAX_CAPTION = 120
const MAX_PROMPT = 500
const MAX_SIDE = 1280
const FPS = 30
const MAX_CLIPS = 12
const MAX_TIMELINE_MS = 300_000
const MAX_VOICE_OVERS = 12
const MAX_AUDIO_BYTES = 15 * 1024 * 1024
const MIN_TRANSITION_MS = 100
const MAX_TRANSITION_MS = 4000
const DEFAULT_TRANSITION_MS = 500
const START_LEAD_MS = 50
const MUSIC_FADE_IN_MS = 400
const MUSIC_FADE_OUT_MS = 800
const VOICE_FADE_OUT_MS = 60
const LOCAL_SRC_PREFIX = 'local://'

export const ASPECTS = ['original', '16:9', '1:1', '9:16', '4:5']
export const POSITIONS = ['top', 'middle', 'bottom']

/** CSS filter per look, shared by the live preview and the canvas export. */
export const LOOKS = {
  none: { label: 'None', css: 'none' },
  warm: { label: 'Warm', css: 'saturate(1.15) sepia(0.2) brightness(1.04)' },
  cool: { label: 'Cool', css: 'saturate(1.05) hue-rotate(8deg) brightness(1.03)' },
  mono: { label: 'Mono', css: 'grayscale(1) contrast(1.08)' },
  vivid: { label: 'Vivid', css: 'saturate(1.45) contrast(1.1)' },
  film: { label: 'Film', css: 'sepia(0.28) contrast(1.12) brightness(0.95)' },
}

/** Transition into a clip from the clip before it. */
export const TRANSITIONS = {
  cut: { label: 'Cut' },
  fade: { label: 'Crossfade' },
  dip: { label: 'Dip to black' },
  wipe: { label: 'Wipe' },
}

export const ASPECT_LABELS = {
  original: 'Original', '16:9': 'Landscape 16:9', '1:1': 'Square 1:1', '9:16': 'Vertical 9:16', '4:5': 'Portrait 4:5',
}
export const POSITION_LABELS = { top: 'Top', middle: 'Middle', bottom: 'Bottom' }
export const LIMITS = {
  maxClips: MAX_CLIPS, maxTimelineMs: MAX_TIMELINE_MS, maxAudioBytes: MAX_AUDIO_BYTES,
  minTransitionMs: MIN_TRANSITION_MS, maxTransitionMs: MAX_TRANSITION_MS, maxVoiceOvers: MAX_VOICE_OVERS,
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const isNum = (value) => typeof value === 'number' && Number.isFinite(value)
const cleanText = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/* ------------------------------ Pure helpers ------------------------------ */

export function defaultPlan(durationMs) {
  const duration = clamp(Math.round(isNum(durationMs) ? durationMs : MAX_CLIP_MS), MIN_CLIP_MS, MAX_CLIP_MS)
  return {
    trimStartMs: 0, trimEndMs: duration, aspect: 'original', filter: 'none',
    caption: '', captionPosition: 'bottom', speed: 1, muted: false,
  }
}

/**
 * Coerce anything (AI reply, form input, saved state) into a valid plan.
 * `durationMs` may be null when the clip has not loaded yet; then only the
 * clip-wide limits apply and the window is clamped again once it is known.
 */
export function clampPlan(input, durationMs) {
  const base = defaultPlan(isNum(durationMs) && durationMs > 0 ? durationMs : MAX_CLIP_MS)
  const duration = base.trimEndMs
  const value = input && typeof input === 'object' ? input : {}
  const plan = { ...base }

  if (isNum(value.trimStartMs)) plan.trimStartMs = clamp(Math.round(value.trimStartMs), 0, duration - MIN_WINDOW_MS)
  if (isNum(value.trimEndMs)) plan.trimEndMs = clamp(Math.round(value.trimEndMs), 0, duration)
  if (plan.trimEndMs - plan.trimStartMs < MIN_WINDOW_MS) {
    plan.trimStartMs = 0
    plan.trimEndMs = duration
  }
  if (typeof value.aspect === 'string' && ASPECTS.includes(value.aspect)) plan.aspect = value.aspect
  if (typeof value.filter === 'string' && Object.hasOwn(LOOKS, value.filter)) plan.filter = value.filter
  if (typeof value.captionPosition === 'string' && POSITIONS.includes(value.captionPosition)) plan.captionPosition = value.captionPosition
  if (typeof value.caption === 'string') plan.caption = cleanText(value.caption, MAX_CAPTION)
  if (isNum(value.speed) && value.speed > 0) plan.speed = Math.round(clamp(value.speed, MIN_SPEED, MAX_SPEED) * 100) / 100
  if (typeof value.muted === 'boolean') plan.muted = value.muted
  return plan
}

export function filterCss(name) {
  return (Object.hasOwn(LOOKS, name) ? LOOKS[name] : LOOKS.none).css
}

/** Width / height for an aspect option, or null for "keep the source's". */
export function aspectRatio(aspect) {
  if (aspect === '16:9') return 16 / 9
  if (aspect === '1:1') return 1
  if (aspect === '9:16') return 9 / 16
  if (aspect === '4:5') return 4 / 5
  return null
}

const even = (value) => Math.max(2, Math.round(value / 2) * 2)

/** Output canvas size (even pixels, longest side capped at maxSide). */
export function outputSize(videoW, videoH, aspect, maxSide = MAX_SIDE) {
  const sourceW = Math.max(2, Math.round(Number(videoW) || 0))
  const sourceH = Math.max(2, Math.round(Number(videoH) || 0))
  const target = aspectRatio(aspect)
  if (target === null) {
    const scale = Math.min(1, maxSide / Math.max(sourceW, sourceH))
    return { width: even(sourceW * scale), height: even(sourceH * scale) }
  }
  let width
  let height
  if (target >= 1) {
    width = maxSide
    height = maxSide / target
  } else {
    height = maxSide
    width = maxSide * target
  }
  return { width: even(width), height: even(height) }
}

/** The part of the source frame that fills the output box (centre crop). */
export function sourceCrop(videoW, videoH, aspect, outW, outH) {
  const sw0 = Math.max(1, Number(videoW) || 1)
  const sh0 = Math.max(1, Number(videoH) || 1)
  if (aspectRatio(aspect) === null) return { sx: 0, sy: 0, sw: sw0, sh: sh0 }
  const target = (outW || sw0) / (outH || sh0)
  const source = sw0 / sh0
  if (source > target) {
    const sw = sh0 * target
    return { sx: (sw0 - sw) / 2, sy: 0, sw, sh: sh0 }
  }
  const sh = sw0 / target
  return { sx: 0, sy: (sh0 - sh) / 2, sw: sw0, sh }
}

export function outputDurationMs(plan) {
  const speed = isNum(plan?.speed) && plan.speed > 0 ? plan.speed : 1
  return Math.max(0, (plan.trimEndMs - plan.trimStartMs)) / speed
}

export function formatSeconds(ms) {
  const seconds = Math.max(0, Number(ms) || 0) / 1000
  return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`
}

/** Break caption text into centred lines of at most `perLine` characters. */
export function wrapText(text, perLine, maxLines = 3) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
  const lines = []
  let line = ''
  for (const word of words) {
    let rest = word
    if (rest.length > perLine) {
      if (line) { lines.push(line); line = '' }
      while (rest.length > perLine) { lines.push(rest.slice(0, perLine)); rest = rest.slice(perLine) }
    }
    if (!line) line = rest
    else if ((line + ' ' + rest).length <= perLine) line += ' ' + rest
    else { lines.push(line); line = rest }
  }
  if (line) lines.push(line)
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines)
    kept[maxLines - 1] = kept[maxLines - 1].replace(/\s+\S*$/, '') + '…'
    return kept
  }
  return lines
}

/** First MIME type this browser can record, or '' to let it choose. MP4 is preferred over WebM. */
export function pickRecorderMime() {
  if (typeof MediaRecorder === 'undefined') return ''
  if (typeof MediaRecorder.isTypeSupported !== 'function') return ''
  const candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ]
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || ''
}

/* ----------------------------- Project model ------------------------------ */

/**
 * One clip as it sits on the timeline. `durationMs` is the clip's real
 * length once known (null while it has not loaded); `trimEndMs` then uses the
 * clip-wide maximum until the real length arrives. `transitionIn` is the
 * transition from the clip before this one into this one (ignored on the
 * first clip).
 */
export function defaultClip(item, durationMs) {
  const value = item && typeof item === 'object' ? item : {}
  const known = isNum(durationMs) && durationMs > 0 ? clamp(Math.round(durationMs), MIN_CLIP_MS, MAX_CLIP_MS)
    : isNum(value.durationMs) && value.durationMs > 0 ? clamp(Math.round(value.durationMs), MIN_CLIP_MS, MAX_CLIP_MS) : null
  return {
    id: String(value.id ?? ''),
    // The Video library row this clip came from ('' for a device file, which
    // never reaches the server and so cannot be planned by a model).
    libraryId: String(value.libraryId ?? (value.fileUrl ? value.id ?? '' : '')),
    src: String(value.fileUrl ?? value.src ?? ''),
    name: cleanText(value.name ?? value.filename ?? value.prompt ?? 'clip', 120) || 'clip',
    durationMs: known,
    videoWidth: isNum(value.videoWidth) && value.videoWidth > 0 ? Math.round(value.videoWidth) : 0,
    videoHeight: isNum(value.videoHeight) && value.videoHeight > 0 ? Math.round(value.videoHeight) : 0,
    trimStartMs: 0,
    trimEndMs: known ?? MAX_CLIP_MS,
    speed: 1,
    filter: 'none',
    transitionIn: { type: 'cut', durationMs: 0 },
  }
}

/** Coerce one clip (from a plan, a form or a saved project) into range. */
export function clampClip(input, durationMs) {
  const base = defaultClip(input, isNum(durationMs) && durationMs > 0 ? durationMs : undefined)
  const value = input && typeof input === 'object' ? input : {}
  const maxEnd = base.durationMs ?? MAX_CLIP_MS
  const clip = { ...base }

  if (isNum(value.trimStartMs)) clip.trimStartMs = clamp(Math.round(value.trimStartMs), 0, maxEnd - MIN_WINDOW_MS)
  if (isNum(value.trimEndMs)) clip.trimEndMs = clamp(Math.round(value.trimEndMs), 0, maxEnd)
  if (clip.trimEndMs - clip.trimStartMs < MIN_WINDOW_MS) {
    clip.trimStartMs = 0
    clip.trimEndMs = maxEnd
  }
  if (typeof value.filter === 'string' && Object.hasOwn(LOOKS, value.filter)) clip.filter = value.filter
  if (isNum(value.speed) && value.speed > 0) clip.speed = Math.round(clamp(value.speed, MIN_SPEED, MAX_SPEED) * 100) / 100
  // A transition is kept as asked; clampProject / timelineLayout cap its
  // length against the neighbouring clips, since those limits are positional.
  clip.transitionIn = normaliseTransition(value.transitionIn, MAX_TRANSITION_MS)
  return clip
}

/** Rendered length of one clip on the timeline (after trim and speed). */
export function clipOutputMs(clip) {
  const speed = isNum(clip?.speed) && clip.speed > 0 ? clip.speed : 1
  const start = isNum(clip?.trimStartMs) ? clip.trimStartMs : 0
  const maxEnd = isNum(clip?.durationMs) && clip.durationMs > 0 ? clip.durationMs : MAX_CLIP_MS
  const end = isNum(clip?.trimEndMs) ? Math.min(clip.trimEndMs, maxEnd) : maxEnd
  return Math.max(0, end - start) / speed
}

/** Longest transition the two neighbouring clips can overlap by (half of the shorter). */
export function transitionLimit(prevOwnMs, ownMs) {
  if (!isNum(prevOwnMs) || !isNum(ownMs) || prevOwnMs <= 0 || ownMs <= 0) return 0
  return Math.min(MAX_TRANSITION_MS, Math.floor(Math.min(prevOwnMs, ownMs) / 2))
}

/** Coerce a transition request into { type, durationMs } within `limit`. */
export function normaliseTransition(input, limit = MAX_TRANSITION_MS) {
  const value = input && typeof input === 'object' ? input : {}
  const type = typeof value.type === 'string' && Object.hasOwn(TRANSITIONS, value.type) ? value.type : 'cut'
  if (type === 'cut') return { type: 'cut', durationMs: 0 }
  const cap = clamp(Number.isFinite(limit) ? Math.floor(limit) : MAX_TRANSITION_MS, 0, MAX_TRANSITION_MS)
  if (cap < MIN_TRANSITION_MS) return { type: 'cut', durationMs: 0 }
  const asked = isNum(value.durationMs) ? Math.round(value.durationMs) : DEFAULT_TRANSITION_MS
  if (asked <= 0) return { type: 'cut', durationMs: 0 }
  return { type, durationMs: clamp(asked, MIN_TRANSITION_MS, cap) }
}

/**
 * Where each clip lands on the timeline. A transition overlaps the two clips
 * it joins by its length, so clip i starts `overlap` ms before clip i-1 ends
 * and the timeline grows shorter by the overlaps. The first clip never has a
 * transition; an overlap too long for either neighbour is cut to half of the
 * shorter one (or dropped when shorter than the 100 ms minimum).
 */
export function timelineLayout(project) {
  const clips = Array.isArray(project?.clips) ? project.clips : []
  const out = []
  let totalMs = 0
  for (let index = 0; index < clips.length; index += 1) {
    const clip = clips[index]
    const ownMs = clipOutputMs(clip)
    const prev = index > 0 ? out[index - 1] : null
    let overlapMs = 0
    let transition = { type: 'cut', durationMs: 0 }
    const asked = clip?.transitionIn
    if (prev && asked && asked.type !== 'cut' && Object.hasOwn(TRANSITIONS, asked.type) && isNum(asked.durationMs) && asked.durationMs > 0) {
      const limit = transitionLimit(prev.ownMs, ownMs)
      if (limit >= MIN_TRANSITION_MS) {
        overlapMs = clamp(Math.round(asked.durationMs), MIN_TRANSITION_MS, limit)
        transition = { type: asked.type, durationMs: overlapMs }
      }
    }
    const outStartMs = prev ? prev.outEndMs - overlapMs : 0
    const outEndMs = outStartMs + ownMs
    out.push({ index, id: clip?.id ?? '', ownMs, outStartMs, outEndMs, overlapMs, transition })
    totalMs = outEndMs
  }
  return { clips: out, totalMs, knownMs: clips.every((clip) => isNum(clip?.durationMs) && clip.durationMs > 0) }
}

export function clampMusic(input) {
  if (!input || typeof input !== 'object') return null
  const src = String(input.src ?? '')
  if (!src) return null
  return {
    name: cleanText(input.name, 120) || 'music',
    src,
    durationMs: isNum(input.durationMs) && input.durationMs > 0 ? Math.round(input.durationMs) : null,
    volume: isNum(input.volume) ? Math.round(clamp(input.volume, 0, 1) * 100) / 100 : 0.35,
    loop: typeof input.loop === 'boolean' ? input.loop : true,
  }
}

export function clampVoiceOver(input, index = 0) {
  const value = input && typeof input === 'object' ? input : {}
  return {
    id: String(value.id ?? `voice-${index + 1}`),
    name: cleanText(value.name, 120) || 'voice-over',
    src: String(value.src ?? ''),
    durationMs: isNum(value.durationMs) && value.durationMs > 0 ? Math.round(value.durationMs) : null,
    startMs: isNum(value.startMs) ? clamp(Math.round(value.startMs), 0, MAX_TIMELINE_MS) : 0,
    volume: isNum(value.volume) ? Math.round(clamp(value.volume, 0, 1) * 100) / 100 : 1,
  }
}

/** Coerce a whole editor project (clips, transitions, music, voice-over) into range. */
export function clampProject(input) {
  const value = input && typeof input === 'object' ? input : {}
  const clips = (Array.isArray(value.clips) ? value.clips : []).slice(0, MAX_CLIPS).map((clip) => clampClip(clip))
  for (let index = 0; index < clips.length; index += 1) {
    if (index === 0) { clips[index].transitionIn = { type: 'cut', durationMs: 0 }; continue }
    const limit = transitionLimit(clipOutputMs(clips[index - 1]), clipOutputMs(clips[index]))
    clips[index].transitionIn = normaliseTransition(clips[index].transitionIn, limit)
  }
  const voiceOvers = (Array.isArray(value.voiceOvers) ? value.voiceOvers : []).slice(0, MAX_VOICE_OVERS)
    .map((voice, index) => clampVoiceOver(voice, index))
    .filter((voice) => voice.src)
  return {
    aspect: typeof value.aspect === 'string' && ASPECTS.includes(value.aspect) ? value.aspect : 'original',
    caption: typeof value.caption === 'string' ? cleanText(value.caption, MAX_CAPTION) : '',
    captionPosition: typeof value.captionPosition === 'string' && POSITIONS.includes(value.captionPosition) ? value.captionPosition : 'bottom',
    muted: typeof value.muted === 'boolean' ? value.muted : false,
    clips,
    music: clampMusic(value.music),
    voiceOvers,
  }
}

/** A one-clip project from an editor plan (the original single-clip shape). */
export function projectFromPlan(item, plan, durationMs) {
  const shown = clampPlan(plan, durationMs ?? item?.durationMs)
  const clip = clampClip({ ...defaultClip(item), ...shown, transitionIn: { type: 'cut', durationMs: 0 } }, durationMs)
  return clampProject({ ...shown, clips: [clip], music: null, voiceOvers: [] })
}

/**
 * Gain automation points for one audio layer: silence (or the layer's start
 * level) at `startMs`, full `volume` after the fade-in, and back to 0 over the
 * fade-out ending at `endMs`. Times are timeline milliseconds.
 */
export function audioEnvelope({ startMs = 0, endMs, fadeInMs = 0, fadeOutMs = 0, volume = 1 } = {}) {
  const start = Math.max(0, Math.round(Number(startMs) || 0))
  const end = Math.round(Number(endMs))
  if (!Number.isFinite(end) || end <= start) return []
  const level = clamp(Number.isFinite(volume) ? volume : 1, 0, 1)
  const length = end - start
  const fi = clamp(Math.round(fadeInMs) || 0, 0, length)
  const fo = clamp(Math.round(fadeOutMs) || 0, 0, length - fi)
  const points = []
  if (fi > 0) {
    points.push({ atMs: start, gain: 0 })
    points.push({ atMs: start + fi, gain: level })
  } else {
    points.push({ atMs: start, gain: level })
  }
  if (fo > 0) {
    points.push({ atMs: end - fo, gain: level })
    points.push({ atMs: end, gain: 0 })
  } else if (level !== 1) {
    points.push({ atMs: end, gain: level })
  }
  return points
}

/** The envelope's gain at any timeline time (for tests and previews). */
export function gainAt(points, atMs) {
  if (!Array.isArray(points) || !points.length) return 0
  const t = Number(atMs) || 0
  if (t <= points[0].atMs) return points[0].gain
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]
    const b = points[index]
    if (t <= b.atMs) {
      if (b.atMs === a.atMs) return b.gain
      return a.gain + ((b.gain - a.gain) * (t - a.atMs)) / (b.atMs - a.atMs)
    }
  }
  return points[points.length - 1].gain
}

/** Where the background music plays: the whole timeline, or once and stops. */
export function musicWindow(music, totalMs) {
  if (!music || !music.src) return []
  const timeline = Math.max(0, Math.round(Number(totalMs) || 0))
  const startMs = 0
  const endMs = !music.loop && isNum(music.durationMs) && music.durationMs > 0 ? Math.min(timeline, music.durationMs) : timeline
  if (endMs - startMs < 1) return []
  return [
    {
      startMs, endMs, loop: Boolean(music.loop) && !(isNum(music.durationMs) && music.durationMs > 0 && music.durationMs >= endMs),
      envelope: audioEnvelope({ startMs, endMs, fadeInMs: MUSIC_FADE_IN_MS, fadeOutMs: MUSIC_FADE_OUT_MS, volume: music.volume }),
    },
  ]
}

/** Where each voice-over plays, clipped to the timeline (empty when it starts after the end). */
export function voiceWindows(voiceOvers, totalMs) {
  const timeline = Math.max(0, Math.round(Number(totalMs) || 0))
  const windows = []
  for (const voice of Array.isArray(voiceOvers) ? voiceOvers : []) {
    if (!voice?.src) continue
    const startMs = clamp(Math.round(Number(voice.startMs) || 0), 0, timeline)
    const wanted = isNum(voice.durationMs) && voice.durationMs > 0 ? voice.durationMs : timeline - startMs
    const endMs = Math.min(timeline, startMs + Math.max(0, wanted))
    if (endMs - startMs < 1) continue
    windows.push({
      id: voice.id, startMs, endMs,
      envelope: audioEnvelope({ startMs, endMs, fadeInMs: 0, fadeOutMs: VOICE_FADE_OUT_MS, volume: voice.volume }),
    })
  }
  return windows
}

/** Which clip is on screen at timeline time `tMs`, and any transition in progress. */
export function frameAt(layout, tMs) {
  const clips = layout?.clips || []
  if (!clips.length) return null
  const t = Math.max(0, Number(tMs) || 0)
  let index = -1
  for (let i = 0; i < clips.length; i += 1) {
    if (t >= clips[i].outStartMs) index = i
    else break
  }
  if (index === -1) index = 0
  const clip = clips[index]
  const prev = index > 0 ? clips[index - 1] : null
  if (prev && clip.overlapMs > 0 && t < prev.outEndMs && clip.transition.type !== 'cut') {
    const progress = clamp((t - clip.outStartMs) / clip.overlapMs, 0, 1)
    return { index, from: prev.index, to: index, transition: clip.transition, progress, primary: progress >= 0.5 ? index : prev.index }
  }
  return {
    index, from: t < clip.outEndMs ? index : Math.min(clips.length - 1, index + 1), to: index,
    transition: { type: 'cut', durationMs: 0 }, progress: 0, primary: t < clip.outEndMs ? index : Math.min(clips.length - 1, index + 1),
  }
}

/* --------------------------------- Drawing -------------------------------- */

function roundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2)
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, radius)
    return
  }
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

export function drawCaption(ctx, text, position, size) {
  const clean = String(text || '').trim()
  if (!clean) return
  const fontSize = Math.max(16, Math.round(size.width / 24))
  const lineHeight = Math.round(fontSize * 1.28)
  const padX = Math.round(fontSize * 0.7)
  const padY = Math.round(fontSize * 0.42)
  const maxTextWidth = size.width * 0.86
  ctx.save()
  ctx.font = `700 ${fontSize}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`
  // Character budget per line from the real measured width of an average glyph.
  const unit = ctx.measureText('abcdefghijklmnopqrstuvwxyz').width / 26 || fontSize * 0.55
  const perLine = Math.max(8, Math.floor(maxTextWidth / unit))
  const lines = wrapText(clean, perLine, 3)
  const widths = lines.map((line) => Math.min(maxTextWidth, ctx.measureText(line).width))
  const boxWidth = Math.min(size.width - Math.round(fontSize), Math.max(...widths) + padX * 2)
  const boxHeight = lines.length * lineHeight + padY * 2
  const margin = Math.round(size.height * 0.07)
  let y = position === 'top' ? margin : position === 'middle' ? (size.height - boxHeight) / 2 : size.height - margin - boxHeight
  y = clamp(y, 0, Math.max(0, size.height - boxHeight))
  const x = (size.width - boxWidth) / 2

  ctx.fillStyle = 'rgba(12, 10, 9, 0.72)'
  roundedRect(ctx, x, y, boxWidth, boxHeight, fontSize * 0.45)
  ctx.fill()
  ctx.fillStyle = '#fff7ef'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  lines.forEach((line, index) => {
    ctx.fillText(line, size.width / 2, y + padY + lineHeight * index + lineHeight / 2, maxTextWidth)
  })
  ctx.restore()
}

/** Draw one clip's picture (crop + look, no caption, no background) over the canvas. */
function drawLayer(ctx, video, clip, size, alpha = 1) {
  if (!video || !(video.videoWidth > 0) || !(video.videoHeight > 0)) return
  const crop = sourceCrop(video.videoWidth, video.videoHeight, clip.aspect, size.width, size.height)
  ctx.save()
  if (alpha < 1) ctx.globalAlpha = clamp(alpha, 0, 1)
  const css = filterCss(clip.filter)
  if (css !== 'none') ctx.filter = css
  ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, size.width, size.height)
  ctx.restore()
}

/** Draw `from` and `to` (each { video, clip }) at `progress` (0–1) through a transition. */
export function drawTransition(ctx, from, to, transition, progress, size) {
  const p = clamp(Number(progress) || 0, 0, 1)
  const type = Object.hasOwn(TRANSITIONS, transition?.type) ? transition.type : 'cut'
  ctx.save()
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, size.width, size.height)
  if (type === 'dip') {
    // Out to black over the first half, in from black over the second.
    if (p < 0.5) drawLayer(ctx, from?.video, from?.clip, size, 1 - p * 2)
    else drawLayer(ctx, to?.video, to?.clip, size, (p - 0.5) * 2)
  } else if (type === 'fade') {
    drawLayer(ctx, from?.video, from?.clip, size, 1)
    drawLayer(ctx, to?.video, to?.clip, size, p)
  } else if (type === 'wipe') {
    drawLayer(ctx, from?.video, from?.clip, size, 1)
    const edge = Math.round(size.width * p)
    if (edge > 0) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(0, 0, edge, size.height)
      ctx.clip()
      drawLayer(ctx, to?.video, to?.clip, size, 1)
      ctx.restore()
    }
  } else {
    drawLayer(ctx, p < 1 ? from?.video : to?.video, p < 1 ? from?.clip : to?.clip, size, 1)
  }
  ctx.restore()
}

/**
 * Draw one clip frame onto the output canvas: crop + look + the global caption.
 * With `withCaption` false the caption is left to the caller.
 */
export function drawFrame(ctx, video, plan, size, withCaption = true) {
  ctx.save()
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, size.width, size.height)
  ctx.restore()
  drawLayer(ctx, video, plan, size, 1)
  if (withCaption) drawCaption(ctx, plan.caption, plan.captionPosition, size)
}

const MP4_VIDEO_CODECS = ['avc1.42001f', 'avc1.4d001f', 'avc1.420028', 'avc1.4d0028', 'avc1.640028']
const MIX_SAMPLE_RATE = 48_000
const AUDIO_CHUNK_FRAMES = 1024

function canUseRecorder() {
  return typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function'
}

/** Human explanation when this browser cannot export. */
export function exportUnsupportedMessage() {
  if (typeof VideoEncoder === 'function' || canUseRecorder()) return ''
  if (typeof MediaRecorder === 'undefined') {
    return 'This browser cannot export video because MediaRecorder is not available here and MP4 encoding is not supported. Open Sable in a current desktop browser (Chrome, Edge, Firefox or Safari) to export the edited clip; the preview and settings still work.'
  }
  return 'This browser cannot export video from a canvas. Open Sable in a current desktop browser to export the edited clip; the preview and settings still work.'
}

/** First H.264 WebCodecs config this browser can encode, or null. */
export async function pickMp4VideoConfig(size, bitrate = 4_000_000) {
  if (typeof VideoEncoder !== 'function') return null
  for (const codec of MP4_VIDEO_CODECS) {
    const config = { codec, width: size.width, height: size.height, bitrate, framerate: FPS, avc: { format: 'avc' } }
    try {
      if (typeof VideoEncoder.isConfigSupported !== 'function') return config
      const result = await VideoEncoder.isConfigSupported(config)
      if (result?.supported) return config
    } catch { /* try the next codec */ }
  }
  return null
}

/** AAC-LC WebCodecs config for the given rate and channels, or null. */
export async function pickMp4AudioConfig(sampleRate, numberOfChannels, bitrate = 128_000) {
  if (typeof AudioEncoder !== 'function') return null
  const config = { codec: 'mp4a.40.2', sampleRate, numberOfChannels, bitrate }
  try {
    if (typeof AudioEncoder.isConfigSupported !== 'function') return config
    const result = await AudioEncoder.isConfigSupported(config)
    return result?.supported ? config : null
  } catch {
    return null
  }
}

/* ----------------------------- Export pipeline ---------------------------- */

function waitForEvent(target, name, { timeoutMs = 15_000, signal } = {}) {
  return new Promise((resolve, reject) => {
    let timer = null
    const cleanup = () => {
      clearTimeout(timer)
      target.removeEventListener(name, onOk)
      target.removeEventListener('error', onFail)
      signal?.removeEventListener('abort', onAbort)
    }
    const onOk = () => { cleanup(); resolve() }
    const onFail = () => { cleanup(); reject(new Error('A clip could not be loaded for export. Check that it still plays in the preview.')) }
    const onAbort = () => { cleanup(); reject(Object.assign(new Error('Export cancelled.'), { name: 'AbortError' })) }
    target.addEventListener(name, onOk, { once: true })
    target.addEventListener('error', onFail, { once: true })
    signal?.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => {
      cleanup()
      reject(new Error('A clip did not load in time for export. Check your connection and try again.'))
    }, timeoutMs)
  })
}

const abortError = () => Object.assign(new Error('Export cancelled.'), { name: 'AbortError' })
const nextFrame = (callback) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(callback) : setTimeout(callback, 1000 / FPS))

async function loadAudioBuffer(audioCtx, src, readAudio) {
  const data = await readAudio(src)
  if (!data || typeof data.byteLength !== 'number' || !data.byteLength) throw new Error('empty audio')
  return await new Promise((resolve, reject) => {
    // Both the callback and promise forms exist across browsers.
    let settled = false
    const ok = (buffer) => { if (!settled) { settled = true; resolve(buffer) } }
    const fail = (error) => { if (!settled) { settled = true; reject(error || new Error('decode failed')) } }
    try {
      const maybe = audioCtx.decodeAudioData(data, ok, fail)
      if (maybe && typeof maybe.then === 'function') maybe.then(ok, fail)
    } catch (error) { fail(error) }
  })
}

function scheduleEnvelope(param, points, originSeconds) {
  if (!points.length) return
  param.setValueAtTime(points[0].gain, originSeconds + points[0].atMs / 1000)
  for (let index = 1; index < points.length; index += 1) {
    const point = points[index]
    param.linearRampToValueAtTime(point.gain, originSeconds + point.atMs / 1000)
  }
}

function scheduleBuffer(ctx, destination, buffer, window, originSeconds) {
  const source = ctx.createBufferSource()
  source.buffer = buffer
  if (window.loop) {
    source.loop = true
    source.loopStart = 0
    source.loopEnd = buffer.duration
  }
  const gain = ctx.createGain()
  scheduleEnvelope(gain.gain, window.envelope, originSeconds)
  source.connect(gain)
  gain.connect(destination)
  source.start(originSeconds + window.startMs / 1000)
  source.stop(originSeconds + window.endMs / 1000 + 0.02)
  return source
}

/**
 * Render the whole timeline in this browser and return the recorded file.
 * Resolves with { blob, mime, extension, warnings, durationMs }.
 *
 * `resolveSrc(src)` turns a clip/music/voice-over `src` into a playable URL
 * (the editor uses it for device files held as object URLs or local Files);
 * `readAudio(src)` returns an ArrayBuffer of an audio file's bytes.
 */
/** Pause every clip, seek it to its trim start and set its playback speed. */
async function prepareVideosForPlayback(videos, clean, signal) {
  for (let index = 0; index < videos.length; index += 1) {
    const video = videos[index]
    const clip = clean.clips[index]
    try { video.pause() } catch { /* not playing */ }
    if (Math.abs(video.currentTime * 1000 - clip.trimStartMs) > 1) {
      const seeked = waitForEvent(video, 'seeked', { signal, timeoutMs: 10_000 })
      video.currentTime = clip.trimStartMs / 1000
      await seeked
    }
    if (signal?.aborted) throw abortError()
    video.playbackRate = clip.speed
  }
}

/**
 * Mix every clip's own sound, the music and the voice-overs offline into one
 * 48 kHz stereo buffer for MP4 encoding. Returns null when no offline audio
 * context exists in this browser.
 */
async function renderOfflineMix(clean, layout, readBytes, warnings, signal) {
  const OfflineCtor = window.OfflineAudioContext || window.webkitOfflineAudioContext
  if (!OfflineCtor) return null
  const length = Math.max(1, Math.ceil((layout.totalMs / 1000) * MIX_SAMPLE_RATE))
  const ctx = new OfflineCtor(2, length, MIX_SAMPLE_RATE)
  for (let index = 0; index < clean.clips.length; index += 1) {
    const clip = clean.clips[index]
    const slot = layout.clips[index]
    try {
      const buffer = await loadAudioBuffer(ctx, clip.src, readBytes)
      const source = ctx.createBufferSource()
      source.buffer = buffer
      const speed = isNum(clip.speed) && clip.speed > 0 ? clip.speed : 1
      source.playbackRate.value = speed
      const startMs = Math.max(0, slot.outStartMs)
      const stopMs = Math.max(startMs, Math.min(layout.totalMs, slot.outEndMs))
      if (stopMs > startMs) {
        source.connect(ctx.destination)
        source.start(startMs / 1000, Math.max(0, clip.trimStartMs) / 1000)
        source.stop(stopMs / 1000 + 0.02)
      }
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      warnings.push(`The audio of “${clip.name}” could not be decoded, so that clip is silent in the MP4.`)
    }
    if (signal?.aborted) throw abortError()
  }
  for (const window_ of musicWindow(clean.music, layout.totalMs)) {
    try {
      const buffer = await loadAudioBuffer(ctx, clean.music.src, readBytes)
      scheduleBuffer(ctx, ctx.destination, buffer, window_, 0)
    } catch {
      warnings.push('The background music could not be decoded, so the MP4 has no music.')
    }
  }
  for (const window_ of voiceWindows(clean.voiceOvers, layout.totalMs)) {
    const voice = clean.voiceOvers.find((entry) => entry.id === window_.id)
    if (!voice) continue
    try {
      const buffer = await loadAudioBuffer(ctx, voice.src, readBytes)
      scheduleBuffer(ctx, ctx.destination, buffer, window_, 0)
    } catch {
      warnings.push(`The voice-over “${voice.name}” could not be decoded, so it was left out.`)
    }
  }
  if (signal?.aborted) throw abortError()
  return await ctx.startRendering()
}

/** Encode a rendered AudioBuffer to AAC chunks for the MP4 muxer. */
async function encodeMp4Audio(audioBuffer, config, signal) {
  const chunks = []
  let failure = null
  const encoder = new AudioEncoder({
    output: (chunk, meta) => { chunks.push({ chunk, meta }) },
    error: (error) => { failure = failure || error },
  })
  try {
    encoder.configure(config)
    const channels = audioBuffer.numberOfChannels
    const sampleRate = audioBuffer.sampleRate
    const data = []
    for (let channel = 0; channel < channels; channel += 1) data.push(audioBuffer.getChannelData(channel))
    for (let offset = 0; offset < audioBuffer.length; offset += AUDIO_CHUNK_FRAMES) {
      if (signal?.aborted) throw abortError()
      if (failure) throw failure
      const frames = Math.min(AUDIO_CHUNK_FRAMES, audioBuffer.length - offset)
      const planar = new Float32Array(frames * channels)
      for (let channel = 0; channel < channels; channel += 1) {
        planar.set(data[channel].subarray(offset, offset + frames), channel * frames)
      }
      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate,
        numberOfFrames: frames,
        numberOfChannels: channels,
        timestamp: Math.round((offset / sampleRate) * 1_000_000),
        data: planar,
      })
      encoder.encode(audioData)
      audioData.close?.()
      while (encoder.encodeQueueSize > 8) {
        if (signal?.aborted) throw abortError()
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    }
    await encoder.flush()
    if (failure) throw failure
    return chunks
  } finally {
    try { encoder.close() } catch { /* already closed */ }
  }
}

/** Render the timeline to an MP4 file with WebCodecs (H.264 + AAC) and mp4-muxer. */
async function recordMp4({ clean, layout, size, canvas, videos, ctx, config, signal, onProgress, readBytes, warnings }) {
  // 1. Audio is mixed offline, then encoded to AAC.
  let audio = null
  if (!clean.muted) {
    let audioBuffer = null
    try {
      audioBuffer = await renderOfflineMix(clean, layout, readBytes, warnings, signal)
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      warnings.push('Audio could not be prepared for the MP4, so the export has no sound.')
    }
    if (audioBuffer) {
      const audioConfig = await pickMp4AudioConfig(audioBuffer.sampleRate, audioBuffer.numberOfChannels)
      if (!audioConfig) {
        warnings.push('This browser cannot encode AAC audio, so the MP4 export has no sound.')
      } else {
        try {
          const chunks = await encodeMp4Audio(audioBuffer, audioConfig, signal)
          if (chunks.length) audio = { chunks, sampleRate: audioBuffer.sampleRate, numberOfChannels: audioBuffer.numberOfChannels }
          else warnings.push('Audio encoding produced no sound, so the MP4 export is silent.')
        } catch (error) {
          if (error?.name === 'AbortError') throw error
          warnings.push('Audio could not be encoded for MP4, so the export has no sound.')
        }
      }
    }
  }

  // 2. Video frames are encoded while the timeline plays in real time.
  const videoChunks = []
  let failure = null
  const encoder = new VideoEncoder({
    output: (chunk, meta) => { videoChunks.push({ chunk, meta }) },
    error: (error) => { failure = failure || error },
  })
  try {
    encoder.configure(config)
    const started = []
    const ended = []
    const paintClip = (index) => clipPaint(clean.clips[index], clean)
    // Clip 1 starts at once; every other clip waits for its timeline position.
    try { videos[0].play().catch(() => {}) } catch { /* the frame timer still draws */ }
    started[0] = true
    const startedAt = Date.now()
    let lastFrameAt = -Infinity
    let frameCount = 0

    await new Promise((resolve, reject) => {
      let finished = false
      const finish = (error) => {
        if (finished) return
        finished = true
        signal?.removeEventListener('abort', onCancel)
        if (error) reject(error)
        else resolve()
      }
      const onCancel = () => finish(abortError())
      signal?.addEventListener('abort', onCancel, { once: true })
      const tick = () => {
        if (finished) return
        if (signal?.aborted) { finish(abortError()); return }
        if (failure) { finish(failure); return }
        const t = Date.now() - startedAt
        // A clip that has reached its end on the timeline is paused, so its
        // picture stops as soon as its last frame is past.
        for (let index = 0; index < videos.length; index += 1) {
          if (started[index] && !ended[index] && t >= layout.clips[index].outEndMs) {
            ended[index] = true
            try { videos[index].pause() } catch { /* not playing */ }
          }
        }
        // Start upcoming clips just before their first frame is needed so
        // they overlap the outgoing clip exactly as the layout says.
        for (let index = 1; index < videos.length; index += 1) {
          if (started[index]) continue
          const slot = layout.clips[index]
          if (t >= slot.outStartMs - START_LEAD_MS) {
            started[index] = true
            if (t < slot.outEndMs) videos[index].play().catch(() => {})
          }
        }
        const frame = frameAt(layout, t)
        if (frame) {
          if (frame.transition.durationMs > 0) {
            drawTransition(ctx, { video: videos[frame.from], clip: paintClip(frame.from) }, { video: videos[frame.to], clip: paintClip(frame.to) }, frame.transition, frame.progress, size)
          } else {
            drawTransition(ctx, { video: videos[frame.to], clip: paintClip(frame.to) }, null, { type: 'cut' }, 0, size)
          }
          drawCaption(ctx, clean.caption, clean.captionPosition, size)
        }
        if (t - lastFrameAt >= 1000 / FPS - 2 && typeof VideoFrame === 'function') {
          lastFrameAt = t
          const videoFrame = new VideoFrame(canvas, {
            timestamp: Math.round(t * 1000),
            duration: Math.round(1_000_000 / FPS),
          })
          encoder.encode(videoFrame, { keyFrame: frameCount % (FPS * 2) === 0 })
          videoFrame.close()
          frameCount += 1
        }
        onProgress(clamp((t / Math.max(1, layout.totalMs)) * 100, 0, 99))
        if (t >= layout.totalMs || t > layout.totalMs + 20_000) { finish(); return }
        if (encoder.encodeQueueSize > 4) setTimeout(tick, 0)
        else nextFrame(tick)
      }
      tick()
    })
    for (const video of videos) { try { video.pause() } catch { /* not playing */ } }
    if (signal?.aborted) throw abortError()
    await encoder.flush()
    if (failure) throw failure
    if (!videoChunks.length) throw new Error('The MP4 encoder produced no frames. Try again, or export from a current desktop browser.')
  } finally {
    try { encoder.close() } catch { /* already closed */ }
  }

  // 3. Mux the encoded tracks into an MP4 file in memory.
  const target = new ArrayBufferTarget()
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: size.width, height: size.height },
    ...(audio ? { audio: { codec: 'aac', numberOfChannels: audio.numberOfChannels, sampleRate: audio.sampleRate } } : {}),
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  })
  if (audio) for (const { chunk, meta } of audio.chunks) muxer.addAudioChunk(chunk, meta)
  for (const { chunk, meta } of videoChunks) muxer.addVideoChunk(chunk, meta)
  muxer.finalize()
  const blob = new Blob([target.buffer], { type: 'video/mp4' })
  if (!blob.size) throw new Error('The browser produced an empty MP4. Try again, or export from a current desktop browser.')
  return { blob, mime: 'video/mp4', extension: 'mp4', warnings, durationMs: layout.totalMs }
}

/** Record the timeline with MediaRecorder and WebAudio (the non-WebCodecs path). */
async function recordWithMediaRecorder({ clean, layout, size, canvas, videos, ctx, warnings, signal, onProgress, readBytes }) {
  let audioCtx = null
  let recorder = null
  let stream = null
  const sources = []
  try {
    // Canvas + recorder stream.
    stream = canvas.captureStream(FPS)

    // Audio: every clip's own sound, the music and the voice-overs mixed
    // through WebAudio into the recorder only (never to the speakers).
    const audible = !clean.muted
    let destination = null
    const pendingAudio = [] // { buffer, window } — scheduled only when recording is about to start
    if (audible) {
      try {
        const AudioCtor = window.AudioContext || window.webkitAudioContext
        if (!AudioCtor) throw new Error('no audio context')
        audioCtx = new AudioCtor()
        destination = audioCtx.createMediaStreamDestination()
        for (const track of destination.stream.getAudioTracks()) stream.addTrack(track)
        for (const video of videos) {
          const source = audioCtx.createMediaElementSource(video)
          source.connect(destination)
        }
        // Decode the music and voice-over files now; they are scheduled later,
        // relative to the moment recording actually starts.
        for (const window_ of musicWindow(clean.music, layout.totalMs)) {
          try {
            pendingAudio.push({ buffer: await loadAudioBuffer(audioCtx, clean.music.src, readBytes), window: window_ })
          } catch {
            warnings.push('The background music could not be decoded, so the export has no music.')
          }
        }
        for (const window_ of voiceWindows(clean.voiceOvers, layout.totalMs)) {
          const voice = clean.voiceOvers.find((entry) => entry.id === window_.id)
          if (!voice) continue
          try {
            pendingAudio.push({ buffer: await loadAudioBuffer(audioCtx, voice.src, readBytes), window: window_ })
          } catch {
            warnings.push(`The voice-over “${voice.name}” could not be decoded, so it was left out.`)
          }
        }
        if (signal?.aborted) throw abortError()
      } catch (error) {
        if (error?.name === 'AbortError') throw error
        if (audioCtx) { try { await audioCtx.close() } catch { /* already closed */ } }
        audioCtx = null
        destination = null
        for (const track of stream.getAudioTracks()) stream.removeTrack(track)
        warnings.push('Audio could not be captured in this browser, so the export has no sound.')
      }
    }

    const mime = pickRecorderMime()
    recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 4_000_000 })
    const chunks = []
    const stopped = new Promise((resolve, reject) => {
      recorder.addEventListener('dataavailable', (event) => { if (event.data && event.data.size) chunks.push(event.data) })
      recorder.addEventListener('error', () => reject(new Error('The browser stopped recording before the export finished.')))
      recorder.addEventListener('stop', resolve)
    })

    const paintClip = (index) => clipPaint(clean.clips[index], clean)
    // Music and voice-overs are scheduled from the moment recording starts, so
    // their timeline positions line up with the frame clock.
    if (audioCtx && destination) {
      if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {})
      const originSeconds = audioCtx.currentTime + 0.02
      for (const entry of pendingAudio) {
        try { sources.push(scheduleBuffer(audioCtx, destination, entry.buffer, entry.window, originSeconds)) } catch { /* skipped layer */ }
      }
    }
    const started = []
    const ended = []
    recorder.start(250)
    // Clip 1 starts at once; every other clip waits for its timeline position.
    try { videos[0].play().catch(() => {}) } catch { /* the frame timer still draws */ }
    started[0] = true
    const startedAt = Date.now()

    await new Promise((resolve, reject) => {
      let finished = false
      const finish = (error) => {
        if (finished) return
        finished = true
        signal?.removeEventListener('abort', onCancel)
        if (error) reject(error)
        else resolve()
      }
      const onCancel = () => finish(abortError())
      signal?.addEventListener('abort', onCancel, { once: true })
      const tick = () => {
        if (finished) return
        if (signal?.aborted) { finish(abortError()); return }
        const t = Date.now() - startedAt
        // A clip that has reached its end on the timeline is paused, so its
        // picture (and its sound) stop as soon as its last frame is past.
        for (let index = 0; index < videos.length; index += 1) {
          if (started[index] && !ended[index] && t >= layout.clips[index].outEndMs) {
            ended[index] = true
            try { videos[index].pause() } catch { /* not playing */ }
          }
        }
        // Start upcoming clips just before their first frame is needed so
        // they overlap the outgoing clip exactly as the layout says.
        for (let index = 1; index < videos.length; index += 1) {
          if (started[index]) continue
          const slot = layout.clips[index]
          if (t >= slot.outStartMs - START_LEAD_MS) {
            started[index] = true
            if (t < slot.outEndMs) videos[index].play().catch(() => {})
          }
        }
        const frame = frameAt(layout, t)
        if (frame) {
          if (frame.transition.durationMs > 0) {
            drawTransition(ctx, { video: videos[frame.from], clip: paintClip(frame.from) }, { video: videos[frame.to], clip: paintClip(frame.to) }, frame.transition, frame.progress, size)
          } else {
            drawTransition(ctx, { video: videos[frame.to], clip: paintClip(frame.to) }, null, { type: 'cut' }, 0, size)
          }
          drawCaption(ctx, clean.caption, clean.captionPosition, size)
        }
        onProgress(clamp((t / Math.max(1, layout.totalMs)) * 100, 0, 99))
        if (t >= layout.totalMs || t > layout.totalMs + 20_000) { finish(); return }
        nextFrame(tick)
      }
      tick()
    })
    for (const video of videos) { try { video.pause() } catch { /* not playing */ } }
    for (const source of sources) { try { source.stop() } catch { /* already ended */ } }
    if (recorder.state !== 'inactive') recorder.stop()
    await stopped
    onProgress(100)
    const type = recorder.mimeType || mime || 'video/webm'
    const blob = new Blob(chunks, { type })
    if (!blob.size) throw new Error('The browser produced an empty recording. Try again, or export from a current desktop browser.')
    const extension = /mp4/i.test(type) ? 'mp4' : 'webm'
    return { blob, mime: type, extension, warnings, durationMs: layout.totalMs }
  } finally {
    for (const source of sources) { try { source.stop() } catch { /* already ended */ } }
    try { if (recorder && recorder.state !== 'inactive') recorder.stop() } catch { /* already stopped */ }
    try { stream?.getTracks().forEach((track) => track.stop()) } catch { /* nothing to stop */ }
    if (audioCtx) { try { await audioCtx.close() } catch { /* already closed */ } }
  }
}

export async function exportTimeline(project, { signal, onProgress = () => {}, resolveSrc = (src) => src, readAudio = null } = {}) {
  const unsupported = exportUnsupportedMessage()
  if (unsupported) throw new Error(unsupported)

  let clean = clampProject(project)
  if (!clean.clips.length) throw new Error('Add at least one clip before exporting.')
  if (clean.clips.some((clip) => !clip.src)) throw new Error('A clip on the timeline has no file to play. Remove it or add another clip.')

  const videos = []
  const warnings = []
  const media = (src) => resolveSrc(src)

  const readBytes = async (src) => {
    if (typeof readAudio === 'function') return readAudio(src)
    const response = await fetch(media(src), { credentials: 'same-origin' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.arrayBuffer()
  }

  try {
    // 1. Load every clip's metadata and read its real length and picture size.
    const durations = []
    for (const clip of clean.clips) {
      const video = document.createElement('video')
      video.preload = 'auto'
      video.playsInline = true
      video.src = media(clip.src)
      video.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none'
      document.body.appendChild(video)
      videos.push(video)
      if (video.readyState < 1) await waitForEvent(video, 'loadedmetadata', { signal })
      if (signal?.aborted) throw abortError()
      if (!video.videoWidth || !video.videoHeight) throw new Error(`“${clip.name}” did not report a picture size, so the timeline cannot be exported here.`)
      const seconds = Number(video.duration)
      durations.push(Number.isFinite(seconds) && seconds > 0 ? clamp(Math.round(seconds * 1000), MIN_CLIP_MS, MAX_CLIP_MS) : clip.durationMs)
    }
    clean = clampProject({ ...clean, clips: clean.clips.map((clip, index) => ({ ...clip, durationMs: durations[index] ?? null })) })
    const layout = timelineLayout(clean)
    if (!(layout.totalMs > 0)) throw new Error('The timeline is empty. Add a clip with some length and try again.')
    if (layout.totalMs > MAX_TIMELINE_MS) {
      throw new Error(`This timeline runs ${formatSeconds(layout.totalMs)}, and an export is capped at ${formatSeconds(MAX_TIMELINE_MS)}. Trim or remove a clip and try again.`)
    }
    const first = clean.clips[0]
    const size = outputSize(videos[0].videoWidth, videos[0].videoHeight, clean.aspect, MAX_SIDE)

    // 2. Canvas and the first frame.
    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('This browser could not prepare the drawing surface for export. Open Sable in a current desktop browser to export the edited clip.')
    drawTransition(ctx, { video: videos[0], clip: clipPaint(first, clean) }, null, { type: 'cut' }, 0, size)

    // 3. Prepare every video at its trim start.
    await prepareVideosForPlayback(videos, clean, signal)
    const audible = !clean.muted
    const wipes = []
    for (let index = 0; index < clean.clips.length; index += 1) {
      const clip = clean.clips[index]
      if (layout.clips[index].overlapMs > 0) wipes.push(clip.transitionIn)
    }
    if (wipes.length) warnings.push(`${wipes.length} transition${wipes.length === 1 ? '' : 's'} rendered; check the result, as browser timing can differ slightly from the timeline.`)
    if (clean.clips.some((clip) => clip.speed > 2) && audible) warnings.push('Browsers usually silence audio above 2× speed; lower the speed if those clips need sound.')

    // 4. MP4 first when WebCodecs H.264 is available; otherwise record with the browser.
    const mp4Config = await pickMp4VideoConfig(size)
    if (!mp4Config && !canUseRecorder()) {
      throw new Error('This browser cannot export video because MP4 encoding and MediaRecorder are not available here. Open Sable in a current desktop browser to export the edited clip.')
    }
    if (mp4Config) {
      try {
        const result = await recordMp4({
          clean, layout, size, canvas, videos, ctx, config: mp4Config, signal, onProgress, readBytes, warnings,
        })
        onProgress(100)
        return result
      } catch (error) {
        if (error?.name === 'AbortError' || !canUseRecorder()) throw error
        warnings.push('MP4 encoding could not finish in this browser, so the export used the browser recorder instead.')
        await prepareVideosForPlayback(videos, clean, signal)
      }
    }
    return await recordWithMediaRecorder({
      clean, layout, size, canvas, videos, ctx, warnings, signal, onProgress, readBytes,
    })
  } finally {
    for (const video of videos) {
      try { video.pause() } catch { /* not playing */ }
      video.removeAttribute('src')
      try { video.load() } catch { /* jsdom */ }
      video.remove()
    }
  }
}

/** The clip shape the drawing helpers read, with the project's frame and caption. */
function clipPaint(clip, project) {
  return { aspect: project.aspect, filter: clip.filter, caption: project.caption, captionPosition: project.captionPosition }
}

/**
 * Render one clip with one plan (the original single-clip export). Kept so
 * existing callers keep working; it is a one-clip timeline underneath.
 */
export async function exportClip(item, plan, options = {}) {
  if (!item?.fileUrl) throw new Error('This video has no file to export.')
  return exportTimeline(projectFromPlan(item, plan), options)
}

/* --------------------------------- Editor --------------------------------- */

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  setTimeout(() => { link.remove(); URL.revokeObjectURL(url) }, 1500)
}

function exportBaseName(item) {
  const base = String(item?.filename || 'sable-video').split(/[\\/]/).pop().replace(/\.[a-z0-9]+$/i, '')
  return base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'sable-video'
}

function exportName(item, extension, clipCount = 1) {
  return clipCount > 1 ? `sable-timeline-${exportBaseName(item)}.${extension}` : `sable-edit-${exportBaseName(item)}.${extension}`
}

const LIBRARY_PREFIX = 'lib:'
const DEVICE_CHOICE = 'device'
const shortLabel = (text, max = 44) => {
  const clean = cleanText(text, 200) || 'Untitled clip'
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

/**
 * Open the clip editor for one finished video. Returns { close, root }.
 * `onClose` runs once the dialog is gone (after an export finishes or is
 * cancelled), and focus goes back to where it was before opening.
 */
export function openVideoEditor(item, { onClose = null } = {}) {
  const exportAbort = new AbortController()
  const localFiles = new Map()
  const exportUrls = []
  let localCounter = 0
  let idCounter = 0
  let closed = false
  let exporting = false
  let planning = false
  let seeking = false

  const state = {
    project: clampProject({ clips: [defaultClip(item)] }),
    selectedClipId: '',
    selectedVoiceId: null,
    library: null,
  }
  state.project.clips[0].id = 'clip-1'
  state.selectedClipId = 'clip-1'

  const selectedClip = () => state.project.clips.find((clip) => clip.id === state.selectedClipId) || state.project.clips[0] || null
  const selectedIndex = () => state.project.clips.findIndex((clip) => clip.id === state.selectedClipId)
  const selectedVoice = () => state.project.voiceOvers.find((voice) => voice.id === state.selectedVoiceId) || null

  const uniqueClipId = (base) => {
    const root = String(base || 'clip').replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 40) || 'clip'
    const taken = new Set(state.project.clips.map((clip) => clip.id))
    if (!taken.has(root)) return root
    let suffix = 2
    while (taken.has(`${root}-${suffix}`)) suffix += 1
    return `${root}-${suffix}`
  }
  const uniqueLocalId = (prefix) => {
    idCounter += 1
    return `${prefix}-${idCounter}`
  }
  /** A browser-playable URL for a device file, or a local placeholder when object URLs are missing. */
  const localSrc = (file) => {
    try {
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') return URL.createObjectURL(file)
    } catch { /* fall through to the placeholder */ }
    return `${LOCAL_SRC_PREFIX}${localCounter += 1}/${encodeURIComponent(file.name || 'file')}`
  }
  /** Resolve a clip/audio src for the export: device files become fresh object URLs. */
  const resolveForExport = (src) => {
    const file = localFiles.get(src)
    if (!file) return src
    try {
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const url = URL.createObjectURL(file)
        exportUrls.push(url)
        return url
      }
    } catch { /* fall through */ }
    return src
  }
  const readAudioBytes = async (src) => {
    const file = localFiles.get(src)
    if (file) return file.arrayBuffer()
    const response = await fetch(src, { credentials: 'same-origin' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.arrayBuffer()
  }

  const errorBox = h('div', { class: 'form-error ve-error', id: 've-error', role: 'alert', hidden: true }, icon('alert', 16), h('span', null))
  const showError = (message) => {
    const text = String(message || '')
    errorBox.hidden = !text
    errorBox.querySelector('span').textContent = text
  }

  /* ---- preview ---- */
  const preview = h('video', {
    id: 've-preview', class: 've-preview', src: item.fileUrl, controls: true, playsinline: true, preload: 'metadata',
    'aria-label': `Preview of: ${String(item.prompt || 'generated clip').slice(0, 120)}`,
  })
  const captionOverlay = h('div', { class: 've-caption', id: 've-caption-preview', hidden: true })
  const stage = h('div', { class: 've-stage', id: 've-stage' }, preview, captionOverlay)
  const meta = h('p', { class: 've-meta', id: 've-meta' }, 'Reading the clip…')

  /* ---- timeline strip ---- */
  const timelineList = h('div', { class: 've-tl-clips', id: 've-tl-clips', role: 'group', 'aria-label': 'Clips on the timeline' })
  const timelineAudio = h('div', { class: 've-tl-audio', id: 've-tl-audio' })
  const addSource = h('select', { class: 'input', id: 've-add-source', 'aria-label': 'Clip to add' },
    h('option', { value: '' }, 'Add a clip…'),
    h('option', { value: DEVICE_CHOICE }, 'From this device…'),
  )
  const addClipBtn = h('button', { type: 'button', class: 'btn btn-secondary', id: 've-add-clip' }, icon('plus', 16), h('span', null, 'Add clip'))
  const addFile = h('input', { type: 'file', id: 've-add-file', accept: 'video/*', hidden: true, 'aria-hidden': 'true', tabindex: '-1' })
  const addHint = h('span', { class: 'hint', id: 've-add-hint' }, 'Finished clips from your Video library, or a video file from this device — device files stay in this browser.')
  const timelineSection = h('section', { class: 've-timeline', id: 've-timeline', 'aria-label': 'Timeline' },
    h('div', { class: 've-tl-head' }, h('strong', null, 'Timeline'), h('span', { class: 'hint', id: 've-tl-count' })),
    timelineList,
    timelineAudio,
    h('div', { class: 've-tl-add' }, addSource, addClipBtn),
    addFile,
    addHint,
  )

  /* ---- controls ---- */
  const clipTitle = h('strong', { class: 've-clip-title', id: 've-clip-title' }, 'Clip 1')
  const trimStart = h('input', { class: 'input', id: 've-trim-start', type: 'number', min: '0', step: '50', inputmode: 'numeric' })
  const trimEnd = h('input', { class: 'input', id: 've-trim-end', type: 'number', min: '100', step: '50', inputmode: 'numeric' })
  const aspect = h('select', { class: 'input', id: 've-aspect' }, ...ASPECTS.map((value) => h('option', { value }, ASPECT_LABELS[value])))
  const look = h('select', { class: 'input', id: 've-look' }, ...Object.entries(LOOKS).map(([value, info]) => h('option', { value }, info.label)))
  const speed = h('input', { class: 'input', id: 've-speed', type: 'number', min: String(MIN_SPEED), max: String(MAX_SPEED), step: '0.05', inputmode: 'decimal' })
  const caption = h('input', { class: 'input', id: 've-caption', type: 'text', maxlength: String(MAX_CAPTION), placeholder: 'Text shown over the whole timeline', autocomplete: 'off' })
  const captionPosition = h('select', { class: 'input', id: 've-caption-position' }, ...POSITIONS.map((value) => h('option', { value }, POSITION_LABELS[value])))
  const muted = h('input', { id: 've-muted', type: 'checkbox' })
  const transitionType = h('select', { class: 'input', id: 've-transition' }, ...Object.entries(TRANSITIONS).map(([value, info]) => h('option', { value }, info.label)))
  const transitionMs = h('input', { class: 'input', id: 've-transition-ms', type: 'number', min: String(MIN_TRANSITION_MS), max: String(MAX_TRANSITION_MS), step: '50', inputmode: 'numeric' })

  const moveLeftBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-sm', id: 've-clip-left', 'aria-label': 'Move selected clip earlier' }, 'Move earlier')
  const moveRightBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-sm', id: 've-clip-right', 'aria-label': 'Move selected clip later' }, 'Move later')
  const removeClipBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-sm', id: 've-clip-remove', 'aria-label': 'Remove selected clip from the timeline' }, 'Remove clip')
  const clipTools = h('div', { class: 've-clip-tools' }, clipTitle, h('div', { class: 've-clip-buttons' }, moveLeftBtn, moveRightBtn, removeClipBtn))

  /* ---- music + voice-over ---- */
  const musicFile = h('input', { type: 'file', id: 've-music-file', accept: 'audio/*', hidden: true, 'aria-hidden': 'true', tabindex: '-1' })
  const musicAddBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-sm', id: 've-music-add' }, icon('plus', 14), h('span', null, 'Add music'))
  const musicRemoveBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-sm', id: 've-music-remove' }, 'Remove music')
  const musicVolume = h('input', { class: 've-range', id: 've-music-volume', type: 'range', min: '0', max: '1', step: '0.05', 'aria-label': 'Music volume' })
  const musicLoop = h('input', { id: 've-music-loop', type: 'checkbox' })
  const musicInfo = h('p', { class: 've-audio-info', id: 've-music-info' }, 'No background music.')
  const musicLoopLabel = h('label', { class: 've-check ve-check-inline', for: 've-music-loop' }, musicLoop, h('span', null, 'Loop to the end'))
  const musicBlock = h('div', { class: 've-audio-block' },
    h('div', { class: 've-audio-head' }, h('strong', null, 'Background music'), h('div', { class: 've-clip-buttons' }, musicAddBtn, musicRemoveBtn)),
    musicFile, musicInfo,
    h('div', { class: 've-audio-row' }, h('label', { for: 've-music-volume' }, 'Volume'), musicVolume, musicLoopLabel),
  )

  const voiceFile = h('input', { type: 'file', id: 've-voice-file', accept: 'audio/*', hidden: true, 'aria-hidden': 'true', tabindex: '-1' })
  const voiceAddBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-sm', id: 've-voice-add' }, icon('plus', 14), h('span', null, 'Add voice-over'))
  const voiceList = h('div', { class: 've-voice-list', id: 've-voice-list', role: 'group', 'aria-label': 'Voice-overs' })
  const voiceStart = h('input', { class: 'input', id: 've-voice-start', type: 'number', min: '0', step: '100', inputmode: 'numeric' })
  const voiceVolume = h('input', { class: 've-range', id: 've-voice-volume', type: 'range', min: '0', max: '1', step: '0.05', 'aria-label': 'Voice-over volume' })
  const voiceInfo = h('p', { class: 've-audio-info', id: 've-voice-info' }, 'No voice-over yet.')
  const voiceBlock = h('div', { class: 've-audio-block' },
    h('div', { class: 've-audio-head' }, h('strong', null, 'Voice-over'), voiceAddBtn),
    voiceFile, voiceList, voiceInfo,
    h('div', { class: 've-audio-row ve-grid ve-grid-2' },
      h('div', { class: 've-field' }, h('label', { for: 've-voice-start' }, 'Voice-over starts at (ms)'), voiceStart),
      h('div', { class: 've-field' }, h('label', { for: 've-voice-volume' }, 'Voice-over volume'), voiceVolume),
    ),
  )

  const aiPrompt = h('input', {
    class: 'input', id: 've-ai-prompt', type: 'text', maxlength: String(MAX_PROMPT), autocomplete: 'off',
    placeholder: 'e.g. Vertical 9:16, warm look, caption: Fresh out of the oven',
  })
  const aiLabel = h('span', null, 'Plan with AI')
  const aiBtn = h('button', { type: 'button', class: 'btn btn-secondary', id: 've-ai-plan' }, icon('sparkles', 16), aiLabel)
  const exportLabel = h('span', null, 'Export clip')
  const exportBtn = h('button', { type: 'button', class: 'btn btn-primary', id: 've-export' }, icon('download', 16), exportLabel)
  const closeBtn = h('button', { type: 'button', class: 'btn btn-secondary', id: 've-close' }, 'Close')
  const note = h('p', { class: 've-note', id: 've-note' })

  const field = (labelText, id, control, hint = null) => h('div', { class: 've-field' },
    h('label', { for: id }, labelText),
    control,
    hint ? h('span', { class: 'hint' }, hint) : null,
  )

  const content = h('div', { class: 've' },
    stage,
    meta,
    timelineSection,
    clipTools,
    h('div', { class: 've-grid' },
      field('Start (ms)', 've-trim-start', trimStart),
      field('End (ms)', 've-trim-end', trimEnd),
      field('Frame (whole timeline)', 've-aspect', aspect),
      field('Look (this clip)', 've-look', look),
      field('Speed (this clip)', 've-speed', speed, `${MIN_SPEED}× to ${MAX_SPEED}×`),
      field('Caption position', 've-caption-position', captionPosition),
      field('Transition in', 've-transition', transitionType),
      field('Transition length (ms)', 've-transition-ms', transitionMs, `${MIN_TRANSITION_MS}–${MAX_TRANSITION_MS} ms, at most half of either clip`),
      h('div', { class: 've-field ve-field-wide' }, h('label', { for: 've-caption' }, 'Caption (whole timeline)'), caption,
        h('span', { class: 'hint' }, `Up to ${MAX_CAPTION} characters, shown over the whole timeline.`)),
    ),
    h('label', { class: 've-check', for: 've-muted' }, muted, h('span', null, 'Mute all audio (clips, music and voice-over)')),
    h('div', { class: 've-audio' }, musicBlock, voiceBlock),
    h('div', { class: 've-ai' },
      h('label', { for: 've-ai-prompt' }, 'Edit with AI'),
      h('div', { class: 've-ai-row' }, aiPrompt, aiBtn),
      h('span', { class: 'hint' }, 'Asks your connected model to fill in the selected clip’s trim, look, speed and transition and the whole-timeline frame, caption, caption position and mute. Only your request, the selected clip’s length and its frame size are sent — the clips themselves stay in this browser, and nothing is simulated.'),
    ),
    errorBox,
    note,
  )

  /* ---- project <-> controls ---- */
  function syncFromControls() {
    const clip = selectedClip()
    if (clip) {
      const index = selectedIndex()
      const draft = clampClip({
        ...clip,
        trimStartMs: Number(trimStart.value),
        trimEndMs: Number(trimEnd.value),
        filter: look.value,
        speed: Number(speed.value),
        transitionIn: { type: transitionType.value, durationMs: Number(transitionMs.value) },
      }, clip.durationMs)
      if (index === 0) draft.transitionIn = { type: 'cut', durationMs: 0 }
      else draft.transitionIn = normaliseTransition(draft.transitionIn, transitionLimit(clipOutputMs(state.project.clips[index - 1]), clipOutputMs(draft)))
      state.project.clips[index] = draft
    }
    state.project.aspect = aspect.value
    state.project.captionPosition = captionPosition.value
    state.project.caption = cleanText(caption.value, MAX_CAPTION)
    state.project.muted = muted.checked
    const voice = selectedVoice()
    if (voice) {
      if (isNum(Number(voiceStart.value)) && voiceStart.value !== '') voice.startMs = clamp(Math.round(Number(voiceStart.value)), 0, MAX_TIMELINE_MS)
      voice.volume = Math.round(clamp(Number(voiceVolume.value) || 0, 0, 1) * 100) / 100
    }
  }

  function paintPreview() {
    const clip = selectedClip()
    const project = state.project
    preview.style.filter = clip ? filterCss(clip.filter) : 'none'
    const ratio = aspectRatio(project.aspect)
    stage.classList.toggle('is-cropped', ratio !== null)
    if (ratio !== null) {
      preview.style.aspectRatio = String(ratio)
      stage.style.setProperty('--ve-ratio', String(ratio))
    } else {
      preview.style.aspectRatio = ''
      stage.style.removeProperty('--ve-ratio')
    }
    const text = String(project.caption || '').trim()
    captionOverlay.hidden = !text
    captionOverlay.textContent = text
    captionOverlay.className = `ve-caption is-${project.captionPosition}`
  }

  function paintMeta() {
    const clips = state.project.clips
    const clip = selectedClip()
    const layout = timelineLayout(state.project)
    const anyUnknown = clips.some((entry) => entry.durationMs === null)
    if (clips.length === 1 && clip) {
      if (clip.durationMs === null) {
        meta.textContent = 'Clip length is not known yet; the trim values use clip-wide limits until it loads.'
        trimStart.removeAttribute('max')
        trimEnd.removeAttribute('max')
      } else {
        const size = clip.videoWidth && clip.videoHeight ? ` · ${clip.videoWidth}×${clip.videoHeight}` : ''
        meta.textContent = `Clip: ${formatSeconds(clip.durationMs)}${size} · export runs ${formatSeconds(clipOutputMs(clip))} at ${clip.speed}×`
        trimStart.max = String(Math.max(0, clip.durationMs - MIN_WINDOW_MS))
        trimEnd.max = String(clip.durationMs)
      }
    } else {
      const parts = [`Timeline: ${clips.length} clips · runs ${formatSeconds(layout.totalMs)}`]
      if (clip) parts.push(`selected clip ${selectedIndex() + 1}: ${formatSeconds(clipOutputMs(clip))} at ${clip.speed}×`)
      if (anyUnknown) parts.push('clips not played yet count as up to 120s each')
      meta.textContent = parts.join(' · ')
      if (clip && clip.durationMs !== null) {
        trimStart.max = String(Math.max(0, clip.durationMs - MIN_WINDOW_MS))
        trimEnd.max = String(clip.durationMs)
      } else {
        trimStart.removeAttribute('max')
        trimEnd.removeAttribute('max')
      }
    }
    const count = timelineSection.querySelector('#ve-tl-count')
    if (count) count.textContent = `${clips.length} of ${MAX_CLIPS} · ${formatSeconds(layout.totalMs)}${anyUnknown ? ' so far' : ''}`
  }

  function renderTimeline() {
    const layout = timelineLayout(state.project)
    const nodes = state.project.clips.map((clip, index) => {
      const slot = layout.clips[index]
      const selected = clip.id === state.selectedClipId
      const badge = slot.overlapMs > 0 ? h('span', { class: 've-tl-tr', title: `${TRANSITIONS[slot.transition.type]?.label || 'Transition'} · ${slot.overlapMs} ms` }, `${TRANSITIONS[slot.transition.type]?.label || 'Transition'} ${slot.overlapMs}ms`) : null
      return h('button', {
        type: 'button', class: `ve-tl-clip${selected ? ' is-selected' : ''}`, 'data-clip-id': clip.id, 'data-index': String(index),
        'aria-pressed': selected ? 'true' : 'false', title: clip.name,
      },
      h('span', { class: 've-tl-index' }, String(index + 1)),
      h('span', { class: 've-tl-name' }, clip.name),
      h('span', { class: 've-tl-time' }, `${clip.durationMs === null ? '~' : ''}${formatSeconds(slot.ownMs)}`),
      badge)
    })
    timelineList.replaceChildren(...nodes)

    const audio = []
    if (state.project.music) audio.push(h('span', { class: 've-tl-audio-chip' }, icon('music', 13), ` Music: ${state.project.music.name}`))
    state.project.voiceOvers.forEach((voice) => audio.push(h('span', { class: 've-tl-audio-chip' }, icon('mic', 13), ` Voice-over: ${voice.name} @ ${formatSeconds(voice.startMs)}`)))
    if (audio.length) timelineAudio.replaceChildren(...audio)
    else timelineAudio.replaceChildren(h('span', { class: 'hint' }, 'No music or voice-over added.'))
  }

  function renderAudio() {
    const music = state.project.music
    musicInfo.textContent = music
      ? `Music: ${music.name} · volume ${Math.round(music.volume * 100)}% · ${music.loop ? 'loops to the end' : 'plays once'}`
      : 'No background music.'
    musicVolume.value = String(music?.volume ?? 0.35)
    musicVolume.disabled = !music
    musicLoop.checked = music ? Boolean(music.loop) : true
    musicLoop.disabled = !music
    musicRemoveBtn.disabled = !music

    const voices = state.project.voiceOvers
    if (!voices.some((voice) => voice.id === state.selectedVoiceId)) state.selectedVoiceId = voices.length ? voices[voices.length - 1].id : null
    voiceList.replaceChildren(...voices.map((voice, index) => {
      const active = voice.id === state.selectedVoiceId
      const remove = h('button', { type: 'button', class: 've-vo-remove', 'data-voice-id': voice.id, 'aria-label': `Remove voice-over ${index + 1}: ${voice.name}` }, 'Remove')
      remove.addEventListener('click', () => {
        state.project.voiceOvers = state.project.voiceOvers.filter((entry) => entry.id !== voice.id)
        if (state.selectedVoiceId === voice.id) state.selectedVoiceId = null
        showError('')
        writeControls()
      })
      const pick = h('button', { type: 'button', class: `ve-vo-pick${active ? ' is-selected' : ''}`, 'data-voice-id': voice.id, 'aria-pressed': active ? 'true' : 'false' },
        icon('mic', 13), h('span', null, `Voice-over ${index + 1}: ${voice.name}`))
      pick.addEventListener('click', () => { state.selectedVoiceId = voice.id; renderAudio(); renderTimeline() })
      return h('div', { class: 've-vo-row' }, pick, remove)
    }))
    const voice = selectedVoice()
    const timelineMs = timelineLayout(state.project).totalMs
    voiceStart.disabled = !voice
    voiceVolume.disabled = !voice
    if (!voice) {
      voiceStart.value = ''
      voiceVolume.value = '1'
      voiceInfo.textContent = 'No voice-over yet. Add an audio file and say where it starts on the timeline.'
    } else {
      voiceStart.value = String(voice.startMs)
      voiceVolume.value = String(voice.volume)
      voiceStart.max = String(MAX_TIMELINE_MS)
      const position = voices.findIndex((entry) => entry.id === voice.id) + 1
      voiceInfo.textContent = voice.startMs >= timelineMs
        ? `Voice-over ${position} of ${voices.length} starts at ${formatSeconds(voice.startMs)}, after the timeline ends (${formatSeconds(timelineMs)}) — move it earlier or it will not be heard.`
        : `Voice-over ${position} of ${voices.length} starts at ${formatSeconds(voice.startMs)} of ${formatSeconds(timelineMs)} · volume ${Math.round(voice.volume * 100)}%.`
    }
  }

  function paintTransitionControls() {
    const index = selectedIndex()
    const clip = selectedClip()
    const first = index <= 0
    transitionType.disabled = first || !clip
    const type = clip?.transitionIn?.type || 'cut'
    transitionType.value = first ? 'cut' : type
    transitionMs.disabled = first || !clip || type === 'cut'
    if (clip) {
      const prev = first ? null : state.project.clips[index - 1]
      const limit = prev ? transitionLimit(clipOutputMs(prev), clipOutputMs(clip)) : 0
      transitionMs.max = String(limit > 0 ? limit : MAX_TRANSITION_MS)
    }
  }

  /** Write every control and panel from the project state. */
  function writeControls() {
    state.project = clampProject(state.project)
    if (!state.project.clips.some((clip) => clip.id === state.selectedClipId)) state.selectedClipId = state.project.clips[0]?.id || ''
    // clampProject drops a transition on the first clip; remember what the user
    // chose on clips that are now first would be impossible, so nothing to do.
    const clip = selectedClip()
    if (clip) {
      if (preview.getAttribute('src') !== clip.src) preview.setAttribute('src', clip.src)
      trimStart.value = String(clip.trimStartMs)
      trimEnd.value = String(clip.trimEndMs)
      look.value = clip.filter
      speed.value = String(clip.speed)
      transitionMs.value = String(clip.transitionIn.durationMs || 0)
      clipTitle.textContent = `Clip ${selectedIndex() + 1}: ${clip.name}`
    }
    aspect.value = state.project.aspect
    caption.value = state.project.caption
    captionPosition.value = state.project.captionPosition
    muted.checked = state.project.muted
    paintPreview()
    paintTransitionControls()
    moveLeftBtn.disabled = selectedIndex() <= 0
    moveRightBtn.disabled = selectedIndex() < 0 || selectedIndex() >= state.project.clips.length - 1
    removeClipBtn.disabled = state.project.clips.length <= 1
    addSource.disabled = state.project.clips.length >= MAX_CLIPS
    addClipBtn.disabled = state.project.clips.length >= MAX_CLIPS
    if (!exporting) exportLabel.textContent = exportLabelText()
    renderTimeline()
    renderAudio()
    paintMeta()
  }

  /** Lighter repaint while a field is being typed in (does not rewrite inputs). */
  function refreshLight() {
    paintPreview()
    paintTransitionControls()
    renderTimeline()
    renderAudioKeepInputs()
    paintMeta()
  }
  function renderAudioKeepInputs() {
    // Only the derived texts change while typing; the controls keep the caret.
    const music = state.project.music
    const timelineMs = timelineLayout(state.project).totalMs
    const voice = selectedVoice()
    if (voice) {
      const voices = state.project.voiceOvers
      const position = voices.findIndex((entry) => entry.id === voice.id) + 1
      voiceInfo.textContent = voice.startMs >= timelineMs
        ? `Voice-over ${position} of ${voices.length} starts at ${formatSeconds(voice.startMs)}, after the timeline ends (${formatSeconds(timelineMs)}) — move it earlier or it will not be heard.`
        : `Voice-over ${position} of ${voices.length} starts at ${formatSeconds(voice.startMs)} of ${formatSeconds(timelineMs)} · volume ${Math.round(voice.volume * 100)}%.`
    }
    if (music) musicInfo.textContent = `Music: ${music.name} · volume ${Math.round(music.volume * 100)}% · ${music.loop ? 'loops to the end' : 'plays once'}`
  }

  /* ---- selecting, adding, moving and removing clips ---- */
  function seekPreviewToTrimStart() {
    const clip = selectedClip()
    if (!clip) return
    try {
      seeking = true
      preview.currentTime = clip.trimStartMs / 1000
    } catch { /* jsdom has no media clock */ }
    setTimeout(() => { seeking = false }, 0)
  }

  function selectClip(id) {
    if (id === state.selectedClipId) return
    showError('')
    try { preview.pause() } catch { /* not playing */ }
    state.selectedClipId = id
    writeControls()
    seekPreviewToTrimStart()
  }

  function populateAddSource() {
    const previous = addSource.value
    const options = [h('option', { value: '' }, 'Add a clip…')]
    for (const video of state.library || []) {
      options.push(h('option', { value: `${LIBRARY_PREFIX}${video.id}` }, `Library: ${shortLabel(video.prompt || video.filename)}`))
    }
    options.push(h('option', { value: DEVICE_CHOICE }, 'From this device…'))
    addSource.replaceChildren(...options)
    if ([...addSource.options].some((option) => option.value === previous)) addSource.value = previous
  }

  async function loadLibrary() {
    try {
      const reply = await api('/api/videos')
      if (closed) return
      state.library = (Array.isArray(reply?.videos) ? reply.videos : []).filter((video) => video && video.status === 'succeeded' && video.fileUrl && video.id !== item.id)
      populateAddSource()
    } catch {
      if (closed) return
      state.library = []
      addHint.textContent = 'The Video library could not be listed just now — you can still add a video file from this device.'
    }
  }

  /** Add a clip and select it; refuses past the clip or length cap with a plain message. */
  function addClip(clip) {
    showError('')
    if (state.project.clips.length >= MAX_CLIPS) {
      showError(`A timeline can hold up to ${MAX_CLIPS} clips. Remove one before adding another.`)
      return false
    }
    const id = uniqueClipId(clip.id)
    const next = clampProject({ ...state.project, clips: [...state.project.clips, { ...clip, id }] })
    const layout = timelineLayout(next)
    if (layout.totalMs > MAX_TIMELINE_MS) {
      showError(`Adding “${clip.name}” would make the timeline ${formatSeconds(layout.totalMs)}, and the cap is ${formatSeconds(MAX_TIMELINE_MS)}. Trim or remove a clip first.`)
      return false
    }
    state.project = next
    state.selectedClipId = id
    try { preview.pause() } catch { /* not playing */ }
    writeControls()
    return true
  }

  function addClipFromLibrary(video) {
    return addClip(clampClip({
      ...defaultClip({ id: video.id, fileUrl: video.fileUrl, filename: video.filename || video.prompt, prompt: video.prompt, durationMs: video.durationMs }),
      name: shortLabel(video.prompt || video.filename, 80),
    }))
  }

  function addClipFromFile(file) {
    if (!file) return false
    if (file.type && !/^video\//i.test(file.type) && !/\.(mp4|webm|mov|m4v|ogv|mkv)$/i.test(file.name || '')) {
      showError(`“${file.name || 'That file'}” does not look like a video file. Choose an MP4, WebM or MOV video.`)
      return false
    }
    const src = localSrc(file)
    localFiles.set(src, file)
    const added = addClip(clampClip({ id: uniqueLocalId('local-clip'), src, name: file.name || 'Device video', durationMs: null }))
    if (!added) { localFiles.delete(src) }
    return added
  }

  addClipBtn.addEventListener('click', () => {
    const choice = addSource.value
    if (!choice) { addSource.focus(); return }
    addSource.value = ''
    if (choice === DEVICE_CHOICE) { addFile.click(); return }
    if (choice.startsWith(LIBRARY_PREFIX)) {
      const video = (state.library || []).find((entry) => entry.id === choice.slice(LIBRARY_PREFIX.length))
      if (video) addClipFromLibrary(video)
    }
  })
  addSource.addEventListener('change', () => {
    // Choosing "From this device…" opens the file picker straight away.
    if (addSource.value === DEVICE_CHOICE) {
      addSource.value = ''
      addFile.click()
    }
  })
  addFile.addEventListener('change', () => {
    const file = addFile.files && addFile.files[0]
    addFile.value = ''
    if (file) addClipFromFile(file)
  })

  timelineList.addEventListener('click', (event) => {
    const button = event.target.closest?.('button[data-clip-id]')
    if (button) selectClip(button.getAttribute('data-clip-id'))
  })

  function moveSelected(delta) {
    const index = selectedIndex()
    const target = index + delta
    if (index < 0 || target < 0 || target >= state.project.clips.length) return
    showError('')
    const clips = [...state.project.clips]
    ;[clips[index], clips[target]] = [clips[target], clips[index]]
    // Transitions belong to the gap after a clip, so the one the user set on
    // the moving clip travels with it; the clip that lands first has none.
    state.project = clampProject({ ...state.project, clips })
    writeControls()
  }
  moveLeftBtn.addEventListener('click', () => moveSelected(-1))
  moveRightBtn.addEventListener('click', () => moveSelected(1))
  removeClipBtn.addEventListener('click', () => {
    if (state.project.clips.length <= 1) {
      showError('A timeline needs at least one clip. Close the editor or add another clip first.')
      return
    }
    const index = selectedIndex()
    showError('')
    try { preview.pause() } catch { /* not playing */ }
    const clips = state.project.clips.filter((_, position) => position !== index)
    state.project = clampProject({ ...state.project, clips })
    const next = clips[Math.max(0, index - 1)] || clips[0]
    state.selectedClipId = next ? next.id : ''
    writeControls()
  })

  /* ---- music and voice-over ---- */
  const audioFileAllowed = (file) => {
    if (!file) return false
    if (typeof file.size === 'number' && file.size > MAX_AUDIO_BYTES) {
      showError(`Audio files can be up to ${Math.round(MAX_AUDIO_BYTES / (1024 * 1024))} MB; “${file.name || 'that file'}” is larger.`)
      return false
    }
    return true
  }
  musicAddBtn.addEventListener('click', () => { showError(''); musicFile.click() })
  musicFile.addEventListener('change', () => {
    const file = musicFile.files && musicFile.files[0]
    musicFile.value = ''
    if (!audioFileAllowed(file)) return
    showError('')
    const src = localSrc(file)
    localFiles.set(src, file)
    state.project.music = clampMusic({ name: file.name || 'music', src, durationMs: null, volume: state.project.music?.volume ?? 0.35, loop: state.project.music?.loop ?? true })
    writeControls()
  })
  const onMusicVolume = (event) => {
    showError('')
    if (state.project.music) state.project.music.volume = Math.round(clamp(Number(musicVolume.value) || 0, 0, 1) * 100) / 100
    if (event?.type === 'change') writeControls()
    else renderAudioKeepInputs()
  }
  musicVolume.addEventListener('input', onMusicVolume)
  musicVolume.addEventListener('change', onMusicVolume)
  musicLoop.addEventListener('change', () => {
    if (state.project.music) { state.project.music.loop = musicLoop.checked; writeControls() }
  })
  musicRemoveBtn.addEventListener('click', () => {
    if (!state.project.music) return
    showError('')
    state.project.music = null
    writeControls()
  })

  voiceAddBtn.addEventListener('click', () => { showError(''); voiceFile.click() })
  voiceFile.addEventListener('change', () => {
    const file = voiceFile.files && voiceFile.files[0]
    voiceFile.value = ''
    if (!audioFileAllowed(file)) return
    showError('')
    if (state.project.voiceOvers.length >= MAX_VOICE_OVERS) {
      showError(`Up to ${MAX_VOICE_OVERS} voice-over files can be on one timeline. Remove one before adding another.`)
      return
    }
    const src = localSrc(file)
    localFiles.set(src, file)
    const id = uniqueLocalId('voice')
    state.project.voiceOvers.push(clampVoiceOver({ id, name: file.name || 'voice-over', src, durationMs: null, startMs: 0, volume: 1 }))
    state.selectedVoiceId = id
    writeControls()
  })
  const onVoiceControl = (event) => {
    showError('')
    syncFromControls()
    if (event?.type === 'change') writeControls()
    else refreshLight()
  }
  for (const control of [voiceStart, voiceVolume]) {
    control.addEventListener('input', onVoiceControl)
    control.addEventListener('change', onVoiceControl)
  }

  /* ---- clip + global control events ---- */
  const onClipControl = (event) => {
    showError('')
    syncFromControls()
    if (event?.type === 'change') writeControls()
    else refreshLight()
  }
  for (const control of [trimStart, trimEnd, look, speed, transitionMs]) {
    control.addEventListener('change', onClipControl)
    control.addEventListener('input', onClipControl)
  }
  transitionType.addEventListener('change', () => {
    showError('')
    // Choosing a transition fills in a sensible length when there is none yet;
    // Cut clears it. The length is then capped against the neighbouring clips.
    if (transitionType.value !== 'cut' && !(Number(transitionMs.value) > 0)) transitionMs.value = String(DEFAULT_TRANSITION_MS)
    if (transitionType.value === 'cut') transitionMs.value = '0'
    syncFromControls()
    writeControls()
  })
  const onGlobalControl = (event) => {
    showError('')
    state.project.aspect = aspect.value
    state.project.caption = cleanText(caption.value, MAX_CAPTION)
    state.project.captionPosition = captionPosition.value
    state.project.muted = muted.checked
    if (event?.type === 'change') writeControls()
    else refreshLight()
  }
  for (const control of [aspect, caption, captionPosition, muted]) {
    control.addEventListener('change', onGlobalControl)
    control.addEventListener('input', onGlobalControl)
  }

  /* ---- preview events: the preview plays the selected clip only ---- */
  preview.addEventListener('loadedmetadata', () => {
    if (closed) return
    const clip = selectedClip()
    if (!clip || preview.getAttribute('src') !== clip.src) return
    const w = preview.videoWidth
    const hgt = preview.videoHeight
    if (w && hgt) { clip.videoWidth = w; clip.videoHeight = hgt }
    const seconds = Number(preview.duration)
    if (Number.isFinite(seconds) && seconds > 0) {
      const duration = clamp(Math.round(seconds * 1000), MIN_CLIP_MS, MAX_CLIP_MS)
      const index = selectedIndex()
      // A window written before the length was known (clip-wide maximum or an
      // AI plan) stretches to the real clip now, as it did in the single-clip editor.
      const untouched = clip.trimEndMs === MAX_CLIP_MS && clip.trimStartMs === 0
      state.project.clips[index] = clampClip({ ...clip, durationMs: duration, trimEndMs: untouched || clip.trimEndMs > duration ? duration : clip.trimEndMs }, duration)
      writeControls()
      // Start the preview at the clip's trim start, now that the seek is possible.
      if (state.project.clips[index].trimStartMs > 0 && preview.currentTime * 1000 < state.project.clips[index].trimStartMs - 5) seekPreviewToTrimStart()
    } else {
      paintMeta()
    }
  })
  preview.addEventListener('error', () => {
    if (closed) return
    const clip = selectedClip()
    if (!clip || preview.getAttribute('src') !== clip.src) return
    meta.textContent = `“${clip.name}” could not be read here. Check that it still plays; export needs every clip to load.`
  })
  preview.addEventListener('play', () => {
    const clip = selectedClip()
    if (!clip || seeking) return
    if (preview.currentTime * 1000 < clip.trimStartMs - 20 || preview.currentTime * 1000 >= clip.trimEndMs - 20) {
      try { preview.currentTime = clip.trimStartMs / 1000 } catch { /* jsdom */ }
    }
  })
  preview.addEventListener('timeupdate', () => {
    const clip = selectedClip()
    if (!clip || seeking || preview.paused) return
    if (preview.currentTime * 1000 >= clip.trimEndMs - 15) {
      try { preview.pause(); preview.currentTime = clip.trimStartMs / 1000 } catch { /* jsdom */ }
    }
  })

  /* ---- AI plan (selected clip + whole-timeline settings) ---- */
  async function planWithAi() {
    if (planning) return
    const prompt = aiPrompt.value.trim()
    if (!prompt) {
      showError('Describe the edit you want first, for example “vertical clip with a warm look”.')
      aiPrompt.focus()
      return
    }
    const clip = selectedClip()
    if (!clip) return
    if (!clip.libraryId) {
      showError('Plan with AI works on clips from your Video library. A file from this device stays in this browser and has no clip on the server to plan — select a Sable clip on the timeline, or set this one by hand.')
      return
    }
    showError('')
    planning = true
    aiBtn.disabled = true
    aiLabel.textContent = 'Planning…'
    try {
      const body = { prompt, width: clip.videoWidth || 1280, height: clip.videoHeight || 720 }
      if (clip.durationMs !== null) body.durationMs = clip.durationMs
      const reply = await api(`/api/videos/${encodeURIComponent(clip.libraryId)}/edit-plan`, { method: 'POST', body })
      if (closed) return
      const index = selectedIndex()
      const target = state.project.clips[index]
      const plan = clampPlan(reply?.plan, target.durationMs)
      const untouched = plan.trimEndMs === MAX_CLIP_MS && plan.trimStartMs === 0 && target.trimEndMs !== MAX_CLIP_MS
      const nextClip = clampClip({
        ...target,
        trimStartMs: plan.trimStartMs,
        trimEndMs: untouched && target.durationMs !== null ? target.durationMs : plan.trimEndMs,
        filter: plan.filter,
        speed: plan.speed,
      }, target.durationMs)
      // The model has no transition field, so the clip's transition is left as set.
      nextClip.transitionIn = target.transitionIn
      state.project = clampProject({
        ...state.project,
        aspect: plan.aspect, caption: plan.caption, captionPosition: plan.captionPosition, muted: plan.muted,
        clips: state.project.clips.map((entry, position) => (position === index ? nextClip : entry)),
      })
      writeControls()
      const rejected = Array.isArray(reply?.rejected) ? reply.rejected : []
      const who = reply?.modelLabel || reply?.model || 'the model'
      if (rejected.length) {
        toast(`${who} planned the edit; ${rejected.length} value${rejected.length === 1 ? ' was' : 's were'} adjusted to fit the editor.`, 'info')
      } else {
        toast(`${who} planned the edit. Adjust anything and export when ready.`, 'success')
      }
      try { preview.pause() } catch { /* not playing */ }
      seekPreviewToTrimStart()
      paintMeta()
    } catch (error) {
      if (closed) return
      showError(error?.message || 'The edit plan could not be fetched.')
    } finally {
      planning = false
      aiBtn.disabled = false
      aiLabel.textContent = 'Plan with AI'
    }
  }
  aiBtn.addEventListener('click', () => { planWithAi() })
  aiPrompt.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); planWithAi() }
  })

  /* ---- export ---- */
  function exportLabelText() {
    return state.project.clips.length > 1 ? 'Export timeline' : 'Export clip'
  }

  async function doExport() {
    if (exporting) return
    showError('')
    syncFromControls()
    const project = clampProject(state.project)
    state.project = project
    const layout = timelineLayout(project)
    if (project.clips.some((clip) => clip.durationMs === null)) {
      const pending = project.clips.find((clip) => clip.durationMs === null)
      // Selecting the pending clip makes the preview load it so its length is known.
      if (pending && pending.id !== state.selectedClipId) writeControls()
      showError(`“${pending?.name || 'A clip'}” has not finished loading yet. Play or select it so the preview reads its length, then export again.`)
      return
    }
    if (layout.totalMs > MAX_TIMELINE_MS) {
      showError(`This timeline runs ${formatSeconds(layout.totalMs)}, and an export is capped at ${formatSeconds(MAX_TIMELINE_MS)}. Trim or remove a clip and try again.`)
      return
    }
    exporting = true
    exportBtn.disabled = true
    exportLabel.textContent = 'Exporting…'
    try {
      const result = await exportTimeline(project, {
        signal: exportAbort.signal,
        resolveSrc: resolveForExport,
        readAudio: readAudioBytes,
        onProgress: (percent) => { exportLabel.textContent = `Exporting… ${Math.round(percent)}%` },
      })
      if (closed) return
      downloadBlob(result.blob, exportName(item, result.extension, project.clips.length))
      const summary = project.clips.length > 1
        ? `Exported a ${formatSeconds(result.durationMs ?? layout.totalMs)} timeline with ${project.clips.length} clips`
        : `Exported ${formatSeconds(result.durationMs ?? layout.totalMs)}`
      toast(`${summary} as .${result.extension}.${result.warnings.length ? ` ${result.warnings[0]}` : ''}`, result.warnings.length ? 'info' : 'success')
    } catch (error) {
      if (closed || error?.name === 'AbortError') return
      showError(error?.message || 'The timeline could not be exported in this browser.')
    } finally {
      exporting = false
      exportBtn.disabled = false
      exportLabel.textContent = exportLabelText()
    }
  }
  exportBtn.addEventListener('click', () => { doExport() })

  /* ---- open ---- */
  const modal = openModal({
    title: 'Edit clip',
    content,
    footer: [closeBtn, exportBtn],
    onClose: () => {
      closed = true
      exportAbort.abort()
      for (const url of exportUrls) { try { URL.revokeObjectURL(url) } catch { /* already gone */ } }
      onClose?.()
    },
  })
  modal.root.querySelector('.modal')?.classList.add('ve-modal')
  closeBtn.addEventListener('click', () => modal.close())

  const unsupported = exportUnsupportedMessage()
  if (unsupported) {
    exportBtn.disabled = true
    note.textContent = unsupported
  } else {
    note.textContent = 'Export renders the whole timeline in this browser at up to 1280 px on the long side: MP4 (H.264 + AAC) where WebCodecs is available, otherwise the browser recorder (MP4 or WebM). Transitions overlap the two clips they join; the preview plays only the selected clip. Nothing is uploaded or stored on the server.'
  }
  writeControls()
  // The preview is the selected (first) clip: seek it to its trim start once it loads.
  seekPreviewToTrimStart()
  loadLibrary()
  return { close: () => modal.close(), root: modal.root }
}
