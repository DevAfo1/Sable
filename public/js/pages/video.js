// Video: short text-to-video generations on the operator's own ComfyUI server.
// Nothing here is simulated. When the server has no ComfyUI URL the page says
// so plainly; when it does, each Generate press queues one real workflow and
// the card below polls until ComfyUI reports a finished file or an error.
// Videos stay on the ComfyUI server and are streamed through Sable for their
// owner only, so removing a card never deletes the file on ComfyUI.
import { api } from '../api.js'
import { h, icon, relativeTime, confirmDialog, toast } from '../ui.js'
import { workspaceShell } from '../shell.js'
import { navigate } from '../router.js'
import { openVideoEditor } from '../video-editor.js'

const MAX_PROMPT = 1500
const MAX_NEGATIVE = 1000
const MAX_SEED = 4294967295
const DEFAULT_POLL_MS = 4000

export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return minutes ? `${minutes}m ${seconds}s` : `${seconds}s`
}

function codeList(names) {
  return names
    .map((name) => h('code', { class: 'code-name' }, name))
    .flatMap((code, index) => (index ? [', ', code] : [code]))
}

function setupPanel(video) {
  if (!video || video.configured !== false) return null
  const missing = Array.isArray(video.missing) ? video.missing : []
  let reason
  if (missing.length) {
    reason = [
      'Generating a video needs a self-hosted ComfyUI server. The operator needs to set ',
      ...codeList(missing),
      ' on the server, with the Wan 2.1 T2V 1.3B model files installed there. Nothing is simulated in the meantime.',
    ]
  } else if (video.urlProblem) {
    reason = `The server’s ComfyUI setting needs fixing: ${video.urlProblem}`
  } else if (video.workflowProblem) {
    reason = `The server’s ComfyUI workflow setting needs fixing: ${video.workflowProblem}`
  } else {
    reason = 'Generating a video needs a self-hosted ComfyUI server. The operator needs to finish the ComfyUI settings on the server. Nothing is simulated in the meantime.'
  }
  return h('div', { class: 'card deploy-setup video-setup', id: 'video-setup' },
    h('h2', null, icon('lock', 16), ' Video generation is not set up on this deployment'),
    h('p', { class: 'card-sub' }, ...reason),
    h('p', { class: 'card-sub' },
      'Sable only talks to a ComfyUI server you run yourself, using free and open-source software. It never calls a paid video service.',
    ),
  )
}

async function removeVideo(item, onRemoved) {
  const ok = await confirmDialog({
    title: 'Remove this video from Sable?',
    message: 'This removes the entry and its prompt from Sable. It does not cancel the job on the ComfyUI server and does not delete the video file stored there.',
    confirmLabel: 'Remove video',
    danger: true,
  })
  if (!ok) return
  try {
    await api(`/api/videos/${encodeURIComponent(item.id)}`, { method: 'DELETE' })
  } catch (error) {
    if (error?.status !== 404) {
      toast(error?.message || 'Could not remove the video.', 'error')
      return
    }
  }
  onRemoved(item)
  toast('Video removed from Sable.', 'success')
}

function facts(item) {
  return h('dl', { class: 'video-facts' },
    h('div', null, h('dt', null, 'Model'), h('dd', null, item.model || 'ComfyUI')),
    h('div', null, h('dt', null, 'Seed'), h('dd', { class: 'deploy-mono' }, String(item.seed ?? '—'))),
    h('div', null, h('dt', null, 'Created'), h('dd', null, relativeTime(item.createdAt))),
  )
}

function actionRow(children) {
  return h('div', { class: 'site-card-actions video-card-actions' }, ...children)
}

