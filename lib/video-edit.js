// AI edit plans for Sable's browser video editor.
//
// The connected model never touches the video. It only chooses from a fixed
// set of edit options (trim window, aspect ratio, look, caption, caption
// position, speed, mute) which Sable validates and clamps into a plan the
// browser renders with canvas + MediaRecorder. When no provider is configured
// the request is refused with a plain message naming what is missing — there
// is no local or canned "AI" plan.
import { MODELS, UpstreamError, listAvailable, openUpstream, requirementFor } from './ai.js'

export const EDIT_FILTERS = ['none', 'warm', 'cool', 'mono', 'vivid', 'film']
export const EDIT_ASPECTS = ['original', '16:9', '1:1', '9:16', '4:5']
export const EDIT_POSITIONS = ['top', 'middle', 'bottom']
export const EDIT_MAX_CAPTION = 120
export const EDIT_MIN_CLIP_MS = 500
export const EDIT_MAX_CLIP_MS = 120_000
export const EDIT_MIN_TRIM_MS = 100
export const EDIT_MIN_SPEED = 0.25
export const EDIT_MAX_SPEED = 4
export const EDIT_MAX_REPLY_CHARS = 6000

/** Every server setting that can make a model provider available. */
export const PROVIDER_ENV_NAMES = [...new Set(
  MODELS.flatMap((entry) => [entry.baseUrlEnv, entry.envKey]).filter(Boolean),
)]

export const EDIT_PLAN_SYSTEM_PROMPT = `You are the edit planner for Sable's video editor. You never write code, scripts or prose.
Reply with ONE JSON object and nothing else. Use only these keys:
- "trimStartMs": whole number of milliseconds from the start of the clip to keep from (0 or more)
- "trimEndMs": whole number of milliseconds at which the kept part ends (at most the clip duration, greater than trimStartMs)
- "aspect": one of "original", "16:9", "1:1", "9:16", "4:5"
- "filter": one of "none", "warm", "cool", "mono", "vivid", "film"
- "caption": plain text shown over the kept part for its whole length, at most 120 characters, or "" for no caption
- "captionPosition": one of "top", "middle", "bottom"
- "speed": a number from 0.25 to 4 (1 is normal speed)
- "muted": true or false
Pick sensible values for the request. If the request asks for something this editor cannot do (new footage, voice, music, cuts between scenes), leave those keys at their defaults and still answer with the JSON object.`

export class EditPlanError extends Error {
  constructor(kind, message, extra = {}) {
    super(message)
    this.name = 'EditPlanError'
    this.kind = kind
    this.extra = extra
  }
}

const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value)
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

function pickOption(value, allowed, fallback, key, rejected) {
  if (value === undefined) return fallback
  if (typeof value === 'string' && allowed.includes(value)) return value
  rejected.push(key)
  return fallback
}

