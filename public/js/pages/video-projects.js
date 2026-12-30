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
    const saveButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Save')
    const exportButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Export OpenReel')
    const deleteButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Delete')
    const versionsButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Versions')
    const versionsBox = h('div', { class: 'video-versions', hidden: true })

    saveButton.addEventListener('click', async () => {
      try {
        await api(`/api/video-projects/${encodeURIComponent(project.projectId)}`, {
          method: 'PATCH',
          body: { title: titleInput.value.trim() || project.title, status: statusSelect.value },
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

    exportButton.addEventListener('click', async () => {
      try {
        const data = await api(`/api/video-projects/${encodeURIComponent(project.projectId)}/openreel`)
        const blob = new Blob([JSON.stringify(data.openreel, null, 2)], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const link = h('a', { href: url, download: `${project.title || 'video-project'}.openreel.json` })
        document.body.appendChild(link)
        link.click()
        link.remove()
        URL.revokeObjectURL(url)
        toast('Exported OpenReel JSON.', 'success')
      } catch (failure) {
        toast(failure?.message || 'Could not export project.', 'error')
      }
    })

    return h('div', { class: 'card', style: { marginBottom: '12px', padding: '12px' } },
      h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '8px' } },
        titleInput,
        statusSelect,
      ),
      h('div', { style: { display: 'flex', gap: '8px' } },
        saveButton,
        exportButton,
        deleteButton,
        versionsButton,
      ),
      versionsBox,
    )
  }

  async function runSearch() {
    searchResults.replaceChildren(h('p', { class: 'hint' }, 'Searching…'))
    try {
      const data = await api(`/api/media/pixabay?q=${encodeURIComponent(mediaSearch.value.trim())}`)
      const items = data.items || []
      if (!items.length) {
        searchResults.replaceChildren(h('p', { class: 'hint' }, 'No footage found.'))
        return
      }
      searchResults.replaceChildren(...items.map((item) => {
        const useButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Use')
        useButton.addEventListener('click', () => {
          if (!selectedMedia.some((m) => m.mediaId === item.mediaId)) {
            selectedMedia.push(item)
            renderSelected()
          }
        })
        return h('div', { class: 'card', style: { padding: '8px', marginBottom: '8px' } },
          h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', justifyContent: 'space-between' } },
            h('div', null,
              h('strong', null, item.name),
              h('div', { class: 'hint' }, `${item.attribution} · ${item.license}`),
            ),
            useButton,
          ),
        )
      }))
    } catch (failure) {
      searchResults.replaceChildren(h('p', { class: 'form-error' }, failure?.message || 'Search failed.'))
    }
  }

  function renderSelected() {
    if (!selectedMedia.length) {
      selectedList.replaceChildren(h('p', { class: 'hint' }, 'No media selected.'))
      return
    }
    selectedList.replaceChildren(...selectedMedia.map((item) =>
      h('div', { class: 'hint' }, `${item.name} · ${item.attribution} · ${item.license}`),
    ))
  }

  searchButton.addEventListener('click', runSearch)
  renderSelected()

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