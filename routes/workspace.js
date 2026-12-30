// Server-side code workspace: multi-file projects stored in D1.
// Code is never executed on this Worker; execution is delegated to a
// separately configured sandbox service (SANDBOX_URL + SANDBOX_TOKEN).
import { ApiError, json, readJson, clientIp } from '../lib/http.js'
import { enforceRateLimit, audit } from '../lib/db.js'
import { requireUser } from '../lib/security.js'

const MAX_PROJECTS = 50
const MAX_FILES_PER_PROJECT = 100
const MAX_FILE_CHARS = 100_000
const MAX_PROJECT_BODY_BYTES = 420_000
const MAX_FILE_BODY_BYTES = 420_000

function safePath(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  const p = value.trim()
  if (p.length > 200) return null
  if (p.startsWith('/') || p.includes('\\')) return null
  if (p.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return null
  if (/[^\w.\-/ ]/.test(p)) return null
  return p
}

function mapProject(row) {
  return { id: row.id, name: row.name, createdAt: row.created_at, updatedAt: row.updated_at }
}

function mapFile(row) {
  return { id: row.id, projectId: row.project_id, path: row.path, content: row.content, updatedAt: row.updated_at }
}

async function ownedProject(ctx, id) {
  const user = await requireUser(ctx)
  const row = await ctx.env.DB.prepare('SELECT id, user_id, name, created_at, updated_at FROM code_projects WHERE id = ? AND user_id = ?')
    .bind(id, user.id).first()
  if (!row) throw new ApiError(404, 'Project not found.')
  return { user, project: row }
}

function assemblePreview(files) {
  const byPath = new Map(files.map((f) => [f.path, f.content || '']))
  const html = byPath.get('index.html') || '<!doctype html><html><body><pre>No index.html</pre></body></html>'
  const css = byPath.get('styles.css') || byPath.get('style.css') || ''
  const js = byPath.get('app.js') || byPath.get('main.js') || byPath.get('index.js') || ''
  // Neutralise breakouts.
  const safeCss = css.replace(/<\/style/gi, '<\\/style')
  const safeJs = js.replace(/<\/script/gi, '<\\/script')
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `<style>${safeCss}</style>\n<script>${safeJs}</script>\n</head>`)
  }
  return `<!doctype html><html><head><style>${safeCss}</style><script>${safeJs}</script></head><body>${html}</body></html>`
}