/** Pull the first JSON object out of a model reply (bare or fenced). */
export function extractJsonObject(text) {
  const raw = String(text ?? '').replace(/```(?:json)?/gi, ' ').trim()
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  try {
    const value = JSON.parse(raw.slice(start, end + 1))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

/**
 * Turn whatever the model returned into a safe edit plan for one clip.
 * Unusable values fall back to the editor defaults and are listed in
 * `rejected`; the plan is always usable.
 */
export function normaliseEditPlan(raw, { durationMs } = {}) {
  const duration = clamp(
    Math.round(isFiniteNumber(durationMs) ? durationMs : EDIT_MAX_CLIP_MS),
    EDIT_MIN_CLIP_MS, EDIT_MAX_CLIP_MS,
  )
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const rejected = []

  let trimStartMs = 0
  if (value.trimStartMs !== undefined) {
    if (isFiniteNumber(value.trimStartMs)) {
      trimStartMs = clamp(Math.round(value.trimStartMs), 0, duration - EDIT_MIN_TRIM_MS)
    } else rejected.push('trimStartMs')
  }
  let trimEndMs = duration
  if (value.trimEndMs !== undefined) {
    if (isFiniteNumber(value.trimEndMs)) trimEndMs = clamp(Math.round(value.trimEndMs), 0, duration)
    else rejected.push('trimEndMs')
  }
  if (trimEndMs - trimStartMs < EDIT_MIN_TRIM_MS) {
    // An unusable window falls back to the whole clip rather than an empty one.
    trimStartMs = 0
    trimEndMs = duration
    rejected.push('trimWindow')
  }

  const aspect = pickOption(value.aspect, EDIT_ASPECTS, 'original', 'aspect', rejected)
  const filter = pickOption(value.filter, EDIT_FILTERS, 'none', 'filter', rejected)
  const captionPosition = pickOption(value.captionPosition, EDIT_POSITIONS, 'bottom', 'captionPosition', rejected)

  let caption = ''
  if (value.caption !== undefined) {
    if (typeof value.caption === 'string') {
      caption = value.caption.replace(/\s+/g, ' ').trim().slice(0, EDIT_MAX_CAPTION)
    } else rejected.push('caption')
  }

  let speed = 1
  if (value.speed !== undefined) {
    if (isFiniteNumber(value.speed) && value.speed > 0) {
      speed = Math.round(clamp(value.speed, EDIT_MIN_SPEED, EDIT_MAX_SPEED) * 100) / 100
    } else rejected.push('speed')
  }

  let muted = false
  if (value.muted !== undefined) {
    if (typeof value.muted === 'boolean') muted = value.muted
    else rejected.push('muted')
  }

  return {
    plan: { trimStartMs, trimEndMs, aspect, filter, caption, captionPosition, speed, muted },
    rejected,
  }
}

/** Parse a model reply into a validated plan; throws EditPlanError('invalid_plan'). */
export function parseEditPlan(text, { durationMs } = {}) {
  const parsed = extractJsonObject(text)
  if (!parsed) {
    throw new EditPlanError('invalid_plan', 'The model did not reply with an edit plan. Try again, or set the edit controls yourself.')
  }
  return normaliseEditPlan(parsed, { durationMs })
}

export function missingProviderMessage() {
  return `Editing with AI needs a connected model provider. The operator needs to set all required server settings for one provider: ${MODELS.map((entry) => requirementFor(entry)).join('; ')}.`
}

/**
 * Ask the first available text provider for an edit plan. The video itself is
 * never sent — only the request, the clip duration and the frame size.
 */
export async function requestEditPlan(env, { prompt, durationMs, width, height }, signal) {
  const available = listAvailable(env)
  if (!available.length) {
    throw new EditPlanError('no_provider', missingProviderMessage(), { missing: PROVIDER_ENV_NAMES })
  }
  const entry = available[0]
  const durationLine = isFiniteNumber(durationMs) ? `${Math.round(durationMs)} ms` : 'not reported yet (keep the edit modest; the browser clamps it to the real clip)'
  const messages = [
    { role: 'system', content: EDIT_PLAN_SYSTEM_PROMPT },
    {
      role: 'user',
      content: `Clip duration: ${durationLine}. Frame size: ${width}x${height}.\nRequest: ${prompt}`,
    },
  ]
  let opened = null
  try {
    opened = await openUpstream(entry, env, messages, signal)
    let text = ''
    for await (const delta of opened.deltas()) {
      text += delta
      if (text.length >= EDIT_MAX_REPLY_CHARS) break
    }
    const { plan, rejected } = parseEditPlan(text.slice(0, EDIT_MAX_REPLY_CHARS), { durationMs })
    return { plan, rejected, model: entry.id, modelLabel: entry.label }
  } catch (error) {
    if (error instanceof EditPlanError) throw error
    if (signal?.aborted) throw error
    if (error instanceof UpstreamError) {
      throw new EditPlanError('upstream', `${entry.providerName} could not plan the edit: ${error.message}`, { status: error.status })
    }
    throw new EditPlanError('upstream', `${entry.providerName} could not be reached to plan the edit.`)
  } finally {
    opened?.cleanup?.()
  }
}
