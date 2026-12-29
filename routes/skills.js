// Skills listing: the read-only integration actions the assistant may call,
// with honest availability for the signed-in account. Enabling happens per
// conversation through POST/PATCH /api/conversations, and every call the model
// makes is logged in skill_calls (returned with each message).
import { json } from '../lib/http.js'
import { requireUser } from '../lib/security.js'
import { listPublicSkills } from '../lib/skills.js'

export function registerSkillRoutes(router) {
  router.get('/api/skills', async (ctx) => {
    const user = await requireUser(ctx)
    return json({ skills: await listPublicSkills(ctx.env, user.id) })
  })
}