export function registerWorkspaceRoutes(router) {
  router.get('/api/code/projects', async (ctx) => {
    const user = await requireUser(ctx)
    const { results } = await ctx.env.DB.prepare(
      'SELECT id, name, created_at, updated_at FROM code_projects WHERE user_id = ? ORDER BY updated_at DESC',
    ).bind(user.id).all()
    return json({ projects: (results || []).map(mapProject) })
  })

  router.post('/api/code/projects', async (ctx) => {
    const user = await requireUser(ctx)
    await enforceRateLimit(ctx.env, `codeproj:create:${user.id}`, 30, 600, 'Projects were created too often. Wait a minute, then try again.')
    const count = await ctx.env.DB.prepare('SELECT COUNT(*) AS c FROM code_projects WHERE user_id = ?').bind(user.id).first()
    if ((count?.c || 0) >= MAX_PROJECTS) throw new ApiError(400, 'You have reached the project limit.')
    const body = await readJson(ctx.request, MAX_PROJECT_BODY_BYTES)
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 80) throw new ApiError(400, 'Project name must be 1 to 80 characters.')
    const id = crypto.randomUUID()
    const now = Date.now()
    await ctx.env.DB.prepare('INSERT INTO code_projects (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(id, user.id, name, now, now).run()
    await audit(ctx.env, { userId: user.id, action: 'code.project.created', detail: name, ip: clientIp(ctx.request) })
    return json({ project: { id, name, createdAt: now, updatedAt: now } }, 201)
  })

  router.get('/api/code/projects/:id', async (ctx) => {
    const { user, project } = await ownedProject(ctx, ctx.params.id)
    const { results } = await ctx.env.DB.prepare(
      'SELECT id, project_id, path, content, updated_at FROM code_files WHERE project_id = ? AND user_id = ? ORDER BY path',
    ).bind(project.id, user.id).all()
    return json({ project: mapProject(project), files: (results || []).map(mapFile) })
  })

  router.patch('/api/code/projects/:id', async (ctx) => {
    const { user, project } = await ownedProject(ctx, ctx.params.id)
    const body = await readJson(ctx.request, MAX_PROJECT_BODY_BYTES)
    const name = typeof body.name === 'string' ? body.name.trim() : project.name
    if (!name || name.length > 80) throw new ApiError(400, 'Project name must be 1 to 80 characters.')
    const now = Date.now()
    await ctx.env.DB.prepare('UPDATE code_projects SET name = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .bind(name, now, project.id, user.id).run()
    return json({ project: { id: project.id, name, createdAt: project.created_at, updatedAt: now } })
  })

  router.delete('/api/code/projects/:id', async (ctx) => {
    const { user, project } = await ownedProject(ctx, ctx.params.id)
    await enforceRateLimit(ctx.env, `codeproj:delete:${user.id}`, 60, 600, 'Projects were deleted too often. Wait a minute, then try again.')
    await ctx.env.DB.batch([
      ctx.env.DB.prepare('DELETE FROM code_files WHERE project_id = ? AND user_id = ?').bind(project.id, user.id),
      ctx.env.DB.prepare('DELETE FROM code_projects WHERE id = ? AND user_id = ?').bind(project.id, user.id),
    ])
    await audit(ctx.env, { userId: user.id, action: 'code.project.deleted', detail: project.name, ip: clientIp(ctx.request) })
    return json({ ok: true })
  })

  router.post('/api/code/projects/:id/files', async (ctx) => {
    const { user, project } = await ownedProject(ctx, ctx.params.id)
    await enforceRateLimit(ctx.env, `codefile:write:${user.id}`, 300, 600, 'Files were saved too often. Wait a minute, then try again.')
    const count = await ctx.env.DB.prepare('SELECT COUNT(*) AS c FROM code_files WHERE project_id = ? AND user_id = ?').bind(project.id, user.id).first()
    if ((count?.c || 0) >= MAX_FILES_PER_PROJECT) throw new ApiError(400, 'You have reached the file limit for this project.')
    const body = await readJson(ctx.request, MAX_FILE_BODY_BYTES)
    const path = safePath(body.path)
    if (!path) throw new ApiError(400, 'That file path is not allowed.')
    const content = typeof body.content === 'string' ? body.content : ''
    if (content.length > MAX_FILE_CHARS) throw new ApiError(400, 'Files can be at most 100,000 characters.')
    const existing = await ctx.env.DB.prepare('SELECT id FROM code_files WHERE project_id = ? AND path = ?').bind(project.id, path).first()
    if (existing) throw new ApiError(409, 'A file with that path already exists.')
    const id = crypto.randomUUID()
    const now = Date.now()
    await ctx.env.DB.prepare('INSERT INTO code_files (id, user_id, project_id, path, content, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, user.id, project.id, path, content, now).run()
    await ctx.env.DB.prepare('UPDATE code_projects SET updated_at = ? WHERE id = ?').bind(now, project.id).run()
    return json({ file: { id, projectId: project.id, path, content, updatedAt: now } }, 201)
  })

  router.get('/api/code/projects/:id/files/:fileId', async (ctx) => {
    const { user } = await ownedProject(ctx, ctx.params.id)
    const row = await ctx.env.DB.prepare('SELECT id, project_id, path, content, updated_at FROM code_files WHERE id = ? AND project_id = ? AND user_id = ?')
      .bind(ctx.params.fileId, ctx.params.id, user.id).first()
    if (!row) throw new ApiError(404, 'File not found.')
    return json({ file: mapFile(row) })
  })

  router.put('/api/code/projects/:id/files/:fileId', async (ctx) => {
    const { user, project } = await ownedProject(ctx, ctx.params.id)
    await enforceRateLimit(ctx.env, `codefile:write:${user.id}`, 300, 600, 'Files were saved too often. Wait a minute, then try again.')
    const row = await ctx.env.DB.prepare('SELECT id, path FROM code_files WHERE id = ? AND project_id = ? AND user_id = ?')
      .bind(ctx.params.fileId, project.id, user.id).first()
    if (!row) throw new ApiError(404, 'File not found.')
    const body = await readJson(ctx.request, MAX_FILE_BODY_BYTES)
    let path = row.path
    if (body.path !== undefined) {
      const next = safePath(body.path)
      if (!next) throw new ApiError(400, 'That file path is not allowed.')
      if (next !== row.path) {
        const clash = await ctx.env.DB.prepare('SELECT id FROM code_files WHERE project_id = ? AND path = ? AND id <> ?').bind(project.id, next, row.id).first()
        if (clash) throw new ApiError(409, 'A file with that path already exists.')
        path = next
      }
    }
    const content = typeof body.content === 'string' ? body.content : null
    if (content !== null && content.length > MAX_FILE_CHARS) throw new ApiError(400, 'Files can be at most 100,000 characters.')
    const now = Date.now()
    if (content !== null) {
      await ctx.env.DB.prepare('UPDATE code_files SET path = ?, content = ?, updated_at = ? WHERE id = ? AND user_id = ?')
        .bind(path, content, now, row.id, user.id).run()
    } else {
      await ctx.env.DB.prepare('UPDATE code_files SET path = ?, updated_at = ? WHERE id = ? AND user_id = ?')
        .bind(path, now, row.id, user.id).run()
    }
    await ctx.env.DB.prepare('UPDATE code_projects SET updated_at = ? WHERE id = ?').bind(now, project.id).run()
    const updated = await ctx.env.DB.prepare('SELECT id, project_id, path, content, updated_at FROM code_files WHERE id = ?').bind(row.id).first()
    return json({ file: mapFile(updated) })
  })

  router.delete('/api/code/projects/:id/files/:fileId', async (ctx) => {
    const { user, project } = await ownedProject(ctx, ctx.params.id)
    await enforceRateLimit(ctx.env, `codefile:delete:${user.id}`, 60, 600, 'Files were deleted too often. Wait a minute, then try again.')
    const row = await ctx.env.DB.prepare('SELECT id FROM code_files WHERE id = ? AND project_id = ? AND user_id = ?')
      .bind(ctx.params.fileId, project.id, user.id).first()
    if (!row) throw new ApiError(404, 'File not found.')
    await ctx.env.DB.prepare('DELETE FROM code_files WHERE id = ? AND user_id = ?').bind(row.id, user.id).run()
    return json({ ok: true })
  })

  // Assembled preview document for a project (used by the sandboxed iframe).
  router.get('/api/code/projects/:id/preview', async (ctx) => {
    const { user, project } = await ownedProject(ctx, ctx.params.id)
    const { results } = await ctx.env.DB.prepare('SELECT path, content FROM code_files WHERE project_id = ? AND user_id = ?')
      .bind(project.id, user.id).all()
    const html = assemblePreview(results || [])
    return json({ html })
  })

  // Execution adapter. Never runs code on this Worker.
  router.post('/api/code/run', async (ctx) => {
    const user = await requireUser(ctx)
    await enforceRateLimit(ctx.env, `coderun:${user.id}`, 30, 600, 'Runs were started too often. Wait a minute, then try again.')
    const body = await readJson(ctx.request, MAX_FILE_BODY_BYTES)
    const sandboxUrl = ctx.env.SANDBOX_URL
    const sandboxToken = ctx.env.SANDBOX_TOKEN
    if (!sandboxUrl || !sandboxToken) {
      throw new ApiError(503, 'Server-side code execution is not set up on this deployment.', {
        code: 'not_configured', missing: ['SANDBOX_URL', 'SANDBOX_TOKEN'].filter((k) => !ctx.env[k]),
      })
    }
    let files = []
    if (body.projectId) {
      const { project } = await ownedProject(ctx, body.projectId)
      const { results } = await ctx.env.DB.prepare('SELECT path, content FROM code_files WHERE project_id = ? AND user_id = ?')
        .bind(project.id, user.id).all()
      files = (results || []).map((r) => ({ path: r.path, content: r.content }))
    } else if (Array.isArray(body.files)) {
      files = body.files.filter((f) => f && typeof f.path === 'string' && typeof f.content === 'string')
        .map((f) => ({ path: f.path, content: f.content }))
    }
    const command = typeof body.command === 'string' ? body.command : ''
    const task = typeof body.task === 'string' ? body.task : 'run'
    // Validate the sandbox URL before any fetch so a bad value cannot hang or
    // misdirect the Worker.
    let sandboxEndpoint
    try {
      sandboxEndpoint = new URL('/run', sandboxUrl)
    } catch {
      throw new ApiError(503, 'Server-side code execution is not set up on this deployment.', {
        code: 'not_configured', missing: ['SANDBOX_URL'],
      })
    }
    if (sandboxEndpoint.protocol !== 'http:' && sandboxEndpoint.protocol !== 'https:') {
      throw new ApiError(503, 'Server-side code execution is not set up on this deployment.', {
        code: 'not_configured', missing: ['SANDBOX_URL'],
      })
    }
    const started = Date.now()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 25000)
    let response
    try {
      response = await fetch(sandboxEndpoint.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sandboxToken}` },
        body: JSON.stringify({ files, command, task, timeoutMs: 25000 }),
        signal: controller.signal,
      })
    } catch (error) {
      if (error?.name === 'AbortError') throw new ApiError(504, 'The sandbox timed out.')
      throw new ApiError(502, 'The sandbox could not be reached.')
    } finally {
      clearTimeout(timer)
    }
    let data = {}
    try { data = await response.json() } catch { data = {} }
    if (!response.ok) {
      throw new ApiError(502, data?.error || 'The sandbox refused the run.')
    }
    await audit(ctx.env, { userId: user.id, action: 'code.run', detail: `${task}: ${command}`.slice(0, 200), ip: clientIp(ctx.request) })
    return json({
      ok: true,
      task,
      exitCode: data.exitCode ?? 0,
      stdout: String(data.stdout || ''),
      stderr: String(data.stderr || ''),
      buildOutput: String(data.buildOutput || ''),
      testOutput: String(data.testOutput || ''),
      durationMs: Date.now() - started,
    })
  })
}
