import { ApiError, clientIp, json } from '../lib/http.js'
import { audit, enforceRateLimit } from '../lib/db.js'
import { requireUser } from '../lib/security.js'

const PIXABAY_URL = 'https://pixabay.com/api/videos/'
const DEFAULT_PER_PAGE = 12

export function registerPixabayRoutes(router) {
  router.get('/api/media/pixabay', async (ctx) => {
    const user = await requireUser(ctx)
    const url = new URL(ctx.request.url)
    const query = (url.searchParams.get('q') || '').trim()
    const perPage = Math.min(24, Math.max(1, Number(url.searchParams.get('per_page') || DEFAULT_PER_PAGE)))

    if (!ctx.env.PIXABAY_API_KEY) {
      throw new ApiError(503, 'Pixabay search is not set up on this deployment. The operator needs to set PIXABAY_API_KEY.', {
        code: 'not_configured',
        missing: ['PIXABAY_API_KEY'],
      })
    }

    await enforceRateLimit(
      ctx.env, `pixabay:search:${user.id}`, 30, 600,
      'You have searched Pixabay too often. Try again later.',
    )

    const params = new URLSearchParams({
      key: ctx.env.PIXABAY_API_KEY,
      q: query,
      per_page: String(perPage),
      safesearch: 'true',
    })
    let response
    try {
      response = await fetch(`${PIXABAY_URL}?${params}`, { signal: AbortSignal.timeout(30_000) })
    } catch (error) {
      throw new ApiError(502, `Could not reach Pixabay: ${error?.message || error}`, { code: 'unreachable' })
    }
    const text = await response.text().catch(() => '')
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { data = null }
    if (!response.ok) {
      throw new ApiError(502, `Pixabay returned ${response.status}.`, { code: 'upstream' })
    }

    const items = (Array.isArray(data?.hits) ? data.hits : []).map((hit) => {
      const video = hit.videos?.medium || hit.videos?.large || hit.videos?.small || hit.videos?.tiny || {}
      return {
        mediaId: `pixabay_${hit.id}`,
        source: 'pixabay',
        url: video.url || '',
        name: (hit.tags || '').split(',')[0]?.trim() || `Pixabay video ${hit.id}`,
        attribution: hit.user || 'Pixabay',
        license: 'Pixabay License',
        thumbnailUrl: video.thumbnail || hit.videos?.tiny?.thumbnail || '',
        width: video.width || 0,
        height: video.height || 0,
        duration: hit.duration || 0,
      }
    }).filter((item) => item.url)

    await audit(ctx.env, {
      userId: user.id, action: 'pixabay.search', detail: query, ip: clientIp(ctx.request),
    })

    return json({ items })
  })
}