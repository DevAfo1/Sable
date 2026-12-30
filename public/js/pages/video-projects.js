// Minimal page for canonical Sable video projects.
import { api } from '../api.js'
import { h, icon, toast } from '../ui.js'
import { workspaceShell } from '../shell.js'

export function videoProjectsPage() {
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true })
  const list = h('div', { class: 'video-project-list' })

  const title = h('input', { class: 'input', placeholder: 'Project title' })
  const mediaSearch = h('input', { class: 'input', placeholder: 'Search Pixabay footage' })
  const searchButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Search')
  const searchResults = h('div', { class: 'video-search-results' })
  const selectedMedia = []
  const selectedList = h('div', { class: 'video-selected-media' })
  const aspectRatio = h('select', { class: 'input' },
    h('option', { value: '9:16' }, '9:16'),
    h('option', { value: '1:1' }, '1:1'),
    h('option', { value: '16:9' }, '16:9'),
  )
  const durationSeconds = h('input', { class: 'input', type: 'number', min: '1', max: '3600', value: '30' })
  const script = h('textarea', { class: 'input', rows: '3', placeholder: 'Script or brief' })
  const createButton = h('button', { class: 'btn btn-primary', type: 'button' }, 'Create project', icon('plus', 16))

  async function load() {
    list.replaceChildren(h('p', { class: 'hint' }, 'Loading…'))
    try {
      const data = await api('/api/video-projects')
      const projects = data.projects || []
      if (!projects.length) {
        list.replaceChildren(h('p', { class: 'hint' }, 'No video projects yet.'))
        return
      }
      list.replaceChildren(...projects.map(renderProject))
    } catch (failure) {
      list.replaceChildren(h('p', { class: 'form-error' }, failure?.message || 'Could not load projects.'))
    }
  }

  function renderProject(project) {
    const titleInput = h('input', { class: 'input', value: project.title })
    const statusSelect = h('select', { class: 'input' },
      h('option', { value: 'draft' }, 'Draft'),
      h('option', { value: 'ready' }, 'Ready'),
      h('option', { value: 'archived' }, 'Archived'),
    )
    statusSelect.value = project.status || 'draft'
    const scriptInput = h('textarea', { class: 'input', rows: '3' }, project.script || '')
    const durationInput = h('input', { class: 'input', type: 'number', min: '1', max: '3600', value: String(project.durationSeconds || 30) })
    const scenesBox = h('div', { class: 'video-scenes' })
    const mediaBox = h('div', { class: 'video-media' })
    const saveButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Save')
    const deleteButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Delete')
    const versionsButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Versions')
    const versionsBox = h('div', { class: 'video-versions', hidden: true })
    const addSceneButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Add scene')
    const addMediaButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Add media')

    const sceneRows = (project.scenes || []).map((scene) => ({
      sceneId: h('input', { class: 'input', value: scene.sceneId || '' }),
      startSeconds: h('input', { class: 'input', type: 'number', value: String(scene.startSeconds ?? 0) }),
      endSeconds: h('input', { class: 'input', type: 'number', value: String(scene.endSeconds ?? 1) }),
      mediaId: h('input', { class: 'input', value: scene.mediaId || '' }),
      caption: h('input', { class: 'input', value: scene.caption || '' }),
    }))
    const mediaRows = (project.media || []).map((item) => ({
      mediaId: h('input', { class: 'input', value: item.mediaId || '' }),
      source: h('input', { class: 'input', value: item.source || 'pixabay' }),
      url: h('input', { class: 'input', value: item.url || '' }),
      name: h('input', { class: 'input', value: item.name || '' }),
      attribution: h('input', { class: 'input', value: item.attribution || '' }),
      license: h('input', { class: 'input', value: item.license || '' }),
    }))

    function renderScenes() {
      scenesBox.replaceChildren(...sceneRows.map((row) =>
        h('div', { style: { display: 'grid', gap: '4px', marginBottom: '8px' } },
          row.sceneId, row.startSeconds, row.endSeconds, row.mediaId, row.caption,
        ),
      ), addSceneButton)
    }
    function renderMedia() {
      mediaBox.replaceChildren(...mediaRows.map((row) =>
        h('div', { style: { display: 'grid', gap: '4px', marginBottom: '8px' } },
          row.mediaId, row.source, row.url, row.name, row.attribution, row.license,
        ),
      ), addMediaButton)
    }
    renderScenes()
    renderMedia()

    addSceneButton.addEventListener('click', () => {
      sceneRows.push({
        sceneId: h('input', { class: 'input', value: `s${sceneRows.length + 1}` }),
        startSeconds: h('input', { class: 'input', type: 'number', value: '0' }),
        endSeconds: h('input', { class: 'input', type: 'number', value: '5' }),
        mediaId: h('input', { class: 'input', value: '' }),
        caption: h('input', { class: 'input', value: '' }),
      })
      renderScenes()
    })
    addMediaButton.addEventListener('click', () => {
      mediaRows.push({
        mediaId: h('input', { class: 'input', value: `m${mediaRows.length + 1}` }),
        source: h('input', { class: 'input', value: 'pixabay' }),
        url: h('input', { class: 'input', value: '' }),
        name: h('input', { class: 'input', value: '' }),
        attribution: h('input', { class: 'input', value: '' }),
        license: h('input', { class: 'input', value: '' }),
      })
      renderMedia()
    })

    saveButton.addEventListener('click', async () => {
      try {
        await api(`/api/video-projects/${encodeURIComponent(project.projectId)}`, {
          method: 'PATCH',
          body: {
            title: titleInput.value.trim() || project.title,
            status: statusSelect.value,
            script: scriptInput.value,
            durationSeconds: Number(durationInput.value) || project.durationSeconds,
            scenes: sceneRows.map((row) => ({
              sceneId: row.sceneId.value.trim(),
              startSeconds: Number(row.startSeconds.value) || 0,
              endSeconds: Number(row.endSeconds.value) || 1,
              mediaId: row.mediaId.value.trim(),
              caption: row.caption.value.trim(),
            })),
            media: mediaRows.map((row) => ({
              mediaId: row.mediaId.value.trim(),
              source: row.source.value.trim() || 'pixabay',
              url: row.url.value.trim(),
              name: row.name.value.trim(),
              attribution: row.attribution.value.trim(),
              license: row.license.value.trim(),
            })),
          },
        })
        toast('Project saved.', 'success')
        await load()
      } catch (failure) {
        toast(failure?.message || 'Could not save project.', 'error')
      }
    })

    deleteButton.addEventListener('click', async () => {
      if (!window.confirm('Delete this video project?')) return
      try {
        await api(`/api/video-projects/${encodeURIComponent(project.projectId)}`, { method: 'DELETE' })
        toast('Project deleted.', 'success')
        await load()
      } catch (failure) {
        toast(failure?.message || 'Could not delete project.', 'error')
      }
    })

    versionsButton.addEventListener('click', async () => {
      versionsBox.hidden = !versionsBox.hidden
      if (versionsBox.hidden) return
      versionsBox.replaceChildren(h('p', { class: 'hint' }, 'Loading versions…'))
      try {
        const data = await api(`/api/video-projects/${encodeURIComponent(project.projectId)}/versions`)
        const versions = data.versions || []
        if (!versions.length) {
          versionsBox.replaceChildren(h('p', { class: 'hint' }, 'No saved versions.'))
          return
        }
        versionsBox.replaceChildren(...versions.map((version) => {
          const restoreButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Restore')
          restoreButton.addEventListener('click', async () => {
            if (!window.confirm('Replace this project with the selected version?')) return
            try {
              await api(`/api/video-projects/${encodeURIComponent(project.projectId)}/versions/${encodeURIComponent(version.versionId)}/restore`, { method: 'POST' })
              toast('Project restored.', 'success')
              await load()
            } catch (failure) {
              toast(failure?.message || 'Could not restore version.', 'error')
            }
          })
          return h('div', { class: 'hint', style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '4px' } },
            h('span', null, version.name || version.versionId),
            restoreButton,
          )
        }))
      } catch (failure) {
        versionsBox.replaceChildren(h('p', { class: 'form-error' }, failure?.message || 'Could not load versions.'))
      }
    })

    const sceneOptions = (project.scenes || []).map((scene) =>
      h('option', { value: scene.sceneId }, scene.sceneId),
    )
    const attachSceneSelect = h('select', { class: 'input' }, ...sceneOptions)
    const attachQuery = h('input', { class: 'input', placeholder: 'Search Pixabay…' })
    const attachSearchButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Search')
    const attachResults = h('div', { class: 'video-attach-results' })
    if (!sceneOptions.length) attachSceneSelect.disabled = true

    attachSearchButton.addEventListener('click', async () => {
      const query = attachQuery.value.trim()
      if (!query) return
      attachResults.replaceChildren(h('p', { class: 'hint' }, 'Searching…'))
      try {
        const data = await api(`/api/media/pixabay?q=${encodeURIComponent(query)}&per_page=6`)
        const items = data.items || []
        if (!items.length) {
          attachResults.replaceChildren(h('p', { class: 'hint' }, 'No results.'))
          return
        }
        attachResults.replaceChildren(...items.map((item) => {
          const attachButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Attach to scene')
          attachButton.addEventListener('click', async () => {
            const sceneId = attachSceneSelect.value
            if (!sceneId) return
            try {
              await api(`/api/video-projects/${encodeURIComponent(project.projectId)}/scenes/${encodeURIComponent(sceneId)}/media`, {
                method: 'POST',
                body: { media: item },
              })
              toast('Media attached to scene.', 'success')
              await load()
            } catch (failure) {
              toast(failure?.message || 'Could not attach media.', 'error')
            }
          })
          return h('div', { class: 'card', style: { padding: '8px', marginBottom: '8px', display: 'flex', gap: '8px', alignItems: 'center' } },
            item.thumbnailUrl ? h('img', { src: item.thumbnailUrl, alt: item.name, width: '64', height: '36', style: { objectFit: 'cover' } }) : null,
            h('span', { style: { flex: '1' } }, item.name),
            attachButton,
          )
        }))
      } catch (failure) {
        attachResults.replaceChildren(h('p', { class: 'form-error' }, failure?.message || 'Could not search Pixabay.'))
      }
    })

    return h('div', { class: 'card', style: { marginBottom: '12px', padding: '12px' } },
      h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '8px' } },
        titleInput,
        statusSelect,
      ),
      h('div', { class: 'field' }, h('label', null, 'Script'), scriptInput),
      h('div', { class: 'field' }, h('label', null, 'Duration (seconds)'), durationInput),
      h('h3', null, 'Scenes'),
      scenesBox,
      h('h3', null, 'Media'),
      mediaBox,
      h('h3', null, 'Attach Pixabay media to a scene'),
      h('div', { style: { display: 'flex', gap: '8px', marginBottom: '8px' } }, attachSceneSelect, attachQuery, attachSearchButton),
      attachResults,
      h('div', { style: { display: 'flex', gap: '8px', marginTop: '8px' } },
        saveButton,
        deleteButton,
        versionsButton,
      ),
      versionsBox,
    )
  }

  createButton.addEventListener('click', async () => {
    error.hidden = true
    const value = title.value.trim()
    if (!value) { error.textContent = 'Write a project title.'; error.hidden = false; title.focus(); return }
    createButton.disabled = true
    try {
      await api('/api/video-projects', {
        method: 'POST',
        body: {
          title: value,
          aspectRatio: aspectRatio.value,
          durationSeconds: Number(durationSeconds.value) || 30,
          script: script.value,
          media: selectedMedia.map((item) => ({
            mediaId: item.mediaId,
            source: item.source,
            url: item.url,
            name: item.name,
            attribution: item.attribution,
            license: item.license,
          })),
          scenes: selectedMedia.length
            ? [{ sceneId: 's1', startSeconds: 0, endSeconds: Math.min(5, Number(durationSeconds.value) || 30), mediaId: selectedMedia[0].mediaId }]
            : [],
        },
      })
      toast('Project created.', 'success')
      title.value = ''
      script.value = ''
      await load()
    } catch (failure) {
      error.textContent = failure?.message || 'Could not create project.'
      error.hidden = false
    } finally {
      createButton.disabled = false
    }
  })

  const body = h('div', { class: 'page' },
    h('div', { class: 'page-inner' },
      h('h1', null, 'Video projects'),
      h('p', { class: 'page-sub' }, 'Create, edit, and export canonical Sable video projects.'),
      error,
      h('div', { class: 'card', style: { padding: '12px', marginBottom: '16px' } },
        h('div', { class: 'field' }, h('label', null, 'Title'), title),
        h('div', { class: 'field' }, h('label', null, 'Aspect ratio'), aspectRatio),
        h('div', { class: 'field' }, h('label', null, 'Duration (seconds)'), durationSeconds),
        h('div', { class: 'field' }, h('label', null, 'Script'), script),
        h('div', { class: 'field' }, h('label', null, 'Pixabay footage'), mediaSearch),
        searchButton,
        searchResults,
        selectedList,
        createButton,
      ),
      list,
    ),
  )

  load()
  return workspaceShell({ active: 'video-projects', title: 'Video projects', children: body })
}