function videoCard(item, { onRemove, onReuse, onEdit }) {
  const prompt = item.prompt || ''
  const removeBtn = h('button', {
    type: 'button', class: 'btn btn-ghost btn-sm', onClick: () => onRemove(item),
  }, icon('trash', 14), 'Remove')
  const reuseBtn = h('button', {
    type: 'button', class: 'btn btn-ghost btn-sm', onClick: () => onReuse(item),
  }, icon('refresh', 14), 'Reuse settings')
  const editBtn = h('button', {
    type: 'button', class: 'btn btn-secondary btn-sm', dataset: { action: 'edit' }, onClick: () => onEdit(item),
  }, icon('pencil', 14), 'Edit')

  if (item.status === 'succeeded' && item.fileUrl) {
    const source = h('source', { src: item.fileUrl, type: item.mime || 'video/mp4' })
    const player = h('video', {
      class: 'video-player', controls: true, preload: 'metadata', playsinline: true,
      'aria-label': `Generated video: ${prompt.slice(0, 120)}`,
    }, source)
    const downloadName = String(item.filename || 'sable-video.mp4').split(/[\\/]/).pop()
    return h('article', { class: 'video-card', dataset: { videoId: item.id, status: 'succeeded' } },
      h('div', { class: 'video-frame' }, player),
      h('div', { class: 'video-body' },
        h('div', { class: 'video-card-top' },
          h('p', { class: 'video-prompt' }, prompt),
          h('span', { class: 'badge badge-ok' }, icon('check', 12), 'Ready'),
        ),
        facts(item),
        actionRow([
          h('a', { class: 'btn btn-secondary btn-sm', href: item.fileUrl, download: downloadName }, icon('download', 14), 'Download'),
          editBtn,
          reuseBtn,
          removeBtn,
        ]),
      ),
    )
  }

  if (item.status === 'processing') {
    const elapsed = h('p', { class: 'video-elapsed', 'data-elapsed': '' }, `Generating… ${formatElapsed(Date.now() - item.createdAt)}`)
    return h('article', {
      class: 'video-card video-card-processing', dataset: { videoId: item.id, status: 'processing', createdAt: String(item.createdAt || '') },
      'aria-busy': 'true',
    },
      h('div', { class: 'video-processing' },
        h('span', { class: 'video-spinner', 'aria-hidden': 'true' }),
        h('div', null,
          h('h3', null, 'Generating video on ComfyUI'),
          elapsed,
          h('p', { class: 'video-hint' }, 'Videos can take several minutes on the ComfyUI server. You can leave this page; come back later to see the result.'),
        ),
        h('span', { class: 'badge badge-warn' }, 'Generating'),
      ),
      h('div', { class: 'video-body' },
        h('p', { class: 'video-prompt' }, prompt),
        facts(item),
        actionRow([removeBtn]),
      ),
    )
  }

  return h('article', { class: 'video-card', dataset: { videoId: item.id, status: 'failed' } },
    h('div', { class: 'video-body' },
      h('div', { class: 'video-card-top' },
        h('p', { class: 'video-prompt' }, prompt),
        h('span', { class: 'badge badge-danger' }, icon('alert', 12), 'Failed'),
      ),
      h('p', { class: 'video-failed', role: 'note' }, item.error || 'ComfyUI could not finish this video.'),
      facts(item),
      actionRow([reuseBtn, removeBtn]),
    ),
  )
}

