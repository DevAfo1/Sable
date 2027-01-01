// Video studio: generate a script and storyboard before creating a project.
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
  const generateButton = h('button', { class: 'btn btn-primary', type: 'button' }, 'Generate storyboard', icon('sparkles', 16))
  const createButton = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Create project', icon('plus', 16))
  createButton.disabled = true
  const preview = h('div', { class: 'video-storyboard-preview', hidden: true })
  let draft = null

  generateButton.addEventListener('click', async () => {
    error.hidden = true
    const text = idea.value.trim()
    if (!text) { error.textContent = 'Write an idea for the video.'; error.hidden = false; idea.focus(); return }
    generateButton.disabled = true
    try {
      const data = await api('/api/video-projects/storyboard', {
        method: 'POST',
        body: { idea: text, aspectRatio: aspectRatio.value, durationSeconds: Number(durationSeconds.value) || 30 },
      })
      draft = data.project
      const mediaById = new Map((draft.media || []).map((item) => [item.mediaId, item]))
      preview.replaceChildren(
        h('h2', null, draft.title || 'Storyboard'),
        h('p', { class: 'hint' }, draft.script || ''),
        h('div', null, ...(draft.scenes || []).map((scene) => {
          const clip = mediaById.get(scene.mediaId)
          return h('div', { class: 'card', style: { padding: '8px', marginBottom: '8px' } },
            h('strong', null, `${scene.sceneId}: ${scene.startSeconds}s–${scene.endSeconds}s`),
            h('div', { class: 'hint' }, scene.caption || ''),
            clip ? h('div', { class: 'hint' }, `Footage: ${clip.name} — ${clip.attribution || 'Pixabay'} (${clip.license || 'Pixabay License'})`) : null,
          )
        })),
      )
      preview.hidden = false
      createButton.disabled = false
      toast('Storyboard generated.', 'success')
    } catch (failure) {
      error.textContent = failure?.message || 'Could not generate the storyboard.'
      error.hidden = false
    } finally {
      generateButton.disabled = false
    }
  })

  createButton.addEventListener('click', async () => {
    if (!draft) return
    createButton.disabled = true
    try {
      const created = await api('/api/video-projects', { method: 'POST', body: draft })
      toast('Project created.', 'success')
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
      h('p', { class: 'page-sub' }, 'Generate a script and storyboard before creating a project.'),
      error,
      h('div', { class: 'field' }, h('label', null, 'Idea'), idea),
      h('div', { class: 'field' }, h('label', null, 'Aspect ratio'), aspectRatio),
      h('div', { class: 'field' }, h('label', null, 'Duration (seconds)'), durationSeconds),
      h('div', { style: { display: 'flex', gap: '8px' } }, generateButton, createButton),
      preview,
    ),
  )
  return workspaceShell({ active: 'video-studio', title: 'Video studio', children: body })
}