// Minimal page for canonical Sable video projects: list, create, edit, export.
import { api } from '../api.js'
import { h, icon, toast } from '../ui.js'
import { workspaceShell } from '../shell.js'

const ASPECTS = ['9:16', '1:1', '16:9']

function resolutionFor(aspect) {
  if (aspect === '9:16') return { width: 1080, height: 1920 }
  if (aspect === '1:1') return { width: 1080, height: 1080 }
  return { width: 1920, height: 1080 }
}

function aspectSelect(value) {
  const select = h('select', { class: 'input', 'aria-label': 'Aspect ratio' },
    ...ASPECTS.map((aspect) => h('option', { value: aspect }, aspect)),
  )
  select.value = ASPECTS.includes(value) ? value : '9:16'
  return select
}

export function videoProjectsPage() {
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true })
  const list = h('div', { class: 'video-project-list' })

  const title = h('input', { class: 'input', placeholder: 'Project title' })
  const aspectRatio = aspectSelect('9:16')
  const durationSeconds = h('input', { class: 'input', type: 'number', min: '1', max: '3600', value: '30', 'aria-label': 'Duration (seconds)' })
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
    const projectTitle = h('input', { class: 'input', value: project.title || '', placeholder: 'Project title' })
    const projectAspect = aspectSelect(project.aspectRatio)
    const projectDuration = h('input', {
      class: 'input', type: 'number', min: '1', max: '3600',
      value: String(project.durationSeconds || 30), 'aria-label': 'Duration (seconds)',
    })
    const projectScript = h('textarea', { class: 'input', rows: '3', placeholder: 'Script or brief' }, project.script || '')
    const saveButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Save')
    const exportButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Export OpenReel')

    saveButton.addEventListener('click', async () => {
      const nextTitle = projectTitle.value.trim()
      if (!nextTitle) {
        toast('Write a project title.', 'error')
        return
      }
      const nextAspect = projectAspect.value
      const size = resolutionFor(nextAspect)
      try {
        await api(`/api/video-projects/${encodeURIComponent(project.projectId)}`, {
          method: 'PATCH',
          body: {
            title: nextTitle,
            aspectRatio: nextAspect,
            width: size.width,
            height: size.height,
            durationSeconds: Number(projectDuration.value) || project.durationSeconds,
            script: projectScript.value,
          },
        })
        toast('Project saved.', 'success')
        await load()
      } catch (failure) {
        toast(failure?.message || 'Could not save project.', 'error')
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

    return h('div', { class: 'card video-project-item', style: { marginBottom: '12px', padding: '12px' } },
      h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '8px' } },
        projectTitle,
        projectAspect,
        projectDuration,
      ),
      h('div', { class: 'field' }, h('label', null, 'Script'), projectScript),
      h('div', { style: { display: 'flex', gap: '8px', marginTop: '8px' } },
        saveButton,
        exportButton,
      ),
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
      h('p', { class: 'page-sub' }, 'List, create, edit, and export video projects.'),
      error,
      h('div', { class: 'card', style: { padding: '12px', marginBottom: '16px' } },
        h('div', { class: 'field' }, h('label', null, 'Title'), title),
        h('div', { class: 'field' }, h('label', null, 'Aspect ratio'), aspectRatio),
        h('div', { class: 'field' }, h('label', null, 'Duration (seconds)'), durationSeconds),
        h('div', { class: 'field' }, h('label', null, 'Script'), script),
        createButton,
      ),
      list,
    ),
  )

  load()
  return workspaceShell({ active: 'video-projects', title: 'Video projects', children: body })
}
