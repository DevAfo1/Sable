import { ApiError, clientIp, json, readJson } from '../lib/http.js'
import { audit, enforceRateLimit, uuid } from '../lib/db.js'
import { requireUser } from '../lib/security.js'
import { validateVideoProject } from '../lib/video-project.js'
import { listAvailable, providerBaseUrl } from '../lib/ai.js'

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



async function persistProject(ctx, user, projectId, value) {
  const now = Date.now()
  const statements = [
    ctx.env.DB.prepare(
      `UPDATE video_projects
       SET title = ?, objective = ?, audience = ?, aspect_ratio = ?, width = ?, height = ?, frame_rate = ?, duration_seconds = ?, script = ?, status = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).bind(
      value.title, value.objective, value.audience, value.aspectRatio, value.width, value.height,
      value.frameRate, value.durationSeconds, value.script,
      value.status, now, projectId, user.id,
    ),
    ctx.env.DB.prepare('DELETE FROM video_scenes WHERE project_id = ? AND user_id = ?').bind(projectId, user.id),
    ctx.env.DB.prepare('DELETE FROM video_media WHERE project_id = ? AND user_id = ?').bind(projectId, user.id),
  ]
  for (const scene of value.scenes) {
    statements.push(ctx.env.DB.prepare(
      `INSERT INTO video_scenes (id, project_id, user_id, scene_id, start_seconds, end_seconds, media_id, caption, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(uuid(), projectId, user.id, scene.sceneId, scene.startSeconds, scene.endSeconds, scene.mediaId || null, scene.caption, now, now))
  }
  for (const item of value.media) {
    statements.push(ctx.env.DB.prepare(
      `INSERT INTO video_media (id, project_id, user_id, media_id, source, url, name, attribution, license, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(uuid(), projectId, user.id, item.mediaId, item.source, item.url, item.name, item.attribution, item.license, now))
  }
  await ctx.env.DB.batch(statements)

  await audit(ctx.env, {
    userId: user.id, action: 'video_project.update', detail: value.title, ip: clientIp(ctx.request),
  })

  return loadProject(ctx.env, projectId, user.id)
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


async function insertProject(ctx, user, value) {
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
  return id
}


async function generateVideoProjectDraft(ctx, idea, aspectRatio, durationSeconds) {
  const available = listAvailable(ctx.env)
  if (!available.length) {
    throw new ApiError(503, 'AI generation is not set up on this deployment. Add a provider key in Project Secrets.', {
      code: 'not_configured', missing: ['OPENAI_API_KEY'],
    })
  }
  const entry = available[0]

  const prompt = `Create a short video project from this idea: ${idea}
Return only valid JSON with this shape:
{
  "title": "string",
  "objective": "string",
  "audience": "string",
  "script": "string",
  "scenes": [{"sceneId":"s1","startSeconds":0,"endSeconds":5,"caption":"string","mediaQuery":"short search query"}]
}
Rules: scenes must fit within ${durationSeconds} seconds, not overlap, and end after start. mediaQuery should be 2-4 words for Pixabay footage.`

  const headers = { 'Content-Type': 'application/json' }
  if (entry.envKey) headers.Authorization = `Bearer ${ctx.env[entry.envKey].trim()}`
  let response
  try {
    response = await fetch(`${providerBaseUrl(entry, ctx.env)}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: entry.model,
        messages: [{ role: 'user', content: prompt }],
        response_format: { type: 'json_object' },
        temperature: 0.7,
      }),
      signal: AbortSignal.timeout(60_000),
    })
  } catch (error) {
    throw new ApiError(502, `Could not reach the AI service: ${error?.message || error}`, { code: 'unreachable' })
  }
  const text = await response.text().catch(() => '')
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = null }
  if (!response.ok) throw new ApiError(502, `The AI service returned ${response.status}.`, { code: 'upstream' })
  const content = data?.choices?.[0]?.message?.content
  let generated = null
  try { generated = typeof content === 'string' ? JSON.parse(content) : null } catch { generated = null }
  if (!generated || typeof generated !== 'object') {
    throw new ApiError(502, 'The AI service did not return a valid project.', { code: 'invalid_generation' })
  }

  const media = []
  const mediaIdsByScene = new Map()
  if (ctx.env.PIXABAY_API_KEY) {
    for (const scene of Array.isArray(generated.scenes) ? generated.scenes : []) {
      const query = typeof scene.mediaQuery === 'string' ? scene.mediaQuery.trim() : ''
      if (!query) continue
      try {
        const params = new URLSearchParams({ key: ctx.env.PIXABAY_API_KEY, q: query, per_page: '3', safesearch: 'true' })
        const pixabayResponse = await fetch(`https://pixabay.com/api/videos/?${params}`, { signal: AbortSignal.timeout(20_000) })
        const pixabayText = await pixabayResponse.text().catch(() => '')
        let pixabayData = null
        try { pixabayData = pixabayText ? JSON.parse(pixabayText) : null } catch { pixabayData = null }
        const hit = Array.isArray(pixabayData?.hits) ? pixabayData.hits[0] : null
        const video = hit?.videos?.medium || hit?.videos?.large || hit?.videos?.small || hit?.videos?.tiny
        if (hit && video?.url) {
          const mediaId = `pixabay_${hit.id}`
          if (!media.some((item) => item.mediaId === mediaId)) {
            media.push({
              mediaId,
              source: 'pixabay',
              url: video.url,
              name: (hit.tags || '').split(',')[0]?.trim() || `Pixabay video ${hit.id}`,
              attribution: hit.user || 'Pixabay',
              license: 'Pixabay License',
            })
          }
          mediaIdsByScene.set(scene.sceneId, mediaId)
        }
      } catch {
        // Keep the project usable even if one Pixabay lookup fails.
      }
    }
  }

  const scenes = (Array.isArray(generated.scenes) ? generated.scenes : []).map((scene) => ({
    sceneId: typeof scene.sceneId === 'string' ? scene.sceneId : `s${Math.random().toString(36).slice(2, 8)}`,
    startSeconds: Number.isFinite(scene.startSeconds) ? scene.startSeconds : 0,
    endSeconds: Number.isFinite(scene.endSeconds) ? scene.endSeconds : 1,
    mediaId: mediaIdsByScene.get(scene.sceneId) || '',
    caption: typeof scene.caption === 'string' ? scene.caption : '',
  }))

  const { value, errors } = validateVideoProject({
    title: generated.title,
    objective: generated.objective,
    audience: generated.audience,
    aspectRatio,
    durationSeconds,
    script: generated.script,
    scenes,
    media,
  })
  if (errors.length) {
    throw new ApiError(502, errors.join(' '), { code: 'invalid_generation' })
  }
  return value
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

    const id = await insertProject(ctx, user, value)

    await audit(ctx.env, {
      userId: user.id, action: 'video_project.create', detail: value.title, ip: clientIp(ctx.request),
    })

    const project = await loadProject(ctx.env, id, user.id)
    return json({ project }, 201)
  })

  router.post('/api/video-projects/generate', async (ctx) => {
    const user = await requireUser(ctx)
    const body = await readJson(ctx.request, 16_000)
    const idea = typeof body.idea === 'string' ? body.idea.trim() : ''
    if (!idea) throw new ApiError(400, 'Write an idea for the video.', { code: 'invalid_idea' })

    const aspectRatio = ['9:16', '1:1', '16:9'].includes(body.aspectRatio) ? body.aspectRatio : '9:16'
    const durationSeconds = Number.isFinite(body.durationSeconds) ? Math.round(body.durationSeconds) : 30

    if (!ctx.env.OPENAI_API_KEY) {
      throw new ApiError(503, 'AI generation is not set up on this deployment. The operator needs to set OPENAI_API_KEY.', {
        code: 'not_configured', missing: ['OPENAI_API_KEY'],
      })
    }

    await enforceRateLimit(ctx.env, `video-project:generate:${user.id}`, 10, 600, 'You have generated too many projects recently. Try again later.')

    const prompt = `Create a short video project from this idea: ${idea}
Return only valid JSON with this shape:
{
  "title": "string",
  "objective": "string",
  "audience": "string",
  "aspectRatio": "${aspectRatio}",
  "durationSeconds": ${durationSeconds},
  "script": "string",
  "scenes": [{"sceneId":"s1","startSeconds":0,"endSeconds":5,"caption":"string"}]
}
Rules: scenes must fit within durationSeconds, not overlap, and end after start.`

    let response
    try {
      response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ctx.env.OPENAI_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: prompt }],
          response_format: { type: 'json_object' },
          temperature: 0.7,
        }),
        signal: AbortSignal.timeout(60_000),
      })
    } catch (error) {
      throw new ApiError(502, `Could not reach the AI service: ${error?.message || error}`, { code: 'unreachable' })
    }
    const text = await response.text().catch(() => '')
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { data = null }
    if (!response.ok) {
      throw new ApiError(502, `The AI service returned ${response.status}.`, { code: 'upstream' })
    }
    const content = data?.choices?.[0]?.message?.content
    let generated = null
    try { generated = typeof content === 'string' ? JSON.parse(content) : null } catch { generated = null }
    if (!generated || typeof generated !== 'object') {
      throw new ApiError(502, 'The AI service did not return a valid project.', { code: 'invalid_generation' })
    }

    const { value, errors } = validateVideoProject({ ...generated, aspectRatio, durationSeconds })
    if (errors.length) {
      throw new ApiError(502, errors.join(' '), { code: 'invalid_generation' })
    }

    const id = await insertProject(ctx, user, value)
    await audit(ctx.env, {
      userId: user.id, action: 'video_project.generate', detail: value.title, ip: clientIp(ctx.request),
    })
    const project = await loadProject(ctx.env, id, user.id)
    return json({ project }, 201)
  })

  router.post('/api/video-projects/pipeline', async (ctx) => {
    const user = await requireUser(ctx)
    const body = await readJson(ctx.request, 16_000)
    const idea = typeof body.idea === 'string' ? body.idea.trim() : ''
    if (!idea) throw new ApiError(400, 'Write an idea for the video.', { code: 'invalid_idea' })

    const aspectRatio = ['9:16', '1:1', '16:9'].includes(body.aspectRatio) ? body.aspectRatio : '9:16'
    const durationSeconds = Number.isFinite(body.durationSeconds) ? Math.round(body.durationSeconds) : 30

    if (!ctx.env.OPENAI_API_KEY) {
      throw new ApiError(503, 'AI generation is not set up on this deployment. The operator needs to set OPENAI_API_KEY.', {
        code: 'not_configured', missing: ['OPENAI_API_KEY'],
      })
    }

    await enforceRateLimit(ctx.env, `video-project:pipeline:${user.id}`, 10, 600, 'You have generated too many projects recently. Try again later.')

    const value = await generateVideoProjectDraft(ctx, idea, aspectRatio, durationSeconds)

    const id = await insertProject(ctx, user, value)
    await audit(ctx.env, {
      userId: user.id, action: 'video_project.pipeline', detail: value.title, ip: clientIp(ctx.request),
    })
    const project = await loadProject(ctx.env, id, user.id)
    return json({ project }, 201)
  })

  router.post('/api/video-projects/storyboard', async (ctx) => {
    const user = await requireUser(ctx)
    const body = await readJson(ctx.request, 16_000)
    const idea = typeof body.idea === 'string' ? body.idea.trim() : ''
    if (!idea) throw new ApiError(400, 'Write an idea for the video.', { code: 'invalid_idea' })

    const aspectRatio = ['9:16', '1:1', '16:9'].includes(body.aspectRatio) ? body.aspectRatio : '9:16'
    const durationSeconds = Number.isFinite(body.durationSeconds) ? Math.round(body.durationSeconds) : 30

    await enforceRateLimit(ctx.env, `video-project:storyboard:${user.id}`, 10, 600, 'You have generated too many storyboards recently. Try again later.')

    const value = await generateVideoProjectDraft(ctx, idea, aspectRatio, durationSeconds)
    return json({ project: value })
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

    const project = await persistProject(ctx, user, ctx.params.id, value)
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

  router.post('/api/video-projects/:id/scenes/:sceneId/media', async (ctx) => {
    const user = await requireUser(ctx)
    const existing = await loadProject(ctx.env, ctx.params.id, user.id)
    if (!existing) throw new ApiError(404, 'That video project does not exist.')

    const body = await readJson(ctx.request, 64_000)
    const media = body.media || body
    if (!media || !media.mediaId) {
      throw new ApiError(400, 'media.mediaId is required.', { code: 'invalid_media' })
    }
    const sceneExists = (existing.scenes || []).some((scene) => scene.sceneId === ctx.params.sceneId)
    if (!sceneExists) throw new ApiError(404, 'That scene does not exist.')

    const item = {
      mediaId: String(media.mediaId).trim(),
      source: String(media.source || 'pixabay').trim() || 'pixabay',
      url: String(media.url || '').trim(),
      name: String(media.name || '').trim(),
      attribution: String(media.attribution || '').trim(),
      license: String(media.license || '').trim(),
    }

    const mediaList = [...(existing.media || [])]
    const mediaIndex = mediaList.findIndex((entry) => entry.mediaId === item.mediaId)
    if (mediaIndex >= 0) mediaList[mediaIndex] = item
    else mediaList.push(item)

    const scenes = (existing.scenes || []).map((scene) =>
      scene.sceneId === ctx.params.sceneId ? { ...scene, mediaId: item.mediaId } : scene,
    )

    const merged = { ...existing, scenes, media: mediaList }
    const { value, errors } = validateVideoProject(merged)
    if (errors.length) {
      throw new ApiError(400, errors.join(' '), { code: 'invalid_project' })
    }

    await enforceRateLimit(
      ctx.env, `video-project:attach:${user.id}`, 60, 600,
      'You have updated too many video projects recently. Try again later.',
    )

    const project = await persistProject(ctx, user, ctx.params.id, value)
    return json({ project })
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