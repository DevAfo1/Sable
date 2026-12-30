// Video generation: user-started jobs sent to an operator-run ComfyUI server.
//
// Every route is scoped to the signed-in account. Sable stores the prompt,
// negative prompt, seed, model label, job id and the finished file's name —
// not the video bytes, which stay on the ComfyUI server and are streamed
// through /api/videos/:id/file for their owner only.
import { ApiError, clientIp, json, readJson } from '../lib/http.js'
import { audit, enforceRateLimit, uuid } from '../lib/db.js'
import { requireUser } from '../lib/security.js'
import {
  DEFAULT_NEGATIVE, VIDEO_MAX_AGE_MS, VideoError, fetchHistory, fetchVideoFile, parseHistory,
  publicVideoConfig, submitWorkflow, videoConfig, videoMime,
} from '../lib/video.js'
import {
  EDIT_MAX_CLIP_MS, EDIT_MIN_CLIP_MS, EditPlanError, requestEditPlan,
} from '../lib/video-edit.js'

const ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/
const MAX_PROMPT_CHARS = 1500
const MAX_NEGATIVE_CHARS = 1000
const MAX_SEED = 4294967295
const CREATE_LIMIT = 5
const CREATE_WINDOW_SECONDS = 600
const MAX_EDIT_PROMPT_CHARS = 500
const EDIT_LIMIT = 20
const EDIT_WINDOW_SECONDS = 600

function parseEditBody(body) {
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
  if (!prompt) throw new ApiError(400, 'Describe the edit you want.', { code: 'invalid_prompt' })
  if (prompt.length > MAX_EDIT_PROMPT_CHARS) {
    throw new ApiError(400, `Keep the edit request to ${MAX_EDIT_PROMPT_CHARS} characters or fewer.`, { code: 'invalid_prompt' })
  }
  const { width, height } = body
  const sizeOk = (value) => Number.isInteger(value) && value >= 16 && value <= 8192
  let durationMs
  if (body.durationMs !== undefined && body.durationMs !== null) {
    if (!Number.isFinite(body.durationMs) || body.durationMs < EDIT_MIN_CLIP_MS || body.durationMs > EDIT_MAX_CLIP_MS) {
      throw new ApiError(400, 'The clip duration must be between 0.5 and 120 seconds.', { code: 'invalid_clip' })
    }
    durationMs = Math.round(body.durationMs)
  }
  if (!sizeOk(width) || !sizeOk(height)) {
    throw new ApiError(400, 'The clip size must be whole pixels between 16 and 8192.', { code: 'invalid_clip' })
  }
  return { prompt, durationMs, width, height }
}

function mapVideo(row) {
  return {
    id: row.id,
    prompt: row.prompt,
    negativePrompt: row.negative_prompt || '',
    seed: row.seed,
    model: row.model,
    backend: row.backend,
    status: row.status,
    error: row.error || null,
    filename: row.filename || null,
    mime: row.mime || null,
    fileUrl: row.status === 'succeeded' && row.filename ? `/api/videos/${encodeURIComponent(row.id)}/file` : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at ?? null,
  }
}

function toApiError(error) {
  if (error instanceof ApiError) return error
  if (!(error instanceof VideoError)) return error
  switch (error.kind) {
    case 'unreachable':
      return new ApiError(502, error.message, { code: 'unreachable' })
    case 'refused':
      return new ApiError(502, error.message, { code: 'refused' })
    case 'workflow_error':
      return new ApiError(502, error.message, { code: 'workflow_error' })
    case 'file_gone':
      return new ApiError(404, error.message, { code: 'file_gone' })
    default:
      return new ApiError(502, error.message || 'The ComfyUI server returned an unexpected reply.', { code: 'upstream' })
  }
}

/** Settings that are actually usable, or an honest 503 naming what is wrong. */
function usableConfig(env) {
  const config = videoConfig(env)
  if (config.configured) return config
  const extra = { code: 'not_configured', missing: config.missing }
  let message = 'Video generation is not set up on this deployment. The operator needs to set COMFYUI_URL.'
  if (config.urlProblem) {
    extra.urlProblem = config.urlProblem
    message = `Video generation is not set up correctly: ${config.urlProblem}`
  } else if (config.workflowProblem) {
    extra.workflowProblem = config.workflowProblem
    message = `Video generation is not set up correctly: ${config.workflowProblem}`
  }
  throw new ApiError(503, message, extra)
}

function randomSeed() {
  return crypto.getRandomValues(new Uint32Array(1))[0]
}

