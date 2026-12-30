// Self-hosted video generation through ComfyUI (free and open source).
//
// Sable does not host a video model. It sends a workflow to a ComfyUI server the
// operator runs themselves (COMFYUI_URL) and reads the result back. The default
// workflow is the official ComfyUI text-to-video template for Wan 2.1 T2V 1.3B,
// an open-weight model, in ComfyUI's API format. Nothing here calls a paid
// provider and no hosted API key is needed.

export const DEFAULT_NEGATIVE =
  'Overexposure, static, blurred details, subtitles, paintings, pictures, still, overall gray, worst quality, low quality, JPEG compression residue, ugly, mutilated, redundant fingers, poorly painted hands, poorly painted faces, deformed, disfigured, deformed limbs, fused fingers, cluttered background, three legs, a lot of people in the background, upside down'

export const DEFAULT_MODEL_LABEL = 'Wan 2.1 T2V 1.3B'
export const VIDEO_MAX_AGE_MS = 30 * 60 * 1000
export const VIDEO_EXTENSIONS = ['mp4', 'webm', 'mov', 'mkv', 'gif']

// ComfyUI API-format workflow (node id -> { class_type, inputs }). This mirrors
// the official template at Comfy-Org/workflow_templates
// templates/text_to_video_wan.json. Placeholders are filled by buildWorkflow().
export const DEFAULT_WORKFLOW = {
  38: {
    class_type: 'CLIPLoader',
    inputs: { clip_name: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', type: 'wan', device: 'default' },
  },
  39: { class_type: 'VAELoader', inputs: { vae_name: 'wan_2.1_vae.safetensors' } },
  37: {
    class_type: 'UNETLoader',
    inputs: { unet_name: 'wan2.1_t2v_1.3B_fp16.safetensors', weight_dtype: 'default' },
  },
  6: { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}', clip: ['38', 0] } },
  7: { class_type: 'CLIPTextEncode', inputs: { text: '{{NEGATIVE}}', clip: ['38', 0] } },
  40: {
    class_type: 'EmptyHunyuanLatentVideo',
    inputs: { width: 832, height: 480, length: 33, batch_size: 1 },
  },
  48: { class_type: 'ModelSamplingSD3', inputs: { model: ['37', 0], shift: 8 } },
  3: {
    class_type: 'KSampler',
    inputs: {
      model: ['48', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['40', 0],
      seed: '{{SEED}}', steps: 30, cfg: 6, sampler_name: 'uni_pc', scheduler: 'simple', denoise: 1,
    },
  },
  8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['39', 0] } },
  49: { class_type: 'CreateVideo', inputs: { images: ['8', 0], fps: 16 } },
  50: {
    class_type: 'SaveVideo',
    inputs: { video: ['49', 0], filename_prefix: 'video/ComfyUI', format: 'auto' },
  },
}

export class VideoError extends Error {
  constructor(kind, message, extra = {}) {
    super(message)
    this.name = 'VideoError'
    this.kind = kind
    this.extra = extra
  }
}

function parseComfyUrl(raw) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return { url: null, problem: null }
  let parsed
  try {
    parsed = new URL(text)
  } catch {
    return { url: null, problem: 'COMFYUI_URL is not a valid URL.' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { url: null, problem: 'COMFYUI_URL must start with http:// or https://.' }
  }
  if (parsed.username || parsed.password) {
    return { url: null, problem: 'COMFYUI_URL must not contain a username or password. Use COMFYUI_API_TOKEN instead.' }
  }
  if (parsed.search || parsed.hash) {
    return { url: null, problem: 'COMFYUI_URL must not contain a query string or fragment.' }
  }
  return { url: parsed.toString().replace(/\/+$/, ''), problem: null }
}

function validWorkflow(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const nodes = Object.values(value)
  if (!nodes.length) return false
  return nodes.every((node) => node && typeof node === 'object' && !Array.isArray(node)
    && typeof node.class_type === 'string' && node.inputs && typeof node.inputs === 'object' && !Array.isArray(node.inputs))
}

/**
 * Resolve the ComfyUI settings. `url` and `token` are server-only and must
 * never be returned to the browser; use publicVideoConfig() for that.
 */
