// Simple studio: turn an idea into a canonical video project and export it.
import { api } from '../api.js'
import { h, icon, toast } from '../ui.js'
import { workspaceShell } from '../shell.js'

export function videoStudioPage() {
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true })
  const idea = h('textarea', { class: 'input', rows: '4', placeholder: 'Describe the video you want…' })
  const aspectRatio = h('select', { class: 'input' },
    h('option', { value: '9:16' }, '9:16'),
    h('option', { value: '1:1' }, '1:1'),
    h('option', { value: '16:9' }, '16:9'),
  )
  const durationSeconds = h('input', { class: 'input', type: 'number', min: '1', max: '3600', value: '30' })
  const createButton = h('button', { class: 'btn btn-primary', type: 'button' }, 'Create and export', icon('sparkles', 16))

  createButton.addEventListener('click', async () => {
    error.hidden = true
    const text = idea.value.trim()
    if (!text) { error.textContent = 'Write an idea for the video.'; error.hidden = false; idea.focus(); return }
    createButton.disabled = true
    try {
      const created = await api('/api/video-projects', {
        method: 'POST',
        body: {
          title: text.slice(0, 80),
          aspectRatio: aspectRatio.value,
          durationSeconds: Number(durationSeconds.value) || 30,
          script: text,
        },
      })
      const projectId = created.project.projectId
      const exported = await api(`/api/video-projects/${encodeURIComponent(projectId)}/openreel`)
      const blob = new Blob([JSON.stringify(exported.openreel, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = h('a', { href: url, download: `${text.slice(0, 40) || 'video-project'}.openreel.json` })
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      toast('Project created and exported.', 'success')
    } catch (failure) {
      error.textContent = failure?.message || 'Could not create the project.'
      error.hidden = false
    } finally {
      createButton.disabled = false
    }
  })

  const body = h('div', { class: 'page' },
    h('div', { class: 'page-inner narrow' },
      h('h1', null, 'Video studio'),
      h('p', { class: 'page-sub' }, 'Turn an idea into a canonical video project and download its OpenReel export.'),
      error,
      h('div', { class: 'field' }, h('label', null, 'Idea'), idea),
      h('div', { class: 'field' }, h('label', null, 'Aspect ratio'), aspectRatio),
      h('div', { class: 'field' }, h('label', null, 'Duration (seconds)'), durationSeconds),
      createButton,
    ),
  )
  return workspaceShell({ active: 'video-studio', title: 'Video studio', children: body })
}