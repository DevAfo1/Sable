import { ApiError, clientIp, json, readJson } from '../lib/http.js'
import { audit, enforceRateLimit, uuid } from '../lib/db.js'
import { requireUser } from '../lib/security.js'
import { validateVideoProject } from '../lib/video-project.js'
import { toOpenReelProject } from '../lib/openreel-adapter.js'

function mapProject(row, scenes, media) {
  return {
    projectId: row.id,
    ownerId: row.user_id,
    title: row.title,
    objective: row.objective || '',
    audience: row.audience || '',
    aspectRatio: row.aspect_ratio,
    width: row.width,
    height: row.height,
    frameRate: row.frame_rate,
    durationSeconds: row.duration_seconds,
    script: row.script || '',
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    scenes: (scenes || []).map((scene) => ({
      sceneId: scene.scene_id,
      startSeconds: scene.start_seconds,
      endSeconds: scene.end_seconds,
      mediaId: scene.media_id || '',
      caption: scene.caption || '',
    })),
    media: (media || []).map((item) => ({
      mediaId: item.media_id,
      source: item.source,
      url: item.url,
      name: item.name,
      attribution: item.attribution || '',
      license: item.license || '',
    })),
  }
}

async function loadProject(env, id, userId) {
  const row = await env.DB.prepare(
    'SELECT * FROM video_projects WHERE id = ? AND user_id = ?',
  ).bind(id, userId).first()
  if (!row) return null
  const { results: scenes } = await env.DB.prepare(
    'SELECT * FROM video_scenes WHERE project_id = ? AND user_id = ? ORDER BY start_seconds',
  ).bind(id, userId).all()
  const { results: media } = await env.DB.prepare(
    'SELECT * FROM video_media WHERE project_id = ? AND user_id = ?',
  ).bind(id, userId).all()
  return mapProject(row, scenes, media)
}

