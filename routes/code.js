// Sable Code workbench: one JavaScript scratchpad per account, saved as a draft.
//
// The draft is plain text. Nothing here executes code: the browser runs it in a
// sandboxed Web Worker (public/js/sandbox-worker.js), so saving works without a
// model provider and without any outbound network.
import { ApiError, json, readJson } from '../lib/http.js'
import { enforceRateLimit } from '../lib/db.js'
import { requireUser } from '../lib/security.js'

export const MAX_DRAFT_CHARS = 100_000
// 100,000 characters of JSON-escaped text (emoji take two UTF-16 units each) fits comfortably.
const MAX_DRAFT_BODY_BYTES = 420_000

function mapDraft(row) {
  return { content: row?.content ?? '', updatedAt: row?.updated_at ?? null }
}

export function registerCodeRoutes(router) {
  router.get('/api/code/draft', async (ctx) => {
    const user = await requireUser(ctx)
    const row = await ctx.env.DB.prepare('SELECT content, updated_at FROM code_drafts WHERE user_id = ?').bind(user.id).first()
    return json({ draft: mapDraft(row) })
  })

  router.put('/api/code/draft', async (ctx) => {
    const user = await requireUser(ctx)
    await enforceRateLimit(ctx.env, `draft:write:${user.id}`, 300, 600, 'Drafts were saved too often. Wait a minute, then try again.')
    const body = await readJson(ctx.request, MAX_DRAFT_BODY_BYTES)
    if (typeof body.content !== 'string') throw new ApiError(400, 'The draft content must be text.')
    if (body.content.length > MAX_DRAFT_CHARS) {
      throw new ApiError(400, 'Drafts can be at most 100,000 characters. Attach longer code to a message as a text file instead.')
    }
    const now = Date.now()
    await ctx.env.DB.prepare(
      `INSERT INTO code_drafts (user_id, content, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
    )
      .bind(user.id, body.content, now)
      .run()
    return json({ draft: { content: body.content, updatedAt: now } })
  })
}
