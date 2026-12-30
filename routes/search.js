import { ApiError, json, readJson } from '../lib/http.js'
import { enforceRateLimit } from '../lib/db.js'
import { requireUser } from '../lib/security.js'

function escapeLike(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
}

function snippet(text, query) {
  const source = String(text || '')
  const lower = source.toLowerCase()
  const needle = query.toLowerCase()
  const index = lower.indexOf(needle)
  if (index === -1) return source.slice(0, 120)
  const start = Math.max(0, index - 60)
  const end = Math.min(source.length, index + needle.length + 60)
  return (start > 0 ? '…' : '') + source.slice(start, end) + (end < source.length ? '…' : '')
}

export function registerSearchRoutes(router) {
  router.get('/api/search', async (ctx) => {
    const user = await requireUser(ctx)
    await enforceRateLimit(ctx.env, `search:${user.id}`, 30, 600, 'Searches were run too often. Wait a minute, then try again.')
    const q = (ctx.url.searchParams.get('q') || '').trim()
    if (q.length < 2) throw new ApiError(400, 'Search needs at least 2 characters.')
    if (q.length > 100) throw new ApiError(400, 'Search is too long.')
    const like = `%${escapeLike(q)}%`
    const likeEsc = like

    const conversations = []
    const { results: convRows } = await ctx.env.DB.prepare(
      `SELECT id, title, updated_at FROM conversations WHERE user_id = ? AND deleted_at IS NULL AND title LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT 20`,
    ).bind(user.id, likeEsc).all()
    for (const row of convRows || []) {
      conversations.push({ kind: 'conversation', id: row.id, title: row.title, snippet: snippet(row.title, q), updatedAt: row.updated_at })
    }
    // Messages matching the query, grouped by conversation.
    const { results: msgRows } = await ctx.env.DB.prepare(
      `SELECT m.conversation_id AS cid, c.title AS title, m.content AS content, m.created_at AS created_at
       FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE m.user_id = ? AND c.user_id = ? AND c.deleted_at IS NULL AND m.deleted_at IS NULL AND m.content LIKE ? ESCAPE '\\'
       ORDER BY m.created_at DESC LIMIT 40`,
    ).bind(user.id, user.id, likeEsc).all()
    const seenConv = new Set(conversations.map((c) => c.id))
    for (const row of msgRows || []) {
      if (seenConv.has(row.cid)) continue
      seenConv.add(row.cid)
      conversations.push({ kind: 'conversation', id: row.cid, title: row.title, snippet: snippet(row.content, q), updatedAt: row.created_at })
      if (conversations.length >= 20) break
    }

    const { results: projectRows } = await ctx.env.DB.prepare(
      `SELECT id, name, description, updated_at FROM projects WHERE user_id = ? AND (name LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\') ORDER BY updated_at DESC LIMIT 20`,
    ).bind(user.id, likeEsc, likeEsc).all()
    const projects = (projectRows || []).map((row) => ({
      kind: 'project', id: row.id, title: row.name, snippet: snippet(row.description || row.name, q), updatedAt: row.updated_at,
    }))

    const { results: fileRows } = await ctx.env.DB.prepare(
      `SELECT f.id AS id, f.project_id AS project_id, p.name AS project_name, f.path AS path, f.content AS content, f.updated_at AS updated_at
       FROM code_files f JOIN code_projects p ON p.id = f.project_id
       WHERE f.user_id = ? AND (f.path LIKE ? ESCAPE '\\' OR f.content LIKE ? ESCAPE '\\') ORDER BY f.updated_at DESC LIMIT 20`,
    ).bind(user.id, likeEsc, likeEsc).all()
    const files = (fileRows || []).map((row) => ({
      kind: 'file', id: row.id, projectId: row.project_id, title: `${row.project_name}/${row.path}`, snippet: snippet(row.content || row.path, q), updatedAt: row.updated_at,
    }))

    const { results: siteRows } = await ctx.env.DB.prepare(
      `SELECT id, name, updated_at FROM sites WHERE user_id = ? AND name LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT 20`,
    ).bind(user.id, likeEsc).all()
    const sites = (siteRows || []).map((row) => ({
      kind: 'site', id: row.id, title: row.name, snippet: row.name, updatedAt: row.updated_at,
    }))

    return json({ query: q, results: { conversations, projects, files, sites } })
  })
}