function parseCreateBody(body) {
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
  if (!prompt) throw new ApiError(400, 'Write a prompt for the video.', { code: 'invalid_prompt' })
  if (prompt.length > MAX_PROMPT_CHARS) {
    throw new ApiError(400, 'Keep the prompt to 1,500 characters or fewer.', { code: 'invalid_prompt' })
  }

  let negative
  if (body.negativePrompt === undefined || body.negativePrompt === null) {
    negative = DEFAULT_NEGATIVE
  } else if (typeof body.negativePrompt !== 'string') {
    throw new ApiError(400, 'The negative prompt must be text.', { code: 'invalid_negative' })
  } else {
    negative = body.negativePrompt.trim()
    if (negative.length > MAX_NEGATIVE_CHARS) {
      throw new ApiError(400, 'Keep the negative prompt to 1,000 characters or fewer.', { code: 'invalid_negative' })
    }
  }

  let seed
  if (body.seed === undefined || body.seed === null || body.seed === '') {
    seed = randomSeed()
  } else {
    const value = typeof body.seed === 'number'
      ? body.seed
      : (typeof body.seed === 'string' && /^\d+$/.test(body.seed.trim()) ? Number(body.seed.trim()) : NaN)
    if (!Number.isInteger(value) || value < 0 || value > MAX_SEED) {
      throw new ApiError(400, 'The seed must be a whole number from 0 to 4294967295, or left empty for a random one.', { code: 'invalid_seed' })
    }
    seed = value
  }
  return { prompt, negative, seed }
}

async function ownVideo(env, id, userId) {
  if (!ID_PATTERN.test(id)) return null
  return env.DB.prepare('SELECT * FROM videos WHERE id = ? AND user_id = ?').bind(id, userId).first() || null
}

async function markFailed(env, row, message, now) {
  const error = String(message || 'ComfyUI could not finish this video.').replace(/\s+/g, ' ').trim().slice(0, 300)
  await env.DB.prepare(
    `UPDATE videos SET status = 'failed', error = ?, updated_at = ?, finished_at = ?
      WHERE id = ? AND user_id = ? AND status = 'processing'`,
  ).bind(error, now, now, row.id, row.user_id).run()
  return env.DB.prepare('SELECT * FROM videos WHERE id = ? AND user_id = ?').bind(row.id, row.user_id).first() || row
}

/**
 * Ask ComfyUI about one processing job and record the outcome. Any upstream
 * problem is swallowed here so a flaky poll never fails the job; the 30-minute
 * timeout and the next poll still settle it.
 */
async function refreshVideo(env, row) {
  const now = Date.now()
  if (now - row.created_at > VIDEO_MAX_AGE_MS) {
    return markFailed(env, row, 'ComfyUI did not finish this video within 30 minutes. It may still be running on the ComfyUI server; remove it here and try again.', now)
  }
  const config = videoConfig(env)
  if (!config.configured) return row
  let history
  try {
    history = await fetchHistory(config, row.provider_job_id)
  } catch {
    return row
  }
  const result = parseHistory(history, row.provider_job_id)
  if (result.state === 'pending') return row
  if (result.state === 'failed') return markFailed(env, row, result.error, now)

  const { file } = result
  const mime = videoMime(file.filename)
  await env.DB.prepare(
    `UPDATE videos
        SET status = 'succeeded', filename = ?, subfolder = ?, file_type = 'output', mime = ?,
            error = NULL, updated_at = ?, finished_at = ?
      WHERE id = ? AND user_id = ? AND status = 'processing'`,
  ).bind(file.filename, file.subfolder, mime, now, now, row.id, row.user_id).run()
  return env.DB.prepare('SELECT * FROM videos WHERE id = ? AND user_id = ?').bind(row.id, row.user_id).first() || row
}

