// Canonical Sable video project schema and validation.
export const SCHEMA_VERSION = 'sable-video/1.0'

const ASPECTS = new Set(['9:16', '1:1', '16:9'])
const MEDIA_SOURCES = new Set(['pixabay', 'upload', 'comfyui'])
const STATUSES = new Set(['draft', 'ready', 'exported'])

const DEFAULTS = {
  aspectRatio: '16:9',
  width: 1920,
  height: 1080,
  frameRate: 30,
  durationSeconds: 30,
}

function resolutionFor(aspect) {
  if (aspect === '9:16') return { width: 1080, height: 1920 }
  if (aspect === '1:1') return { width: 1080, height: 1080 }
  return { width: 1920, height: 1080 }
}

function isString(value) {
  return typeof value === 'string'
}

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

export function validateVideoProject(input) {
  const errors = []
  const data = input && typeof input === 'object' ? input : {}
  const title = isString(data.title) ? data.title.trim() : ''
  if (!title) errors.push('title is required')
  if (title.length > 120) errors.push('title must be 120 characters or fewer')

  const aspectRatio = ASPECTS.has(data.aspectRatio) ? data.aspectRatio : DEFAULTS.aspectRatio
  const resolved = resolutionFor(aspectRatio)
  const width = isNumber(data.width) ? Math.round(data.width) : resolved.width
  const height = isNumber(data.height) ? Math.round(data.height) : resolved.height
  const frameRate = isNumber(data.frameRate) ? Math.round(data.frameRate) : DEFAULTS.frameRate
  const durationSeconds = isNumber(data.durationSeconds) ? Math.round(data.durationSeconds) : DEFAULTS.durationSeconds

  if (width < 16 || height < 16) errors.push('resolution must be at least 16 pixels')
  if (width > 7680 || height > 7680) errors.push('resolution must be 7680 pixels or fewer')
  if (frameRate < 1 || frameRate > 120) errors.push('frameRate must be between 1 and 120')
  if (durationSeconds < 1 || durationSeconds > 3600) errors.push('durationSeconds must be between 1 and 3600')

  const status = STATUSES.has(data.status) ? data.status : 'draft'

  const media = Array.isArray(data.media) ? data.media : []
  const normalizedMedia = []
  for (const item of media) {
    if (!item || typeof item !== 'object') {
      errors.push('media entries must be objects')
      continue
    }
    const mediaId = isString(item.mediaId) ? item.mediaId.trim() : ''
    const source = MEDIA_SOURCES.has(item.source) ? item.source : ''
    const url = isString(item.url) ? item.url.trim() : ''
    const name = isString(item.name) ? item.name.trim() : ''
    if (!mediaId || !source || !url || !name) {
      errors.push('media entries need mediaId, source, url and name')
      continue
    }
    try {
      const parsed = new URL(url)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('bad protocol')
    } catch {
      errors.push(`media ${mediaId} has an invalid url`)
      continue
    }
    normalizedMedia.push({
      mediaId,
      source,
      url,
      name,
      attribution: isString(item.attribution) ? item.attribution.trim() : '',
      license: isString(item.license) ? item.license.trim() : '',
    })
  }

  const scenes = Array.isArray(data.scenes) ? data.scenes : []
  const normalizedScenes = []
  for (const item of scenes) {
    if (!item || typeof item !== 'object') {
      errors.push('scene entries must be objects')
      continue
    }
    const sceneId = isString(item.sceneId) ? item.sceneId.trim() : ''
    if (!sceneId) {
      errors.push('scene entries need sceneId')
      continue
    }
    const startSeconds = isNumber(item.startSeconds) ? item.startSeconds : 0
    const endSeconds = isNumber(item.endSeconds) ? item.endSeconds : startSeconds + 1
    if (endSeconds <= startSeconds) {
      errors.push(`scene ${sceneId} must end after it starts`)
      continue
    }
    normalizedScenes.push({
      sceneId,
      startSeconds,
      endSeconds,
      mediaId: isString(item.mediaId) ? item.mediaId.trim() : '',
      caption: isString(item.caption) ? item.caption.trim().slice(0, 200) : '',
    })
  }

  const normalizedCaptions = []
  for (const item of Array.isArray(data.captions) ? data.captions : []) {
    if (!item || typeof item !== 'object') continue
    const text = isString(item.text) ? item.text.trim() : ''
    if (!text) continue
    const startSeconds = isNumber(item.startSeconds) ? item.startSeconds : 0
    const endSeconds = isNumber(item.endSeconds) ? item.endSeconds : startSeconds + 1
    if (endSeconds <= startSeconds) continue
    normalizedCaptions.push({
      sceneId: isString(item.sceneId) ? item.sceneId.trim() : '',
      text: text.slice(0, 200),
      startSeconds,
      endSeconds,
    })
  }

  const normalizedTransitions = []
  for (const item of Array.isArray(data.transitions) ? data.transitions : []) {
    if (!item || typeof item !== 'object') continue
    const from = isString(item.from) ? item.from.trim() : ''
    const to = isString(item.to) ? item.to.trim() : ''
    const type = isString(item.type) ? item.type.trim() : ''
    const durationSeconds = isNumber(item.durationSeconds) ? item.durationSeconds : 0
    if (!from || !to || !type || durationSeconds <= 0) continue
    normalizedTransitions.push({ from, to, type, durationSeconds })
  }

  const value = {
    schemaVersion: SCHEMA_VERSION,
    title,
    objective: isString(data.objective) ? data.objective.trim().slice(0, 500) : '',
    audience: isString(data.audience) ? data.audience.trim().slice(0, 200) : '',
    aspectRatio,
    width,
    height,
    frameRate,
    durationSeconds,
    script: isString(data.script) ? data.script.slice(0, 50000) : '',
    storyboard: Array.isArray(data.storyboard) ? data.storyboard : [],
    scenes: normalizedScenes,
    media: normalizedMedia,
    narration: data.narration && typeof data.narration === 'object' ? data.narration : null,
    captions: normalizedCaptions,
    audio: data.audio && typeof data.audio === 'object' ? data.audio : null,
    transitions: normalizedTransitions,
    brand: data.brand && typeof data.brand === 'object' ? data.brand : null,
    status,
  }

  return { value, errors }
}