export function videoConfig(env = {}) {
  const rawUrl = typeof env.COMFYUI_URL === 'string' ? env.COMFYUI_URL.trim() : ''
  const missing = rawUrl ? [] : ['COMFYUI_URL']
  const { url, problem: urlProblem } = parseComfyUrl(rawUrl)
  const token = typeof env.COMFYUI_API_TOKEN === 'string' && env.COMFYUI_API_TOKEN.trim()
    ? env.COMFYUI_API_TOKEN.trim()
    : ''
  const rawModel = typeof env.COMFYUI_VIDEO_MODEL === 'string' ? env.COMFYUI_VIDEO_MODEL.replace(/\s+/g, ' ').trim() : ''
  const model = (rawModel || DEFAULT_MODEL_LABEL).slice(0, 80)

  let workflow = DEFAULT_WORKFLOW
  let customWorkflow = false
  let workflowProblem = null
  const rawWorkflow = typeof env.COMFYUI_VIDEO_WORKFLOW === 'string' ? env.COMFYUI_VIDEO_WORKFLOW.trim() : ''
  if (rawWorkflow) {
    try {
      const parsed = JSON.parse(rawWorkflow)
      if (!validWorkflow(parsed)) throw new Error('not a workflow')
      workflow = parsed
      customWorkflow = true
    } catch {
      workflow = null
      workflowProblem = 'COMFYUI_VIDEO_WORKFLOW is not valid ComfyUI API-format workflow JSON.'
    }
  }

  return {
    configured: missing.length === 0 && !urlProblem && !workflowProblem,
    missing,
    url,
    token,
    model,
    customWorkflow,
    urlProblem,
    workflowProblem,
    workflow,
  }
}

/** The browser-safe part of the video settings. */
export function publicVideoConfig(env = {}) {
  const config = videoConfig(env)
  return {
    configured: config.configured,
    missing: config.missing,
    model: config.model,
    defaultNegative: DEFAULT_NEGATIVE,
    customWorkflow: config.customWorkflow,
    urlProblem: config.urlProblem,
    workflowProblem: config.workflowProblem,
  }
}

/**
 * Fill {{PROMPT}}, {{NEGATIVE}} and {{SEED}} in a workflow. A value that is
 * exactly a placeholder keeps its type, so {{SEED}} becomes a real integer.
 */
export function buildWorkflow(workflow, { prompt, negative, seed }) {
  const values = { PROMPT: prompt, NEGATIVE: negative, SEED: seed }
  const fill = (node) => {
    if (typeof node === 'string') {
      if (node === '{{PROMPT}}') return prompt
      if (node === '{{NEGATIVE}}') return negative
      if (node === '{{SEED}}') return seed
      return node.replace(/\{\{(PROMPT|NEGATIVE|SEED)\}\}/g, (_, key) => String(values[key]))
    }
    if (Array.isArray(node)) return node.map(fill)
    if (node && typeof node === 'object') {
      const out = {}
      for (const [key, value] of Object.entries(node)) out[key] = fill(value)
      return out
    }
    return node
  }
  return fill(workflow)
}

function authHeaders(config, headers = {}) {
  const out = { ...headers }
  if (config.token) out.Authorization = `Bearer ${config.token}`
  return out
}

async function comfyFetch(config, path, { method = 'GET', headers = {}, body, timeoutMs = 20_000 } = {}) {
  const init = { method, headers: authHeaders(config, { Accept: 'application/json', ...headers }) }
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  if (timeoutMs) {
    try { init.signal = AbortSignal.timeout(timeoutMs) } catch { /* runtime without AbortSignal.timeout */ }
  }
  try {
    return await fetch(`${config.url}${path}`, init)
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError'
    throw new VideoError(
      'unreachable',
      timedOut
        ? 'The ComfyUI server did not answer in time. Check that it is running and not overloaded.'
        : 'Could not reach the ComfyUI server. Check that COMFYUI_URL is running and reachable from this Worker.',
    )
  }
}

function cleanText(value, max) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, max)
}

/** Pull a short, plain message out of ComfyUI's error reply (never raw HTML). */
function workflowProblemFrom(data, status) {
  if (data && typeof data === 'object') {
    const error = data.error
    let text = ''
    if (typeof error === 'string') text = cleanText(error, 220)
    else if (error && typeof error === 'object') {
      text = [cleanText(error.message, 180), cleanText(error.details, 120)].filter(Boolean).join(' — ')
    }
    if (!text && data.node_errors && typeof data.node_errors === 'object') {
      for (const node of Object.values(data.node_errors)) {
        const first = node && Array.isArray(node.errors) ? node.errors[0] : null
        if (first) {
          text = [cleanText(first.message, 180), cleanText(first.details, 120)].filter(Boolean).join(' — ')
          if (text) break
        }
      }
    }
    if (text) return `ComfyUI rejected the workflow: ${text.slice(0, 280)}`
  }
  return `ComfyUI rejected the workflow (HTTP ${status}). Check that the workflow’s models are installed on the ComfyUI server.`
}

function refusedError() {
  return new VideoError('refused', 'ComfyUI refused the request. Check COMFYUI_API_TOKEN on the server.')
}

/** Queue a workflow on ComfyUI. Returns the ComfyUI prompt id. */
export async function submitWorkflow(config, { prompt, negative, seed }) {
  const workflow = buildWorkflow(config.workflow, { prompt, negative, seed })
  const response = await comfyFetch(config, '/prompt', {
    method: 'POST',
    body: { prompt: workflow, client_id: `sable-${crypto.randomUUID()}` },
  })
  let data = null
  try { data = await response.json() } catch { data = null }
  if (response.status === 401 || response.status === 403) throw refusedError()
  if (!response.ok) throw new VideoError('workflow_error', workflowProblemFrom(data, response.status))
  const promptId = data && typeof data.prompt_id === 'string' ? data.prompt_id : ''
  if (!promptId) {
    throw new VideoError('workflow_error', 'ComfyUI accepted the request but did not return a job id.')
  }
  return promptId
}