export function registerVideoProjectRoutes(router) {
  router.get('/api/video-projects', async (ctx) => {
    const user = await requireUser(ctx)
    const { results } = await ctx.env.DB.prepare(
      'SELECT id, title, status, updated_at FROM video_projects WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50',
    ).bind(user.id).all()
    return json({
      projects: results.map((row) => ({
        projectId: row.id,
        title: row.title,
        status: row.status,
        updatedAt: new Date(row.updated_at).toISOString(),
      })),
    })
  })

  router.post('/api/video-projects', async (ctx) => {
    const user = await requireUser(ctx)
    const body = await readJson(ctx.request, 64_000)
    const { value, errors } = validateVideoProject(body)
    if (errors.length) {
      throw new ApiError(400, errors.join(' '), { code: 'invalid_project' })
    }
    await enforceRateLimit(
      ctx.env, `video-project:create:${user.id}`, 30, 600,
      'You have created too many video projects recently. Try again later.',
    )

    const id = uuid()
    const now = Date.now()
    const statements = [
      ctx.env.DB.prepare(
        `INSERT INTO video_projects
         (id, user_id, title, objective, audience, aspect_ratio, width, height, frame_rate, duration_seconds, script, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        id, user.id, value.title, value.objective, value.audience, value.aspectRatio,
        value.width, value.height, value.frameRate, value.durationSeconds, value.script,
        value.status, now, now,
      ),
    ]
    for (const scene of value.scenes) {
      statements.push(ctx.env.DB.prepare(
        `INSERT INTO video_scenes (id, project_id, user_id, scene_id, start_seconds, end_seconds, media_id, caption, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(uuid(), id, user.id, scene.sceneId, scene.startSeconds, scene.endSeconds, scene.mediaId || null, scene.caption, now, now))
    }
    for (const item of value.media) {
      statements.push(ctx.env.DB.prepare(
        `INSERT INTO video_media (id, project_id, user_id, media_id, source, url, name, attribution, license, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(uuid(), id, user.id, item.mediaId, item.source, item.url, item.name, item.attribution, item.license, now))
    }
    await ctx.env.DB.batch(statements)

    await audit(ctx.env, {
      userId: user.id, action: 'video_project.create', detail: value.title, ip: clientIp(ctx.request),
    })

    const project = await loadProject(ctx.env, id, user.id)
    return json({ project }, 201)
  })

  router.get('/api/video-projects/:id', async (ctx) => {
    const user = await requireUser(ctx)
    const project = await loadProject(ctx.env, ctx.params.id, user.id)
    if (!project) throw new ApiError(404, 'That video project does not exist.')
    return json({ project })
  })

  router.patch('/api/video-projects/:id', async (ctx) => {
    const user = await requireUser(ctx)
    const existing = await loadProject(ctx.env, ctx.params.id, user.id)
    if (!existing) throw new ApiError(404, 'That video project does not exist.')

    const body = await readJson(ctx.request, 64_000)
    const merged = { ...existing, ...body }
    const { value, errors } = validateVideoProject(merged)
    if (errors.length) {
      throw new ApiError(400, errors.join(' '), { code: 'invalid_project' })
    }

    await enforceRateLimit(
      ctx.env, `video-project:update:${user.id}`, 60, 600,
      'You have updated too many video projects recently. Try again later.',
    )

    const now = Date.now()
    const statements = [
      ctx.env.DB.prepare(
        `UPDATE video_projects
         SET title = ?, objective = ?, audience = ?, aspect_ratio = ?, width = ?, height = ?, frame_rate = ?, duration_seconds = ?, script = ?, status = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      ).bind(
        value.title, value.objective, value.audience, value.aspectRatio, value.width, value.height,
        value.frameRate, value.durationSeconds, value.script,
        value.status, now, ctx.params.id, user.id,
      ),
      ctx.env.DB.prepare('DELETE FROM video_scenes WHERE project_id = ? AND user_id = ?').bind(ctx.params.id, user.id),
      ctx.env.DB.prepare('DELETE FROM video_media WHERE project_id = ? AND user_id = ?').bind(ctx.params.id, user.id),
    ]
    for (const scene of value.scenes) {
      statements.push(ctx.env.DB.prepare(
        `INSERT INTO video_scenes (id, project_id, user_id, scene_id, start_seconds, end_seconds, media_id, caption, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(uuid(), ctx.params.id, user.id, scene.sceneId, scene.startSeconds, scene.endSeconds, scene.mediaId || null, scene.caption, now, now))
    }
    for (const item of value.media) {
      statements.push(ctx.env.DB.prepare(
        `INSERT INTO video_media (id, project_id, user_id, media_id, source, url, name, attribution, license, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(uuid(), ctx.params.id, user.id, item.mediaId, item.source, item.url, item.name, item.attribution, item.license, now))
    }
    await ctx.env.DB.batch(statements)

    await audit(ctx.env, {
      userId: user.id, action: 'video_project.update', detail: value.title, ip: clientIp(ctx.request),
    })

    const project = await loadProject(ctx.env, ctx.params.id, user.id)
    return json({ project })
  })

  router.post('/api/video-projects/:id/versions/:versionId/restore', async (ctx) => {
    const user = await requireUser(ctx)
    const existing = await loadProject(ctx.env, ctx.params.id, user.id)
    if (!existing) throw new ApiError(404, 'That video project does not exist.')

    const versionRow = await ctx.env.DB.prepare(
      'SELECT data FROM video_project_versions WHERE id = ? AND project_id = ? AND user_id = ?',
    ).bind(ctx.params.versionId, ctx.params.id, user.id).first()
    if (!versionRow) throw new ApiError(404, 'That version does not exist.')

    let versionProject
    try { versionProject = JSON.parse(versionRow.data) } catch { versionProject = null }
    if (!versionProject) throw new ApiError(400, 'That version is invalid.', { code: 'invalid_version' })

    const merged = { ...versionProject, projectId: ctx.params.id }
    const { value, errors } = validateVideoProject(merged)
    if (errors.length) {
      throw new ApiError(400, errors.join(' '), { code: 'invalid_project' })
    }

    await enforceRateLimit(
      ctx.env, `video-project:restore:${user.id}`, 30, 600,
      'You have restored too many projects recently. Try again later.',
    )

    const now = Date.now()
    const statements = [
      ctx.env.DB.prepare(
        `UPDATE video_projects
         SET title = ?, objective = ?, audience = ?, aspect_ratio = ?, width = ?, height = ?, frame_rate = ?, duration_seconds = ?, script = ?, status = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      ).bind(
        value.title, value.objective, value.audience, value.aspectRatio, value.width, value.height,
        value.frameRate, value.durationSeconds, value.script,
        value.status, now, ctx.params.id, user.id,
      ),
      ctx.env.DB.prepare('DELETE FROM video_scenes WHERE project_id = ? AND user_id = ?').bind(ctx.params.id, user.id),
      ctx.env.DB.prepare('DELETE FROM video_media WHERE project_id = ? AND user_id = ?').bind(ctx.params.id, user.id),
    ]
    for (const scene of value.scenes) {
      statements.push(ctx.env.DB.prepare(
        `INSERT INTO video_scenes (id, project_id, user_id, scene_id, start_seconds, end_seconds, media_id, caption, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(uuid(), ctx.params.id, user.id, scene.sceneId, scene.startSeconds, scene.endSeconds, scene.mediaId || null, scene.caption, now, now))
    }
    for (const item of value.media) {
      statements.push(ctx.env.DB.prepare(
        `INSERT INTO video_media (id, project_id, user_id, media_id, source, url, name, attribution, license, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(uuid(), ctx.params.id, user.id, item.mediaId, item.source, item.url, item.name, item.attribution, item.license, now))
    }
    await ctx.env.DB.batch(statements)

    await audit(ctx.env, {
      userId: user.id, action: 'video_project.restore', detail: value.title, ip: clientIp(ctx.request),
    })

    const project = await loadProject(ctx.env, ctx.params.id, user.id)
    return json({ project })
  })

  router.delete('/api/video-projects/:id', async (ctx) => {
    const user = await requireUser(ctx)
    const project = await loadProject(ctx.env, ctx.params.id, user.id)
    if (!project) throw new ApiError(404, 'That video project does not exist.')
    await ctx.env.DB.prepare('DELETE FROM video_scenes WHERE project_id = ? AND user_id = ?').bind(ctx.params.id, user.id).run()
    await ctx.env.DB.prepare('DELETE FROM video_media WHERE project_id = ? AND user_id = ?').bind(ctx.params.id, user.id).run()
    await ctx.env.DB.prepare('DELETE FROM video_projects WHERE id = ? AND user_id = ?').bind(ctx.params.id, user.id).run()
    await audit(ctx.env, {
      userId: user.id, action: 'video_project.delete', detail: project.title, ip: clientIp(ctx.request),
    })
    return json({ ok: true })
  })

  router.get('/api/video-projects/:id/openreel', async (ctx) => {
    const user = await requireUser(ctx)
    const project = await loadProject(ctx.env, ctx.params.id, user.id)
    if (!project) throw new ApiError(404, 'That video project does not exist.')
    return json({ openreel: toOpenReelProject(project) })
  })

  router.get('/api/video-projects/:id/versions', async (ctx) => {
    const user = await requireUser(ctx)
    const project = await loadProject(ctx.env, ctx.params.id, user.id)
    if (!project) throw new ApiError(404, 'That video project does not exist.')
    const { results } = await ctx.env.DB.prepare(
      'SELECT id, name, kind, bytes, created_at FROM video_project_versions WHERE project_id = ? AND user_id = ? ORDER BY created_at DESC',
    ).bind(ctx.params.id, user.id).all()
    return json({
      versions: results.map((row) => ({
        versionId: row.id,
        name: row.name,
        kind: row.kind,
        bytes: row.bytes,
        createdAt: new Date(row.created_at).toISOString(),
      })),
    })
  })

  router.post('/api/video-projects/:id/versions', async (ctx) => {
    const user = await requireUser(ctx)
    const project = await loadProject(ctx.env, ctx.params.id, user.id)
    if (!project) throw new ApiError(404, 'That video project does not exist.')
    const body = await readJson(ctx.request, 8_000)
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : ''
    const kind = 'manual'

    await enforceRateLimit(
      ctx.env, `video-project:version:${user.id}`, 60, 600,
      'You have created too many versions recently. Try again later.',
    )

    const data = JSON.stringify(project)
    const id = uuid()
    const now = Date.now()
    await ctx.env.DB.prepare(
      `INSERT INTO video_project_versions (id, project_id, user_id, name, kind, data, bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, ctx.params.id, user.id, name, kind, data, data.length, now).run()

    await audit(ctx.env, {
      userId: user.id, action: 'video_project.version_create', detail: `${project.title}: ${name || kind}`, ip: clientIp(ctx.request),
    })

    return json({ version: { versionId: id, name, kind, bytes: data.length, createdAt: new Date(now).toISOString() } }, 201)
  })

  router.get('/api/video-projects/:id/versions/:versionId', async (ctx) => {
    const user = await requireUser(ctx)
    const row = await ctx.env.DB.prepare(
      'SELECT * FROM video_project_versions WHERE id = ? AND project_id = ? AND user_id = ?',
    ).bind(ctx.params.versionId, ctx.params.id, user.id).first()
    if (!row) throw new ApiError(404, 'That version does not exist.')
    return json({ version: { versionId: row.id, name: row.name, kind: row.kind, bytes: row.bytes, createdAt: new Date(row.created_at).toISOString(), project: JSON.parse(row.data) } })
  })

  router.delete('/api/video-projects/:id/versions/:versionId', async (ctx) => {
    const user = await requireUser(ctx)
    const row = await ctx.env.DB.prepare(
      'SELECT id FROM video_project_versions WHERE id = ? AND project_id = ? AND user_id = ?',
    ).bind(ctx.params.versionId, ctx.params.id, user.id).first()
    if (!row) throw new ApiError(404, 'That version does not exist.')
    await ctx.env.DB.prepare(
      'DELETE FROM video_project_versions WHERE id = ? AND project_id = ? AND user_id = ?',
    ).bind(ctx.params.versionId, ctx.params.id, user.id).run()
    await audit(ctx.env, {
      userId: user.id, action: 'video_project.version_delete', detail: ctx.params.versionId, ip: clientIp(ctx.request),
    })
    return json({ ok: true })
  })
}