export async function videoPage({ pollMs = DEFAULT_POLL_MS } = {}) {
  let data
  try {
    data = await api('/api/videos')
  } catch (error) {
    if (error?.status === 401) throw error
    const page = h('div', { class: 'page' },
      h('div', { class: 'page-inner narrow' },
        h('div', { class: 'error-state' },
          h('span', { class: 'empty-mark' }, icon('alert', 24)),
          h('h1', null, 'We could not load your videos.'),
          h('p', null, error?.message || 'Check your connection and try again.'),
          h('div', { class: 'hero-actions', style: { justifyContent: 'center' } },
            h('button', { type: 'button', class: 'btn btn-primary', onClick: () => { navigate('/app/video') } }, 'Try again'),
          ),
        ),
      ),
    )
    return workspaceShell({ active: 'video', title: 'Video', children: page })
  }

  let videoConfig = data?.video && typeof data.video === 'object'
    ? data.video
    : { configured: false, missing: ['COMFYUI_URL'], model: 'Wan 2.1 T2V 1.3B', defaultNegative: '', customWorkflow: false }
  let videos = (Array.isArray(data?.videos) ? data.videos : []).filter((item) => item && typeof item.id === 'string')

  let root = null
  let pollTimer = null
  let polling = false

  const isAlive = () => !!root && root.isConnected

  const setupHost = h('div', { id: 'video-setup-host' })
  const listHost = h('div', { class: 'video-list', id: 'video-list', 'aria-live': 'polite' })
  const emptyHost = h('div', { id: 'videos-empty' },
    h('div', { class: 'empty-state' },
      h('span', { class: 'empty-mark' }, icon('video', 22)),
      h('h3', null, 'No videos yet'),
      h('p', null, 'Describe a scene above and press Generate video. Finished videos appear here, ready to play, download or remove.'),
    ),
  )
  const errorBox = h('div', { class: 'form-error', id: 'video-error', role: 'alert', hidden: true },
    icon('alert', 16), h('span', { class: 'video-error-text' }))

  const showError = (message) => {
    const text = String(message || '')
    errorBox.hidden = !text
    errorBox.querySelector('.video-error-text').textContent = text
  }

  const promptInput = h('textarea', {
    class: 'textarea', id: 'video-prompt', name: 'prompt', rows: '3', maxlength: String(MAX_PROMPT), required: true,
    placeholder: 'A fox running across a snowy field at sunset, tracking camera, soft light',
    'aria-describedby': 'video-prompt-hint video-prompt-count',
  })
  const promptCount = h('span', { class: 'hint video-count', id: 'video-prompt-count' }, `0 / ${MAX_PROMPT}`)
  promptInput.addEventListener('input', () => { promptCount.textContent = `${promptInput.value.length} / ${MAX_PROMPT}` })

  const negativeInput = h('textarea', {
    class: 'textarea video-negative', id: 'video-negative', name: 'negativePrompt', rows: '3', maxlength: String(MAX_NEGATIVE),
    placeholder: 'What to avoid in the video',
  })
  negativeInput.value = typeof videoConfig.defaultNegative === 'string' ? videoConfig.defaultNegative : ''

  const seedInput = h('input', {
    class: 'input', id: 'video-seed', name: 'seed', type: 'number', min: '0', max: String(MAX_SEED), step: '1',
    inputmode: 'numeric', placeholder: 'Random', autocomplete: 'off',
  })

  const options = h('details', { class: 'video-options', id: 'video-options' },
    h('summary', null, 'Options: negative prompt and seed'),
    h('div', { class: 'video-options-grid' },
      h('div', { class: 'field' },
        h('label', { for: 'video-negative' }, 'Negative prompt'),
        negativeInput,
        h('span', { class: 'hint' }, `Up to ${MAX_NEGATIVE} characters. Prefilled with the official Wan negative prompt; clear it to send no negative prompt.`),
      ),
      h('div', { class: 'field' },
        h('label', { for: 'video-seed' }, 'Seed'),
        seedInput,
        h('span', { class: 'hint' }, `Whole number from 0 to ${MAX_SEED}. Leave empty for a random seed.`),
      ),
    ),
  )

  const generateLabel = h('span', null, 'Generate video')
  const generateBtn = h('button', { type: 'submit', class: 'btn btn-primary', id: 'video-generate' }, icon('play', 16), generateLabel)
  const formHint = h('span', { class: 'hint video-form-hint' }, videoConfig.customWorkflow
    ? `Runs on the server’s ComfyUI with its custom workflow (${videoConfig.model || 'ComfyUI'}).`
    : `Runs on the server’s ComfyUI with ${videoConfig.model || 'Wan 2.1 T2V 1.3B'} · default workflow: 832×480, 33 frames at 16 fps (about 2 seconds).`)

  const form = h('form', { class: 'card video-form', id: 'video-form', novalidate: true, onSubmit: (event) => { event.preventDefault(); submit() } },
    h('div', { class: 'field' },
      h('div', { class: 'video-label-row' }, h('label', { for: 'video-prompt' }, 'Prompt'), promptCount),
      promptInput,
      h('span', { class: 'hint', id: 'video-prompt-hint' }, 'Describe the scene, the motion and the camera. One video at a time per account.'),
    ),
    options,
    errorBox,
    h('div', { class: 'video-form-foot' },
      formHint,
      h('div', { class: 'video-form-actions' }, generateBtn),
    ),
  )

  function paintConfig() {
    const panel = setupPanel(videoConfig)
    setupHost.replaceChildren(...(panel ? [panel] : []))
    form.hidden = !videoConfig.configured
    formHint.textContent = videoConfig.customWorkflow
      ? `Runs on the server’s ComfyUI with its custom workflow (${videoConfig.model || 'ComfyUI'}).`
      : `Runs on the server’s ComfyUI with ${videoConfig.model || 'Wan 2.1 T2V 1.3B'} · default workflow: 832×480, 33 frames at 16 fps (about 2 seconds).`
  }

  function paintList() {
    const hasVideos = videos.length > 0
    listHost.hidden = !hasVideos
    emptyHost.hidden = hasVideos
    if (hasVideos) {
      listHost.replaceChildren(...videos.map((item) => videoCard(item, { onRemove: handleRemove, onReuse: reuseSettings, onEdit: openEditor })))
    } else {
      listHost.replaceChildren()
    }
  }

  function openEditor(item) {
    openVideoEditor(item)
  }

  function reuseSettings(item) {
    promptInput.value = item.prompt || ''
    promptCount.textContent = `${promptInput.value.length} / ${MAX_PROMPT}`
    negativeInput.value = item.negativePrompt || ''
    seedInput.value = item.seed === undefined || item.seed === null ? '' : String(item.seed)
    options.open = true
    showError('')
    if (videoConfig.configured && !form.hidden) {
      form.scrollIntoView({ block: 'start' })
      promptInput.focus({ preventScroll: true })
      toast('Settings copied into the form.', 'info')
    }
  }

  function handleRemove(item) {
    return removeVideo(item, (removed) => {
      videos = videos.filter((entry) => entry.id !== removed.id)
      if (!isAlive()) return
      paintList()
      schedulePoll()
    })
  }

  async function reload({ announce = false } = {}) {
    try {
      const fresh = await api('/api/videos')
      if (!isAlive()) return
      videoConfig = fresh?.video && typeof fresh.video === 'object' ? fresh.video : videoConfig
      videos = (Array.isArray(fresh?.videos) ? fresh.videos : []).filter((item) => item && typeof item.id === 'string')
      paintConfig()
      paintList()
      schedulePoll()
      if (announce) toast('Videos refreshed.', 'success')
    } catch (error) {
      if (error?.status === 401) { navigate('/login'); return }
      if (announce) toast(error?.message || 'Could not refresh your videos.', 'error')
    }
  }

  async function submit() {
    const prompt = promptInput.value.trim()
    if (!prompt) {
      showError('Write a prompt for the video.')
      promptInput.focus()
      return
    }
    if (prompt.length > MAX_PROMPT) {
      showError('Keep the prompt to 1,500 characters or fewer.')
      promptInput.focus()
      return
    }
    const negative = negativeInput.value.trim()
    if (negative.length > MAX_NEGATIVE) {
      showError('Keep the negative prompt to 1,000 characters or fewer.')
      negativeInput.focus()
      return
    }
    const seedRaw = seedInput.value.trim()
    if (seedRaw && !/^\d+$/.test(seedRaw)) {
      showError('The seed must be a whole number from 0 to 4294967295, or left empty.')
      seedInput.focus()
      return
    }
    const seed = seedRaw ? Number(seedRaw) : undefined
    if (seedRaw && (!Number.isSafeInteger(seed) || seed > MAX_SEED)) {
      showError('The seed must be a whole number from 0 to 4294967295, or left empty.')
      seedInput.focus()
      return
    }

    showError('')
    generateBtn.disabled = true
    generateLabel.textContent = 'Starting…'
    try {
      const body = { prompt, negativePrompt: negative }
      if (seed !== undefined) body.seed = seed
      const created = await api('/api/videos', { method: 'POST', body })
      if (!isAlive()) return
      const video = created?.video
      if (video && typeof video.id === 'string') {
        videos = [video, ...videos.filter((entry) => entry.id !== video.id)]
        promptInput.value = ''
        promptCount.textContent = `0 / ${MAX_PROMPT}`
        seedInput.value = ''
        paintList()
        schedulePoll()
        toast('Video queued on ComfyUI.', 'success')
        promptInput.focus()
      }
    } catch (error) {
      if (error?.status === 401) { navigate('/login'); return }
      if (!isAlive()) return
      showError(error?.message || 'Could not start the video.')
      if (error?.status === 409 && error?.data?.videoId) await reload()
      else if (error?.status === 503) await reload()
    } finally {
      generateBtn.disabled = false
      generateLabel.textContent = 'Generate video'
    }
  }

  function schedulePoll() {
    clearTimeout(pollTimer)
    pollTimer = null
    if (!isAlive() || polling) return
    if (!videos.some((item) => item.status === 'processing')) return
    pollTimer = setTimeout(pollProcessing, pollMs)
  }

  async function pollProcessing() {
    pollTimer = null
    if (!isAlive() || polling) return
    polling = true
    try {
      const pending = videos.filter((item) => item.status === 'processing')
      for (const item of pending) {
        if (!isAlive()) return
        try {
          const fresh = await api(`/api/videos/${encodeURIComponent(item.id)}`)
          const video = fresh?.video
          const index = videos.findIndex((entry) => entry.id === item.id)
          if (index === -1 || !video || typeof video.id !== 'string') continue
          videos[index] = video
        } catch (error) {
          if (error?.status === 404) videos = videos.filter((entry) => entry.id !== item.id)
          // Any other problem is treated as a missed poll; the next tick tries again.
        }
      }
    } finally {
      polling = false
    }
    if (!isAlive()) return
    paintList()
    schedulePoll()
  }

  const refreshBtn = h('button', { type: 'button', class: 'btn btn-secondary', id: 'video-refresh', onClick: () => reload({ announce: true }) },
    icon('refresh', 16), 'Refresh')

  const page = h('div', { class: 'page' },
    h('div', { class: 'page-inner' },
      h('div', { class: 'page-head' },
        h('div', null,
          h('h1', null, 'Video'),
          h('p', null, 'Generate short videos from a text prompt on a ComfyUI server you run yourself. Free and open-source models only — Sable never calls a paid video service, and nothing is simulated.'),
        ),
        h('div', { class: 'head-actions' }, refreshBtn),
      ),
      setupHost,
      form,
      h('h2', { class: 'video-section-title' }, 'Your videos'),
      listHost,
      emptyHost,
      h('div', { class: 'notice', style: { marginTop: '18px' } },
        icon('info', 18),
        h('div', null,
          h('strong', null, 'Where your videos live. '),
          'ComfyUI generates and stores each video on its own server. Sable keeps only the prompt, settings, status and the file’s name, and streams the finished file to you through Sable. Removing a video here deletes Sable’s entry; it does not cancel the ComfyUI job or delete the file on the ComfyUI server.',
        ),
      ),
    ),
  )

  root = await workspaceShell({
    active: 'video',
    title: 'Video',
    sub: 'Text-to-video on your ComfyUI server',
    children: page,
  })

  paintConfig()
  paintList()
  schedulePoll()
  return root
}