/** Read one job's history entry from ComfyUI. */
export async function fetchHistory(config, promptId) {
  const response = await comfyFetch(config, `/history/${encodeURIComponent(promptId)}`)
  if (response.status === 401 || response.status === 403) throw refusedError()
  if (!response.ok) {
    throw new VideoError('upstream', `ComfyUI could not report on this video (HTTP ${response.status}).`)
  }
  let data
  try { data = await response.json() } catch {
    throw new VideoError('upstream', 'ComfyUI returned an unreadable history reply.')
  }
  return data
}

export function extensionOf(filename) {
  const clean = String(filename || '').split(/[\\/]/).pop() || ''
  const dot = clean.lastIndexOf('.')
  return dot > 0 ? clean.slice(dot + 1).toLowerCase() : ''
}

export function videoMime(filename) {
  switch (extensionOf(filename)) {
    case 'mp4': return 'video/mp4'
    case 'webm': return 'video/webm'
    case 'mov': return 'video/quicktime'
    case 'mkv': return 'video/x-matroska'
    case 'gif': return 'image/gif'
    default: return 'application/octet-stream'
  }
}

function executionError(messages) {
  if (!Array.isArray(messages)) return ''
  for (const entry of messages) {
    if (!Array.isArray(entry)) continue
    const [event, data] = entry
    if (event !== 'execution_error' || !data || typeof data !== 'object') continue
    const text = cleanText(data.exception_message, 220) || cleanText(data.message, 220)
    if (text) return `ComfyUI could not finish this video: ${text}`
  }
  return ''
}

/**
 * Interpret one history reply:
 *   { state: 'pending' }
 *   { state: 'succeeded', file: { filename, subfolder, type, ext } }
 *   { state: 'failed', error }
 * Only files of type "output" are accepted, so Sable never proxies ComfyUI's
 * input or temp folders.
 */
export function parseHistory(history, promptId) {
  const entry = history && typeof history === 'object' ? history[promptId] : null
  if (!entry || typeof entry !== 'object') return { state: 'pending' }
  const status = entry.status && typeof entry.status === 'object' ? entry.status : {}
  const statusStr = typeof status.status_str === 'string' ? status.status_str : ''
  if (statusStr === 'error') {
    return { state: 'failed', error: executionError(status.messages) || 'ComfyUI could not finish this video.' }
  }

  const outputs = entry.outputs && typeof entry.outputs === 'object' ? entry.outputs : {}
  let found = null
  const consider = (list) => {
    if (found || !Array.isArray(list)) return
    for (const item of list) {
      if (!item || typeof item.filename !== 'string') continue
      const fileType = typeof item.type === 'string' && item.type ? item.type : 'output'
      if (fileType !== 'output') continue
      const ext = extensionOf(item.filename)
      if (!VIDEO_EXTENSIONS.includes(ext)) continue
      found = {
        filename: item.filename,
        subfolder: typeof item.subfolder === 'string' ? item.subfolder : '',
        type: 'output',
        ext,
      }
      return
    }
  }
  for (const output of Object.values(outputs)) {
    if (!output || typeof output !== 'object') continue
    consider(output.videos)
    consider(output.gifs)
    consider(output.images)
  }
  if (found) return { state: 'succeeded', file: found }
  if (statusStr === 'success' || status.completed === true) {
    return { state: 'failed', error: 'ComfyUI finished, but no video file was found in its output.' }
  }
  return { state: 'pending' }
}

/** Stream a finished video from ComfyUI's /view endpoint, passing Range through. */
export async function fetchVideoFile(config, file, { range } = {}) {
  const params = new URLSearchParams({
    filename: file.filename,
    subfolder: typeof file.subfolder === 'string' ? file.subfolder : '',
    type: 'output',
  })
  const headers = authHeaders(config, { Accept: 'video/*,image/gif;q=0.9,*/*;q=0.5' })
  const rangeHeader = typeof range === 'string' && /^bytes=\d*-\d*$/.test(range.trim()) ? range.trim() : ''
  if (rangeHeader) headers.Range = rangeHeader
  let response
  try {
    response = await fetch(`${config.url}/view?${params.toString()}`, { method: 'GET', headers })
  } catch {
    throw new VideoError('unreachable', 'Could not reach the ComfyUI server to fetch this video.')
  }
  if (response.status === 401 || response.status === 403) throw refusedError()
  if (response.status === 404 || response.status === 410) {
    throw new VideoError('file_gone', 'That video file is no longer on the ComfyUI server. It may have been moved or deleted there.')
  }
  if (response.status !== 200 && response.status !== 206) {
    try { await response.body?.cancel?.() } catch { /* nothing to release */ }
    throw new VideoError('upstream', `ComfyUI could not return the video file (HTTP ${response.status}).`)
  }
  return response
}
