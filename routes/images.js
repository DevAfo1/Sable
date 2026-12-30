// Image generation through OpenAI's Images API (DALL-E 3).
//
// Sable stores no image bytes: the generated image is returned to the browser
// as a data URL and the operator's OpenAI key is the only server setting needed.
import { ApiError, clientIp, json, readJson } from '../lib/http.js'
import { audit, enforceRateLimit } from '../lib/db.js'
import { requireUser } from '../lib/security.js'

const OPENAI_IMAGES_URL = 'https://api.openai.com/v1/images/generations'
const MAX_PROMPT_CHARS = 2000
const CREATE_LIMIT = 10
const CREATE_WINDOW_SECONDS = 600
const ALLOWED_SIZES = new Set(['1024x1024', '1024x1792', '1792x1024'])
const ALLOWED_QUALITIES = new Set(['standard', 'hd'])

function parseBody(body) {
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
  if (!prompt) throw new ApiError(400, 'Write a prompt for the image.', { code: 'invalid_prompt' })
  if (prompt.length > MAX_PROMPT_CHARS) {
    throw new ApiError(400, `Keep the prompt to ${MAX_PROMPT_CHARS} characters or fewer.`, { code: 'invalid_prompt' })
  }
  const size = ALLOWED_SIZES.has(body.size) ? body.size : '1024x1024'
  const quality = ALLOWED_QUALITIES.has(body.quality) ? body.quality : 'standard'
  return { prompt, size, quality }
}

export function registerImageRoutes(router) {
  router.post('/api/images', async (ctx) => {
    const user = await requireUser(ctx)
    const body = await readJson(ctx.request, 8_000)
    const { prompt, size, quality } = parseBody(body)

    if (!ctx.env.OPENAI_API_KEY) {
      throw new ApiError(503, 'Image generation is not set up on this deployment. The operator needs to set OPENAI_API_KEY.', {
        code: 'not_configured',
        missing: ['OPENAI_API_KEY'],
      })
    }

    await enforceRateLimit(
      ctx.env, `image:create:${user.id}`, CREATE_LIMIT, CREATE_WINDOW_SECONDS,
      'You have generated ten images in the last ten minutes. Try again in a few minutes.',
    )

    let response
    try {
      response = await fetch(OPENAI_IMAGES_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ctx.env.OPENAI_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'dall-e-3',
          prompt,
          n: 1,
          size,
          quality,
          response_format: 'b64_json',
        }),
        signal: AbortSignal.timeout(120_000),
      })
    } catch (error) {
      throw new ApiError(502, `Could not reach the image service: ${error?.message || error}`, { code: 'unreachable' })
    }

    const text = await response.text().catch(() => '')
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { data = null }

    if (!response.ok) {
      const message = data?.error?.message || `The image service returned ${response.status}.`
      throw new ApiError(502, String(message).slice(0, 300), { code: 'upstream' })
    }

    const entry = Array.isArray(data?.data) ? data.data[0] : null
    const b64 = typeof entry?.b64_json === 'string' ? entry.b64_json : null
    if (!b64) {
      throw new ApiError(502, 'The image service did not return an image.', { code: 'upstream' })
    }
    const revisedPrompt = typeof entry?.revised_prompt === 'string' ? entry.revised_prompt : prompt

    await audit(ctx.env, {
      userId: user.id, action: 'image.create', detail: `dall-e-3, ${size}, ${quality}`, ip: clientIp(ctx.request),
    })

    return json({
      image: {
        dataUrl: `data:image/png;base64,${b64}`,
        prompt: revisedPrompt,
        size,
        quality,
        createdAt: Date.now(),
      },
    })
  })
}