export function registerVideoRoutes(router) {
  router.get('/api/videos', async (ctx) => {
    const user = await requireUser(ctx)
    const { results } = await ctx.env.DB.prepare(
      'SELECT * FROM videos WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 50',
    ).bind(user.id).all()
    return json({ videos: results.map(mapVideo), video: publicVideoConfig(ctx.env) })
  })

  router.post('/api/videos', async (ctx) => {
    const user = await requireUser(ctx)
    const body = await readJson(ctx.request, 8_000)
    const { prompt, negative, seed } = parseCreateBody(body)
    const config = usableConfig(ctx.env)

    const busy = await ctx.env.DB.prepare(
      "SELECT id FROM videos WHERE user_id = ? AND status = 'processing' LIMIT 1",
    ).bind(user.id).first()
    if (busy) {
      throw new ApiError(409, 'You already have a video generating. Wait for it to finish, or remove it from the list before starting another.', { code: 'busy', videoId: busy.id })
    }
    await enforceRateLimit(
      ctx.env, `video:create:${user.id}`, CREATE_LIMIT, CREATE_WINDOW_SECONDS,
      'You have started five videos in the last ten minutes. Try again in a few minutes.',
    )

    let jobId
    try {
      jobId = await submitWorkflow(config, { prompt, negative, seed })
    } catch (error) {
      throw toApiError(error)
    }

    const id = uuid()
    const now = Date.now()
    await ctx.env.DB.prepare(
      `INSERT INTO videos (id, user_id, prompt, negative_prompt, seed, model, backend, status, provider_job_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'comfyui', 'processing', ?, ?, ?)`,
    ).bind(id, user.id, prompt, negative, seed, config.model, jobId, now, now).run()
    await audit(ctx.env, {
      userId: user.id, action: 'video.create', detail: `${config.model}, seed ${seed}`, ip: clientIp(ctx.request),
    })
    const row = await envRow(ctx.env, id, user.id)
    return json({ video: mapVideo(row) }, 202)
  })

  // Ask the connected model for an edit plan. Only the request, the duration
  // and the frame size are sent — the video bytes never leave the browser,
  // and the browser renders the plan locally with canvas + MediaRecorder.
  router.post('/api/videos/:id/edit-plan', async (ctx) => {
    const user = await requireUser(ctx)
    const row = await ownVideo(ctx.env, ctx.params.id, user.id)
    if (!row) throw new ApiError(404, 'That video does not exist.')
    const body = await readJson(ctx.request, 4_000)
    const clip = parseEditBody(body)
    if (row.status !== 'succeeded' || !row.filename) {
      throw new ApiError(409, row.status === 'processing' ? 'Wait for this video to finish generating before editing it.' : 'This video has no file to edit.', { code: 'not_ready' })
    }
    await enforceRateLimit(
      ctx.env, `video:edit:${user.id}`, EDIT_LIMIT, EDIT_WINDOW_SECONDS,
      'You have planned twenty edits in the last ten minutes. Try again in a few minutes.',
    )
    let result
    try {
      result = await requestEditPlan(ctx.env, clip, ctx.request.signal)
    } catch (error) {
      if (error instanceof EditPlanError) {
        if (error.kind === 'no_provider') {
          throw new ApiError(503, error.message, { code: 'no_provider', missing: error.extra.missing })
        }
        if (error.kind === 'invalid_plan') {
          throw new ApiError(502, error.message, { code: 'invalid_plan' })
        }
        throw new ApiError(502, error.message, { code: 'upstream_failed' })
      }
      throw error
    }
    await audit(ctx.env, {
      userId: user.id, action: 'video.edit_plan', detail: result.model, ip: clientIp(ctx.request),
    })
    return json(result)
  })

  router.get('/api/videos/:id', async (ctx) => {
    const user = await requireUser(ctx)
    let row = await ownVideo(ctx.env, ctx.params.id, user.id)
    if (!row) throw new ApiError(404, 'That video does not exist.')
    if (row.status === 'processing') {
      try {
        row = await refreshVideo(ctx.env, row)
      } catch (error) {
        console.error('video refresh failed', error)
      }
    }
    return json({ video: mapVideo(row) })
  })

  router.get('/api/videos/:id/file', async (ctx) => {
    const user = await requireUser(ctx)
    const row = await ownVideo(ctx.env, ctx.params.id, user.id)
    if (!row) throw new ApiError(404, 'That video does not exist.')
    if (row.status !== 'succeeded' || !row.filename) {
      throw new ApiError(409, row.status === 'processing' ? 'This video is still generating.' : 'This video has no file to play.', { code: 'not_ready' })
    }
    const config = usableConfig(ctx.env)
    let upstream
    try {
      upstream = await fetchVideoFile(
        config,
        { filename: row.filename, subfolder: row.subfolder || '' },
        { range: ctx.request.headers.get('Range') || '' },
      )
    } catch (error) {
      throw toApiError(error)
    }
    const headers = new Headers({
      'Content-Type': videoMime(row.filename),
      'Cache-Control': 'private, no-store',
      'Accept-Ranges': 'bytes',
      'Content-Disposition': `inline; filename="${String(row.filename).replace(/["\\\r\n]/g, '_').slice(0, 120)}"`,
    })
    const length = upstream.headers.get('Content-Length')
    const range = upstream.headers.get('Content-Range')
    if (length) headers.set('Content-Length', length)
    if (range) headers.set('Content-Range', range)
    return new Response(ctx.request.method === 'HEAD' ? null : upstream.body, {
      status: upstream.status === 206 ? 206 : 200,
      headers,
    })
  })

  router.delete('/api/videos/:id', async (ctx) => {
    const user = await requireUser(ctx)
    const row = await ownVideo(ctx.env, ctx.params.id, user.id)
    if (!row) throw new ApiError(404, 'That video does not exist.')
    await ctx.env.DB.prepare('DELETE FROM videos WHERE id = ? AND user_id = ?').bind(row.id, user.id).run()
    await audit(ctx.env, {
      userId: user.id, action: 'video.delete', detail: `${row.model}, seed ${row.seed}`, ip: clientIp(ctx.request),
    })
    return json({ ok: true })
  })
}

function envRow(env, id, userId) {
  return env.DB.prepare('SELECT * FROM videos WHERE id = ? AND user_id = ?').bind(id, userId).first()
}
