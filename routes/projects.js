// Project management endpoints (create, read, update, duplicate, archive, delete).
import { ApiError, clientIp, json, readJson } from '../lib/http.js'
import { audit, enforceRateLimit, uuid } from '../lib/db.js'
import { requireUser } from '../lib/security.js'

function cleanName(value) {
  if (typeof value !== 'string') return null
  const name = value.replace(/\s+/g, ' ').trim().slice(0, 80)
  return name || null
}

function cleanDescription(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new ApiError(400, 'Description must be text.')
  const text = value.trim()
  if (text.length > 600) throw new ApiError(400, 'Keep the description to 600 characters or fewer.')
  return text
}

function mapProject(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    conversationCount: row.conversation_count ?? undefined,
  }
}

async function loadProject(env, userId, id) {
  const row = await env.DB.prepare(
    `SELECT p.*, (SELECT COUNT(*) FROM conversations c WHERE c.project_id = p.id AND c.deleted_at IS NULL) AS conversation_count
       FROM projects p WHERE p.id = ? AND p.user_id = ?`,
  ).bind(id, userId).first()
  if (!row) throw new ApiError(404, 'That project does not exist or was deleted.')
  return row
}

export function registerProjectRoutes(router) {
  router.get('/api/projects', async (ctx) => {
    const user = await requireUser(ctx)
    const { results } = await ctx.env.DB.prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM conversations c WHERE c.project_id = p.id AND c.deleted_at IS NULL) AS conversation_count
         FROM projects p WHERE p.user_id = ?
        ORDER BY (p.status = 'active') DESC, p.updated_at DESC LIMIT 200`,
    ).bind(user.id).all()
    return json({ projects: results.map(mapProject) })
  })

  router.get('/api/overview', async (ctx) => {
    const user = await requireUser(ctx)
    const [projects, conversations, assistantMessages, usage] = await ctx.env.DB.batch([
      ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM projects WHERE user_id = ? AND status = 'active'").bind(user.id),
      ctx.env.DB.prepare('SELECT COUNT(*) AS n FROM conversations WHERE user_id = ? AND deleted_at IS NULL').bind(user.id),
      ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND role = 'assistant' AND deleted_at IS NULL").bind(user.id),
      ctx.env.DB.prepare('SELECT COUNT(*) AS runs, COALESCE(SUM(prompt_chars + completion_chars), 0) AS chars FROM usage_events WHERE user_id = ?').bind(user.id),
    ])
    const totals = usage.results[0] || { runs: 0, chars: 0 }
    return json({
      overview: {
        projects: projects.results[0]?.n || 0,
        conversations: conversations.results[0]?.n || 0,
        assistantMessages: assistantMessages.results[0]?.n || 0,
        providerCalls: totals.runs || 0,
        estimatedTokens: Math.ceil((totals.chars || 0) / 4),
      },
    })
  })

  router.post('/api/projects', async (ctx) => {
    const user = await requireUser(ctx)
    await enforceRateLimit(ctx.env, `projects:write:${user.id}`, 60, 600)
    const body = await readJson(ctx.request)
    const name = cleanName(body.name)
    if (!name) throw new ApiError(400, 'Give the project a name (up to 80 characters).')
    const description = cleanDescription(body.description)
    const id = uuid()
    const now = Date.now()
    await ctx.env.DB.prepare(
      "INSERT INTO projects (id, user_id, name, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)",
    ).bind(id, user.id, name, description, now, now).run()
    await audit(ctx.env, { userId: user.id, action: 'project.created', detail: name, ip: clientIp(ctx.request) })
    return json({ project: mapProject({ id, name, description, status: 'active', created_at: now, updated_at: now, conversation_count: 0 }) }, 201)
  })

  router.get('/api/projects/:id', async (ctx) => {
    const user = await requireUser(ctx)
    const project = await loadProject(ctx.env, user.id, ctx.params.id)
    const { results } = await ctx.env.DB.prepare(
      `SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL) AS message_count
         FROM conversations c WHERE c.project_id = ? AND c.user_id = ? AND c.deleted_at IS NULL ORDER BY c.updated_at DESC LIMIT 100`,
    ).bind(project.id, user.id).all()
    return json({
      project: mapProject(project),
      conversations: results.map((row) => ({
        id: row.id,
        surface: row.surface,
        title: row.title,
        model: row.model,
        messageCount: row.message_count,
        updatedAt: row.updated_at,
      })),
    })
  })

  router.patch('/api/projects/:id', async (ctx) => {
    const user = await requireUser(ctx)
    await enforceRateLimit(ctx.env, `projects:write:${user.id}`, 60, 600)
    const project = await loadProject(ctx.env, user.id, ctx.params.id)
    const body = await readJson(ctx.request)
    const name = body.name !== undefined ? cleanName(body.name) : project.name
    if (!name) throw new ApiError(400, 'Give the project a name (up to 80 characters).')
    const description = body.description !== undefined ? cleanDescription(body.description) : project.description
    const status = body.status !== undefined ? body.status : project.status
    if (!['active', 'archived'].includes(status)) throw new ApiError(400, 'Status must be active or archived.')
    const now = Date.now()
    await ctx.env.DB.prepare('UPDATE projects SET name = ?, description = ?, status = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .bind(name, description, status, now, project.id, user.id).run()
    await audit(ctx.env, { userId: user.id, action: 'project.updated', detail: name, ip: clientIp(ctx.request) })
    return json({ project: mapProject({ ...project, name, description, status, updated_at: now }) })
  })

  router.post('/api/projects/:id/duplicate', async (ctx) => {
    const user = await requireUser(ctx)
    // Duplicating copies up to 20 conversations and 150 messages, so it gets a tighter limit.
    await enforceRateLimit(ctx.env, `projects:duplicate:${user.id}`, 6, 600)
    const project = await loadProject(ctx.env, user.id, ctx.params.id)
    const { results: conversations } = await ctx.env.DB.prepare(
      'SELECT * FROM conversations WHERE project_id = ? AND user_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 20',
    ).bind(project.id, user.id).all()

    const statements = []
    const newProjectId = uuid()
    const now = Date.now()
    let copiedMessages = 0
    let copiedConversations = 0
    statements.push(
      ctx.env.DB.prepare("INSERT INTO projects (id, user_id, name, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)")
        .bind(newProjectId, user.id, `${project.name} (copy)`.slice(0, 80), project.description, now, now),
    )

    for (const conversation of conversations) {
      if (copiedMessages >= 150) break
      const { results: messages } = await ctx.env.DB.prepare(
        'SELECT role, content, status, model, meta, created_at FROM messages WHERE conversation_id = ? AND user_id = ? AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 40',
      ).bind(conversation.id, user.id).all()
      const room = 150 - copiedMessages
      const slice = messages.slice(0, room)
      const newConversationId = uuid()
      statements.push(
        ctx.env.DB.prepare('INSERT INTO conversations (id, user_id, project_id, surface, title, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(newConversationId, user.id, newProjectId, conversation.surface, conversation.title, conversation.model, now, now),
      )
      for (const message of slice) {
        statements.push(
          ctx.env.DB.prepare('INSERT INTO messages (id, conversation_id, user_id, role, content, status, model, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .bind(uuid(), newConversationId, user.id, message.role, message.content, message.status, message.model, message.meta, message.created_at),
        )
      }
      copiedMessages += slice.length
      copiedConversations += 1
    }

    await ctx.env.DB.batch(statements)
    await audit(ctx.env, { userId: user.id, action: 'project.duplicated', detail: `${project.name} (${copiedConversations} conversations)`, ip: clientIp(ctx.request) })
    const created = await loadProject(ctx.env, user.id, newProjectId)
    return json({ project: mapProject(created), copiedConversations, copiedMessages }, 201)
  })

  router.delete('/api/projects/:id', async (ctx) => {
    const user = await requireUser(ctx)
    await enforceRateLimit(ctx.env, `projects:write:${user.id}`, 60, 600)
    const project = await loadProject(ctx.env, user.id, ctx.params.id)
    await ctx.env.DB.batch([
      ctx.env.DB.prepare('UPDATE conversations SET project_id = NULL WHERE project_id = ? AND user_id = ?').bind(project.id, user.id),
      ctx.env.DB.prepare('DELETE FROM projects WHERE id = ? AND user_id = ?').bind(project.id, user.id),
    ])
    await audit(ctx.env, { userId: user.id, action: 'project.deleted', detail: project.name, ip: clientIp(ctx.request) })
    return json({ ok: true })
  })
}
