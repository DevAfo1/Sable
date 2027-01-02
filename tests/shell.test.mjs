// DOM-level test for the workspace sidebar Recents (public/js/shell.js).
//
// Runs the real shell.js / ui.js / gestures.js modules inside jsdom with a
// stubbed fetch, so conversation rows, the swipe-out action panel, the expanded
// menu, rename, copy, pin/archive, delete + Undo, the Archived toggle and the
// command palette are exercised without a browser or a network.
//
// jsdom is an optional dev dependency. If it is not installed the test prints a
// skip note and exits 0, so `npm test` still works after a plain checkout.
//
// Run with: npm install --no-save jsdom@26 && node tests/shell.test.mjs

import assert from 'node:assert/strict'

let JSDOM
try {
  ;({ JSDOM } = await import('jsdom'))
} catch {
  console.log('skip shell.test.mjs: jsdom is not installed (run: npm install --no-save jsdom@26)')
  process.exit(0)
}

/* ------------------------------ Browser globals --------------------------- */

const dom = new JSDOM('<!doctype html><html><head></head><body><div id="toasts"></div></body></html>', {
  url: 'https://sable.test/app/code/c-code',
  pretendToBeVisual: true,
})
const { window } = dom

// jsdom does not implement matchMedia, scrollIntoView or the clipboard API.
window.matchMedia = (query) => ({
  matches: false,
  media: query,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
})
window.Element.prototype.scrollIntoView = function scrollIntoView() {}
window.Element.prototype.setPointerCapture = function setPointerCapture() {}
window.Element.prototype.releasePointerCapture = function releasePointerCapture() {}
window.Element.prototype.hasPointerCapture = function hasPointerCapture() { return false }

const clipboard = []
Object.defineProperty(window.navigator, 'clipboard', {
  configurable: true,
  value: { writeText: async (text) => { clipboard.push(text) } },
})

for (const key of ['window', 'document', 'HTMLElement', 'Node', 'CustomEvent', 'Event', 'MouseEvent', 'KeyboardEvent', 'location', 'history', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle']) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: window[key] })
}
// Node 21+ ships its own read-only `navigator`; replace it with jsdom's.
Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: window.navigator })
Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: window.localStorage })

/* -------------------------------- API stub -------------------------------- */

const calls = []
const clone = (value) => JSON.parse(JSON.stringify(value))
let clock = Date.UTC(2026, 11, 20, 9, 0, 0)

const state = {
  conversations: [
    { id: 'c-code', surface: 'code', title: 'Launch budget and invite list', pinned: true, archived: false, messageCount: 6, snippet: 'What exactly did I say about the cap…', updatedAt: (clock -= 1000) + 5000 },
    { id: 'c-chat', surface: 'chat', title: 'Quiet notes', pinned: false, archived: false, messageCount: 3, snippet: 'Hello there', updatedAt: clock - 1000 },
    { id: 'c-arch', surface: 'buffy', title: 'Archived ideas', pinned: false, archived: true, messageCount: 4, snippet: 'Old plan', updatedAt: clock - 2000 },
    { id: 'c-empty', surface: 'chat', title: 'New conversation', pinned: false, archived: false, messageCount: 0, snippet: '', updatedAt: clock - 3000 },
  ],
  deleted: new Map(),
}

// Sites: a small in-memory version of the Sites API so the list page, the
// template dialog and the builder page can be driven through real UI clicks.
const SITE_TEMPLATES = [
  { id: 'blank', name: 'Blank page', description: 'A minimal page with a heading and a button.', defaultName: 'Untitled site' },
  { id: 'landing', name: 'Landing page', description: 'A simple one-page introduction for a project or idea.', defaultName: 'Landing page' },
  { id: 'todo', name: 'To-do list', description: 'Add tasks, tick them off and remove them.', defaultName: 'To-do list' },
  { id: 'tip', name: 'Tip calculator', description: 'Split a bill and round the tip.', defaultName: 'Tip calculator' },
]
const SITE_STARTERS = {
  blank: {
    html: '<h1 id="hello">Hello</h1>\n<button id="go">Say hello</button>',
    css: 'body { margin: 0; font-family: sans-serif; }',
    js: 'document.getElementById("go").addEventListener("click", () => {\n  document.getElementById("hello").textContent = "Hello there"\n})',
  },
  landing: { html: '<header><h1>Fieldnote</h1><p>A small page.</p></header>', css: 'h1 { color: #23201a; }', js: '' },
  todo: { html: '<form id="add-form"><input id="task" required><button>Add</button></form>\n<ul id="tasks"></ul>', css: 'li { padding: 4px 0; }', js: 'const tasks = []' },
  tip: { html: '<form id="tip-form"><input id="bill" type="number"><button>Split</button></form>', css: '', js: '' },
}
const siteState = { sites: [], failNext: null }
// GitHub export + Deployments: the public repositories the dialog lists, the
// export history the Deployments page shows, and one-shot failures for tests.
const deployState = {
  repos: [],
  deployments: [],
  github: { configured: true, connected: true, missing: [] },
  failDeploy: null,
}
// Video page: an in-memory ComfyUI job queue. Creating a video returns it as
// processing; each poll advances it until the job's outcome ("after" polls)
// turns it into a playable card or a failed one.
const videoState = {
  configured: true, missing: [], model: 'Wan 2.1 T2V 1.3B', customWorkflow: false, urlProblem: null, workflowProblem: null,
  defaultNegative: 'Overexposed, static, blurred details, subtitles, worst quality',
  videos: [], nextId: 1, outcomes: new Map(), createOutcome: null, failNextCreate: null,
  // AI edit planning: recorded calls, the reply to hand back and an optional one-shot failure.
  planCalls: [], planReply: null, planFail: null,
}
function videoConfigView() {
  return {
    configured: videoState.configured, missing: clone(videoState.missing), model: videoState.model,
    defaultNegative: videoState.defaultNegative, customWorkflow: videoState.customWorkflow,
    urlProblem: videoState.urlProblem, workflowProblem: videoState.workflowProblem,
  }
}

// Skills: the catalog the server would return, per-conversation enablement, and
// a message stream whose skill_result waits on a gate so the test can look at
// the "Running…" state in the DOM before the result arrives.
const SKILL_CATALOG = [
  {
    id: 'gmail_recent', name: 'Gmail: newest inbox messages', description: 'Read up to 8 of the newest messages in the connected Gmail inbox.',
    provider: 'gmail', providerName: 'Gmail', providerIcon: 'mail', providerSummary: 'Read your newest inbox messages: subject, sender, date and a short preview.',
    cannot: 'Cannot send or delete.', action: 'recent', query: { label: 'Optional Gmail search', placeholder: 'from:billing newer_than:30d' },
    configured: true, missing: [], connected: true, available: true,
  },
  {
    id: 'calendar_upcoming', name: 'Google Calendar: upcoming events', description: 'Read the next 10 upcoming events on the primary Google Calendar.',
    provider: 'calendar', providerName: 'Google Calendar', providerIcon: 'clock', providerSummary: 'Read the next 10 upcoming events.',
    cannot: 'Cannot create or edit events.', action: 'upcoming', query: null,
    configured: true, missing: [], connected: false, available: false,
  },
  {
    id: 'slack_channels', name: 'Slack: public channels', description: 'List the public channels in the connected Slack workspace.',
    provider: 'slack', providerName: 'Slack', providerIcon: 'chat', providerSummary: 'List the public channels in the workspace.',
    cannot: 'Cannot read messages.', action: 'channels', query: null,
    configured: false, missing: ['SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET'], connected: false, available: false,
  },
  {
    id: 'notion_search', name: 'Notion: search shared pages', description: 'Search the pages and databases the person shared with Sable in Notion.',
    provider: 'notion', providerName: 'Notion', providerIcon: 'book', providerSummary: 'Search pages shared with Sable.',
    cannot: 'Cannot read page contents.', action: 'search', query: { label: 'Optional search words', placeholder: 'Meeting notes' },
    configured: false, missing: ['NOTION_CLIENT_ID'], connected: false, available: false,
  },
]
// Instruction skills: always available, no provider connection or server secret needed.
const INSTRUCTION_SKILL_CATALOG = [
  {
    id: 'gamefactory', name: 'GameFactory: game generation guide', description: 'Plan and build games and game assets.',
    provider: 'instruction', providerName: 'Instruction skills', providerIcon: 'book',
    providerSummary: 'Needs a local computer with the target engine, Python tooling, a GPU and provider API keys. Sable cannot run the pipeline.',
    cannot: 'Does not add tools, network calls or local programs. The assistant cannot render, build or publish from Sable.',
    action: 'instructions', query: null, kind: 'instruction',
    configured: true, missing: [], connected: true, available: true,
  },
  {
    id: 'stickman-video-director', name: 'Stickman video director', description: 'Direct 2D stickman and whiteboard animated videos.',
    provider: 'instruction', providerName: 'Instruction skills', providerIcon: 'book',
    providerSummary: 'Needs a local computer with FFmpeg, Python 3 and Node.js plus optional provider API keys. Sable cannot render or edit the video.',
    cannot: 'Does not add tools, network calls or local programs. The assistant cannot render, build or publish from Sable.',
    action: 'instructions', query: null, kind: 'instruction',
    configured: true, missing: [], connected: true, available: true,
  },
  {
    id: 'contentskills', name: 'ContentSkills: content and video playbooks', description: 'Write scripts and short-form social copy.',
    provider: 'instruction', providerName: 'Instruction skills', providerIcon: 'book',
    providerSummary: 'Needs the hosted ContentSkills service or a local Node/Python/FFmpeg pipeline and social accounts. Sable cannot render or post.',
    cannot: 'Does not add tools, network calls or local programs. The assistant cannot render, build or publish from Sable.',
    action: 'instructions', query: null, kind: 'instruction',
    configured: true, missing: [], connected: true, available: true,
  },
  {
    id: 'filament', name: 'Google Filament engineering skills', description: 'Work on the Google Filament rendering engine.',
    provider: 'instruction', providerName: 'Instruction skills', providerIcon: 'book',
    providerSummary: 'Needs a Filament source checkout, a C++ toolchain, a desktop GPU and Android NDK/device. Sable cannot compile or run tests.',
    cannot: 'Does not add tools, network calls or local programs. The assistant cannot render, build or publish from Sable.',
    action: 'instructions', query: null, kind: 'instruction',
    configured: true, missing: [], connected: true, available: true,
  },
  {
    id: 'huobao-drama', name: 'Huobao Drama short-drama skills', description: 'Plan a Chinese short drama.',
    provider: 'instruction', providerName: 'Instruction skills', providerIcon: 'book',
    providerSummary: 'Needs the huobao-drama app and image/video model provider API keys. Upstream is CC BY-NC-SA 4.0: non-commercial.',
    cannot: 'Does not add tools, network calls or local programs. The assistant cannot render, build or publish from Sable.',
    action: 'instructions', query: null, kind: 'instruction',
    configured: true, missing: [], connected: true, available: true,
  },
  {
    id: 'cinematic-scroll', name: 'Cinematic scroll websites', description: 'Build cinematic scroll websites.',
    provider: 'instruction', providerName: 'Instruction skills', providerIcon: 'book',
    providerSummary: 'Needs a way to make the pictures or film for the page; Sable cannot generate the media.',
    cannot: 'Does not add tools, network calls or local programs. The assistant cannot render, build or publish from Sable.',
    action: 'instructions', query: null, kind: 'instruction',
    configured: true, missing: [], connected: true, available: true,
  },
]
const skillState = {
  skills: new Map(),      // conversation id -> enabled skill ids
  sessions: new Map(),    // conversation id -> messages returned by GET /api/conversations/:id
  catalog: null,          // overrides SKILL_CATALOG when set (for instruction-skill picker tests)
  failSkillsPatch: false,
  patchDelay: 0,
  gates: new Map(),
  released: new Set(),
  liveItemCount: 2,
  lastStreamBody: null,
}

function skillGate(name) {
  if (skillState.released.has(name)) return Promise.resolve()
  return new Promise((resolve) => skillState.gates.set(name, resolve))
}

function releaseSkillGate(name) {
  skillState.released.add(name)
  const resolve = skillState.gates.get(name)
  skillState.gates.delete(name)
  resolve?.()
}

/** SSE response for POST /api/conversations/:id/messages: skill call, then answer. */
function skillStreamResponse(convId, body) {
  skillState.lastStreamBody = body
  // Each stream waits on its own gate, so a release from an earlier test never carries over.
  skillState.released.delete('skillResult')
  const encoder = new TextEncoder()
  const now = Date.now()
  const session = skillState.sessions.get(convId) || []
  const round = session.length + 1
  const userId = `m-user-${round}`
  const assistantId = `m-assistant-${round}`
  const answer = 'Your two newest bills are from Billing.'
  const call = {
    id: `call-live-${round}`, skill: 'gmail_recent', skillName: 'Gmail: newest inbox messages', provider: 'gmail', providerName: 'Gmail',
    action: 'recent', input: 'from:billing', status: 'ok', itemCount: skillState.liveItemCount, error: null, createdAt: now, finishedAt: now + 5,
  }
  const plan = [
    { event: 'meta', data: { conversationId: convId, userMessageId: userId, title: 'Inbox check', model: 'openai:gpt-4o-mini', label: 'GPT-4o mini', provider: 'OpenAI', fallback: false } },
    { event: 'skill_start', data: { callId: call.id, skill: call.skill, skillName: call.skillName, provider: call.provider, providerName: call.providerName, input: call.input } },
    { event: 'skill_result', data: call },
    { event: 'delta', data: { text: 'Your two newest bills are ' } },
    { event: 'delta', data: { text: 'from Billing.' } },
    { event: 'done', data: { assistantMessageId: assistantId, status: 'complete', error: null, model: 'openai:gpt-4o-mini', label: 'GPT-4o mini', createdAt: now, skillCalls: [call], usage: { promptChars: 420, completionChars: answer.length, estimatedTokens: 114 } } },
  ]
  let step = 0
  const stream = new ReadableStream({
    async pull(controller) {
      if (step >= plan.length) { controller.close(); return }
      const item = plan[step++]
      // Hold the result until the test has seen the running row.
      if (item.event === 'skill_result') await skillGate('skillResult')
      controller.enqueue(encoder.encode(`event: ${item.event}\ndata: ${JSON.stringify(item.data)}\n\n`))
      if (item.event === 'done') {
        // What the server would have saved: shown again when the page is reopened.
        skillState.sessions.set(convId, [
          ...session,
          { id: userId, role: 'user', content: body?.content || '', status: 'complete', createdAt: now },
          { id: assistantId, role: 'assistant', content: answer, status: 'complete', model: 'openai:gpt-4o-mini', createdAt: now + 1, skillCalls: [call] },
        ])
      }
    },
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function sameSiteFiles(a, b) {
  return a.name === b.name && a.html === b.html && a.css === b.css && a.js === b.js
}

function siteHasChanges(site) {
  if (site.status !== 'published') return false
  return !(site.name === site.publishedName && site.html === site.publishedHtml && site.css === site.publishedCss && site.js === site.publishedJs)
}

function siteView(site) {
  return {
    id: site.id, name: site.name, html: site.html, css: site.css, js: site.js, template: site.template,
    status: site.status, slug: site.slug, url: site.url, publishedName: site.publishedName, publishedAt: site.publishedAt,
    hasUnpublishedChanges: siteHasChanges(site), createdAt: site.createdAt, updatedAt: site.updatedAt,
  }
}

function siteSummary(site) {
  const { html, css, js, ...summary } = siteView(site)
  return summary
}

function siteFails(action) {
  if (siteState.failNext !== action) return false
  siteState.failNext = null
  return true
}

function sorted() {
  return clone(state.conversations).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
}

globalThis.fetch = async (url, options = {}) => {
  const method = (options.method || 'GET').toUpperCase()
  const body = options.body ? JSON.parse(options.body) : undefined
  const parsed = new URL(String(url), 'https://sable.test')
  const path = parsed.pathname
  calls.push({ method, path: path + parsed.search, body })

  if (method === 'GET' && path === '/api/conversations') {
    const q = (parsed.searchParams.get('q') || '').toLowerCase()
    return jsonResponse({ conversations: sorted().filter((item) => !q || item.title.toLowerCase().includes(q)) })
  }
  if (method === 'GET' && path === '/api/auth/session') return jsonResponse({ user: { id: 'u-1', displayName: 'Tobi Afolayan', email: 'tobi@example.test' } })

  let match = path.match(/^\/api\/conversations\/([^/]+)\/transcript$/)
  if (method === 'GET' && match) {
    const conv = state.conversations.find((item) => item.id === match[1])
    if (!conv) return jsonResponse({ error: 'That conversation does not exist.' }, 404)
    return jsonResponse({ id: conv.id, title: conv.title, messageCount: 2, transcript: `Transcript of ${conv.title}\nAlice Example · 2026-12-01 10:00 UTC\nExact wording.` })
  }
  match = path.match(/^\/api\/conversations\/([^/]+)\/restore$/)
  if (method === 'POST' && match) {
    const conv = state.deleted.get(match[1])
    if (!conv) return jsonResponse({ error: 'That conversation is no longer available to restore.' }, 410)
    state.deleted.delete(match[1])
    state.conversations.push(conv)
    return jsonResponse({ conversation: clone(conv) })
  }
  match = path.match(/^\/api\/conversations\/([^/]+)$/)
  if (match) {
    const conv = state.conversations.find((item) => item.id === match[1])
    if (method === 'GET' && conv && skillState.sessions.has(conv.id)) {
      return jsonResponse({
        conversation: clone(conv),
        messages: clone(skillState.sessions.get(conv.id)),
        skills: clone(skillState.skills.get(conv.id) || []),
      })
    }
    if (method === 'PATCH') {
      if (!conv) return jsonResponse({ error: 'That conversation does not exist.' }, 404)
      if (body.title !== undefined) {
        const title = String(body.title).trim()
        if (!title) return jsonResponse({ error: 'A conversation needs a title.' }, 400)
        conv.title = title.slice(0, 100)
      }
      if (body.pinned !== undefined) conv.pinned = !!body.pinned
      if (body.archived !== undefined) {
        conv.archived = !!body.archived
        if (conv.archived) conv.pinned = false
      }
      if (body.skills !== undefined) {
        // Slow the reply down when asked so the optimistic switch can be observed.
        if (skillState.patchDelay) await new Promise((resolve) => setTimeout(resolve, skillState.patchDelay))
        if (skillState.failSkillsPatch) {
          skillState.failSkillsPatch = false
          return jsonResponse({ error: 'Could not save the skill selection right now.' }, 503)
        }
        const next = [...new Set(Array.isArray(body.skills) ? body.skills : [])]
        skillState.skills.set(conv.id, next)
        return jsonResponse({ conversation: clone(conv), skills: next })
      }
      return jsonResponse({ conversation: clone(conv) })
    }
    if (method === 'DELETE') {
      if (!conv) return jsonResponse({ error: 'That conversation does not exist.' }, 404)
      state.conversations = state.conversations.filter((item) => item.id !== conv.id)
      const deletedAt = Date.now()
      state.deleted.set(conv.id, conv)
      return jsonResponse({ ok: true, deletedAt, undoUntil: deletedAt + 10 * 60 * 1000 })
    }
  }
  // ---- Skills / chat page stub ----
  if (method === 'GET' && path === '/api/models') {
    return jsonResponse({
      configured: true,
      models: [{
        id: 'openai:gpt-4o-mini', provider: 'openai', providerName: 'OpenAI', label: 'GPT-4o mini', model: 'gpt-4o-mini',
        contextWindow: 128000, modalities: ['text'], coding: 'good', streaming: true, available: true, requirement: 'OPENAI_API_KEY', note: '',
      }],
    })
  }
  if (method === 'GET' && path === '/api/preferences') {
    return jsonResponse({ preferences: { theme: 'light', personalInstructions: '', usePersonalInstructions: false, defaultModel: 'auto' } })
  }
  if (method === 'GET' && path === '/api/skills') return jsonResponse({ skills: clone(skillState.catalog || SKILL_CATALOG) })
  if (method === 'POST' && path === '/api/conversations') {
    const id = `c-new-${state.conversations.length + 1}`
    const conv = { id, surface: body?.surface || 'chat', title: 'New conversation', pinned: false, archived: false, messageCount: 0, snippet: '', updatedAt: (clock -= 10), model: body?.model || 'auto' }
    state.conversations.push(conv)
    const skills = [...new Set(Array.isArray(body?.skills) ? body.skills : [])]
    skillState.skills.set(id, skills)
    skillState.sessions.set(id, [])
    return jsonResponse({ conversation: clone(conv), skills }, 201)
  }
  match = path.match(/^\/api\/conversations\/([^/]+)\/messages$/)
  if (method === 'POST' && match) return skillStreamResponse(match[1], body)

  // ---- Video stub ----
  if (method === 'GET' && path === '/api/videos') {
    return jsonResponse({ videos: clone(videoState.videos), video: videoConfigView() })
  }
  if (method === 'POST' && path === '/api/videos') {
    if (videoState.failNextCreate) {
      const failure = videoState.failNextCreate
      videoState.failNextCreate = null
      return jsonResponse(failure.body, failure.status)
    }
    if (!videoState.configured) {
      return jsonResponse({ error: 'Video generation is not set up on this deployment. The operator needs to set COMFYUI_URL.', code: 'not_configured', missing: clone(videoState.missing) }, 503)
    }
    const now = Date.now()
    const seq = videoState.nextId++
    const id = `vid-${String(seq).padStart(8, '0')}`
    const video = {
      id, prompt: String(body?.prompt || '').trim(), negativePrompt: body?.negativePrompt ?? videoState.defaultNegative,
      seed: body?.seed ?? 100000 + seq, model: videoState.model, backend: 'comfyui', status: 'processing',
      error: null, filename: null, mime: null, fileUrl: null, createdAt: now, updatedAt: now, finishedAt: null,
    }
    videoState.videos.unshift(video)
    videoState.outcomes.set(id, videoState.createOutcome || { status: 'succeeded', after: 1, filename: 'ComfyUI_00001_.mp4', mime: 'video/mp4' })
    videoState.createOutcome = null
    return jsonResponse({ video: clone(video) }, 202)
  }
  match = path.match(/^\/api\/videos\/([^/]+)\/edit-plan$/)
  if (method === 'POST' && match) {
    videoState.planCalls.push({ id: match[1], body: clone(body) })
    const video = videoState.videos.find((item) => item.id === match[1])
    if (!video) return jsonResponse({ error: 'That video does not exist.' }, 404)
    if (videoState.planFail) {
      const failure = videoState.planFail
      videoState.planFail = null
      return jsonResponse(failure.body, failure.status)
    }
    return jsonResponse(clone(videoState.planReply || {
      plan: { trimStartMs: 0, trimEndMs: 2000, aspect: 'original', filter: 'none', caption: '', captionPosition: 'bottom', speed: 1, muted: false },
      rejected: [], model: 'openai:gpt-4o-mini', modelLabel: 'GPT-4o mini',
    }))
  }
  match = path.match(/^\/api\/videos\/([^/]+)\/file$/)
  if (method === 'GET' && match) {
    const video = videoState.videos.find((item) => item.id === match[1] && item.status === 'succeeded')
    if (!video) return jsonResponse({ error: 'This video has no file to play.', code: 'not_ready' }, 409)
    return new Response('stub-video-bytes', { status: 200, headers: { 'Content-Type': video.mime || 'video/mp4' } })
  }
  match = path.match(/^\/api\/videos\/([^/]+)$/)
  if (match) {
    const video = videoState.videos.find((item) => item.id === match[1])
    if (method === 'GET') {
      if (!video) return jsonResponse({ error: 'That video does not exist.' }, 404)
      if (video.status === 'processing') {
        video.polls = (video.polls || 0) + 1
        const outcome = videoState.outcomes.get(video.id) || { status: 'succeeded', after: 1 }
        if (outcome.after <= video.polls) {
          if (outcome.status === 'failed') {
            video.status = 'failed'
            video.error = outcome.error || 'ComfyUI could not finish this video.'
            video.finishedAt = Date.now()
            video.updatedAt = video.finishedAt
          } else {
            video.status = 'succeeded'
            video.filename = outcome.filename || 'ComfyUI_00001_.mp4'
            video.mime = outcome.mime || 'video/mp4'
            video.fileUrl = `/api/videos/${video.id}/file`
            video.finishedAt = Date.now()
            video.updatedAt = video.finishedAt
          }
        }
      }
      return jsonResponse({ video: clone(video) })
    }
    if (method === 'DELETE') {
      if (!video) return jsonResponse({ error: 'That video does not exist.' }, 404)
      videoState.videos = videoState.videos.filter((item) => item.id !== video.id)
      return jsonResponse({ ok: true })
    }
  }

  // ---- GitHub export / Deployments stub ----
  if (method === 'GET' && path === '/api/repos') return jsonResponse({ repositories: clone(deployState.repos) })
  if (method === 'GET' && path === '/api/deployments') {
    return jsonResponse({ deployments: clone(deployState.deployments), github: clone(deployState.github) })
  }
  match = path.match(/^\/api\/sites\/([^/]+)\/deploy$/)
  if (method === 'POST' && match) {
    const site = siteState.sites.find((item) => item.id === match[1])
    if (!site) return jsonResponse({ error: 'That site does not exist.' }, 404)
    if (deployState.failDeploy) {
      const failure = deployState.failDeploy
      deployState.failDeploy = null
      return jsonResponse(failure.body, failure.status)
    }
    const repo = String(body?.repo || '')
    const folder = String(body?.path || '')
    const seq = deployState.deployments.length + 1
    const [repoOwner, repoName] = repo.split('/')
    const commitSha = `abc${String(seq).padStart(4, '0')}`.padEnd(40, '0')
    const deployment = {
      id: `dep-${String(seq).padStart(8, '0')}`, siteId: site.id, siteName: site.name, repoOwner, repoName,
      fullName: repo, branch: 'main', path: folder, commitSha,
      // Real time, like the API: an export always lands after the save that preceded it.
      commitUrl: `https://github.com/${repo}/commit/${commitSha}`, createdAt: Date.now(),
    }
    deployState.deployments.unshift(deployment)
    return jsonResponse({ deployment: clone(deployment), site: siteView(site) }, 201)
  }

  // ---- Sites API stub ----
  if (method === 'GET' && path === '/api/sites/templates') return jsonResponse({ templates: clone(SITE_TEMPLATES) })
  if (method === 'GET' && path === '/api/sites') {
    return jsonResponse({ sites: [...siteState.sites].sort((a, b) => b.updatedAt - a.updatedAt).map(siteSummary) })
  }
  if (method === 'POST' && path === '/api/sites') {
    if (siteFails('create')) return jsonResponse({ error: 'The site could not be created right now.' }, 503)
    const template = SITE_TEMPLATES.find((item) => item.id === (body?.template ?? 'blank'))
    if (!template) return jsonResponse({ error: 'That starter template does not exist.', code: 'unknown_template' }, 400)
    const starter = SITE_STARTERS[template.id]
    const now = (clock -= 10)
    const site = {
      id: `site-${String(siteState.sites.length + 1).padStart(8, '0')}`, name: body?.name || template.defaultName,
      html: starter.html, css: starter.css, js: starter.js, template: template.id, status: 'draft',
      slug: null, url: null, publishedName: null, publishedHtml: null, publishedCss: null, publishedJs: null, publishedAt: null,
      createdAt: now, updatedAt: now,
    }
    siteState.sites.push(site)
    return jsonResponse({ site: siteView(site) }, 201)
  }
  match = path.match(/^\/api\/sites\/([^/]+)\/(publish|unpublish)$/)
  if (method === 'POST' && match) {
    const site = siteState.sites.find((item) => item.id === match[1])
    if (!site) return jsonResponse({ error: 'That site does not exist.' }, 404)
    if (match[2] === 'publish') {
      if (siteFails('publish')) return jsonResponse({ error: 'The site could not be published right now.' }, 503)
      if (!site.slug) {
        site.slug = `slug${String(siteState.sites.indexOf(site) + 1).padStart(8, '0')}`
        site.url = `/sites/${site.slug}`
      }
      site.status = 'published'
      site.publishedName = site.name
      site.publishedHtml = site.html
      site.publishedCss = site.css
      site.publishedJs = site.js
      site.publishedAt = (clock -= 10)
      site.updatedAt = site.publishedAt
      return jsonResponse({ site: siteView(site) })
    }
    if (siteFails('unpublish')) return jsonResponse({ error: 'The site could not be unpublished right now.' }, 503)
    site.status = 'draft'
    site.slug = null
    site.url = null
    site.publishedName = null
    site.publishedHtml = null
    site.publishedCss = null
    site.publishedJs = null
    site.publishedAt = null
    site.updatedAt = (clock -= 10)
    return jsonResponse({ site: siteView(site) })
  }
  match = path.match(/^\/api\/sites\/([^/]+)$/)
  if (match) {
    const site = siteState.sites.find((item) => item.id === match[1])
    if (method === 'GET') {
      if (!site) return jsonResponse({ error: 'That site does not exist.' }, 404)
      return jsonResponse({ site: siteView(site) })
    }
    if (!site) return jsonResponse({ error: 'That site does not exist.' }, 404)
    if (method === 'PUT') {
      if (siteFails('save')) return jsonResponse({ error: 'The site could not be saved right now.' }, 503)
      site.name = String(body.name).replace(/\s+/g, ' ').trim()
      site.html = body.html
      site.css = body.css
      site.js = body.js
      site.updatedAt = (clock -= 10)
      return jsonResponse({ site: siteView(site) })
    }
    if (method === 'DELETE') {
      if (siteFails('delete')) return jsonResponse({ error: 'The site could not be deleted right now.' }, 503)
      siteState.sites = siteState.sites.filter((item) => item.id !== site.id)
      return jsonResponse({ ok: true })
    }
  }
  if (method === 'POST' && path === '/api/auth/logout') return jsonResponse({ ok: true })
  return jsonResponse({ error: `No stub for ${method} ${path}` }, 404)
}

/* ------------------------------ Import the shell -------------------------- */

const { workspaceShell } = await import('../public/js/shell.js')
const { store } = await import('../public/js/store.js')
const { chatPage } = await import('../public/js/pages/chat.js')
store.user = { id: 'u-1', displayName: 'Tobi Afolayan', email: 'tobi@example.test' }

/* --------------------------------- Helpers -------------------------------- */

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`ok   ${name}`)
  } catch (error) {
    results.push({ name, ok: false })
    console.log(`FAIL ${name}\n     ${String(error?.stack || error).split('\n').slice(0, 8).join('\n     ')}`)
  }
}

const flush = async (ms = 0) => {
  await new Promise((resolve) => setTimeout(resolve, ms))
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

/** Poll until check() returns something truthy (rAF renders land within ~16ms in jsdom). */
async function waitFor(check, label, timeout = 1500) {
  const started = Date.now()
  for (;;) {
    const value = check()
    if (value) return value
    if (Date.now() - started > timeout) throw new Error(`Timed out waiting for ${label}`)
    await flush(5)
  }
}

function pointer(type, { x = 0, y = 0, pointerType = 'touch', id = 1 } = {}) {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperty(event, 'pointerId', { value: id })
  Object.defineProperty(event, 'pointerType', { value: pointerType })
  Object.defineProperty(event, 'isPrimary', { value: true })
  return event
}

/** Drive a horizontal touch swipe on a conversation row (as a finger would). */
function swipeRow(row, dx, { dy = 0, pointerType = 'touch', target = null } = {}) {
  const el = target || row.querySelector('.recent-slide')
  const x0 = 320
  const y0 = 100
  const id = 7
  el.dispatchEvent(pointer('pointerdown', { x: x0, y: y0, pointerType, id }))
  el.dispatchEvent(pointer('pointermove', { x: x0 + dx / 2, y: y0 + dy / 2, pointerType, id }))
  el.dispatchEvent(pointer('pointermove', { x: x0 + dx, y: y0 + dy, pointerType, id }))
  el.dispatchEvent(pointer('pointerup', { x: x0 + dx, y: y0 + dy, pointerType, id }))
  // A real browser follows a touch pointerup with a click on the same element.
  // Emit it here too: the swipe controller is supposed to swallow exactly this
  // click (so releasing a drag never opens the conversation) and nothing else.
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
}

const rowFor = (id) => document.querySelector(`.recent-row[data-conversation-id="${id}"]`)
const panelButton = (row, action) => row.querySelector(`.recent-panel-btn[data-action="${action}"]`)
const menuItems = () => [...document.querySelectorAll('.recent-menu .menu-item')]
const menuLabels = () => menuItems().map((item) => item.textContent.trim())
const menuItem = (label) => menuItems().find((item) => item.textContent.trim() === label)
const toasts = () => [...document.querySelectorAll('#toasts .toast')].map((item) => item.textContent)
const modal = () => document.querySelector('.modal-overlay')
const modalButton = (label) => [...document.querySelectorAll('.modal-foot button')].find((button) => button.textContent.trim() === label)
const key = (target, keyName, init = {}) => target.dispatchEvent(new window.KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true, ...init }))

const updates = []
window.addEventListener('sable:conversation-updated', (event) => updates.push(event.detail.conversation))

const workspace = await workspaceShell({ active: 'code', title: 'Sable Code', activeConversationId: 'c-code', recents: clone(state.conversations) })
document.body.appendChild(workspace)

/* ---------------------------------- Tests --------------------------------- */

await test('shell: nav lists Buffy, Chat, Code, Sites, Deployments, Video, Video projects, Images, Projects, Models, Integrations, Settings; Code is current', async () => {
  const links = [...document.querySelectorAll('.side-link')]
  assert.deepEqual(links.map((link) => link.getAttribute('href')), ['/app/buffy', '/app/chat', '/app/code', '/app/sites', '/app/deployments', '/app/video', '/app/video-projects', '/app/video-studio', '/app/images', '/app/projects', '/app/models', '/app/integrations', '/app/settings'])
  assert.deepEqual(links.map((link) => link.textContent.trim()), ['Buffy', 'Chat', 'Code', 'Sites', 'Deployments', 'Video', 'Video projects', 'Video studio', 'Images', 'Projects', 'Models', 'Integrations', 'Settings'])
  const code = document.querySelector('.side-link[href="/app/code"]')
  assert.ok(code.classList.contains('active'))
  assert.equal(code.getAttribute('aria-current'), 'page')
  assert.equal(document.body.querySelector('.topbar-title').textContent, 'Sable Code')
  assert.ok(workspace.querySelector('.side-new').getAttribute('href') === '/app/buffy')
})

await test('recents: rows are swipe wrappers with a slide, a hover "more" button and a hidden 4-action panel', async () => {
  const rows = [...document.querySelectorAll('.side-recents .recent-row')]
  assert.deepEqual(rows.map((row) => row.dataset.conversationId), ['c-code', 'c-chat'], 'empty and archived conversations stay out of the active list')
  for (const row of rows) {
    const kids = [...row.children].map((child) => child.className)
    assert.deepEqual(kids, ['recent-panel', 'recent-slide'])
    assert.deepEqual([...row.querySelectorAll('.recent-panel-btn')].map((button) => button.dataset.action), ['rename', 'copy', 'delete', 'more'])
    assert.deepEqual([...row.querySelectorAll('.recent-panel-label')].map((label) => label.textContent), ['Rename', 'Copy', 'Delete', 'More'])
    for (const button of row.querySelectorAll('.recent-panel-btn')) {
      assert.ok(button.getAttribute('aria-label').includes(row.querySelector('.recent-item').title), 'panel button names the conversation')
      assert.ok(button.querySelector('svg'), 'panel button has an icon')
    }
    const panel = row.querySelector('.recent-panel')
    assert.equal(panel.getAttribute('aria-hidden'), 'true')
    assert.equal(panel.inert, true)
    assert.ok(row.querySelector('.recent-slide > .recent-item'), 'link lives inside the slide')
    const more = row.querySelector('.recent-more')
    assert.equal(more.getAttribute('aria-haspopup'), 'menu')
    assert.equal(more.getAttribute('aria-expanded'), 'false')
    assert.ok(more.getAttribute('aria-label').startsWith('More actions for'))
  }
  const active = rowFor('c-code').querySelector('.recent-item')
  assert.equal(active.getAttribute('href'), '/app/code/c-code')
  assert.ok(active.classList.contains('active'))
  assert.ok(rowFor('c-code').querySelector('.recent-pin'), 'pinned conversation shows its pin indicator')
  assert.equal(rowFor('c-chat').querySelector('.recent-pin'), null)
  assert.ok(rowFor('c-code').querySelector('.recent-item').getAttribute('aria-label').includes('pinned'))
})

await test('archived section: collapsed toggle shows the count; no archived row is visible until expanded', async () => {
  assert.equal(rowFor('c-arch'), null)
  const toggle = document.querySelector('.side-archived-toggle')
  assert.ok(toggle)
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(toggle.querySelector('.side-count').textContent, '1')
  assert.equal(document.querySelector('.side-archived'), null)
})

await test('touch swipe left opens the action panel; pressing outside closes it', async () => {
  const row = rowFor('c-code')
  swipeRow(row, -150)
  await flush(20)
  const panel = row.querySelector('.recent-panel')
  assert.ok(row.classList.contains('panel-open'), 'row marked open')
  assert.equal(panel.getAttribute('aria-hidden'), 'false')
  assert.equal(panel.inert, false)
  assert.equal(row.style.transform, 'translate3d(-188px, 0, 0)', 'row rests exactly at the panel width')

  // A press anywhere outside the row closes the panel and resets the row.
  document.body.dispatchEvent(pointer('pointerdown', { x: 10, y: 10 }))
  await flush(20)
  assert.equal(row.classList.contains('panel-open'), false)
  assert.equal(panel.getAttribute('aria-hidden'), 'true')
  assert.equal(panel.inert, true)
  assert.equal(row.style.transform, 'translate3d(0px, 0, 0)')
})

await test('short swipes snap back and vertical drags never open the panel', async () => {
  const row = rowFor('c-chat')
  swipeRow(row, -40)
  await flush(20)
  assert.equal(row.classList.contains('panel-open'), false)
  assert.equal(row.style.transform, 'translate3d(0px, 0, 0)')

  row.style.transform = ''
  // Mostly vertical movement: the gesture gives up and lets the page scroll.
  swipeRow(row, -10, { dy: 70 })
  await flush(20)
  assert.equal(row.classList.contains('panel-open'), false)
  assert.equal(row.style.transform, '', 'vertical drags leave the row untouched')
})

await test('only one row panel is open at a time', async () => {
  swipeRow(rowFor('c-code'), -150)
  await flush(10)
  assert.ok(rowFor('c-code').classList.contains('panel-open'))
  swipeRow(rowFor('c-chat'), -150)
  await flush(10)
  assert.ok(rowFor('c-chat').classList.contains('panel-open'))
  assert.equal(rowFor('c-code').classList.contains('panel-open'), false, 'opening a second panel closes the first')
  assert.equal(rowFor('c-code').style.transform, 'translate3d(0px, 0, 0)')
  document.body.dispatchEvent(pointer('pointerdown', { x: 5, y: 5 }))
  await flush(10)
})

await test('panel "More" opens the expanded menu with Pin, Archive, Rename, Copy and Delete; Escape closes and returns focus', async () => {
  const row = rowFor('c-code')
  swipeRow(row, -150)
  await flush(10)
  panelButton(row, 'more').click()
  await flush(40)
  const menu = document.querySelector('.recent-menu')
  assert.ok(menu, 'expanded menu is in the document')
  assert.equal(menu.getAttribute('role'), 'menu')
  assert.equal(menu.getAttribute('aria-label'), 'Actions for Launch budget and invite list')
  assert.deepEqual(menuLabels(), ['Unpin', 'Archive', 'Rename', 'Copy full transcript', 'Export transcript…', 'Delete conversation'])
  assert.equal(rowFor('c-code').classList.contains('panel-open'), false, 'swipe panel closes when the menu opens')
  assert.equal(row.querySelector('.recent-more').getAttribute('aria-expanded'), 'true')
  assert.equal(document.activeElement, menuItem('Unpin'), 'first menu item receives focus')
  assert.ok(menu.querySelector('.ctx-foot').textContent.includes('Esc'))

  key(document.activeElement, 'Escape')
  await flush(10)
  assert.equal(document.querySelector('.recent-menu'), null)
  assert.equal(row.querySelector('.recent-more').getAttribute('aria-expanded'), 'false')
  assert.equal(document.activeElement, row.querySelector('.recent-more'), 'focus returns to the button that opened the menu')
})

await test('the hover "more" button toggles the menu; right-click and keyboard ContextMenu open it too', async () => {
  const row = rowFor('c-chat')
  const more = row.querySelector('.recent-more')
  more.click()
  await flush(30)
  assert.ok(document.querySelector('.recent-menu'))
  assert.deepEqual(menuLabels(), ['Pin to top', 'Archive', 'Rename', 'Copy full transcript', 'Export transcript…', 'Delete conversation'])
  more.click() // the button is outside the menu, so the outside-press/click closes it first
  await flush(30)
  const openAgain = document.querySelector('.recent-menu')
  if (openAgain) { key(document.activeElement, 'Escape'); await flush(10) }

  row.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 80 }))
  await flush(30)
  let menu = document.querySelector('.recent-menu')
  assert.ok(menu, 'right-click menu opens')
  assert.equal(menu.style.left, '60px')
  assert.equal(menu.style.top, '80px')
  document.body.dispatchEvent(pointer('pointerdown', { x: 1, y: 1 }))
  await flush(10)
  assert.equal(document.querySelector('.recent-menu'), null, 'pressing outside closes the menu')

  row.querySelector('.recent-item').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }))
  await flush(30)
  assert.ok(document.querySelector('.recent-menu'), 'ContextMenu key opens the menu')
  key(document.activeElement, 'Escape')
  await flush(10)
  assert.equal(document.querySelector('.recent-menu'), null)

  row.querySelector('.recent-item').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
  await flush(30)
  assert.ok(document.querySelector('.recent-menu'), 'Shift+F10 also opens the menu')
  key(document.activeElement, 'Escape')
  await flush(10)
})

await test('Pin from the menu: PATCH pinned, announcement event, toast, pin indicator and new order', async () => {
  calls.length = 0
  updates.length = 0
  const more = rowFor('c-chat').querySelector('.recent-more')
  more.click()
  await flush(30)
  menuItem('Pin to top').click()
  await flush(30)

  const patch = calls.find((call) => call.method === 'PATCH' && call.path === '/api/conversations/c-chat')
  assert.deepEqual(patch?.body, { pinned: true })
  assert.equal(document.querySelector('.recent-menu'), null)
  assert.ok(toasts().some((text) => text.includes('Conversation pinned to the top of Recents.')))
  assert.equal(updates.at(-1)?.id, 'c-chat')
  assert.equal(updates.at(-1)?.pinned, true)

  assert.ok(rowFor('c-chat').querySelector('.recent-pin'), 'pin indicator painted after reload')
  assert.equal(document.activeElement, rowFor('c-chat').querySelector('.recent-more'), 'keyboard focus stays on the same row after the list repaints')
})

await test('Archive from the swipe panel moves the row under Archived; the toggle expands and Unarchive brings it back', async () => {
  if (document.querySelector('.recent-menu')) { key(document.activeElement, 'Escape'); await flush(10) }
  let row = rowFor('c-chat')
  swipeRow(row, -150)
  await flush(10)
  panelButton(row, 'more').click()
  await flush(30)
  menuItem('Archive').click()
  await flush(30)

  const patch = calls.find((call) => call.method === 'PATCH' && call.body?.archived === true)
  assert.equal(patch?.path, '/api/conversations/c-chat')
  assert.ok(toasts().some((text) => text.includes('Conversation archived.')))
  assert.equal(rowFor('c-chat'), null, 'archived row leaves the active list')
  assert.equal(document.querySelectorAll('.side-recents > .recent-row').length, 1)
  assert.equal(document.querySelector('.side-archived-toggle .side-count').textContent, '2')
  assert.equal(document.querySelector('.side-archived'), null)

  document.querySelector('.side-archived-toggle').click()
  await flush(10)
  assert.equal(document.querySelector('.side-archived-toggle').getAttribute('aria-expanded'), 'true')
  assert.deepEqual([...document.querySelectorAll('.side-archived .recent-row')].map((el) => el.dataset.conversationId).sort(), ['c-arch', 'c-chat'])
  assert.equal(document.activeElement, document.querySelector('.side-archived-toggle'), 'focus stays on the toggle after repaint')

  row = rowFor('c-chat')
  swipeRow(row, -150)
  await flush(10)
  panelButton(row, 'more').click()
  await flush(30)
  menuItem('Unarchive').click()
  await flush(30)
  assert.ok(toasts().some((text) => text.includes('Conversation restored to Recents.')))
  assert.ok(rowFor('c-chat'), 'unarchived row is back in the active list')
  assert.equal(document.querySelector('.side-archived-toggle .side-count').textContent, '1')
  assert.deepEqual([...document.querySelectorAll('.side-archived .recent-row')].map((el) => el.dataset.conversationId), ['c-arch'], 'Archived section stays open while browsing it')
  if (document.querySelector('.recent-menu')) { key(document.activeElement, 'Escape'); await flush(10) }
  document.querySelector('.side-archived-toggle').click() // collapse again
  await flush(10)
})

await test('Rename from the swipe panel: modal prefilled, blank title refused, Save PATCHes and repaints', async () => {
  calls.length = 0
  updates.length = 0
  const row = rowFor('c-chat')
  swipeRow(row, -150)
  await flush(10)
  panelButton(row, 'rename').click()
  await flush(50)

  const dialog = modal()
  assert.ok(dialog, 'rename modal opens')
  assert.equal(dialog.querySelector('.modal-title').textContent, 'Rename conversation')
  const input = dialog.querySelector('#side-rename-input')
  assert.ok(input, 'input uses the shared #side-rename-input id')
  assert.equal(input.value, 'Quiet notes')
  assert.equal(input.getAttribute('maxlength'), '100')

  input.value = '   '
  modalButton('Save title').click()
  await flush(30)
  assert.equal(calls.filter((call) => call.method === 'PATCH').length, 0, 'blank titles never reach the server')
  assert.ok(modal(), 'modal stays open for another try')

  input.value = '  Launch notes v2  '
  modalButton('Save title').click()
  await flush(50)
  const patch = calls.find((call) => call.method === 'PATCH' && call.path === '/api/conversations/c-chat')
  assert.deepEqual(patch?.body, { title: 'Launch notes v2' })
  assert.equal(modal(), null, 'modal closes after saving')
  assert.ok(toasts().some((text) => text.includes('Conversation renamed.')))
  assert.equal(rowFor('c-chat').querySelector('.recent-item .text').textContent, 'Launch notes v2')
  assert.equal(updates.at(-1)?.title, 'Launch notes v2')

  // Cancelling the modal sends nothing.
  swipeRow(rowFor('c-chat'), -150)
  await flush(10)
  panelButton(rowFor('c-chat'), 'rename').click()
  await flush(50)
  modalButton('Cancel').click()
  await flush(20)
  assert.equal(modal(), null)
  assert.equal(calls.filter((call) => call.method === 'PATCH').length, 1)
})

await test('Copy from the swipe panel fetches the full transcript and copies it to the clipboard', async () => {
  calls.length = 0
  clipboard.length = 0
  const row = rowFor('c-code')
  swipeRow(row, -150)
  await flush(10)
  panelButton(row, 'copy').click()
  await flush(30)
  assert.ok(calls.some((call) => call.method === 'GET' && call.path === '/api/conversations/c-code/transcript'))
  assert.equal(clipboard.length, 1)
  assert.ok(clipboard[0].startsWith('Transcript of Launch budget and invite list'))
  assert.ok(toasts().some((text) => text.includes('Full transcript copied.')))
  assert.equal(rowFor('c-code').classList.contains('panel-open'), false)
})

await test('Delete asks for confirmation; cancelling does nothing', async () => {
  calls.length = 0
  const row = rowFor('c-code')
  swipeRow(row, -150)
  await flush(10)
  panelButton(row, 'delete').click()
  await flush(50)
  const dialog = modal()
  assert.ok(dialog)
  assert.equal(dialog.querySelector('.modal-title').textContent, 'Delete this conversation?')
  assert.ok(dialog.querySelector('.modal-text').textContent.includes('undo'))
  assert.ok(rowFor('c-code'), 'row is still there while the dialog is open')
  modalButton('Cancel').click()
  await flush(30)
  assert.equal(modal(), null)
  assert.equal(calls.filter((call) => call.method === 'DELETE').length, 0)
  assert.ok(rowFor('c-code'))
  assert.ok(state.conversations.some((item) => item.id === 'c-code'))
})

await test('deleting the active conversation removes it, navigates away, and Undo restores + navigates back', async () => {
  calls.length = 0
  window.history.replaceState(null, '', '/app/code/c-code')
  const row = rowFor('c-code')
  swipeRow(row, -150)
  await flush(10)
  panelButton(row, 'delete').click()
  await flush(50)
  modalButton('Delete conversation').click()
  await flush(50)

  assert.ok(calls.some((call) => call.method === 'DELETE' && call.path === '/api/conversations/c-code'))
  assert.equal(rowFor('c-code'), null, 'row disappears immediately')
  assert.equal(state.conversations.some((item) => item.id === 'c-code'), false)
  assert.equal(window.location.pathname, '/app/code', 'user is taken off the deleted conversation')
  const toast = [...document.querySelectorAll('#toasts .toast')].find((item) => item.textContent.includes('Conversation deleted.'))
  assert.ok(toast, 'delete toast shown')
  const undo = toast.querySelector('.toast-action')
  assert.equal(undo?.textContent, 'Undo')

  undo.click()
  await flush(50)
  assert.ok(calls.some((call) => call.method === 'POST' && call.path === '/api/conversations/c-code/restore'), 'Undo calls restore')
  assert.ok(state.conversations.some((item) => item.id === 'c-code'), 'conversation is back on the server')
  assert.equal(window.location.pathname, '/app/code/c-code', 'user returns to the restored conversation')
  assert.ok(toasts().some((text) => text.includes('Conversation restored.')))
})

await test('deleting a non-active conversation keeps the page; Undo reloads the list and brings the row back', async () => {
  // The active conversation is not in the list after the previous flow, so reload first.
  await import('../public/js/shell.js').then((module) => module.refreshRecents(workspace, 'c-code'))
  await flush(20)
  assert.ok(rowFor('c-chat'))
  calls.length = 0
  window.history.replaceState(null, '', '/app/code/c-code')

  const row = rowFor('c-chat')
  swipeRow(row, -150)
  await flush(10)
  panelButton(row, 'delete').click()
  await flush(50)
  modalButton('Delete conversation').click()
  await flush(50)
  assert.equal(rowFor('c-chat'), null)
  assert.equal(window.location.pathname, '/app/code/c-code', 'stays on the current page')
  const toast = [...document.querySelectorAll('#toasts .toast')].pop()
  assert.ok(toast.textContent.includes('Conversation deleted.'))
  toast.querySelector('.toast-action').click()
  await flush(50)
  assert.equal(window.location.pathname, '/app/code/c-code')
  assert.ok(rowFor('c-chat'), 'restored row is painted back into Recents')
})

await test('command palette searches conversations, skips archived ones and labels the Code surface', async () => {
  key(document, 'k', { metaKey: true })
  await flush(20)
  const palette = document.querySelector('.palette-overlay')
  assert.ok(palette, 'Cmd/Ctrl+K opens the palette')
  const input = palette.querySelector('input')
  assert.equal(document.activeElement, input, 'search input receives focus')
  assert.deepEqual([...palette.querySelectorAll('.palette-item .title')].map((el) => el.textContent), ['Buffy', 'Chat', 'Code', 'Sites', 'Deployments', 'Video', 'Video projects', 'Video studio', 'Images', 'Projects', 'Models', 'Integrations', 'Settings'])

  calls.length = 0
  input.value = 'a'
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  await flush(260)
  const titles = [...palette.querySelectorAll('.palette-item .title')].map((el) => el.textContent)
  const subs = [...palette.querySelectorAll('.palette-item .sub')].map((el) => el.textContent)
  assert.ok(titles.includes('Launch budget and invite list'), 'active conversations are listed')
  assert.ok(titles.includes('Launch notes v2'))
  assert.equal(titles.includes('Archived ideas'), false, 'archived conversations stay out of search results')
  assert.ok(subs.some((sub) => sub.startsWith('Sable Code · ')), 'code conversations are labelled Sable Code')
  const codeIndex = titles.indexOf('Launch budget and invite list')
  assert.equal(subs[codeIndex].split(' · ')[0], 'Sable Code')

  key(input, 'Escape')
  await flush(10)
  assert.equal(document.querySelector('.palette-overlay'), null)
})

await test('composer attachment helpers classify files, check real signatures and base64-encode bytes in chunks', async () => {
  const { kindOfFile, validFileSignature, bytesToBase64 } = await import('../public/js/pages/chat.js')
  assert.equal(kindOfFile('notes.txt'), 'text')
  assert.equal(kindOfFile('diagram.PDF'), 'pdf')
  assert.equal(kindOfFile('photo.jpeg'), 'image')
  assert.equal(kindOfFile('logo.svg'), null, 'SVG is not accepted as an image')
  assert.equal(kindOfFile('tool.exe'), null)
  assert.equal(kindOfFile('report.docx'), 'office')
  assert.equal(kindOfFile('budget.XLSX'), 'office')
  assert.equal(kindOfFile('deck.pptx'), 'office')
  assert.equal(kindOfFile('legacy.doc'), null, 'legacy binary Word files are not accepted')
  assert.equal(kindOfFile('legacy.xls'), null, 'legacy binary Excel files are not accepted')
  assert.equal(kindOfFile('legacy.ppt'), null, 'legacy binary PowerPoint files are not accepted')
  assert.equal(kindOfFile('archive.zip'), null, 'a plain ZIP is not treated as an Office file')

  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  const pdf = Uint8Array.from(Buffer.from('%PDF-1.7\nhello', 'ascii'))
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0])
  const gif = Uint8Array.from(Buffer.from('GIF89a....', 'ascii'))
  const webp = Uint8Array.from(Buffer.from('RIFF\x10\x00\x00\x00WEBPxxxx', 'latin1'))
  assert.equal(validFileSignature('png', png), true)
  assert.equal(validFileSignature('pdf', pdf), true)
  assert.equal(validFileSignature('jpg', jpeg), true)
  assert.equal(validFileSignature('jpeg', jpeg), true)
  assert.equal(validFileSignature('gif', gif), true)
  assert.equal(validFileSignature('webp', webp), true)
  assert.equal(validFileSignature('jpg', png), false, 'a PNG renamed to .jpg is caught before upload')
  assert.equal(validFileSignature('pdf', png), false)
  assert.equal(validFileSignature('png', Uint8Array.from(Buffer.from('not an image', 'ascii'))), false)

  // Office files are ZIP archives: the PK signature is accepted, anything else is refused.
  const zip = Uint8Array.from(Buffer.from('PK\x03\x04rest-of-archive', 'latin1'))
  for (const ext of ['docx', 'xlsx', 'pptx']) {
    assert.equal(validFileSignature(ext, zip), true, `${ext} accepts a ZIP signature`)
    assert.equal(validFileSignature(ext, pdf), false, `${ext} refuses non-ZIP bytes`)
    assert.equal(validFileSignature(ext, Uint8Array.from(Buffer.from('PK\x05\x06empty', 'latin1'))), true, 'an empty archive still has a ZIP end record')
    assert.equal(validFileSignature(ext, Uint8Array.from(Buffer.from('PKxx', 'latin1'))), false, 'PK alone is not enough')
  }

  // Large enough to span several chunks; output matches Node's own base64 encoding.
  const big = new Uint8Array(200_003)
  for (let i = 0; i < big.length; i++) big[i] = i % 251
  assert.equal(bytesToBase64(big.buffer), Buffer.from(big).toString('base64'))
  assert.equal(bytesToBase64(png.buffer), Buffer.from(png).toString('base64'))
})

await test('composer sample files exist, carry real signatures and pass the same file classification as device files', async () => {
  const fs = await import('node:fs')
  const { SAMPLE_FILES, kindOfFile, validFileSignature, extensionOf } = await import('../public/js/pages/chat.js')
  assert.equal(SAMPLE_FILES.length, 4)
  assert.deepEqual(SAMPLE_FILES.map((sample) => sample.key), ['image', 'pdf', 'docx', 'notes'])
  const expectedKind = { image: 'image', pdf: 'pdf', docx: 'office', notes: 'text' }
  for (const sample of SAMPLE_FILES) {
    assert.ok(sample.path.startsWith('/samples/'), 'sample is served same-origin from /samples/')
    const bytes = new Uint8Array(fs.readFileSync(new URL(`../public${sample.path}`, import.meta.url)))
    assert.ok(bytes.length > 0, `${sample.path} is not empty`)
    assert.equal(kindOfFile(sample.name), expectedKind[sample.key], `${sample.name} classifies correctly`)
    if (sample.key !== 'notes') {
      assert.equal(validFileSignature(extensionOf(sample.name), bytes), true, `${sample.name} has a genuine ${sample.type} signature`)
      assert.equal(validFileSignature('pdf', sample.key === 'image' ? bytes : new Uint8Array([1, 2, 3])), false)
    }
  }

  // The bundled DOCX sample is a real archive the server extractor can read.
  const { extractOfficeText } = await import('../lib/office.js')
  const docx = SAMPLE_FILES.find((sample) => sample.key === 'docx')
  const docxBytes = new Uint8Array(fs.readFileSync(new URL(`../public${docx.path}`, import.meta.url)))
  const { text, truncated } = await extractOfficeText('docx', docxBytes)
  assert.equal(truncated, false)
  assert.match(text, /Sable sample memo/)
  assert.match(text, /Quiet Harbor launch/)
  assert.match(text, /Approval cap: \$6,500/)
  assert.match(text, /Tobi Afolayan/)
})

/* ---------------------------- Code workbench tests ------------------------ */

const { createWorkbench, enhanceCodeBlocks, transformIndent, newlineIndent, INDENT } = await import('../public/js/workbench.js')
const { diffLines, collapseDiff, splitLines } = await import('../public/js/diff.js')
const { runJavaScript, MAX_CODE_CHARS } = await import('../public/js/sandbox.js')
const { formatValue, describeError, RUN_TIMEOUT_MS, MAX_OUTPUT_LINES, MAX_OUTPUT_CHARS } = await import('../public/js/sandbox-format.js')
const { renderMarkdown } = await import('../public/js/ui.js')
const { createRepoBrowser, formatSize, formatRepoDate, MAX_IMPORT_BYTES } = await import('../public/js/repo-browser.js')
const { ApiError } = await import('../public/js/api.js')

// jsdom has no structuredClone problem here, but workbench code calls
// scrollIntoView on the diff panel; it is stubbed above.

function mountWorkbench(options = {}) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const saves = []
  const wb = createWorkbench({
    onSave: async (content) => { saves.push(content) },
    saveDelayMs: 5,
    ...options,
  })
  host.appendChild(wb.el)
  return {
    wb, host, saves,
    code: wb.elements.code,
    $: (selector) => wb.el.querySelector(selector),
    $$: (selector) => [...wb.el.querySelectorAll(selector)],
    type(value) {
      wb.elements.code.value = value
      wb.elements.code.dispatchEvent(new window.Event('input', { bubbles: true }))
    },
    close: () => host.remove(),
  }
}

/** A runner whose events the test sends by hand. */
function manualRunner() {
  const runs = []
  const run = (source, { onEvent }) => {
    const record = { source, onEvent, stopped: false }
    runs.push(record)
    return { stop: () => { record.stopped = true } }
  }
  return { runs, run }
}

/** A Worker stand-in: records what was posted and lets the test play its replies. */
function fakeWorker() {
  return {
    posted: [],
    terminated: false,
    postMessage(message) { this.posted.push(message) },
    terminate() { this.terminated = true },
  }
}

await test('diff: line diff aligns changes, counts them, collapses long unchanged runs and reports limits', async () => {
  assert.deepEqual(splitLines('a\nb\n'), ['a', 'b'], 'one trailing newline is ignored')
  assert.deepEqual(splitLines('a\r\nb'), ['a', 'b'], 'CRLF is normalised')
  assert.deepEqual(splitLines(''), [])
  assert.deepEqual(splitLines('a\n\n'), ['a', ''], 'a deliberate blank last line is kept')

  const diff = diffLines('a\nb\nc', 'a\nB\nc\nd')
  assert.equal(diff.added, 2)
  assert.equal(diff.removed, 1)
  assert.equal(diff.unchanged, 2)
  assert.deepEqual(diff.lines.filter((line) => line.type !== 'same'), [
    { type: 'del', text: 'b' },
    { type: 'add', text: 'B' },
    { type: 'add', text: 'd' },
  ])
  const same = diffLines('a\nb', 'a\nb')
  assert.equal(same.added + same.removed, 0)
  assert.equal(same.lines.length, 2)
  assert.equal(diffLines('', 'x\ny').added, 2, 'everything after an empty draft is an addition')
  assert.equal(diffLines('x', '').removed, 1, 'clearing the editor is a removal')
  assert.equal(diffLines('a\nb', 'a\nb', { maxLines: 1 }).truncated, true, 'versions over the line cap are flagged')

  // Long unchanged runs collapse to a gap with `context` lines on each side.
  const lines = Array.from({ length: 30 }, (_, i) => ({ type: i === 15 ? 'add' : 'same', text: `line ${i}` }))
  const collapsed = collapseDiff({ lines }, { context: 3 })
  const gaps = collapsed.filter((line) => line.type === 'gap')
  assert.equal(gaps.length, 2, 'one gap before and one after the change')
  assert.equal(gaps[0].count, 12)
  assert.equal(gaps[1].count, 11)
  // Leading and trailing unchanged lines before the first / after the last change are hidden too.
  assert.equal(collapsed[0].type, 'gap', 'the unchanged start of the file is hidden')
  assert.equal(collapsed.at(-1).type, 'gap', 'the unchanged end of the file is hidden')
  assert.equal(collapsed.filter((line) => line.type === 'same').length, 6, 'three context lines on each side of the change')
  assert.deepEqual(collapsed.slice(1, 6).map((line) => line.type), ['same', 'same', 'same', 'add', 'same'])
  assert.deepEqual(collapsed.slice(1, 4).map((line) => line.text), ['line 12', 'line 13', 'line 14'])
  assert.equal(collapseDiff(same, { context: 3 }).some((line) => line.type === 'gap'), false, 'no gap when nothing changed')
  assert.equal(collapseDiff({ lines: [] }).length, 0)
})

await test('sandbox formatting: values print like console output, circular and throwing values do not break it', async () => {
  assert.equal(formatValue('plain'), 'plain', 'top-level strings print bare')
  assert.equal(formatValue('plain', 1), "'plain'", 'nested strings are quoted')
  assert.equal(formatValue({ a: 1, b: [1, 'x', null, undefined] }), "{ a: 1, b: [ 1, 'x', null, undefined ] }")
  assert.equal(formatValue(10n), '10n')
  assert.equal(formatValue(-0), '-0')
  assert.equal(formatValue(new Date(0)), '1970-01-01T00:00:00.000Z')
  assert.equal(formatValue(new Set([1, 2])), 'Set(2) { 1, 2 }')
  assert.equal(formatValue(new Map([['k', 1]])), "Map(1) { 'k' => 1 }")
  assert.equal(formatValue(function named() {}), '[Function: named]')
  const circular = { name: 'loop' }
  circular.self = circular
  assert.equal(formatValue(circular), '{ name: \'loop\', self: [Circular] }')
  assert.match(formatValue({ get boom() { throw new Error('nope') } }), /\[Thrown: Error: nope\]/, 'a throwing getter does not break formatting')
  assert.match(formatValue({ a: { b: { c: { d: { e: { f: 1 } } } } } }), /\[Object\]/, 'deep nesting is cut off')
  assert.match(formatValue({ big: Array.from({ length: 150 }, (_, i) => i) }), /… 50 more/, 'long arrays are cut off')
  assert.equal(formatValue('x'.repeat(5000)).length < 4200, true, 'very long strings are clipped')
  assert.equal(describeError(new TypeError('bad')), 'TypeError: bad')
  assert.equal(describeError('oops'), "Uncaught 'oops'")
  assert.equal(describeError(new RangeError('')), 'RangeError', 'an empty message leaves just the error name')
  assert.equal(describeError({ code: 7 }), 'Uncaught { code: 7 }')
})

await test('editor helpers: Tab indents and outdents, Enter keeps indentation and adds a level after an opening bracket', async () => {
  assert.equal(INDENT, '  ')
  // Tab with no selection inserts one level at the caret.
  assert.deepEqual(transformIndent('a', 1, 1, false), { value: `a${INDENT}`, start: 3, end: 3 })
  // Shift+Tab with no selection removes one level from the current line.
  assert.deepEqual(transformIndent(`${INDENT}const a = 1`, 5, 5, true), { value: 'const a = 1', start: 3, end: 3 })
  assert.deepEqual(transformIndent('const a = 1', 3, 3, true), { value: 'const a = 1', start: 3, end: 3 }, 'outdent on an unindented line is a no-op')
  // Tab with a multi-line selection indents every touched line, not the line after a selection that ends at its start.
  const multi = 'one\ntwo\nthree'
  const indented = transformIndent(multi, 0, 'one\ntwo'.length, false)
  assert.equal(indented.value, `${INDENT}one\n${INDENT}two\nthree`)
  assert.equal(indented.start, 0)
  assert.equal(indented.end, 'one\ntwo'.length + INDENT.length * 2)
  const selectedWithNewline = transformIndent(multi, 0, 'one\n'.length, false)
  assert.equal(selectedWithNewline.value, `${INDENT}one\ntwo\nthree`, 'a selection stopping at the next line start does not indent that line')
  const outdented = transformIndent(`${INDENT}one\n${INDENT}two\nthree`, 0, `${INDENT}one\n${INDENT}two`.length, true)
  assert.equal(outdented.value, 'one\ntwo\nthree')
  // Enter.
  assert.equal(newlineIndent('  const a = 1', '  const a = 1'.length), '\n  ')
  assert.equal(newlineIndent('  if (ok) {', '  if (ok) {'.length), `\n    `, 'one extra level after {')
  assert.equal(newlineIndent('function run() {  ', 'function run() {  '.length), `\n  `, 'trailing spaces after { are ignored for the bracket test, indentation is kept')
  assert.equal(newlineIndent('const list = [', 14), `\n${INDENT}`, 'one extra level after [')
  assert.equal(newlineIndent('call(', 5), `\n${INDENT}`, 'one extra level after (')
  assert.equal(newlineIndent('', 0), '\n')
})

await test('sandbox runner: output streams, completion, errors, stop, timeout, limits, unavailable and crashed workers', async () => {
  // Complete run: output is forwarded, then done, and the worker is terminated.
  {
    const events = []
    let worker
    const handle = runJavaScript('console.log(1)', { onEvent: (event) => events.push(event), createWorker: () => (worker = fakeWorker()) })
    assert.deepEqual(worker.posted, [{ type: 'run', code: 'console.log(1)' }], 'the code is posted to the worker')
    worker.onmessage({ data: { type: 'output', level: 'log', text: '1' } })
    worker.onmessage({ data: { type: 'output', level: 'weird', text: '2' } })
    worker.onmessage({ data: { type: 'done', ms: 3, failed: false } })
    assert.equal(await handle.done, 'complete')
    assert.equal(worker.terminated, true, 'the worker is terminated when the run finishes')
    assert.deepEqual(events, [
      { type: 'output', level: 'log', text: '1' },
      { type: 'output', level: 'log', text: '2' },
      { type: 'done', reason: 'complete', ms: 3 },
    ], 'unknown console levels fall back to log')
    // Messages after completion are ignored.
    worker.onmessage({ data: { type: 'output', level: 'log', text: 'late' } })
    assert.equal(events.length, 3)
  }
  // Error run: the error line comes through and the reason is 'error'.
  {
    const events = []
    let worker
    const handle = runJavaScript('throw new Error("boom")', { onEvent: (event) => events.push(event), createWorker: () => (worker = fakeWorker()) })
    worker.onmessage({ data: { type: 'error', text: 'Error: boom' } })
    worker.onmessage({ data: { type: 'done', ms: 2, failed: true } })
    assert.equal(await handle.done, 'error')
    assert.ok(events.some((event) => event.type === 'error' && event.text === 'Error: boom'))
    assert.equal(events.at(-1).reason, 'error')
  }
  // Stop: the worker is terminated at once and done reports 'stopped'.
  {
    const events = []
    let worker
    const handle = runJavaScript('while (true) {}', { onEvent: (event) => events.push(event), createWorker: () => (worker = fakeWorker()) })
    handle.stop()
    assert.equal(worker.terminated, true)
    assert.equal(await handle.done, 'stopped')
    assert.equal(events.at(-1).reason, 'stopped')
  }
  // Timeout: a short test timeout, since the real one is 5 seconds.
  {
    const events = []
    let worker
    const handle = runJavaScript('while (true) {}', { timeoutMs: 60, onEvent: (event) => events.push(event), createWorker: () => (worker = fakeWorker()) })
    assert.equal(await handle.done, 'timeout')
    assert.equal(worker.terminated, true, 'a runaway worker is terminated')
    assert.equal(events.at(-1).reason, 'timeout')
    assert.equal(events.at(-1).ms, 60)
    assert.equal(RUN_TIMEOUT_MS, 5000)
  }
  // Line limit: the 400th line is still shown, the 401st stops the run.
  {
    const events = []
    let worker
    const handle = runJavaScript('for (;;) console.log("x")', { onEvent: (event) => events.push(event), createWorker: () => (worker = fakeWorker()) })
    let settled = false
    handle.done.then(() => { settled = true })
    for (let i = 0; i < MAX_OUTPUT_LINES; i++) worker.onmessage({ data: { type: 'output', level: 'log', text: `line ${i}` } })
    await flush(0)
    assert.equal(settled, false, 'exactly 400 lines is allowed')
    worker.onmessage({ data: { type: 'output', level: 'log', text: 'line 401' } })
    assert.equal(await handle.done, 'limit')
    assert.equal(worker.terminated, true)
    assert.equal(events.filter((event) => event.type === 'output').length, MAX_OUTPUT_LINES + 1, 'the limit notice replaces further lines')
    assert.match(events.at(-2).text, /Output limit reached \(400 lines or 40,000 characters\)\. The run was stopped\./)
    assert.equal(events.at(-1).reason, 'limit')
  }
  // Character limit: 4,000-character lines fill the 40,000-character budget in ten lines.
  {
    const events = []
    let worker
    const handle = runJavaScript('for (;;) console.log("x".repeat(4000))', { onEvent: (event) => events.push(event), createWorker: () => (worker = fakeWorker()) })
    let settled = false
    handle.done.then(() => { settled = true })
    for (let i = 0; i < MAX_OUTPUT_CHARS / 4000; i++) worker.onmessage({ data: { type: 'output', level: 'log', text: 'x'.repeat(4000) } })
    await flush(0)
    assert.equal(settled, false, 'exactly 40,000 characters is allowed')
    worker.onmessage({ data: { type: 'output', level: 'log', text: 'y'.repeat(4000) } })
    assert.equal(await handle.done, 'limit')
    assert.equal(worker.terminated, true)
    assert.equal(events.filter((event) => event.type === 'output' && event.text.startsWith('x')).length, 10)
  }
  // A single huge line is clipped before it reaches the limit check.
  {
    const events = []
    let worker
    const handle = runJavaScript('console.log("x".repeat(99999))', { onEvent: (event) => events.push(event), createWorker: () => (worker = fakeWorker()) })
    worker.onmessage({ data: { type: 'output', level: 'log', text: 'z'.repeat(50_000) } })
    worker.onmessage({ data: { type: 'done', ms: 1, failed: false } })
    assert.equal(await handle.done, 'complete')
    assert.equal(events[0].text.length, 4000, 'one output line is capped at 4,000 characters')
  }
  // Workers unavailable.
  {
    const events = []
    const handle = runJavaScript('1', { onEvent: (event) => events.push(event), createWorker: () => { throw new Error('blocked by policy') } })
    assert.equal(await handle.done, 'unavailable')
    assert.match(events[0].text, /The sandbox could not start/)
  }
  // A worker-level error (for example a syntax error the browser reports this way).
  {
    const events = []
    let worker
    const handle = runJavaScript('const =', { onEvent: (event) => events.push(event), createWorker: () => (worker = fakeWorker()) })
    worker.onerror({ message: 'Uncaught SyntaxError: Unexpected token' })
    assert.equal(await handle.done, 'crashed')
    assert.equal(worker.terminated, true)
    assert.match(events.find((event) => event.type === 'error').text, /The code could not run: Uncaught SyntaxError/)
  }
})

await test('workbench: toggle opens the panel; typing autosaves; Run streams output and enables the diff after an edit', async () => {
  const { runs, run } = manualRunner()
  const m = mountWorkbench({ run })
  try {
    assert.equal(m.$('#wb-body').hidden, true, 'starts collapsed')
    assert.equal(m.$('#wb-toggle').getAttribute('aria-expanded'), 'false')
    assert.equal(m.$('#wb-save').textContent, 'Draft is empty')
    assert.equal(m.$('#wb-run').disabled, false)
    assert.equal(m.$('#wb-stop').hidden, true)
    assert.equal(m.$('#wb-diff-btn').disabled, true, 'nothing to diff before the first run')

    m.$('#wb-toggle').click()
    assert.equal(m.$('#wb-body').hidden, false)
    assert.equal(m.$('#wb-toggle').getAttribute('aria-expanded'), 'true')
    assert.equal(m.wb.isOpen(), true)
    m.wb.close()
    assert.equal(m.$('#wb-body').hidden, true)
    m.$('#wb-toggle').click()

    m.type("console.log('hello', { a: 1 })\n")
    assert.equal(m.$('#wb-save').textContent, 'Unsaved changes…')
    assert.equal(m.wb.el.querySelector('.wb-gutter').textContent, '1\n2', 'the gutter follows the line count')
    await flush(30)
    assert.deepEqual(m.saves, ["console.log('hello', { a: 1 })\n"], 'the draft is saved after the debounce')
    assert.equal(m.$('#wb-save').textContent, 'Draft saved')

    m.$('#wb-run').click()
    assert.equal(runs.length, 1)
    const firstRun = runs[0]
    assert.equal(firstRun.source, "console.log('hello', { a: 1 })\n", 'Run hands the editor text to the runner')
    assert.equal(m.$('#wb-run').disabled, true, 'Run is disabled while running')
    assert.equal(m.$('#wb-stop').hidden, false, 'Stop appears while running')
    firstRun.onEvent({ type: 'output', level: 'log', text: 'hello { a: 1 }' })
    firstRun.onEvent({ type: 'output', level: 'warn', text: 'careful' })
    firstRun.onEvent({ type: 'output', level: 'debug', text: 'detail' })
    assert.deepEqual(m.$$('.wb-output .wb-line').map((line) => line.className), ['wb-line wb-line-log', 'wb-line wb-line-warn', 'wb-line wb-line-muted'])
    assert.equal(m.$$('.wb-output .wb-line')[0].textContent, 'hello { a: 1 }')
    assert.equal(m.$('#wb-elapsed').textContent, '', 'no elapsed time before the run ends')
    firstRun.onEvent({ type: 'done', reason: 'complete', ms: 4 })
    assert.equal(m.$('#wb-elapsed').textContent, 'Finished in 4 ms')
    assert.equal(m.$('#wb-run').disabled, false)
    assert.equal(m.$('#wb-stop').hidden, true)
    assert.equal(m.$('#wb-diff-btn').disabled, true, 'the editor still matches the last run')
    // Events after the run finished are ignored.
    firstRun.onEvent({ type: 'output', level: 'log', text: 'late' })
    assert.equal(m.$$('.wb-output .wb-line').length, 3)

    // Editing after the run enables "Changes since last run".
    m.type(`${m.code.value}console.log('again')\n`)
    assert.equal(m.$('#wb-diff-btn').disabled, false)
    m.$('#wb-diff-btn').click()
    assert.equal(m.$('#wb-diff').hidden, false)
    assert.equal(m.$('#wb-diff .wb-diff-title').textContent, 'Changes since last run')
    assert.equal(m.$('#wb-diff .wb-diff-stats').textContent, '+1 −0')
    assert.equal(m.$$('.wb-diff-add').length, 1)
    assert.equal(m.$('#wb-diff-apply').hidden, true, 'a run diff is informational; it cannot be applied')
    // The diff follows further edits while it is open.
    m.type("console.log('hello', { a: 1 })\n")
    assert.equal(m.$('#wb-diff .wb-diff-stats').textContent, 'No differences')
    assert.match(m.$('.wb-diff-lines').textContent, /matches the code from the last run/)
    m.$('#wb-diff-close').click()
    assert.equal(m.$('#wb-diff').hidden, true)
    assert.equal(m.$$('.wb-diff-line').length, 0)
    // Back to identical: the diff button is disabled again.
    assert.equal(m.$('#wb-diff-btn').disabled, true)

    await flush(30)
    assert.equal(m.saves.at(-1), "console.log('hello', { a: 1 })\n")
    assert.equal(m.$('#wb-save').textContent, 'Draft saved')
  } finally {
    m.wb.destroy()
    m.close()
  }
})

await test('workbench: empty run, error, stop, timeout, no-output completion, clear output and an oversized draft', async () => {
  const { runs, run } = manualRunner()
  const m = mountWorkbench({ run })
  try {
    // Empty editor: nothing is started.
    m.$('#wb-run').click()
    assert.equal(runs.length, 0)
    assert.match(m.$('#wb-output').textContent, /Nothing to run yet/)

    // Error.
    m.type("throw new Error('boom')")
    m.$('#wb-run').click()
    let current = runs.at(-1)
    current.onEvent({ type: 'error', text: 'Error: boom' })
    current.onEvent({ type: 'done', reason: 'error', ms: 2 })
    assert.equal(m.$('.wb-output .wb-line-error').textContent, 'Error: boom')
    assert.equal(m.$('#wb-elapsed').textContent, 'Stopped with an error after 2 ms')
    assert.equal(m.$('#wb-run').disabled, false)
    assert.equal(m.$('#wb-stop').hidden, true)
    // The diff button is now enabled, because this run had different code from the last one.
    assert.equal(m.$('#wb-diff-btn').disabled, true, 'no edits since this run')

    // Stop: the runner handle is asked to stop, then reports 'stopped'.
    m.type('while (true) {}')
    m.$('#wb-run').click()
    current = runs.at(-1)
    assert.equal(m.$('#wb-run').disabled, true)
    m.$('#wb-stop').click()
    assert.equal(current.stopped, true, 'Stop calls stop() on the runner')
    current.onEvent({ type: 'done', reason: 'stopped', ms: 12 })
    assert.match(m.$('#wb-output').textContent, /Stopped by you after 12 ms\./)
    assert.equal(m.$('#wb-elapsed').textContent, 'Stopped')

    // Timeout message uses the real limit (5 seconds).
    m.$('#wb-run').click()
    current = runs.at(-1)
    current.onEvent({ type: 'done', reason: 'timeout', ms: RUN_TIMEOUT_MS })
    assert.match(m.$('#wb-output').textContent, /Stopped after 5 seconds: the run took too long\./)
    assert.equal(m.$('#wb-elapsed').textContent, 'Stopped: time limit reached')

    // Output limit.
    m.$('#wb-run').click()
    current = runs.at(-1)
    current.onEvent({ type: 'output', level: 'info', text: 'Output limit reached (400 lines or 40,000 characters). The run was stopped.' })
    current.onEvent({ type: 'done', reason: 'limit', ms: 6 })
    assert.equal(m.$('#wb-elapsed').textContent, 'Stopped: output limit reached')
    assert.match(m.$('#wb-output').textContent, /Output limit reached/)

    // Completion without output still says something.
    m.$('#wb-run').click()
    current = runs.at(-1)
    current.onEvent({ type: 'done', reason: 'complete', ms: 1 })
    assert.match(m.$('#wb-output').textContent, /Finished in 1 ms with no output\./)
    assert.equal(m.$('#wb-elapsed').textContent, 'Finished in 1 ms')

    // A crashed worker.
    m.$('#wb-run').click()
    current = runs.at(-1)
    current.onEvent({ type: 'error', text: 'The code could not run: the sandbox stopped unexpectedly' })
    current.onEvent({ type: 'done', reason: 'crashed', ms: 1 })
    assert.match(m.$('#wb-output').textContent, /The code could not run/)
    assert.equal(m.$('#wb-elapsed').textContent, 'Stopped after 1 ms')

    // Clear output.
    m.$('#wb-clear').click()
    assert.equal(m.$$('.wb-output .wb-line').length, 0)
    assert.match(m.$('#wb-output').textContent, /Output cleared/)
    assert.equal(m.$('#wb-elapsed').textContent, '')

    // A draft over the 100,000-character cap is neither run nor saved.
    const huge = '// ' + 'x'.repeat(MAX_CODE_CHARS)
    m.type(huge)
    await flush(30)
    m.$('#wb-run').click()
    assert.match(m.$('#wb-output').textContent, /too large to run \(the limit is 100,000 characters\)/)
    assert.equal(m.$('#wb-save').textContent, 'Not saved: drafts can be at most 100,000 characters.')
    assert.equal(m.saves.some((saved) => saved.length > MAX_CODE_CHARS), false, 'an oversized draft is never sent to onSave')

    // A failing save is reported and can be retried by editing again.
    const m2 = mountWorkbench({ run, onSave: async () => { throw new Error('the network is down') } })
    try {
      m2.type('let a = 1')
      await flush(30)
      assert.equal(m2.$('#wb-save').textContent, 'Not saved: the network is down')
      assert.equal(m2.$('#wb-save').dataset.state, 'error')
    } finally {
      m2.wb.destroy()
      m2.close()
    }
  } finally {
    m.wb.destroy()
    m.close()
  }
})

await test('workbench: a saved draft opens the panel with its text; blur saves immediately; destroy cancels a pending save', async () => {
  const { run } = manualRunner()
  const m = mountWorkbench({ run, draft: '// saved earlier\nconst total = 1\n', startOpen: true })
  try {
    assert.equal(m.$('#wb-body').hidden, false, 'a non-empty draft starts open')
    assert.equal(m.code.value, '// saved earlier\nconst total = 1\n')
    assert.equal(m.$('#wb-save').textContent, 'Draft saved')
    assert.equal(m.$('.wb-gutter').textContent, '1\n2\n3')
    // Undo back to the saved text: nothing is sent.
    m.type('// changed')
    m.type('// saved earlier\nconst total = 1\n')
    await flush(30)
    assert.equal(m.saves.length, 0, 'no save when the text ends up equal to the saved draft')

    // Blur saves right away instead of waiting for the debounce.
    m.type('// edited then blurred')
    m.code.dispatchEvent(new window.Event('blur'))
    await flush(0)
    assert.deepEqual(m.saves, ['// edited then blurred'])
    assert.equal(m.$('#wb-save').textContent, 'Draft saved')

    // Two quick edits collapse into one save of the latest text.
    m.type('// one')
    m.type('// two')
    await flush(30)
    assert.deepEqual(m.saves.slice(1), ['// two'])

    // Destroying with a pending edit cancels the timer (no save after destroy).
    m.type('// pending at destroy')
    m.wb.destroy()
    await flush(30)
    assert.equal(m.saves.includes('// pending at destroy'), false)
    // flush() saves immediately and returns a promise.
    m.type('// flushed')
    await m.wb.flush()
    assert.equal(m.saves.at(-1), '// flushed')
  } finally {
    m.wb.destroy()
    m.close()
  }
})

await test('workbench: suggested code diffs against the scratchpad, applies as insert or replace, and identical code shows no differences', async () => {
  const { run } = manualRunner()
  const m = mountWorkbench({ run })
  try {
    // Empty scratchpad: the suggestion is offered as an insert.
    m.wb.openDiffForSuggestion("console.log('from reply')\n")
    assert.equal(m.$('#wb-diff').hidden, false, 'the diff panel opens')
    assert.equal(m.$('#wb-body').hidden, false, 'opening the diff also opens the panel')
    assert.equal(m.$('#wb-diff .wb-diff-title').textContent, 'Suggested code vs your scratchpad')
    assert.equal(m.$('#wb-diff-apply').hidden, false)
    assert.equal(m.$('#wb-diff-apply').textContent, 'Insert into scratchpad')
    assert.equal(m.$('#wb-diff .wb-diff-stats').textContent, '+1 −0')
    assert.equal(m.$$('.wb-diff-add').length, 1)
    m.$('#wb-diff-apply').click()
    assert.equal(m.wb.getContent(), "console.log('from reply')\n", 'the suggestion becomes the scratchpad text')
    assert.equal(m.$('#wb-diff').hidden, true, 'applying closes the diff')
    await flush(30)
    assert.equal(m.saves.at(-1), "console.log('from reply')\n", 'applying a suggestion autosaves the draft')
    assert.ok(toasts().some((text) => text.includes('Suggested code inserted into the scratchpad.')))

    // Identical suggestion: no differences, nothing to apply.
    m.wb.openDiffForSuggestion(m.wb.getContent())
    assert.equal(m.$('#wb-diff .wb-diff-stats').textContent, 'No differences')
    assert.equal(m.$('#wb-diff .wb-diff-stats').dataset.empty, 'true')
    assert.equal(m.$$('.wb-diff-add, .wb-diff-del').length, 0)
    assert.match(m.$('.wb-diff-lines').textContent, /identical to your scratchpad/)

    // A different suggestion: one line out, one line in; applying replaces the scratchpad.
    m.wb.openDiffForSuggestion("console.log('v2')\n")
    assert.equal(m.$('#wb-diff-apply').textContent, 'Replace scratchpad')
    assert.equal(m.$('#wb-diff .wb-diff-stats').textContent, '+1 −1')
    assert.equal(m.$$('.wb-diff-del').length, 1)
    assert.equal(m.$$('.wb-diff-add').length, 1)
    assert.equal(m.$('.wb-diff-add').textContent.includes("console.log('v2')"), true)
    // Editing the scratchpad while the panel is open recalculates the diff.
    m.type("console.log('v2')\n")
    assert.equal(m.$('#wb-diff .wb-diff-stats').textContent, 'No differences', 'the diff follows the scratchpad edits')
    m.$('#wb-diff-apply').click()
    assert.equal(m.wb.getContent(), "console.log('v2')\n")
    await flush(30)
    assert.equal(m.saves.at(-1), "console.log('v2')\n")
    assert.ok(toasts().some((text) => text.includes('Scratchpad replaced with the suggested code.')))

    // Close without applying leaves the scratchpad alone.
    m.wb.openDiffForSuggestion("console.log('v3')\n")
    m.$('#wb-diff-close').click()
    assert.equal(m.$('#wb-diff').hidden, true)
    assert.equal(m.wb.getContent(), "console.log('v2')\n")

    // Context collapsing inside the panel: a small change in a long draft shows gaps.
    const long = Array.from({ length: 40 }, (_, i) => `const line${i} = ${i}`).join('\n')
    m.type(long)
    m.wb.openDiffForSuggestion(`${long}\nconsole.log('tail')`)
    assert.equal(m.$('#wb-diff .wb-diff-stats').textContent, '+1 −0')
    assert.equal(m.$$('.wb-diff-add').length, 1)
    assert.equal(m.$$('.wb-diff-gap').length >= 1, true, 'unchanged stretches of the draft collapse into gaps')
    assert.match(m.$('.wb-diff-gap').textContent, /unchanged lines/)
    // close() collapses the panel; the toggle opens it again.
    m.wb.close()
    assert.equal(m.wb.isOpen(), false)
    assert.equal(m.$('#wb-body').hidden, true)
    assert.equal(m.$('#wb-toggle').getAttribute('aria-expanded'), 'false')
    m.$('#wb-toggle').click()
    assert.equal(m.wb.isOpen(), true)
    assert.equal(m.$('#wb-body').hidden, false)
  } finally {
    m.wb.destroy()
    m.close()
  }
})

await test('code blocks in a rendered reply get a "Diff with scratchpad" button that passes the block code through', async () => {
  const container = document.createElement('div')
  container.innerHTML = renderMarkdown("Here you go:\n\n```js\nconsole.log('reply', 1)\n```\n\nAnd a second:\n\n```python\nprint('hi')\n```\n")
  const seen = []
  const added = enhanceCodeBlocks(container, { onDiff: (code) => seen.push(code) })
  assert.equal(added, 2, 'both code blocks are enhanced')
  const buttons = [...container.querySelectorAll('.codeblock-action')]
  assert.equal(buttons.length, 2)
  assert.ok(buttons.every((button) => button.tagName === 'BUTTON' && button.type === 'button'))
  assert.ok(buttons.every((button) => button.textContent === 'Diff with scratchpad'))
  buttons[0].click()
  buttons[1].click()
  assert.deepEqual(seen, ["console.log('reply', 1)", "print('hi')"], 'each button passes its own block text')
  for (const head of container.querySelectorAll('.codeblock-head')) {
    assert.ok(head.querySelector('.codeblock-tools .copy-code'), 'the Copy button stays in the header, inside the tools group')
    assert.equal(head.querySelector('.codeblock-tools .codeblock-action').nextElementSibling, head.querySelector('.codeblock-tools .copy-code'))
  }
  assert.equal(enhanceCodeBlocks(container, { onDiff: () => {} }), 0, 'enhancing twice adds nothing')
  assert.equal(container.querySelectorAll('.codeblock-action').length, 2)
  // Plain Markdown without code blocks is untouched, and a missing callback is a no-op.
  const plain = document.createElement('div')
  plain.innerHTML = renderMarkdown('Just a paragraph.')
  assert.equal(enhanceCodeBlocks(plain, { onDiff: () => {} }), 0)
  assert.equal(enhanceCodeBlocks(container), 0)
})

await test('workbench: Tab, Shift+Tab, Enter and Escape work in the editor, and a runner that throws is reported', async () => {
  const { run } = manualRunner()
  const m = mountWorkbench({ run, startOpen: true })
  try {
    m.code.focus()
    m.code.value = 'if (ok) {'
    m.code.selectionStart = m.code.selectionEnd = m.code.value.length
    const tab = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    m.code.dispatchEvent(tab)
    assert.equal(tab.defaultPrevented, true, 'Tab is handled by the editor')
    assert.equal(m.code.value, 'if (ok) {  ')
    assert.equal(m.code.selectionStart, 11, 'the caret moves past the inserted indentation')
    // Enter after the opening bracket adds one level of indentation.
    m.code.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    assert.equal(m.code.value, 'if (ok) {  \n  ')
    assert.equal(m.code.selectionStart, 14)
    await flush(30)
    assert.equal(m.saves.at(-1), m.code.value, 'keyboard edits are autosaved')
    // Shift+Tab outdents the caret line by one level.
    m.code.value = '    const a = 1'
    m.code.selectionStart = m.code.selectionEnd = 10
    m.code.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    assert.equal(m.code.value, '  const a = 1')
    assert.equal(m.code.selectionStart, 8)
    // Escape is the keyboard way out of the editor: focus moves to Run.
    m.code.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    assert.equal(document.activeElement, m.$('#wb-run'))
    assert.match(m.code.title, /Esc to move focus to the Run button/)
    // Tab during IME composition is left to the browser.
    m.code.value = 'abc'
    m.code.selectionStart = m.code.selectionEnd = 3
    const composing = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    Object.defineProperty(composing, 'isComposing', { value: true })
    m.code.dispatchEvent(composing)
    assert.equal(m.code.value, 'abc')
  } finally {
    m.wb.destroy()
    m.close()
  }

  // A runner that throws before it starts releases the panel and shows why.
  const failing = mountWorkbench({ run: () => { throw new Error('no sandbox here') } })
  try {
    failing.type('let a = 1')
    failing.$('#wb-run').click()
    assert.match(failing.$('#wb-output').textContent, /The code could not run: no sandbox here/)
    assert.equal(failing.$$('.wb-output .wb-line').length, 1, 'only the thrown message is shown')
    assert.equal(failing.$('#wb-run').disabled, false, 'Run is usable again')
    assert.equal(failing.$('#wb-stop').hidden, true)
  } finally {
    failing.wb.destroy()
    failing.close()
  }
})

/* --------------------------- GitHub repository browser -------------------- */

const REPO_FIXTURE = {
  repositories: [
    { fullName: 'gina/notes', name: 'notes', owner: 'gina', description: 'Course notes', language: 'JavaScript', stars: 12, updatedAt: Date.UTC(2026, 11, 20, 9, 30), defaultBranch: 'main' },
    { fullName: 'gina/plain', name: 'plain', owner: 'gina', description: '', language: '', stars: 0, updatedAt: null, defaultBranch: 'trunk' },
  ],
}
const TREE_FIXTURE = {
  '': {
    entries: [
      { name: 'docs', path: 'docs', type: 'dir', size: null },
      { name: 'src', path: 'src', type: 'dir', size: null },
      { name: 'README.md', path: 'README.md', type: 'file', size: 24 },
      { name: 'bundle.min.js', path: 'bundle.min.js', type: 'file', size: 250_000 },
      { name: 'zero.txt', path: 'zero.txt', type: 'file', size: 0 },
    ],
  },
  docs: { entries: [{ name: 'guide.md', path: 'docs/guide.md', type: 'file', size: 2048 }] },
}
const FILE_FIXTURES = {
  'README.md': { fullName: 'gina/notes', owner: 'gina', repo: 'notes', path: 'README.md', name: 'README.md', size: 24, ref: 'main', text: "import { sum } from './sum.js'\nconsole.log(sum(1, 2))\n", truncated: false },
  'docs/guide.md': { fullName: 'gina/notes', owner: 'gina', repo: 'notes', path: 'docs/guide.md', name: 'guide.md', size: 120_000, ref: 'main', text: 'x'.repeat(100_000), truncated: true },
}

/** A fake repository API client that records every call; overrides can throw or return something else. */
function fakeRepoClient({ listRepos, listTree, getFile } = {}) {
  const calls = []
  return {
    calls,
    async listRepos() {
      calls.push(['listRepos'])
      if (listRepos) return listRepos()
      return REPO_FIXTURE
    },
    async listTree(owner, repo, path = '') {
      calls.push(['listTree', owner, repo, path])
      if (listTree) return listTree(owner, repo, path)
      return { owner, repo, fullName: `${owner}/${repo}`, path, entries: TREE_FIXTURE[path]?.entries ?? [] }
    },
    async getFile(owner, repo, path) {
      calls.push(['getFile', owner, repo, path])
      if (getFile) return getFile(owner, repo, path)
      return { file: FILE_FIXTURES[path] }
    },
  }
}

function mountRepoBrowser(client) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const picks = []
  let closes = 0
  const browser = createRepoBrowser({ client, onPick: (file) => picks.push(file), onClose: () => { closes += 1 } })
  host.appendChild(browser.el)
  return {
    browser, host, picks, calls: client.calls,
    closes: () => closes,
    $: (selector) => browser.el.querySelector(selector),
    $$: (selector) => [...browser.el.querySelectorAll(selector)],
    close: () => host.remove(),
  }
}

await test('repo browser: helpers format sizes and dates, loads repositories, and browses folders with breadcrumbs and back', async () => {
  assert.equal(formatSize(0), '0 B')
  assert.equal(formatSize(1023), '1023 B')
  assert.equal(formatSize(2048), '2.0 KB')
  assert.equal(formatSize(250_000), '244.1 KB')
  assert.equal(formatSize(2 * 1024 * 1024), '2.0 MB')
  assert.equal(formatSize(null), '')
  assert.equal(formatRepoDate(Date.UTC(2026, 11, 20, 9, 30)), '2026-12-20')
  assert.equal(formatRepoDate(null), '')
  assert.equal(MAX_IMPORT_BYTES, 200_000)

  const client = fakeRepoClient()
  const b = mountRepoBrowser(client)
  try {
    assert.equal(b.browser.el.hidden, true, 'the browser starts hidden')
    assert.equal(b.browser.isOpen(), false)
    assert.equal(b.calls.length, 0, 'nothing is fetched until the browser is opened')

    b.browser.open()
    assert.equal(b.browser.isOpen(), true)
    assert.equal(b.browser.el.hidden, false)
    assert.match(b.$('.wb-repos-loading').textContent, /Loading your public repositories from GitHub/)
    assert.equal(b.calls.length, 1)
    await flush(5)

    const repos = b.$$('.repo-item')
    assert.equal(repos.length, 2)
    assert.match(b.$('.wb-repos-intro').textContent, /Public repositories from your connected GitHub account/)
    assert.equal(repos[0].querySelector('.repo-item-name').textContent, 'gina/notes')
    assert.equal(repos[0].querySelector('.repo-item-desc').textContent, 'Course notes')
    assert.equal(repos[0].querySelector('.repo-item-meta').textContent, 'JavaScript · ★ 12 · updated 2026-12-20')
    assert.equal(repos[1].querySelector('.repo-item-desc'), null, 'an empty description has no row')
    assert.equal(repos[1].querySelector('.repo-item-meta').textContent, '★ 0')

    // Open the repository: folders first, sizes shown, files over 200 KB not offered.
    repos[0].click()
    assert.match(b.$('.wb-repos-loading').textContent, /Loading gina\/notes/)
    await flush(5)
    assert.deepEqual(b.calls.at(-1), ['listTree', 'gina', 'notes', ''])
    const entries = b.$$('.repo-entry')
    assert.deepEqual(entries.map((entry) => entry.querySelector('.repo-entry-name').textContent), ['docs', 'src', 'README.md', 'bundle.min.js', 'zero.txt'])
    assert.equal(entries[0].classList.contains('repo-dir'), true)
    assert.equal(entries[2].classList.contains('repo-file'), true)
    assert.equal(entries[0].querySelector('.repo-entry-meta').textContent, 'Folder')
    assert.equal(entries[2].querySelector('.repo-entry-meta').textContent, '24 B')
    assert.equal(entries[3].disabled, true, 'files over 200 KB cannot be picked')
    assert.equal(entries[3].querySelector('.repo-entry-meta').textContent, '244.1 KB · too large to import')
    assert.match(entries[3].title, /larger than 200 KB cannot be imported/)
    assert.equal(entries[4].querySelector('.repo-entry-meta').textContent, '0 B')
    assert.equal(b.$('#wb-repos-back').textContent, 'All repositories')
    assert.deepEqual(b.$$('.repo-crumb').map((crumb) => crumb.textContent), ['gina/notes'])

    // Into a folder: the breadcrumb shows the path with the folder as the current page.
    entries[0].click()
    await flush(5)
    assert.deepEqual(b.calls.at(-1), ['listTree', 'gina', 'notes', 'docs'])
    assert.equal(b.$('#wb-repos-back').textContent, 'Up one folder')
    assert.deepEqual(b.$$('.repo-crumb').map((crumb) => crumb.textContent), ['gina/notes', 'docs'])
    assert.equal(b.$$('.repo-crumb-sep').length, 1)
    assert.equal(b.$$('.repo-crumb')[1].getAttribute('aria-current'), 'page')
    assert.deepEqual(b.$$('.repo-entry').map((entry) => entry.querySelector('.repo-entry-name').textContent), ['guide.md'])

    // The breadcrumb goes back to the repository root; "Up one folder" also does at one level deep.
    b.$$('.repo-crumb')[0].click()
    await flush(5)
    assert.deepEqual(b.calls.at(-1), ['listTree', 'gina', 'notes', ''])
    assert.equal(b.$('#wb-repos-back').textContent, 'All repositories')

    // Back to the repository list uses the cached list (no new request).
    const listCalls = () => b.calls.filter((call) => call[0] === 'listRepos').length
    b.$('#wb-repos-back').click()
    await flush(5)
    assert.equal(b.$$('.repo-item').length, 2)
    assert.equal(listCalls(), 1, 'the cached list is shown again')

    // Refresh on the list reloads it from GitHub.
    b.$('#wb-repos-refresh').click()
    await flush(5)
    assert.equal(listCalls(), 2)

    // Close, then reopen: the list is fetched again and the old folder is forgotten.
    b.$$('.repo-item')[0].click()
    await flush(5)
    b.$('#wb-repos-close').click()
    assert.equal(b.browser.isOpen(), false)
    assert.equal(b.browser.el.hidden, true)
    assert.equal(b.closes(), 1, 'closing notifies the workbench')
    b.browser.open()
    await flush(5)
    assert.equal(listCalls(), 3)
    assert.equal(b.$$('.repo-item').length, 2, 'reopening starts from the repository list again')
    b.browser.close()
    assert.equal(b.closes(), 2)
    b.browser.close()
    assert.equal(b.closes(), 2, 'closing an already closed browser does not notify again')
  } finally {
    b.close()
  }
})

await test('repo browser: failures show honest messages with Integrations or retry, and a reply after closing is ignored', async () => {
  const notConnected = new ApiError('Connect GitHub on the Integrations page before browsing repositories.', 409, { code: 'not_connected' })
  let repoFail = 1
  let treeFail = 1
  const client = fakeRepoClient({
    listRepos: () => {
      if (repoFail-- > 0) throw notConnected
      return REPO_FIXTURE
    },
    listTree: (owner, repo, path) => {
      if (treeFail-- > 0) throw new ApiError('That repository or path was not found on GitHub. It may be private, renamed or deleted.', 404, { code: 'not_found' })
      return { owner, repo, fullName: `${owner}/${repo}`, path, entries: TREE_FIXTURE[path]?.entries ?? [] }
    },
  })
  const b = mountRepoBrowser(client)
  try {
    b.browser.open()
    await flush(5)
    const error = b.$('.wb-repos-error')
    assert.ok(error, 'an error panel is shown')
    assert.equal(error.getAttribute('role'), 'alert')
    assert.match(error.querySelector('.wb-repos-error-msg').textContent, /Connect GitHub on the Integrations page/)
    const link = error.querySelector('a')
    assert.ok(link, 'connection problems link to the Integrations page')
    assert.equal(link.getAttribute('href'), '/app/integrations')
    assert.equal(link.hasAttribute('data-link'), true, 'the link works with the SPA router')
    assert.equal(link.textContent, 'Open Integrations')
    assert.match(error.querySelector('.wb-repos-error-hint').textContent, /only work while your GitHub connection is active/)
    assert.equal(b.$$('.repo-item').length, 0)

    // Try again succeeds and shows the list.
    b.$('.wb-repos-retry').click()
    await flush(5)
    assert.equal(b.$('.wb-repos-error'), null)
    assert.equal(b.$$('.repo-item').length, 2)

    // A folder request that fails (not a connection problem): no Integrations link, retry works.
    b.$$('.repo-item')[0].click()
    await flush(5)
    const treeError = b.$('.wb-repos-error')
    assert.ok(treeError)
    assert.match(treeError.querySelector('.wb-repos-error-msg').textContent, /was not found on GitHub/)
    assert.equal(treeError.querySelector('a'), null, 'a missing folder does not suggest reconnecting GitHub')
    assert.equal(treeError.querySelector('.wb-repos-error-hint'), null)
    b.$('.wb-repos-retry').click()
    await flush(5)
    assert.equal(b.$$('.repo-entry').length, 5, 'retrying the folder succeeds')
    assert.equal(b.browser.isOpen(), true)
  } finally {
    b.close()
  }

  // Not configured on the deployment: explains that and names what is missing.
  const unconfigured = fakeRepoClient({
    listRepos: () => { throw new ApiError('GitHub is not set up on this deployment yet. The operator needs to set GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, TOKEN_ENCRYPTION_KEY.', 503, { code: 'not_configured', missing: ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'TOKEN_ENCRYPTION_KEY'] }) },
  })
  const u = mountRepoBrowser(unconfigured)
  try {
    u.browser.open()
    await flush(5)
    const error = u.$('.wb-repos-error')
    assert.ok(error)
    assert.match(error.querySelector('.wb-repos-error-msg').textContent, /needs to set GITHUB_CLIENT_ID/)
    assert.match(error.querySelector('.wb-repos-error-hint').textContent, /not set up on this deployment yet, so nothing was loaded from GitHub/)
    assert.equal(error.querySelector('a'), null, 'a deployment problem is not the visitor’s to fix on Integrations')
    assert.ok(error.querySelector('.wb-repos-retry'), 'retry is offered')
  } finally {
    u.close()
  }

  // The server could not be reached at all.
  const offline = fakeRepoClient({
    listRepos: () => { throw new ApiError('Could not reach the server. Check your connection and try again.', 0) },
  })
  const o = mountRepoBrowser(offline)
  try {
    o.browser.open()
    await flush(5)
    assert.match(o.$('.wb-repos-error-msg').textContent, /Could not reach the server/)
    assert.equal(o.$('.wb-repos-error a'), null)
  } finally {
    o.close()
  }

  // A reply that arrives after the browser was closed is ignored.
  let resolveList
  const slow = fakeRepoClient({ listRepos: () => new Promise((resolve) => { resolveList = resolve }) })
  const s = mountRepoBrowser(slow)
  try {
    s.browser.open()
    assert.ok(s.$('.wb-repos-loading'))
    s.browser.close()
    resolveList(REPO_FIXTURE)
    await flush(5)
    assert.equal(s.$$('.repo-item').length, 0, 'the late reply is not rendered')
    assert.equal(s.closes(), 1)
    assert.equal(s.picks.length, 0)
  } finally {
    s.close()
  }
})

await test('workbench: "Import from GitHub" opens the browser, and a picked file is diffed first and only applied on Apply', async () => {
  const client = fakeRepoClient()
  const { run, runs } = manualRunner()
  const m = mountWorkbench({ run, repoClient: client })
  try {
    const importBtn = m.$('#wb-import-btn')
    assert.ok(importBtn, 'the toolbar has an Import from GitHub button')
    assert.equal(importBtn.getAttribute('aria-expanded'), 'false')
    assert.equal(importBtn.getAttribute('aria-controls'), 'wb-repos')
    assert.equal(m.$('#wb-repos').hidden, true)
    assert.equal(m.$('#wb-body').hidden, true)
    assert.equal(client.calls.length, 0, 'mounting the workbench fetches nothing from GitHub')

    // Opening the browser opens the workbench and starts loading the repository list.
    importBtn.click()
    assert.equal(m.$('#wb-body').hidden, false, 'opening the browser opens the workbench panel')
    assert.equal(m.$('#wb-repos').hidden, false)
    assert.equal(importBtn.getAttribute('aria-expanded'), 'true')
    assert.ok(m.$('#wb-repos .wb-repos-loading'), 'a loading state is shown immediately')
    await flush(5)
    assert.equal(m.$$('#wb-repos .repo-item').length, 2)

    // Open the repository and pick a file: it opens as a diff, not in the editor.
    m.$$('#wb-repos .repo-item')[0].click()
    await flush(5)
    const fileBtn = m.$('#wb-repos .repo-file[data-path="README.md"]')
    assert.ok(fileBtn)
    const before = m.wb.getContent()
    fileBtn.click()
    await flush(5)

    assert.equal(m.$('#wb-repos').hidden, true, 'the browser closes once a file is picked')
    assert.equal(importBtn.getAttribute('aria-expanded'), 'false')
    assert.deepEqual(client.calls.at(-1), ['getFile', 'gina', 'notes', 'README.md'])
    assert.equal(m.$('#wb-diff').hidden, false, 'the diff panel opens')
    assert.equal(m.$('#wb-diff .wb-diff-title').textContent, 'GitHub file vs your scratchpad')
    assert.equal(m.wb.getContent(), before, 'the scratchpad is not touched before Apply')
    await flush(30)
    assert.equal(m.saves.length, 0, 'nothing is saved before Apply')
    assert.equal(m.$('#wb-diff .wb-diff-stats').textContent, '+2 −0')
    assert.equal(m.$$('.wb-diff-add').length, 2)
    assert.match(m.$('#wb-diff .wb-diff-note').textContent, /From gina\/notes · README\.md \(main\)\./)
    assert.equal(m.$('#wb-diff .wb-diff-note').textContent.includes('only the first 100,000'), false)
    assert.equal(m.$('#wb-diff-apply').hidden, false)
    assert.equal(m.$('#wb-diff-apply').textContent, 'Insert into scratchpad', 'an empty scratchpad gets the file inserted')

    // Closing the diff leaves the scratchpad alone.
    m.$('#wb-diff-close').click()
    assert.equal(m.$('#wb-diff').hidden, true)
    assert.equal(m.wb.getContent(), before)

    // Pick the truncated file in the folder: labelled, noted, and applied only on Apply.
    importBtn.click()
    await flush(5)
    m.$$('#wb-repos .repo-item')[0].click()
    await flush(5)
    m.$('#wb-repos .repo-dir[data-path="docs"]').click()
    await flush(5)
    m.$('#wb-repos .repo-file[data-path="docs/guide.md"]').click()
    await flush(5)
    assert.equal(m.$('#wb-diff').hidden, false)
    assert.equal(m.$('#wb-diff .wb-diff-title').textContent, 'GitHub file vs your scratchpad')
    assert.match(m.$('#wb-diff .wb-diff-note').textContent, /From gina\/notes · docs\/guide\.md \(main\)\. This file is longer than 100,000 characters; only the first 100,000 were fetched\./)
    assert.equal(m.wb.getContent(), before, 'still untouched before Apply')

    m.$('#wb-diff-apply').click()
    assert.equal(m.wb.getContent(), 'x'.repeat(100_000), 'Apply puts the fetched text in the scratchpad')
    assert.equal(m.$('#wb-diff').hidden, true, 'applying closes the diff')
    assert.ok(toasts().some((text) => text.includes('guide.md from GitHub inserted into the scratchpad.')))
    await flush(30)
    assert.equal(m.saves.at(-1), 'x'.repeat(100_000), 'applying a picked file autosaves the draft')

    // With a non-empty scratchpad the button offers to replace it; identical files show no differences.
    m.type("import { sum } from './sum.js'\nconsole.log(sum(1, 2))\n")
    await flush(30)
    importBtn.click()
    await flush(5)
    m.$$('#wb-repos .repo-item')[0].click()
    await flush(5)
    m.$('#wb-repos .repo-file[data-path="README.md"]').click()
    await flush(5)
    assert.equal(m.$('#wb-diff .wb-diff-stats').textContent, 'No differences')
    assert.equal(m.$$('.wb-diff-add, .wb-diff-del').length, 0)
    assert.match(m.$('.wb-diff-lines').textContent, /matches your scratchpad exactly/)
    assert.equal(m.$('#wb-diff-apply').textContent, 'Replace scratchpad')

    // Toggle, Close button and collapsing the workbench all close the browser and reset aria-expanded.
    importBtn.click()
    assert.equal(m.$('#wb-repos').hidden, false)
    assert.equal(importBtn.getAttribute('aria-expanded'), 'true')
    await flush(5)
    importBtn.click()
    assert.equal(m.$('#wb-repos').hidden, true, 'the toolbar button toggles the browser closed')
    assert.equal(importBtn.getAttribute('aria-expanded'), 'false')
    assert.equal(m.$('#wb-body').hidden, false, 'the workbench panel stays open')

    importBtn.click()
    await flush(5)
    m.$('#wb-repos-close').click()
    assert.equal(m.$('#wb-repos').hidden, true, 'the Close button closes only the browser')
    assert.equal(importBtn.getAttribute('aria-expanded'), 'false')
    assert.equal(m.$('#wb-body').hidden, false)

    importBtn.click()
    await flush(5)
    m.$('#wb-toggle').click()
    assert.equal(m.$('#wb-body').hidden, true, 'collapsing the workbench hides the browser with it')
    assert.equal(m.$('#wb-repos').hidden, true)
    assert.equal(importBtn.getAttribute('aria-expanded'), 'false')

    // Importing and then running still works: Apply, then Run uses the imported code.
    m.wb.openDiffForSuggestion('console.log(1 + 1)\n')
    m.$('#wb-diff-apply').click()
    await flush(30)
    m.$('#wb-run').click()
    assert.equal(runs.length, 1, 'Run still uses the scratchpad after importing')
    assert.equal(runs[0].source, 'console.log(1 + 1)\n')
  } finally {
    m.wb.destroy()
    m.close()
  }
})

/* ------------------------------ Sites builder ------------------------------ */

const { createSiteBuilder, siteHasUnpublishedChanges } = await import('../public/js/site-builder.js')
const { sitesPage, siteBuilderPage } = await import('../public/js/pages/sites.js')
const { deploymentsPage } = await import('../public/js/pages/deployments.js')
const { deployPathProblem } = await import('../public/js/site-builder.js')

function typeInto(el, value) {
  el.value = value
  el.dispatchEvent(new window.Event('input', { bubbles: true }))
}

function makeSite(overrides = {}) {
  return {
    id: 'site-00000001', name: 'Fieldnotes', html: '<h1>Hi</h1>', css: 'h1 { color: red; }', js: 'let n = 1',
    template: 'blank', status: 'draft', slug: null, url: null, publishedName: null, publishedAt: null,
    hasUnpublishedChanges: false, createdAt: 1, updatedAt: 2, ...overrides,
  }
}

/** A builder backed by an in-memory stand-in for the Sites API, mirroring its publish rules. */
function mountBuilder({
  site = makeSite(), autoSaveMs = 0, failSave = false, failPublish = false, failUnpublish = false, askUnpublish = null,
  listRepos = null, onDeploy = null, lastDeployment = null,
} = {}) {
  const log = { save: [], publish: 0, unpublish: 0, deploy: [], listRepos: 0 }
  let slugSeq = 0
  // Saving moves updated_at forward in real time, as the API does, so the
  // "saved after the last export" note can be tested against a real timestamp.
  let updatedAt = site.updatedAt ?? 2
  const tick = () => (updatedAt = Math.max(Date.now(), updatedAt + 1))
  let stored = {
    ...site,
    slug: site.slug || null,
    url: site.url || null,
    publishedAt: site.publishedAt || null,
    // The published snapshot is separate from the draft: saving never touches it.
    snapshot: site.status === 'published'
      ? { name: site.publishedName ?? site.name, html: site.html, css: site.css, js: site.js }
      : null,
  }
  const unchangedSincePublish = () => {
    const snap = stored.snapshot
    return !!snap && snap.name === stored.name && snap.html === stored.html && snap.css === stored.css && snap.js === stored.js
  }
  const view = () => ({
    id: stored.id, name: stored.name, html: stored.html, css: stored.css, js: stored.js, template: stored.template,
    status: stored.snapshot ? 'published' : 'draft', slug: stored.snapshot ? stored.slug : null,
    url: stored.snapshot ? stored.url : null, publishedName: stored.snapshot?.name ?? null,
    publishedAt: stored.snapshot ? stored.publishedAt : null,
    hasUnpublishedChanges: stored.snapshot ? !unchangedSincePublish() : false,
    createdAt: 1, updatedAt,
  })
  const builder = createSiteBuilder({
    site: view(),
    autoSaveMs,
    askUnpublish,
    lastDeployment,
    listRepos: listRepos
      ? async () => { log.listRepos += 1; return listRepos() }
      : null,
    onDeploy: onDeploy
      ? async ({ repo, path }) => {
        log.deploy.push({ repo, path })
        return onDeploy({ repo, path }, view())
      }
      : null,
    onSave: async (payload) => {
      log.save.push({ ...payload })
      if (failSave) throw new Error('The site could not be saved right now.')
      stored = { ...stored, name: payload.name.replace(/\s+/g, ' ').trim(), html: payload.html, css: payload.css, js: payload.js }
      tick()
      return view()
    },
    onPublish: async () => {
      log.publish += 1
      if (failPublish) throw new Error('The site could not be published right now.')
      tick()
      if (!stored.slug) {
        slugSeq += 1
        stored.slug = `slug${String(slugSeq).padStart(8, '0')}`
      }
      stored.url = `/sites/${stored.slug}`
      stored.publishedAt = 500
      stored.snapshot = { name: stored.name, html: stored.html, css: stored.css, js: stored.js }
      return view()
    },
    onUnpublish: async () => {
      log.unpublish += 1
      if (failUnpublish) throw new Error('The site could not be unpublished right now.')
      stored.slug = null
      stored.url = null
      stored.publishedAt = null
      stored.snapshot = null
      return view()
    },
  })
  document.body.appendChild(builder.el)
  return { builder, log }
}

await test('site builder: file tabs, dirty state, Save and Preview', async () => {
  const { builder, log } = mountBuilder({ site: makeSite({ name: 'Fieldnotes', html: '<h1>Hi</h1>', css: 'h1 { color: red; }', js: 'let n = 1' }) })
  try {
    const { editor, tabs, status, previewState, frame, name } = builder.elements
    const $ = (selector) => builder.el.querySelector(selector)
    assert.equal(editor.value, '<h1>Hi</h1>')
    assert.equal(tabs[0].getAttribute('aria-selected'), 'true')
    assert.equal(tabs[1].getAttribute('tabindex'), '-1')
    assert.equal($('#sb-editor-label').textContent, 'index.html code')
    assert.equal(frame.getAttribute('src'), '/preview/sites/site-00000001?v=0')
    const sandbox = frame.getAttribute('sandbox')
    assert.ok(sandbox.includes('allow-scripts') && sandbox.includes('allow-forms'), 'the preview may run its own scripts and forms')
    assert.equal(sandbox.includes('allow-same-origin'), false, 'the preview never shares Sable’s origin')

    // Switching tabs shows that file, with its label, hint and character count.
    tabs[1].click()
    assert.equal(editor.value, 'h1 { color: red; }')
    assert.equal(tabs[1].getAttribute('aria-selected'), 'true')
    assert.equal(tabs[0].getAttribute('aria-selected'), 'false')
    assert.equal(tabs[1].getAttribute('tabindex'), '0')
    assert.equal(editor.getAttribute('aria-labelledby'), 'sb-tab-css')
    assert.equal($('#sb-editor-label').textContent, 'styles.css code')
    assert.match($('#sb-hint').textContent, /^CSS · /)

    // Arrow keys move between tabs and wrap; Home and End jump to the ends.
    key(tabs[1], 'ArrowRight')
    assert.equal(tabs[2].getAttribute('aria-selected'), 'true')
    assert.equal(document.activeElement, tabs[2], 'focus follows the selected tab')
    key(tabs[2], 'ArrowRight')
    assert.equal(tabs[0].getAttribute('aria-selected'), 'true')
    key(tabs[0], 'ArrowLeft')
    assert.equal(tabs[2].getAttribute('aria-selected'), 'true')
    key(tabs[2], 'Home')
    assert.equal(tabs[0].getAttribute('aria-selected'), 'true')
    key(tabs[0], 'End')
    assert.equal(tabs[2].getAttribute('aria-selected'), 'true')
    assert.equal(editor.value, 'let n = 1')
    assert.match($('#sb-hint').textContent, /^JavaScript · /)
    assert.equal($('#sb-hint').textContent.includes('No network'), true, 'the JavaScript hint says what the sandbox blocks')

    // Editing marks the draft unsaved and says the preview is behind.
    typeInto(editor, 'let n = 2')
    assert.equal(status.textContent, 'Unsaved changes')
    assert.equal(status.dataset.state, 'pending')
    assert.equal(builder.isDirty(), true)
    assert.equal($('#sb-count').textContent, '9 / 60,000 characters')
    assert.match(previewState.textContent, /last saved version/)
    assert.equal(previewState.dataset.state, 'pending')

    // Save sends all three files and clears the dirty state.
    await builder.save()
    assert.equal(log.save.length, 1)
    assert.deepEqual(log.save[0], { name: 'Fieldnotes', html: '<h1>Hi</h1>', css: 'h1 { color: red; }', js: 'let n = 2' })
    assert.equal(status.textContent, 'Saved')
    assert.equal(status.dataset.state, 'saved')
    assert.equal(builder.isDirty(), false)
    assert.equal(previewState.textContent, 'Preview is up to date.')
    assert.equal(frame.getAttribute('src'), '/preview/sites/site-00000001?v=0', 'saving alone does not reload the preview')

    // Preview saves the pending name edit first (adopting the trimmed name), then reloads the iframe.
    typeInto(name, '  New   name  ')
    await builder.preview()
    assert.equal(log.save.length, 2)
    assert.equal(log.save[1].name, '  New   name  ')
    assert.equal(name.value, 'New name', 'the server-trimmed name replaces what was typed')
    assert.equal(builder.isDirty(), false)
    assert.equal(frame.getAttribute('src'), '/preview/sites/site-00000001?v=1')

    // Saving with nothing changed sends nothing.
    await builder.save()
    assert.equal(log.save.length, 2)
  } finally {
    builder.destroy()
    builder.el.remove()
  }
})

await test('site builder: autosave debounces edits, a failed save keeps the draft and shows the error, destroy cancels timers', async () => {
  const auto = mountBuilder({ site: makeSite(), autoSaveMs: 200 })
  try {
    typeInto(auto.builder.elements.editor, '<p>one</p>')
    await flush(5)
    assert.equal(auto.log.save.length, 0, 'nothing is sent before the debounce')
    typeInto(auto.builder.elements.editor, '<p>two</p>')
    await flush(250)
    assert.equal(auto.log.save.length, 1, 'two quick edits made one save')
    assert.equal(auto.log.save[0].html, '<p>two</p>')
    assert.equal(auto.builder.elements.status.textContent, 'Saved')
  } finally {
    auto.builder.destroy()
    auto.builder.el.remove()
  }

  const failing = mountBuilder({ site: makeSite(), autoSaveMs: 60, failSave: true })
  try {
    typeInto(failing.builder.elements.editor, '<p>lost?</p>')
    await flush(100)
    assert.equal(failing.log.save.length, 1)
    assert.equal(failing.builder.elements.status.textContent, 'Not saved — try again')
    assert.equal(failing.builder.elements.status.dataset.state, 'error')
    assert.equal(failing.builder.elements.error.hidden, false)
    assert.match(failing.builder.elements.error.textContent, /could not be saved right now/)
    assert.equal(failing.builder.isDirty(), true, 'the edit stays in the draft')
    assert.equal(failing.builder.getDraft().html, '<p>lost?</p>')
    await flush(100)
    assert.equal(failing.log.save.length, 1, 'a failed autosave does not loop')
  } finally {
    failing.builder.destroy()
    failing.builder.el.remove()
  }

  const doomed = mountBuilder({ site: makeSite(), autoSaveMs: 60 })
  try {
    typeInto(doomed.builder.elements.editor, '<p>never sent</p>')
    doomed.builder.destroy()
    await flush(100)
    assert.equal(doomed.log.save.length, 0, 'destroy cancels a pending autosave')
  } finally {
    doomed.builder.el.remove()
  }
})

await test('site builder: publishing saves first, shows the live link, flags later edits and asks before unpublishing', async () => {
  let asked = 0
  let answer = false
  const { builder, log } = mountBuilder({
    site: makeSite({ name: 'Fieldnotes' }),
    askUnpublish: async () => { asked += 1; return answer },
  })
  try {
    const { publish, unpublish, live, status, frame, error } = builder.elements
    const badge = () => live.querySelector('.sb-live-badge')
    assert.equal(badge().textContent, 'Draft')
    assert.match(live.textContent, /Not published yet/)
    assert.equal(unpublish.hidden, true)
    assert.equal(publish.textContent.trim(), 'Publish')

    // Publish sends nothing extra when the draft is saved, and shows the live address.
    await builder.publish()
    assert.equal(log.save.length, 0)
    assert.equal(log.publish, 1)
    assert.equal(status.textContent, 'Published')
    assert.equal(badge().textContent, 'Live')
    const link = live.querySelector('#sb-live-link')
    assert.equal(link.getAttribute('href'), '/sites/slug00000001')
    assert.equal(link.getAttribute('target'), '_blank')
    assert.ok(link.textContent.trim().startsWith('/sites/slug00000001'))
    assert.equal(unpublish.hidden, false)
    assert.equal(publish.textContent.trim(), 'Publish')
    assert.equal(frame.getAttribute('src'), '/preview/sites/site-00000001?v=1')
    assert.equal(error.hidden, true)
    assert.equal(/\bnull\b/.test(live.textContent), false, 'the live row never shows stray null text')
    assert.equal(siteHasUnpublishedChanges({ status: 'published', hasUnpublishedChanges: true }), true)
    assert.equal(siteHasUnpublishedChanges({ status: 'draft', hasUnpublishedChanges: true }), false)

    // Pending edits are saved first when Publish is pressed.
    typeInto(builder.elements.editor, '<h1>Published</h1>')
    publish.click()
    await flush(10)
    assert.equal(log.save.length, 1, 'Publish saves pending edits first')
    assert.equal(log.save[0].html, '<h1>Published</h1>')
    assert.equal(log.publish, 2)
    assert.ok(live.querySelector('#sb-live-link').getAttribute('href') === '/sites/slug00000001', 'publishing again keeps the same address')

    // Editing a published site changes only the draft; the UI says the live page is behind.
    typeInto(builder.elements.editor, '<h1>Published</h1><p>more</p>')
    await builder.save()
    assert.equal(publish.textContent.trim(), 'Publish changes')
    assert.match(live.textContent, /not live until you press Publish changes/)
    assert.equal(badge().textContent, 'Live')

    // Unpublishing asks first; cancelling changes nothing.
    unpublish.click()
    await flush(5)
    assert.equal(asked, 1)
    assert.equal(log.unpublish, 0)
    assert.equal(badge().textContent, 'Live')

    answer = true
    unpublish.click()
    await flush(10)
    assert.equal(asked, 2)
    assert.equal(log.unpublish, 1)
    assert.equal(status.textContent, 'Unpublished')
    assert.equal(badge().textContent, 'Draft')
    assert.equal(unpublish.hidden, true)
    assert.equal(publish.textContent.trim(), 'Publish')
    assert.equal(live.querySelector('#sb-live-link'), null)
    assert.equal(frame.getAttribute('src'), '/preview/sites/site-00000001?v=3', 'unpublishing also refreshes the preview')

    // Publishing after unpublishing mints a new address.
    await builder.publish()
    assert.equal(log.publish, 3)
    assert.equal(live.querySelector('#sb-live-link').getAttribute('href'), '/sites/slug00000002')
  } finally {
    builder.destroy()
    builder.el.remove()
  }

  // A publish that fails keeps the draft, re-enables the button and says what happened.
  const failing = mountBuilder({ site: makeSite(), failPublish: true })
  try {
    await failing.builder.publish()
    assert.equal(failing.builder.elements.status.textContent, 'Publish failed')
    assert.equal(failing.builder.elements.status.dataset.state, 'error')
    assert.equal(failing.builder.elements.error.hidden, false)
    assert.match(failing.builder.elements.error.textContent, /could not be published right now/)
    assert.equal(failing.builder.elements.publish.disabled, false)
    assert.equal(failing.builder.elements.live.querySelector('.sb-live-badge').textContent, 'Draft')
  } finally {
    failing.builder.destroy()
    failing.builder.el.remove()
  }
})

await test('sites page: empty state, template dialog, site cards with badges, and delete with confirmation', async () => {
  siteState.sites = []
  const host = document.createElement('div')
  document.body.appendChild(host)
  const overlays = () => [...document.querySelectorAll('.modal-overlay')]
  try {
    host.appendChild(await sitesPage())
    assert.ok(host.querySelector('#sites-empty'), 'the empty state is shown')
    assert.equal(host.querySelector('#sites-list').hidden, true)
    assert.match(host.querySelector('#sites-empty').textContent, /No sites yet/)

    // New site opens the template dialog with all four original templates.
    host.querySelector('#sites-new').click()
    await flush(5)
    const dialog = overlays().at(-1)
    assert.ok(dialog, 'the New site dialog opens')
    assert.deepEqual([...dialog.querySelectorAll('input[name="site-template"]')].map((radio) => radio.value), ['blank', 'landing', 'todo', 'tip'])
    assert.equal(dialog.querySelector('input[name="site-template"]:checked').value, 'blank')
    assert.match(dialog.textContent, /Nothing is generated by a model or sent anywhere/, 'the dialog is honest about templates')

    // Pick the to-do template, give it a name and create it.
    dialog.querySelector('input[name="site-template"][value="todo"]').click()
    const nameField = dialog.querySelector('#site-name')
    typeInto(nameField, '  Grocery   list  ')
    calls.length = 0
    modalButton('Create site').click()
    await flush(15)
    const created = calls.find((entry) => entry.method === 'POST' && entry.path === '/api/sites')
    assert.ok(created, 'POST /api/sites was sent')
    assert.deepEqual(created.body, { template: 'todo', name: 'Grocery list' })
    assert.equal(siteState.sites.length, 1)
    assert.equal(siteState.sites[0].name, 'Grocery list')
    assert.equal(siteState.sites[0].template, 'todo')
    assert.equal(overlays().length, 0, 'the dialog closes after creating')
    assert.ok(toasts().some((text) => text.includes('Created “Grocery list” from the To-do list template.')))
    assert.equal(location.pathname, '/app/sites/site-00000001', 'the page navigates to the new site')

    // A fresh list shows the Draft card with honest labels and only listed actions.
    host.replaceChildren(await sitesPage())
    const card = host.querySelector('.site-card')
    assert.ok(card)
    assert.equal(card.querySelector('.site-card-name').textContent.trim(), 'Grocery list')
    assert.equal(card.querySelector('.site-badges').textContent.trim(), 'Draft')
    assert.match(card.querySelector('.site-card-meta').textContent, /^To-do list · /)
    assert.match(card.querySelector('.site-card-live').textContent, /Not published yet/)
    assert.equal(card.querySelector('.site-card-live a'), null, 'a draft has no live link')
    assert.deepEqual([...card.querySelectorAll('.site-card-actions a, .site-card-actions button')].map((el) => el.textContent.trim()), ['Open builder', 'Delete'])
    assert.equal(card.querySelector('.site-card-name a').getAttribute('href'), '/app/sites/site-00000001')
    assert.equal(card.querySelector('.site-card-actions a').getAttribute('href'), '/app/sites/site-00000001')

    // Publish it through the API stub and refresh: Published badge + live link + Open live site.
    const pub = await fetch('/api/sites/site-00000001/publish', { method: 'POST' })
    assert.equal(pub.status, 200)
    host.replaceChildren(await sitesPage())
    const liveCard = host.querySelector('.site-card')
    assert.equal(liveCard.querySelector('.site-badges').textContent.trim(), 'Published')
    const liveLink = liveCard.querySelector('.site-card-live a')
    assert.equal(liveLink.getAttribute('href'), '/sites/slug00000001')
    assert.equal(liveLink.getAttribute('target'), '_blank')
    assert.deepEqual([...liveCard.querySelectorAll('.site-card-actions a, .site-card-actions button')].map((el) => el.textContent.trim()), ['Open builder', 'Open live site', 'Delete'])

    // Saving an edit while published adds the Unpublished changes badge.
    await fetch('/api/sites/site-00000001', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Grocery list', html: '<p>changed</p>', css: '', js: '' }) })
    host.replaceChildren(await sitesPage())
    assert.deepEqual([...host.querySelectorAll('.site-badges .badge')].map((el) => el.textContent.trim()), ['Published', 'Unpublished changes'])

    // Delete asks first; cancelling keeps the site.
    host.querySelector('.site-delete').click()
    await flush(5)
    let confirm = overlays().at(-1)
    assert.ok(confirm, 'delete opens a confirmation dialog')
    assert.match(confirm.textContent, /public link will stop working immediately/)
    modalButton('Cancel').click()
    await flush(5)
    assert.equal(siteState.sites.length, 1, 'cancelling deletes nothing')
    assert.equal(host.querySelectorAll('.site-card').length, 1)

    // Confirming deletes it and the list shows the empty state again.
    host.querySelector('.site-delete').click()
    await flush(5)
    confirm = overlays().at(-1)
    calls.length = 0
    modalButton('Delete site').click()
    await flush(15)
    assert.ok(calls.some((entry) => entry.method === 'DELETE' && entry.path === '/api/sites/site-00000001'))
    assert.equal(siteState.sites.length, 0)
    assert.equal(host.querySelectorAll('.site-card').length, 0)
    assert.equal(host.querySelector('#sites-empty').hidden, false)
  } finally {
    for (const overlay of overlays()) overlay.remove()
    host.remove()
    siteState.sites = []
  }
})

await test('site builder page: loads a site, saves and publishes through the API, and reports missing sites honestly', async () => {
  siteState.sites = []
  const host = document.createElement('div')
  document.body.appendChild(host)
  try {
    // Created through the stub so the page has a real site to open.
    const created = await (await fetch('/api/sites', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ template: 'landing', name: 'Fieldnote page' }) })).json()
    const id = created.site.id
    host.appendChild(await siteBuilderPage({ id }))

    const $ = (selector) => host.querySelector(selector)
    assert.ok($('#sb-editor'), 'the builder is mounted')
    assert.equal($('#sb-name').value, 'Fieldnote page')
    assert.match($('#sb-editor').value, /Fieldnote/)
    assert.equal($('#sb-frame').getAttribute('src'), `/preview/sites/${id}?v=0`)
    assert.equal($('#sb-unpublish-btn').hidden, true)

    // The page heading follows the name field; a blank name falls back to a neutral title.
    const heading = host.querySelector('.page-head h1')
    assert.equal(heading.textContent, 'Fieldnote page')
    typeInto($('#sb-name'), '  Renamed   page  ')
    assert.equal(heading.textContent, 'Renamed page')
    typeInto($('#sb-name'), '   ')
    assert.equal(heading.textContent, 'Site builder')
    typeInto($('#sb-name'), 'Fieldnote page')
    assert.equal(heading.textContent, 'Fieldnote page')

    // Edit, then Publish (which saves first) — the live row switches to the real address.
    typeInto($('#sb-editor'), '<h1>Shipped</h1>')
    $('#sb-publish-btn').click()
    await flush(20)
    const card = siteState.sites[0]
    assert.equal(card.status, 'published')
    assert.equal(card.html, '<h1>Shipped</h1>')
    assert.equal(card.name, 'Fieldnote page')
    assert.equal($('#sb-live-link').getAttribute('href'), `/sites/${card.slug}`)
    assert.equal($('#sb-status').textContent, 'Published')
    assert.equal($('#sb-frame').getAttribute('src'), `/preview/sites/${id}?v=1`)

    // Editing after publishing marks the button "Publish changes" until pressed again.
    typeInto($('#sb-editor'), '<h1>Shipped</h1><p>v2</p>')
    await flush(5)
    $('#sb-save-btn').click()
    await flush(20)
    assert.equal($('#sb-publish-btn').textContent.trim(), 'Publish changes')
    assert.equal(card.publishedHtml, '<h1>Shipped</h1>', 'saving never changes the published snapshot')
    assert.equal(card.html, '<h1>Shipped</h1><p>v2</p>')

    // A save that fails shows the API error in the builder and keeps the edit.
    siteState.failNext = 'save'
    typeInto($('#sb-editor'), '<h1>Shipped</h1><p>v3</p>')
    $('#sb-save-btn').click()
    await flush(20)
    assert.equal($('#sb-error').hidden, false)
    assert.match($('#sb-error').textContent, /could not be saved right now/)
    assert.equal($('#sb-status').textContent, 'Not saved — try again')
    assert.equal(card.html, '<h1>Shipped</h1><p>v2</p>', 'the stored draft is unchanged after a failed save')
  } finally {
    host.remove()
    siteState.sites = []
  }

  // A missing site gets a clear "does not exist" page with a way back.
  const missingHost = document.createElement('div')
  document.body.appendChild(missingHost)
  try {
    missingHost.appendChild(await siteBuilderPage({ id: 'site-missing-0000' }))
    assert.match(missingHost.textContent, /This site does not exist\./)
    assert.ok(missingHost.querySelector('a[href="/app/sites"]'), 'there is a link back to Sites')
  } finally {
    missingHost.remove()
  }
})

/* ------------------------------ GitHub export ----------------------------- */

await test('deploy path helper: empty means the repository root, and bad folders are refused with a plain reason', async () => {
  assert.equal(deployPathProblem(''), '')
  assert.equal(deployPathProblem('   '), '')
  assert.equal(deployPathProblem('my-site'), '')
  assert.equal(deployPathProblem('docs/v2/site'), '')
  assert.match(deployPathProblem('/leading'), /Do not start or end/)
  assert.match(deployPathProblem('trailing/'), /Do not start or end/)
  assert.match(deployPathProblem('a//b'), /single slashes/)
  assert.match(deployPathProblem('.'), /“\.” or “\.\.”/)
  assert.match(deployPathProblem('a/../b'), /“\.” or “\.\.”/)
  assert.match(deployPathProblem('a\\b'), /backslashes or control characters/)
  assert.match(deployPathProblem('x'.repeat(201)), /200 characters/)
  assert.match(deployPathProblem('a'.repeat(101)), /at most 100 characters/)
})

await test('site builder: export dialog lists public repos, validates the folder, saves first and shows the exported commit', async () => {
  const repos = [{ fullName: 'tobi/notes' }, { fullName: 'tobi/portfolio' }]
  const deployments = []
  const { builder, log } = mountBuilder({
    site: makeSite({ name: 'Fieldnotes', html: '<h1>Hi</h1>' }),
    listRepos: async () => repos,
    onDeploy: async ({ repo, path }) => {
      const [repoOwner, repoName] = repo.split('/')
      const deployment = {
        id: `dep-${deployments.length + 1}`, siteId: 'site-00000001', siteName: 'Fieldnotes', repoOwner, repoName,
        fullName: repo, branch: 'main', path, commitSha: 'abcdef1234567890abcdef1234567890abcdef12',
        commitUrl: `https://github.com/${repo}/commit/abcdef1234567890abcdef1234567890abcdef12`, createdAt: Date.now(),
      }
      deployments.push(deployment)
      return { ...deployment }
    },
  })
  const dialog = () => document.querySelector('.modal-overlay')
  try {
    const exportBtn = builder.elements.export
    assert.ok(exportBtn, 'the export button is present when onDeploy is supplied')
    assert.equal(exportBtn.textContent.trim(), 'Export to GitHub')
    assert.equal(builder.elements.exportRow.hidden, true, 'no export row before the first export')
    assert.equal(builder.getLastDeployment(), null)

    // Opening the dialog loads repositories; the first is preselected and submit unlocks.
    exportBtn.click()
    await waitFor(() => dialog()?.querySelector('#sb-export-repo') && !dialog().querySelector('#sb-export-repo').disabled, 'the repository list to load')
    const select = () => dialog().querySelector('#sb-export-repo')
    const pathInput = () => dialog().querySelector('#sb-export-path')
    const submit = () => dialog().querySelector('#sb-export-submit')
    assert.deepEqual([...select().options].map((option) => option.value), ['tobi/notes', 'tobi/portfolio'])
    assert.equal(select().value, 'tobi/notes')
    assert.equal(pathInput().value, '', 'no folder is remembered before the first export')
    assert.equal(submit().disabled, false)
    assert.match(dialog().querySelector('#sb-export-summary').textContent, /tobi\/notes on its default branch/)
    assert.match(dialog().textContent, /replaces any index\.html, styles\.css and app\.js already in that folder/)
    assert.match(dialog().textContent, /does not turn on GitHub Pages/)

    // Choosing another repository and folder updates the summary.
    select().value = 'tobi/portfolio'
    select().dispatchEvent(new window.Event('change', { bubbles: true }))
    typeInto(pathInput(), 'fieldnotes')
    assert.match(dialog().querySelector('#sb-export-summary').textContent, /tobi\/portfolio\/fieldnotes/)
    assert.ok(pathInput().value === 'fieldnotes' && !pathInput().disabled, 'the folder field stays editable')

    // A bad folder is refused inside the dialog without saving or exporting.
    typeInto(pathInput(), '../escape')
    submit().click()
    await flush(10)
    assert.equal(dialog().querySelector('#sb-export-error').hidden, false)
    assert.match(dialog().querySelector('#sb-export-error').textContent, /“\.” or “\.\.”/)
    assert.equal(log.deploy.length, 0)
    assert.equal(log.save.length, 0, 'nothing is saved when the folder itself is invalid')

    // A valid folder: pending edits are saved first, then the deploy runs with the chosen repo and folder.
    typeInto(builder.elements.editor, '<h1>Exported</h1>')
    typeInto(pathInput(), 'fieldnotes')
    submit().click()
    await waitFor(() => !dialog(), 'the dialog to close after a successful export')
    assert.equal(log.save.length, 1, 'the draft was saved before exporting')
    assert.equal(log.save[0].html, '<h1>Exported</h1>')
    assert.deepEqual(log.deploy, [{ repo: 'tobi/portfolio', path: 'fieldnotes' }])
    assert.equal(log.listRepos, 1, 'the repository list is loaded once per dialog open')

    // The builder shows where it went and links to the exact commit, opening in a new tab safely.
    const row = builder.elements.exportRow
    assert.equal(row.hidden, false)
    assert.match(row.textContent, /Exported/)
    assert.match(row.textContent, /tobi\/portfolio\/fieldnotes/)
    const link = row.querySelector('#sb-export-link')
    assert.equal(link.getAttribute('href'), 'https://github.com/tobi/portfolio/commit/abcdef1234567890abcdef1234567890abcdef12')
    assert.equal(link.getAttribute('target'), '_blank')
    assert.equal(link.getAttribute('rel'), 'noopener noreferrer')
    assert.match(row.textContent, /main @ abcdef1/)
    assert.equal(row.querySelector('.sb-live-pending'), null, 'no “saved since export” note straight after the export')
    assert.equal(builder.getLastDeployment().fullName, 'tobi/portfolio')
    assert.match(document.querySelector('#toasts').textContent, /Exported to tobi\/portfolio\/fieldnotes\./)

    // Saving afterwards flags the row so the person knows the commit is behind.
    await flush(5)
    typeInto(builder.elements.editor, '<h1>Changed later</h1>')
    builder.elements.save.click()
    await waitFor(() => builder.elements.status.textContent === 'Saved', 'the save to finish')
    assert.match(row.querySelector('.sb-live-pending').textContent, /saved after this export/i)

    // Reopening the dialog defaults to the repository last used and remembers the folder.
    exportBtn.click()
    await waitFor(() => dialog()?.querySelector('#sb-export-repo') && !dialog().querySelector('#sb-export-repo').disabled, 'the repository list to load again')
    assert.equal(log.listRepos, 2, 'the list is fetched again for a new dialog')
    assert.equal(dialog().querySelector('#sb-export-repo').value, 'tobi/portfolio')
    assert.equal(dialog().querySelector('#sb-export-path').value, 'fieldnotes')
    dialog().querySelector('#sb-export-cancel').click()
    assert.equal(dialog(), null, 'Cancel closes the dialog without exporting')
    assert.equal(log.deploy.length, 1)
  } finally {
    document.querySelector('.modal-overlay')?.remove()
    builder.destroy()
    builder.el.remove()
  }
})

await test('site builder: export errors stay in the dialog, and no export button appears without an onDeploy callback', async () => {
  // Without onDeploy there is no button and exportGithub() does nothing.
  const plain = mountBuilder({ site: makeSite() })
  try {
    assert.equal(plain.builder.elements.export, null)
    assert.equal(plain.builder.el.querySelector('#sb-export-btn'), null)
    assert.equal(plain.builder.exportGithub(), null)
    assert.equal(document.querySelector('.modal-overlay'), null)
  } finally {
    plain.builder.destroy()
    plain.builder.el.remove()
  }

  // Repositories that cannot be loaded: the dialog stays open, shows the reason and keeps submit off.
  const unconnected = mountBuilder({
    onDeploy: async () => ({ id: 'never' }),
    listRepos: async () => {
      const error = new Error('Connect GitHub on the Integrations page first, then try again.')
      error.status = 409
      error.data = { code: 'not_connected' }
      throw error
    },
  })
  try {
    unconnected.builder.elements.export.click()
    await waitFor(() => document.querySelector('#sb-export-error') && !document.querySelector('#sb-export-error').hidden, 'the repository load error')
    assert.match(document.querySelector('#sb-export-error').textContent, /Connect GitHub on the Integrations page first/)
    assert.equal(document.querySelector('#sb-export-submit').disabled, true)
    assert.equal(unconnected.log.deploy.length, 0)
    document.querySelector('#sb-export-cancel').click()
    assert.equal(document.querySelector('.modal-overlay'), null)
  } finally {
    document.querySelector('.modal-overlay')?.remove()
    unconnected.builder.destroy()
    unconnected.builder.el.remove()
  }

  // No public repositories: says so plainly and keeps submit off.
  const empty = mountBuilder({ onDeploy: async () => ({ id: 'never' }), listRepos: async () => [] })
  try {
    empty.builder.elements.export.click()
    await waitFor(() => document.querySelector('#sb-export-error') && !document.querySelector('#sb-export-error').hidden, 'the empty repository message')
    assert.match(document.querySelector('#sb-export-error').textContent, /No public repositories found on your GitHub account/)
    assert.equal(document.querySelector('#sb-export-submit').disabled, true)
    document.querySelector('#sb-export-cancel').click()
  } finally {
    document.querySelector('.modal-overlay')?.remove()
    empty.builder.destroy()
    empty.builder.el.remove()
  }

  // A push that fails: the dialog stays open with the server's message, re-enables submit, and the row stays hidden.
  let fail = true
  const deploying = mountBuilder({
    site: makeSite({ name: 'Fieldnotes' }),
    listRepos: async () => [{ fullName: 'tobi/notes' }],
    onDeploy: async ({ repo, path }) => {
      if (fail) {
        const error = new Error('GitHub would not accept the commit. The branch may have moved while you were editing, or a branch rule blocked the push. Reload and export again.')
        error.status = 409
        error.data = { code: 'conflict' }
        throw error
      }
      return {
        id: 'dep-ok', siteId: 'site-00000001', siteName: 'Fieldnotes', repoOwner: 'tobi', repoName: 'notes', fullName: repo,
        branch: 'main', path, commitSha: 'ffffffffffffffffffffffffffffffffffffffff',
        commitUrl: `https://github.com/${repo}/commit/${'f'.repeat(40)}`, createdAt: Date.now(),
      }
    },
  })
  try {
    deploying.builder.elements.export.click()
    await waitFor(() => document.querySelector('#sb-export-repo') && !document.querySelector('#sb-export-repo').disabled, 'repos to load')
    document.querySelector('#sb-export-submit').click()
    await waitFor(() => document.querySelector('#sb-export-error') && !document.querySelector('#sb-export-error').hidden, 'the failed push to report')
    assert.match(document.querySelector('#sb-export-error').textContent, /branch may have moved/)
    assert.equal(document.querySelector('#sb-export-submit').disabled, false, 'the person can try again without reopening the dialog')
    assert.equal(document.querySelector('#sb-export-submit').textContent.trim(), 'Push to GitHub')
    assert.equal(deploying.builder.elements.exportRow.hidden, true, 'a failed push leaves no export row')

    // Trying again in the same dialog succeeds and closes it.
    fail = false
    document.querySelector('#sb-export-submit').click()
    await waitFor(() => !document.querySelector('.modal-overlay'), 'the dialog to close on the retry')
    assert.equal(deploying.builder.elements.exportRow.hidden, false)
    assert.equal(deploying.log.deploy.length, 2)
  } finally {
    document.querySelector('.modal-overlay')?.remove()
    deploying.builder.destroy()
    deploying.builder.el.remove()
  }
})

await test('site builder: a previous export is shown on load, and the dialog defaults to that repository and folder', async () => {
  const previous = {
    id: 'dep-old', siteId: 'site-00000001', siteName: 'Fieldnotes', repoOwner: 'tobi', repoName: 'notes', fullName: 'tobi/notes',
    branch: 'main', path: 'old-folder', commitSha: '9999999999999999999999999999999999999999',
    commitUrl: 'https://github.com/tobi/notes/commit/9999999999999999999999999999999999999999', createdAt: 1,
  }
  const { builder } = mountBuilder({
    site: makeSite({ updatedAt: 2 }),
    lastDeployment: previous,
    listRepos: async () => [{ fullName: 'tobi/alpha' }, { fullName: 'tobi/notes' }],
    onDeploy: async () => previous,
  })
  try {
    const row = builder.elements.exportRow
    assert.equal(row.hidden, false, 'the last export is visible straight away')
    assert.equal(row.querySelector('#sb-export-link').textContent.trim(), 'tobi/notes/old-folder')
    assert.match(row.textContent, /main @ 9999999/)
    assert.match(row.querySelector('.sb-live-pending').textContent, /saved after this export/i, 'a site edited since the export is flagged')

    builder.elements.export.click()
    await waitFor(() => document.querySelector('#sb-export-repo') && !document.querySelector('#sb-export-repo').disabled, 'repos to load')
    assert.equal(document.querySelector('#sb-export-repo').value, 'tobi/notes', 'the last repository is preselected when it still exists')
    assert.equal(document.querySelector('#sb-export-path').value, 'old-folder', 'the last folder is remembered')
    document.querySelector('#sb-export-cancel').click()
  } finally {
    document.querySelector('.modal-overlay')?.remove()
    builder.destroy()
    builder.el.remove()
  }
})

await test('site builder page: Export to GitHub goes through the deploy API, survives a failed push, and reloads the last export', async () => {
  siteState.sites = []
  deployState.repos = [{ fullName: 'tobi/fieldnotes-site' }]
  deployState.deployments = []
  deployState.github = { configured: true, connected: true, missing: [] }
  deployState.failDeploy = null
  const host = document.createElement('div')
  document.body.appendChild(host)
  const dialog = () => document.querySelector('.modal-overlay')
  try {
    const created = await (await fetch('/api/sites', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ template: 'landing', name: 'Fieldnote page' }) })).json()
    const id = created.site.id
    host.appendChild(await siteBuilderPage({ id }))
    const $ = (selector) => host.querySelector(selector)
    assert.ok($('#sb-export-btn'), 'the builder page passes onDeploy, so the export button shows')
    assert.equal($('#sb-export').hidden, true)

    // Pending edits are saved first; a refused push keeps the dialog open and records nothing.
    typeInto($('#sb-editor'), '<h1>Ready to push</h1>')
    $('#sb-export-btn').click()
    await waitFor(() => dialog()?.querySelector('#sb-export-repo') && !dialog().querySelector('#sb-export-repo').disabled, 'the dialog to load repositories')
    assert.deepEqual([...dialog().querySelectorAll('#sb-export-repo option')].map((option) => option.value), ['tobi/fieldnotes-site'])
    deployState.failDeploy = {
      status: 409,
      body: { error: 'GitHub would not accept the commit. The branch may have moved while you were editing, or a branch rule blocked the push. Reload and export again.', code: 'conflict' },
    }
    dialog().querySelector('#sb-export-submit').click()
    await waitFor(() => dialog()?.querySelector('#sb-export-error') && !dialog().querySelector('#sb-export-error').hidden, 'the push error to appear')
    assert.match(dialog().querySelector('#sb-export-error').textContent, /branch may have moved/)
    assert.equal(deployState.deployments.length, 0)
    assert.equal(siteState.sites[0].html, '<h1>Ready to push</h1>', 'pending edits were saved before the push was attempted')
    assert.equal($('#sb-export').hidden, true, 'a failed push leaves no export row')

    // Retry with a folder: the export succeeds, the dialog closes, and the row links to the new commit.
    typeInto(dialog().querySelector('#sb-export-path'), 'fieldnotes')
    dialog().querySelector('#sb-export-submit').click()
    await waitFor(() => !dialog(), 'the dialog to close after the export')
    assert.equal(deployState.deployments.length, 1)
    const dep = deployState.deployments[0]
    assert.equal(dep.path, 'fieldnotes')
    assert.equal(dep.fullName, 'tobi/fieldnotes-site')
    const deployCalls = calls.filter((item) => item.method === 'POST' && item.path === `/api/sites/${id}/deploy`)
    assert.equal(deployCalls.length, 2)
    assert.deepEqual(deployCalls.at(-1).body, { repo: 'tobi/fieldnotes-site', path: 'fieldnotes' })
    const row = $('#sb-export')
    assert.equal(row.hidden, false)
    assert.equal(row.querySelector('#sb-export-link').getAttribute('href'), dep.commitUrl)
    assert.match(row.textContent, /tobi\/fieldnotes-site\/fieldnotes/)
    assert.match(document.querySelector('#toasts').textContent, /Exported to tobi\/fieldnotes-site\/fieldnotes\./)

    // Opening the builder again shows the same export from /api/deployments.
    host.replaceChildren(await siteBuilderPage({ id }))
    assert.equal(host.querySelector('#sb-export').hidden, false)
    assert.equal(host.querySelector('#sb-export-link').getAttribute('href'), dep.commitUrl)
    assert.equal(host.querySelector('#sb-export').querySelector('.sb-live-pending'), null)
  } finally {
    dialog()?.remove()
    host.remove()
    siteState.sites = []
    deployState.deployments = []
    deployState.repos = []
    deployState.failDeploy = null
  }
})

await test('deployments page: honest setup cards, the export list with commit links, and the empty state', async () => {
  const makeDeployment = (overrides = {}) => ({
    id: 'dep-00000001', siteId: 'site-00000001', siteName: 'Fieldnotes', repoOwner: 'tobi', repoName: 'notes',
    fullName: 'tobi/notes', branch: 'main', path: 'fieldnotes',
    commitSha: 'abcdef1234567890abcdef1234567890abcdef12',
    commitUrl: 'https://github.com/tobi/notes/commit/abcdef1234567890abcdef1234567890abcdef12', createdAt: Date.now() - 60_000, ...overrides,
  })
  const host = document.createElement('div')
  document.body.appendChild(host)
  try {
    // Not configured: names the missing server settings, keeps honest history, and stays on the Deployments nav item.
    deployState.deployments = [makeDeployment()]
    deployState.github = { configured: false, connected: false, missing: ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'TOKEN_ENCRYPTION_KEY'] }
    host.replaceChildren(await deploymentsPage())
    const setup = host.querySelector('#deploy-setup')
    assert.ok(setup, 'a setup card explains what is missing')
    assert.match(setup.textContent, /not set up on this deployment/)
    for (const name of ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'TOKEN_ENCRYPTION_KEY']) assert.ok(setup.querySelector('code') && setup.textContent.includes(name), `${name} is named`)
    assert.equal(host.querySelectorAll('.deploy-card').length, 1, 'past exports are still listed')
    const navItem = host.querySelector('.side-link[href="/app/deployments"]')
    assert.ok(navItem.classList.contains('active'), 'the Deployments nav item is current')
    assert.equal(navItem.getAttribute('aria-current'), 'page')

    // Configured but not connected: a card linking to Integrations, and no export button or fake data.
    deployState.github = { configured: true, connected: false, missing: [] }
    deployState.deployments = []
    host.replaceChildren(await deploymentsPage())
    assert.match(host.querySelector('#deploy-setup').textContent, /Connect GitHub to export a site/)
    assert.equal(host.querySelector('#deploy-setup a').getAttribute('href'), '/app/integrations')
    assert.ok(host.querySelector('#deployments-empty'), 'with no history the empty state shows below the setup card')
    assert.equal(host.querySelector('#deploy-list'), null)

    // Connected with exports: each card names the site, target, branch and commit, with safe links.
    deployState.github = { configured: true, connected: true, missing: [] }
    const first = makeDeployment()
    const second = makeDeployment({
      id: 'dep-2', siteId: 'site-2', siteName: 'Portfolio', fullName: 'tobi/portfolio', repoOwner: 'tobi', repoName: 'portfolio',
      path: '', commitSha: '1234567890abcdef1234567890abcdef12345678',
      commitUrl: 'https://github.com/tobi/portfolio/commit/1234567890abcdef1234567890abcdef12345678', branch: 'trunk', createdAt: Date.now() - 120_000,
    })
    deployState.deployments = [first, second]
    host.replaceChildren(await deploymentsPage())
    assert.equal(host.querySelector('#deploy-setup'), null)
    const cards = [...host.querySelectorAll('.deploy-card')]
    assert.equal(cards.length, 2)
    assert.match(cards[0].textContent, /Fieldnotes/)
    assert.match(cards[0].textContent, /tobi\/notes\/fieldnotes/)
    assert.match(cards[0].textContent, /main/)
    const commit = cards[0].querySelector('a.deploy-commit')
    assert.equal(commit.getAttribute('href'), first.commitUrl)
    assert.equal(commit.getAttribute('target'), '_blank')
    assert.equal(commit.getAttribute('rel'), 'noopener noreferrer')
    assert.match(commit.textContent, /abcdef1/)
    const builderLink = cards[0].querySelector('a[href="/app/sites/site-00000001"]')
    assert.ok(builderLink && builderLink.hasAttribute('data-link'), 'the site name links to the builder as an SPA link')
    assert.ok(cards[0].querySelector(`a[href="${first.commitUrl}"][target="_blank"]`), 'there is an “Open commit on GitHub” link')
    assert.match(cards[1].textContent, /tobi\/portfolio/)
    assert.match(cards[1].textContent, /trunk/)
    assert.equal(cards[1].querySelector('.deploy-mono').textContent, 'tobi/portfolio', 'an empty folder shows just the repository')

    // Empty history: a clear next step to Sites, and the page says plainly what it does not do.
    deployState.deployments = []
    host.replaceChildren(await deploymentsPage())
    assert.ok(host.querySelector('#deployments-empty'))
    assert.match(host.querySelector('#deployments-empty').textContent, /No exports yet/)
    assert.equal(host.querySelector('#deployments-empty a').getAttribute('href'), '/app/sites')
    assert.equal(host.querySelector('#deploy-list'), null)
    assert.match(host.textContent, /never deletes, rolls back or force-pushes/)
  } finally {
    host.remove()
    deployState.deployments = []
    deployState.github = { configured: true, connected: true, missing: [] }
  }
})

await test('skills: picker shows availability, toggles save per conversation and roll back on failure, calls stream and stay in history', async () => {
  calls.length = 0
  skillState.failSkillsPatch = false
  skillState.patchDelay = 0
  skillState.lastStreamBody = null
  const skillsConv = { id: 'c-skills', surface: 'chat', title: 'Inbox check', model: 'auto', pinned: false, archived: false, messageCount: 2, snippet: 'Which bills came in this week?', updatedAt: (clock -= 10) }
  state.conversations.push(skillsConv)
  skillState.skills.set('c-skills', ['gmail_recent'])
  const historyCall = {
    id: 'call-hist', skill: 'gmail_recent', skillName: 'Gmail: newest inbox messages', provider: 'gmail', providerName: 'Gmail',
    action: 'recent', input: 'from:billing newer_than:30d', status: 'ok', itemCount: 2, error: null, createdAt: clock - 19, finishedAt: clock - 14,
  }
  skillState.sessions.set('c-skills', [
    { id: 'm-user-0', role: 'user', content: 'Which bills came in this week?', status: 'complete', createdAt: clock - 20 },
    { id: 'm-assistant-0', role: 'assistant', content: 'Two bills came in.', status: 'complete', model: 'openai:gpt-4o-mini', createdAt: clock - 19, skillCalls: [historyCall] },
  ])
  window.history.replaceState(null, '', '/app/chat/c-skills')
  const host = document.createElement('div')
  document.body.appendChild(host)
  try {
    host.appendChild(await chatPage({ surface: 'chat', id: 'c-skills' }))
    await flush(10)

    // The composer button reflects the one skill switched on in this conversation.
    const skillsBtn = host.querySelector('#composer-skills-btn')
    const badge = skillsBtn.querySelector('.skills-count')
    const menu = host.querySelector('#composer-skills-menu')
    assert.equal(skillsBtn.getAttribute('aria-label'), 'Skills: 1 on')
    assert.ok(skillsBtn.classList.contains('is-on'))
    assert.equal(badge.textContent, '1')
    assert.equal(badge.hidden, false)
    assert.equal(menu.hasAttribute('hidden'), true, 'the menu starts closed')

    // The saved call sits under the assistant reply that used it, not under the question.
    const historyArticle = host.querySelector('article[data-message-id="m-assistant-0"]')
    const historyBlock = historyArticle.querySelector('.msg-skills')
    assert.ok(historyBlock, 'history shows the skills used panel')
    assert.match(historyBlock.querySelector('.msg-skills-head').textContent, /Skills used \(1\)/)
    const historyRow = historyBlock.querySelector('.skill-call.is-ok[data-skill="gmail_recent"]')
    assert.ok(historyRow)
    assert.equal(historyRow.querySelector('.skill-call-name').textContent, 'Gmail: newest inbox messages · Gmail')
    assert.equal(historyRow.querySelector('.skill-call-input').textContent, 'Input: “from:billing newer_than:30d”')
    assert.equal(historyRow.querySelector('.skill-call-status').textContent, '2 items')
    assert.equal(historyRow.querySelector('.skill-call-error'), null)
    assert.equal(host.querySelector('article[data-message-id="m-user-0"] .msg-skills'), null)

    // Opening the menu lists all four catalog skills, grouped by provider, and
    // says plainly why the unavailable ones cannot be switched on.
    skillsBtn.click()
    assert.equal(menu.hasAttribute('hidden'), false)
    assert.equal(skillsBtn.getAttribute('aria-expanded'), 'true')
    assert.deepEqual([...menu.querySelectorAll('.skills-group')].map((el) => el.textContent), ['Gmail', 'Google Calendar', 'Slack', 'Notion'])
    assert.equal(menu.querySelectorAll('.skill-toggle').length, 4)
    const row = (id) => menu.querySelector(`.skill-toggle[data-skill="${id}"]`)
    assert.equal(row('gmail_recent').getAttribute('aria-checked'), 'true')
    assert.equal(row('gmail_recent').disabled, false)
    assert.ok(row('gmail_recent').querySelector('.checkmark'))
    assert.equal(row('calendar_upcoming').disabled, true)
    assert.equal(row('calendar_upcoming').getAttribute('aria-checked'), 'false')
    assert.match(row('calendar_upcoming').textContent, /Connect Google Calendar on the Integrations page to use it/)
    assert.equal(row('slack_channels').disabled, true)
    assert.match(row('slack_channels').textContent, /Needs SLACK_CLIENT_ID, SLACK_CLIENT_SECRET on the server/)
    assert.equal(row('notion_search').disabled, true)
    assert.match(menu.querySelector('.skills-note').textContent, /On skills run by themselves/)
    const link = menu.querySelector('a[href="/app/integrations"]')
    assert.equal(link?.textContent, 'Integrations page')

    // Switching the skill off saves the empty selection for this conversation.
    calls.length = 0
    row('gmail_recent').click()
    assert.equal(row('gmail_recent').getAttribute('aria-checked'), 'false')
    assert.equal(skillsBtn.getAttribute('aria-label'), 'Skills: none on')
    assert.equal(badge.hidden, true)
    assert.ok(!skillsBtn.classList.contains('is-on'))
    assert.equal(menu.hasAttribute('hidden'), false, 'the menu stays open while toggling')
    await flush(20)
    let patch = calls.find((call) => call.method === 'PATCH' && call.path === '/api/conversations/c-skills')
    assert.deepEqual(patch?.body, { skills: [] })
    assert.deepEqual(skillState.skills.get('c-skills'), [])

    // Switching it back on sends the skill id and brings the badge back.
    calls.length = 0
    row('gmail_recent').click()
    await flush(20)
    patch = calls.find((call) => call.method === 'PATCH' && call.path === '/api/conversations/c-skills')
    assert.deepEqual(patch?.body, { skills: ['gmail_recent'] })
    assert.deepEqual(skillState.skills.get('c-skills'), ['gmail_recent'])
    assert.equal(row('gmail_recent').getAttribute('aria-checked'), 'true')
    assert.equal(badge.textContent, '1')
    assert.equal(badge.hidden, false)

    // A failed save flips the switch back, explains why, and leaves the stored choice alone.
    calls.length = 0
    skillState.patchDelay = 40
    skillState.failSkillsPatch = true
    row('gmail_recent').click()
    assert.equal(row('gmail_recent').getAttribute('aria-checked'), 'false', 'the switch changes before the server answers')
    assert.equal(badge.hidden, true)
    await waitFor(() => toasts().some((text) => text.includes('Could not save the skill selection right now.')), 'the save failure toast')
    assert.equal(row('gmail_recent').getAttribute('aria-checked'), 'true', 'the switch rolls back after a failed save')
    assert.ok(row('gmail_recent').classList.contains('is-on'))
    assert.ok(row('gmail_recent').querySelector('.checkmark'))
    assert.equal(badge.textContent, '1')
    assert.equal(badge.hidden, false)
    assert.deepEqual(skillState.skills.get('c-skills'), ['gmail_recent'])
    assert.deepEqual(calls.find((call) => call.method === 'PATCH' && call.path === '/api/conversations/c-skills')?.body, { skills: [] })
    skillState.patchDelay = 0

    // Escape closes the menu and returns focus to the button that opened it.
    key(row('gmail_recent'), 'Escape')
    assert.equal(menu.hasAttribute('hidden'), true)
    assert.equal(skillsBtn.getAttribute('aria-expanded'), 'false')
    assert.equal(document.activeElement, skillsBtn)

    // Sending a message shows the call while it runs, then its outcome, then the answer.
    calls.length = 0
    const input = host.querySelector('#composer-input')
    const send = host.querySelector('.composer-send')
    input.value = 'Which bills came in this week?'
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    assert.equal(send.disabled, false)
    send.click()

    const running = await waitFor(() => host.querySelector('.skill-call.is-running'), 'the running skill row')
    const liveBlock = running.closest('article').querySelector('.msg-skills')
    assert.match(liveBlock.querySelector('.msg-skills-head').textContent, /Skills used \(1\)/)
    assert.equal(running.querySelector('.skill-call-input').textContent, 'Input: “from:billing”')
    assert.equal(running.querySelector('.skill-call-status').textContent, 'Running…')
    assert.equal(running.querySelector('.skill-call-live').textContent, 'Checking Gmail…')
    assert.equal(skillsBtn.disabled, true, 'skills cannot be changed while a reply is streaming')
    skillsBtn.click()
    assert.equal(menu.hasAttribute('hidden'), true, 'the menu stays closed while streaming')

    releaseSkillGate('skillResult')
    const doneRow = await waitFor(() => host.querySelector('article[data-message-id="m-assistant-3"] .skill-call.is-ok'), 'the finished skill row')
    await waitFor(() => !skillsBtn.disabled, 'the composer to unlock')
    assert.equal(doneRow.querySelector('.skill-call-status').textContent, '2 items')
    assert.equal(host.querySelector('.skill-call.is-running'), null)
    assert.equal(host.querySelector('.skill-call-live'), null)
    assert.match(doneRow.closest('article').querySelector('.msg-body').textContent, /Your two newest bills are from Billing\./)
    assert.deepEqual(skillState.lastStreamBody, { content: 'Which bills came in this week?', model: 'auto', attachments: [] })
    assert.equal(input.value, '')
    assert.equal(skillsBtn.disabled, false)
    assert.equal(skillsBtn.getAttribute('aria-label'), 'Skills: 1 on')
    assert.equal(skillsBtn.getAttribute('aria-expanded'), 'false')
  } finally {
    host.remove()
    state.conversations = state.conversations.filter((item) => item.id !== 'c-skills')
    skillState.skills.delete('c-skills')
    skillState.sessions.delete('c-skills')
  }
})

await test('skills: a new chat carries switched-on skills into the conversation it creates', async () => {
  calls.length = 0
  skillState.failSkillsPatch = false
  skillState.patchDelay = 0
  skillState.lastStreamBody = null
  window.history.replaceState(null, '', '/app/chat')
  const host = document.createElement('div')
  document.body.appendChild(host)
  try {
    host.appendChild(await chatPage({ surface: 'chat', id: null }))
    await flush(10)
    const skillsBtn = host.querySelector('#composer-skills-btn')
    const badge = skillsBtn.querySelector('.skills-count')
    const menu = host.querySelector('#composer-skills-menu')
    assert.equal(skillsBtn.getAttribute('aria-label'), 'Skills: none on')
    assert.equal(badge.hidden, true)

    // Switching a skill on before the conversation exists only changes the composer...
    skillsBtn.click()
    assert.equal(menu.hasAttribute('hidden'), false)
    const row = () => menu.querySelector('.skill-toggle[data-skill="gmail_recent"]')
    calls.length = 0
    row().click()
    assert.equal(row().getAttribute('aria-checked'), 'true')
    assert.equal(skillsBtn.getAttribute('aria-label'), 'Skills: 1 on')
    assert.equal(badge.textContent, '1')
    await flush(20)
    assert.equal(calls.some((call) => call.method === 'PATCH'), false, 'nothing is saved before there is a conversation')
    assert.equal(calls.some((call) => call.method === 'POST' && call.path === '/api/conversations'), false)

    // ...then travels with the first message when the conversation is created.
    const input = host.querySelector('#composer-input')
    const send = host.querySelector('.composer-send')
    input.value = 'Any bills this week?'
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    assert.equal(send.disabled, false)
    calls.length = 0
    send.click()

    const create = await waitFor(() => calls.find((call) => call.method === 'POST' && call.path === '/api/conversations'), 'the conversation create call')
    assert.deepEqual(create.body, { surface: 'chat', model: 'auto', skills: ['gmail_recent'] })
    await waitFor(() => host.querySelector('.skill-call.is-running'), 'the running skill row')
    releaseSkillGate('skillResult')
    const doneRow = await waitFor(() => host.querySelector('article[data-message-id="m-assistant-1"] .skill-call.is-ok'), 'the finished skill row')
    await waitFor(() => !skillsBtn.disabled, 'the composer to unlock')
    assert.equal(doneRow.querySelector('.skill-call-status').textContent, '2 items')
    const stream = calls.find((call) => call.method === 'POST' && /^\/api\/conversations\/c-new-\d+\/messages$/.test(call.path))
    assert.ok(stream, 'the first message streamed to the new conversation')
    assert.deepEqual(stream.body, { content: 'Any bills this week?', model: 'auto', attachments: [] })
    const createdId = stream.path.split('/')[3]
    assert.equal(location.pathname, `/app/chat/${createdId}`)
    assert.deepEqual(skillState.skills.get(createdId), ['gmail_recent'])
  } finally {
    host.remove()
    const removed = state.conversations.filter((item) => item.id.startsWith('c-new-'))
    state.conversations = state.conversations.filter((item) => !item.id.startsWith('c-new-'))
    for (const conv of removed) {
      skillState.skills.delete(conv.id)
      skillState.sessions.delete(conv.id)
    }
  }
})

await test('skills: instruction skills group shows its needs note, toggles on without a provider connection, and rolls back on a failed save', async () => {
  calls.length = 0
  skillState.failSkillsPatch = false
  skillState.patchDelay = 0
  document.querySelectorAll('#toasts .toast').forEach((el) => el.remove())
  skillState.catalog = [...SKILL_CATALOG.map((skill) => ({ ...skill, configured: false, connected: false, available: false })), ...INSTRUCTION_SKILL_CATALOG]
  const skillsConv = { id: 'c-instr', surface: 'chat', title: 'Plan a game', model: 'auto', pinned: false, archived: false, messageCount: 0, snippet: '', updatedAt: (clock -= 10) }
  state.conversations.push(skillsConv)
  skillState.skills.set('c-instr', [])
  skillState.sessions.set('c-instr', [])
  window.history.replaceState(null, '', '/app/chat/c-instr')
  const host = document.createElement('div')
  document.body.appendChild(host)
  try {
    host.appendChild(await chatPage({ surface: 'chat', id: 'c-instr' }))
    await flush(10)

    const skillsBtn = host.querySelector('#composer-skills-btn')
    const badge = skillsBtn.querySelector('.skills-count')
    const menu = host.querySelector('#composer-skills-menu')
    assert.equal(skillsBtn.getAttribute('aria-label'), 'Skills: none on')
    assert.equal(badge.hidden, true)

    // The catalog lists no connected integration providers, yet the instruction
    // skills group is present and its rows are switchable.
    skillsBtn.click()
    assert.equal(menu.hasAttribute('hidden'), false)
    const groups = [...menu.querySelectorAll('.skills-group')].map((el) => el.textContent)
    assert.ok(groups.includes('Instruction skills'), 'the Instruction skills group is listed')
    assert.equal(menu.querySelectorAll('.skill-toggle').length, SKILL_CATALOG.length + INSTRUCTION_SKILL_CATALOG.length)

    const row = (id) => menu.querySelector(`.skill-toggle[data-skill="${id}"]`)
    const filamentRow = row('filament')
    assert.ok(filamentRow, 'the filament instruction skill is listed')
    assert.equal(filamentRow.disabled, false, 'instruction skills need no provider connection')
    assert.equal(filamentRow.getAttribute('aria-checked'), 'false')
    assert.match(filamentRow.textContent, /Needs a Filament source checkout, a C\+\+ toolchain, a desktop GPU and Android NDK\/device\. Sable cannot compile or run tests\./, 'the needs note shows the requirements')
    assert.equal(filamentRow.getAttribute('title'), 'Work on the Google Filament rendering engine.')

    // Integration rows stay disabled because no provider is connected.
    assert.equal(row('gmail_recent').disabled, true)

    // Switching an instruction skill on saves its id for this conversation.
    calls.length = 0
    filamentRow.click()
    assert.equal(row('filament').getAttribute('aria-checked'), 'true')
    assert.equal(skillsBtn.getAttribute('aria-label'), 'Skills: 1 on')
    assert.equal(badge.textContent, '1')
    assert.equal(badge.hidden, false)
    assert.ok(row('filament').classList.contains('is-on'))
    assert.ok(row('filament').querySelector('.checkmark'))
    await flush(20)
    let patch = calls.find((call) => call.method === 'PATCH' && call.path === '/api/conversations/c-instr')
    assert.deepEqual(patch?.body, { skills: ['filament'] })
    assert.deepEqual(skillState.skills.get('c-instr'), ['filament'])

    // A failed save flips the switch back, explains why, and leaves the stored choice alone.
    calls.length = 0
    skillState.patchDelay = 40
    skillState.failSkillsPatch = true
    row('filament').click()
    assert.equal(row('filament').getAttribute('aria-checked'), 'false', 'the switch changes before the server answers')
    assert.equal(badge.hidden, true)
    await waitFor(() => toasts().some((text) => text.includes('Could not save the skill selection right now.')), 'the save failure toast')
    assert.equal(row('filament').getAttribute('aria-checked'), 'true', 'the switch rolls back after a failed save')
    assert.ok(row('filament').classList.contains('is-on'))
    assert.ok(row('filament').querySelector('.checkmark'))
    assert.equal(badge.textContent, '1')
    assert.equal(badge.hidden, false)
    assert.deepEqual(skillState.skills.get('c-instr'), ['filament'])
    skillState.patchDelay = 0

    // Escape closes the menu and returns focus to the button that opened it.
    key(row('filament'), 'Escape')
    assert.equal(menu.hasAttribute('hidden'), true)
    assert.equal(skillsBtn.getAttribute('aria-expanded'), 'false')
    assert.equal(document.activeElement, skillsBtn)
  } finally {
    host.remove()
    state.conversations = state.conversations.filter((item) => item.id !== 'c-instr')
    skillState.skills.delete('c-instr')
    skillState.sessions.delete('c-instr')
    skillState.catalog = null
  }
})

/* ---------------------------------- Video --------------------------------- */

const { videoPage, formatElapsed } = await import('../public/js/pages/video.js')

function resetVideoState() {
  videoState.configured = true
  videoState.missing = []
  videoState.model = 'Wan 2.1 T2V 1.3B'
  videoState.customWorkflow = false
  videoState.urlProblem = null
  videoState.workflowProblem = null
  videoState.videos = []
  videoState.outcomes = new Map()
  videoState.createOutcome = null
  videoState.failNextCreate = null
  videoState.planCalls = []
  videoState.planReply = null
  videoState.planFail = null
}

await test('video page: honest setup cards for missing or broken ComfyUI settings, with the Video nav item current', async () => {
  assert.equal(formatElapsed(0), '0s')
  assert.equal(formatElapsed(65_000), '1m 5s')
  const host = document.createElement('div')
  document.body.appendChild(host)
  try {
    resetVideoState()
    videoState.configured = false
    videoState.missing = ['COMFYUI_URL']
    host.replaceChildren(await videoPage({ pollMs: 20 }))
    const setup = host.querySelector('#video-setup')
    assert.ok(setup, 'a setup card exists when ComfyUI is not configured')
    assert.match(setup.textContent, /Video generation is not set up on this deployment/)
    assert.ok([...setup.querySelectorAll('code')].some((code) => code.textContent === 'COMFYUI_URL'), 'the missing server setting is named')
    assert.match(setup.textContent, /free and open-source/)
    assert.equal(host.querySelector('#video-form').hidden, true, 'the generator form is hidden until the server is configured')
    assert.equal(host.querySelector('#videos-empty').hidden, false)
    assert.equal(host.querySelector('#video-list').hidden, true)
    assert.equal(host.querySelector('#video-setup-host').contains(setup), true, 'the setup card sits in its own host above the form')
    const nav = host.querySelector('.side-link[href="/app/video"]')
    assert.ok(nav.classList.contains('active'), 'the Video nav item is current')
    assert.equal(nav.getAttribute('aria-current'), 'page')
    assert.equal(host.querySelector('.topbar-title').textContent, 'Video')
    assert.equal(host.querySelector('.topbar-sub').textContent, 'Text-to-video on your ComfyUI server')

    // A URL that is present but unusable is explained instead of being hidden.
    videoState.missing = []
    videoState.urlProblem = 'COMFYUI_URL must start with http:// or https://.'
    host.replaceChildren(await videoPage({ pollMs: 20 }))
    assert.match(host.querySelector('#video-setup').textContent, /ComfyUI setting needs fixing: COMFYUI_URL must start with http:\/\/ or https:\/\//)
    // A broken custom workflow is named too, and no sample video is shown.
    videoState.urlProblem = null
    videoState.workflowProblem = 'COMFYUI_VIDEO_WORKFLOW is not valid ComfyUI API-format workflow JSON.'
    host.replaceChildren(await videoPage({ pollMs: 20 }))
    assert.match(host.querySelector('#video-setup').textContent, /workflow setting needs fixing/)
    assert.equal(host.querySelectorAll('.video-card').length, 0, 'nothing is simulated while video generation is unavailable')
  } finally {
    host.remove()
    resetVideoState()
  }
})

await test('video page: generates one video through the API, polls it to a playable card, reuses settings and removes after confirmation', async () => {
  resetVideoState()
  const host = document.createElement('div')
  document.body.appendChild(host)
  const promptText = 'A paper lantern drifting over a river at dusk'
  try {
    host.replaceChildren(await videoPage({ pollMs: 30 }))
    const $ = (selector) => host.querySelector(selector)
    assert.equal($('#video-setup'), null)
    assert.equal($('#video-form').hidden, false)
    assert.equal($('#video-options').open, false, 'options start collapsed')
    assert.equal($('#video-negative').value, videoState.defaultNegative, 'the negative prompt is prefilled with the Wan default')
    assert.equal($('#videos-empty').hidden, false)
    assert.equal($('#video-list').hidden, true)
    assert.match(host.querySelector('.video-form-hint').textContent, /Wan 2\.1 T2V 1\.3B/)
    assert.match(host.querySelector('.video-form-hint').textContent, /832×480, 33 frames at 16 fps/)

    // An empty prompt is refused in the page before any request is made.
    calls.length = 0
    $('#video-generate').click()
    await flush(20)
    const errorBox = $('#video-error')
    assert.equal(errorBox.hidden, false, 'the validation message shows')
    assert.match(errorBox.textContent, /Write a prompt for the video/)
    assert.equal(calls.some((call) => call.method === 'POST' && call.path === '/api/videos'), false, 'no request for an empty prompt')
    assert.equal(document.activeElement, $('#video-prompt'), 'focus returns to the prompt')

    // Submit with options: the request carries the trimmed prompt, negative prompt and numeric seed.
    $('#video-prompt').value = `  ${promptText}  `
    $('#video-options').open = true
    $('#video-negative').value = 'blurry, words, watermark'
    $('#video-seed').value = '12345'
    videoState.createOutcome = { status: 'succeeded', after: 2, filename: 'ComfyUI_00007_.webm', mime: 'video/webm' }
    calls.length = 0
    $('#video-generate').click()
    const created = await waitFor(() => calls.find((call) => call.method === 'POST' && call.path === '/api/videos'), 'the video create request')
    assert.deepEqual(created.body, { prompt: promptText, negativePrompt: 'blurry, words, watermark', seed: 12345 })
    assert.equal(typeof created.body.seed, 'number', 'the seed is sent as a number')

    // While ComfyUI works: a processing card with a live elapsed time, and the form clears for the next prompt.
    const processing = await waitFor(() => host.querySelector('.video-card-processing'), 'the processing card')
    assert.match(processing.textContent, /Generating video on ComfyUI/)
    assert.match(processing.querySelector('.video-elapsed').textContent, /^Generating… \d+s$/)
    assert.match(processing.textContent, /leave this page/)
    assert.equal(processing.querySelector('video'), null, 'no player is shown before a file exists')
    await waitFor(() => $('#video-generate').disabled === false, 'the Generate button to unlock')
    assert.equal($('#video-prompt').value, '', 'the prompt clears after the job is accepted')
    assert.equal($('#video-seed').value, '', 'the seed clears so the next video gets a random one')
    assert.equal($('#video-negative').value, 'blurry, words, watermark', 'the negative prompt stays for the next video')
    assert.equal($('#video-error').hidden, true)
    assert.match(document.querySelector('#toasts').textContent, /Video queued on ComfyUI/)

    // First poll (of two) keeps it processing.
    await waitFor(() => (videoState.videos[0].polls || 0) >= 1, 'the first poll')
    assert.equal(videoState.videos[0].status, 'processing')
    assert.ok(host.querySelector('.video-card-processing'), 'the card is still processing after the first poll')

    // Second poll settles it: a real <video> element streams through Sable, with a download link.
    const card = await waitFor(() => host.querySelector('article[data-status="succeeded"]'), 'the finished video card')
    assert.equal(card.dataset.videoId, 'vid-00000001')
    const player = card.querySelector('video.video-player')
    assert.ok(player, 'a native video player is rendered')
    assert.equal(player.hasAttribute('controls'), true)
    assert.equal(player.getAttribute('preload'), 'metadata')
    assert.equal(player.hasAttribute('playsinline'), true)
    const source = player.querySelector('source')
    assert.equal(source.getAttribute('src'), '/api/videos/vid-00000001/file')
    assert.equal(source.getAttribute('type'), 'video/webm')
    const download = card.querySelector('a[download]')
    assert.equal(download.getAttribute('href'), '/api/videos/vid-00000001/file')
    assert.equal(download.getAttribute('download'), 'ComfyUI_00007_.webm')
    assert.match(download.textContent, /Download/)
    assert.equal(card.querySelector('.video-prompt').textContent, promptText)
    assert.match(card.textContent, /Ready/)
    assert.match(card.textContent, /Wan 2\.1 T2V 1\.3B/)
    assert.match(card.textContent, /12345/)
    assert.equal(host.querySelector('#videos-empty').hidden, true, 'the empty state hides once there is a video')
    assert.equal(host.querySelector('#video-list').hidden, false)
    assert.equal(host.querySelectorAll('.video-card').length, 1)

    // Polling stops once nothing is processing.
    const pollsWhenDone = videoState.videos[0].polls
    await flush(110)
    assert.equal(videoState.videos[0].polls, pollsWhenDone, 'no more polls after the video settles')

    // Reuse settings copies the prompt, negative prompt and seed back into the form.
    const reuse = [...card.querySelectorAll('button')].find((button) => button.textContent.includes('Reuse settings'))
    assert.ok(reuse, 'a finished card can reuse its settings')
    calls.length = 0
    reuse.click()
    await flush(20)
    assert.equal($('#video-prompt').value, promptText)
    assert.equal($('#video-negative').value, 'blurry, words, watermark')
    assert.equal($('#video-seed').value, '12345')
    assert.equal($('#video-options').open, true, 'options open so the reused values are visible')
    assert.match(document.querySelector('#toasts').textContent, /Settings copied into the form/)

    // Remove asks first; Cancel keeps the card and sends no DELETE.
    const removeButton = () => [...host.querySelectorAll('.video-card button')].find((button) => button.textContent.trim() === 'Remove')
    removeButton().click()
    await waitFor(() => modal()?.querySelector('.modal-title'), 'the remove confirmation')
    assert.match(modal().textContent, /Remove this video from Sable\?/)
    assert.match(modal().textContent, /does not cancel the job on the ComfyUI server and does not delete the video file/)
    calls.length = 0
    modalButton('Cancel').click()
    await flush(30)
    assert.equal(modal(), null)
    assert.equal(host.querySelectorAll('.video-card').length, 1, 'Cancel keeps the video')
    assert.equal(calls.some((call) => call.method === 'DELETE'), false, 'Cancel sends no DELETE')

    // Confirming removes the Sable row and shows the empty state again.
    removeButton().click()
    await waitFor(() => modal() && modalButton('Remove video'), 'the remove confirmation again')
    calls.length = 0
    modalButton('Remove video').click()
    await waitFor(() => host.querySelectorAll('.video-card').length === 0, 'the card to disappear')
    assert.ok(calls.some((call) => call.method === 'DELETE' && call.path === '/api/videos/vid-00000001'), 'DELETE went to the API')
    assert.equal(host.querySelector('#videos-empty').hidden, false, 'the empty state returns')
    assert.equal(host.querySelector('#video-list').hidden, true)
    assert.match(document.querySelector('#toasts').textContent, /Video removed from Sable/)
    const pollsAfterRemove = videoState.videos.length
    await flush(80)
    assert.equal(videoState.videos.length, pollsAfterRemove, 'no polling continues after removal')
  } finally {
    modal()?.remove()
    host.remove()
    resetVideoState()
  }
})

await test('video page: failed jobs, busy refusals and losing the server setup are all reported plainly', async () => {
  resetVideoState()
  const host = document.createElement('div')
  document.body.appendChild(host)
  try {
    host.replaceChildren(await videoPage({ pollMs: 20 }))
    const $ = (selector) => host.querySelector(selector)

    // A ComfyUI failure becomes a failed card with no player and a reuse shortcut.
    $('#video-prompt').value = 'Storm over the harbour'
    $('#video-negative').value = ''
    $('#video-seed').value = '777'
    videoState.createOutcome = { status: 'failed', after: 1, error: 'ComfyUI could not finish this video: CUDA out of memory' }
    calls.length = 0
    $('#video-generate').click()
    const failedCard = await waitFor(() => host.querySelector('article[data-status="failed"]'), 'the failed video card')
    const post = calls.find((call) => call.method === 'POST' && call.path === '/api/videos')
    assert.deepEqual(post.body, { prompt: 'Storm over the harbour', negativePrompt: '', seed: 777 }, 'an empty negative prompt is sent empty and the typed seed goes out as a number')
    assert.match(failedCard.textContent, /Failed/)
    assert.equal(failedCard.querySelector('.video-failed').textContent, 'ComfyUI could not finish this video: CUDA out of memory')
    assert.equal(failedCard.querySelector('video'), null, 'a failed job has no player')
    assert.equal(failedCard.querySelector('a[download]'), null, 'a failed job offers no download')
    const reuse = [...failedCard.querySelectorAll('button')].find((button) => button.textContent.includes('Reuse settings'))
    assert.ok(reuse)
    reuse.click()
    await flush(20)
    assert.equal($('#video-prompt').value, 'Storm over the harbour')
    assert.equal($('#video-seed').value, '777')

    // Busy: another video is already generating. The server message is shown and the button unlocks.
    $('#video-prompt').value = 'Another clip'
    $('#video-seed').value = ''
    videoState.failNextCreate = {
      status: 409,
      body: { error: 'You already have a video generating. Wait for it to finish, or remove it from the list before starting another.', code: 'busy', videoId: 'vid-other' },
    }
    calls.length = 0
    $('#video-generate').click()
    await waitFor(() => $('#video-error').hidden === false && /already have a video generating/.test($('#video-error').textContent), 'the busy message')
    assert.equal($('#video-generate').disabled, false, 'the button unlocks after a refused start')
    const busyPost = calls.find((call) => call.method === 'POST' && call.path === '/api/videos')
    assert.deepEqual(busyPost.body, { prompt: 'Another clip', negativePrompt: '' }, 'a blank seed is left out of the request so the server picks a random one')
    assert.equal('seed' in busyPost.body, false)
    assert.equal(host.querySelectorAll('.video-card').length, 1, 'a refused start adds no card')
    assert.equal(videoState.videos.length, 1)

    // The ComfyUI settings disappear between loading and starting: the page reloads into the honest setup state.
    $('#video-prompt').value = 'A clip while the server changes'
    videoState.configured = false
    videoState.missing = ['COMFYUI_URL']
    videoState.failNextCreate = {
      status: 503,
      body: { error: 'Video generation is not set up on this deployment. The operator needs to set COMFYUI_URL.', code: 'not_configured', missing: ['COMFYUI_URL'] },
    }
    $('#video-generate').click()
    const setup = await waitFor(() => host.querySelector('#video-setup'), 'the setup card after the 503')
    assert.match(setup.textContent, /not set up on this deployment/)
    assert.equal($('#video-form').hidden, true, 'the form hides once the server reports it is not configured')
    assert.equal($('#video-generate').disabled, false, 'the hidden button is not left disabled for a later reload')
    assert.equal(host.querySelectorAll('.video-card').length, 1, 'the existing failed card stays listed')
  } finally {
    host.remove()
    resetVideoState()
  }
})

const { LOOKS, filterCss } = await import('../public/js/video-editor.js')

await test('video editor: Edit opens the clip dialog, Plan with AI fills the controls, failures are honest and export explains what jsdom lacks', async () => {
  resetVideoState()
  const now = Date.now()
  videoState.videos = [{
    id: 'vid-edit-0001', prompt: 'A lantern on a quiet street', negativePrompt: '', seed: 4242, model: 'Wan 2.1 T2V 1.3B', backend: 'comfyui',
    status: 'succeeded', error: null, filename: 'ComfyUI_00042_.mp4', mime: 'video/mp4', fileUrl: '/api/videos/vid-edit-0001/file',
    createdAt: now - 60_000, updatedAt: now - 60_000, finishedAt: now - 60_000,
  }]
  videoState.planReply = {
    plan: { trimStartMs: 500, trimEndMs: 3000, aspect: '9:16', filter: 'warm', caption: 'Fresh out of the oven', captionPosition: 'top', speed: 1.5, muted: true },
    rejected: ['trimEndMs'], model: 'openai:gpt-4o-mini', modelLabel: 'GPT-4o mini',
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  try {
    host.replaceChildren(await videoPage({ pollMs: 20 }))
    const card = host.querySelector('article[data-video-id="vid-edit-0001"]')
    assert.ok(card, 'the finished clip card is listed')
    assert.ok(card.querySelector('a[download]'), 'Download stays available next to Edit')
    const editBtn = card.querySelector('button[data-action="edit"]')
    assert.ok(editBtn, 'a finished clip offers Edit')
    assert.equal(editBtn.textContent.includes('Edit'), true)
    editBtn.focus()
    editBtn.click()
    const overlay = await waitFor(() => modal(), 'the clip editor dialog')
    const $ = (selector) => overlay.querySelector(selector)
    assert.equal(overlay.querySelector('.modal-title').textContent, 'Edit clip')
    assert.equal(overlay.querySelector('.modal').classList.contains('ve-modal'), true)
    assert.equal($('#ve-preview').getAttribute('src'), '/api/videos/vid-edit-0001/file', 'the editor previews the real clip')
    assert.equal($('#ve-preview').hasAttribute('controls'), true)
    assert.equal($('#ve-aspect').value, 'original')
    assert.equal($('#ve-look').value, 'none')
    assert.equal($('#ve-speed').value, '1')
    assert.equal($('#ve-muted').checked, false)
    assert.match($('#ve-meta').textContent, /not known yet/, 'with no loaded metadata the dialog says the length is not known')
    assert.equal($('#ve-export').disabled, true, 'jsdom has no MediaRecorder, so Export is disabled')
    assert.match($('#ve-note').textContent, /cannot export video because MediaRecorder is not available/, 'the dialog says exactly why export is unavailable')

    // Empty AI prompt: a plain error, no request.
    $('#ve-ai-prompt').value = '   '
    calls.length = 0
    $('#ve-ai-plan').click()
    await waitFor(() => $('#ve-error').hidden === false, 'the empty-prompt error')
    assert.match($('#ve-error').textContent, /Describe the edit you want first/)
    assert.equal(calls.filter((call) => call.path.endsWith('/edit-plan')).length, 0, 'an empty prompt sends nothing')

    // A real plan fills every control, previews the look and caption, and notes adjusted values.
    $('#ve-ai-prompt').value = 'Vertical, warm, caption Fresh out of the oven'
    $('#ve-ai-plan').click()
    await waitFor(() => videoState.planCalls.length === 1 && $('#ve-aspect').value === '9:16', 'the AI plan to fill the controls')
    assert.equal(videoState.planCalls[0].id, 'vid-edit-0001')
    assert.deepEqual(videoState.planCalls[0].body, { prompt: 'Vertical, warm, caption Fresh out of the oven', width: 1280, height: 720 }, 'the request carries no duration until the clip length is known, and never any video bytes')
    assert.equal($('#ve-look').value, 'warm')
    assert.equal($('#ve-caption').value, 'Fresh out of the oven')
    assert.equal($('#ve-caption-position').value, 'top')
    assert.equal($('#ve-speed').value, '1.5')
    assert.equal($('#ve-muted').checked, true)
    assert.equal($('#ve-trim-start').value, '500')
    assert.equal($('#ve-trim-end').value, '3000')
    assert.equal($('#ve-error').hidden, true)
    assert.equal($('#ve-stage').classList.contains('is-cropped'), true, 'a crop ratio marks the stage for the cover preview')
    assert.equal($('#ve-preview').style.filter, filterCss('warm'), 'the preview uses the chosen look')
    assert.equal($('#ve-caption-preview').hidden, false)
    assert.equal($('#ve-caption-preview').textContent, 'Fresh out of the oven')
    assert.equal($('#ve-caption-preview').classList.contains('is-top'), true)
    assert.ok(toasts().some((text) => /GPT-4o mini planned the edit; 1 value was adjusted/.test(text)), 'the toast names the model and the adjustments')
    assert.equal($('#ve-ai-plan').disabled, false)
    assert.equal($('#ve-ai-plan').textContent.trim(), 'Plan with AI')

    // Manual controls keep working and repaint the preview without calling the server.
    calls.length = 0
    $('#ve-look').value = 'mono'
    $('#ve-look').dispatchEvent(new window.Event('change', { bubbles: true }))
    assert.equal($('#ve-preview').style.filter, LOOKS.mono.css)
    $('#ve-caption').value = ''
    $('#ve-caption').dispatchEvent(new window.Event('input', { bubbles: true }))
    assert.equal($('#ve-caption-preview').hidden, true, 'an empty caption hides the overlay')
    $('#ve-aspect').value = 'original'
    $('#ve-aspect').dispatchEvent(new window.Event('change', { bubbles: true }))
    assert.equal($('#ve-stage').classList.contains('is-cropped'), false)
    assert.equal(calls.length, 0, 'changing controls never calls the server')

    // No provider configured: the server's 503 message is shown and the controls are left alone.
    videoState.planFail = {
      status: 503,
      body: { error: 'Editing with AI needs a connected model provider. The operator needs to set one of OPENAI_API_KEY, GROQ_API_KEY.', code: 'no_provider', missing: ['OPENAI_API_KEY', 'GROQ_API_KEY'] },
    }
    $('#ve-ai-prompt').value = 'Make it cool'
    $('#ve-ai-plan').click()
    await waitFor(() => $('#ve-error').hidden === false && $('#ve-ai-plan').disabled === false, 'the 503 message')
    assert.match($('#ve-error').textContent, /needs a connected model provider/)
    assert.match($('#ve-error').textContent, /OPENAI_API_KEY/)
    assert.equal($('#ve-speed').value, '1.5', 'a failed plan leaves the earlier controls as they were')
    assert.equal($('#ve-trim-start').value, '500')

    // Closing returns focus to the Edit button and removes the dialog.
    $('#ve-ai-prompt').value = ''
    modalButton('Close').click()
    await flush(20)
    assert.equal(modal(), null, 'the dialog is gone after Close')
    assert.equal(document.activeElement, editBtn, 'focus goes back to the Edit button')
  } finally {
    const leftover = modal()
    if (leftover) modalButton('Close')?.click()
    host.remove()
    resetVideoState()
  }
})

await test('video editor timeline: add a library clip, set transitions, reorder, add music and voice-over, remove, and keep export honest', async () => {
  resetVideoState()
  const now = Date.now()
  const makeVideo = (id, prompt, filename) => ({
    id, prompt, negativePrompt: '', seed: 1000, model: 'Wan 2.1 T2V 1.3B', backend: 'comfyui',
    status: 'succeeded', error: null, filename, mime: 'video/mp4', fileUrl: `/api/videos/${id}/file`,
    createdAt: now - 60_000, updatedAt: now - 60_000, finishedAt: now - 60_000,
  })
  videoState.videos = [
    makeVideo('vid-tl-0001', 'Lantern on a quiet street', 'ComfyUI_00011_.mp4'),
    makeVideo('vid-tl-0002', 'Waves at dusk', 'ComfyUI_00012_.mp4'),
  ]
  const host = document.createElement('div')
  document.body.appendChild(host)
  try {
    host.replaceChildren(await videoPage({ pollMs: 20 }))
    host.querySelector('article[data-video-id="vid-tl-0001"] button[data-action="edit"]').click()
    const overlay = await waitFor(() => modal(), 'the clip editor dialog')
    calls.length = 0
    const $ = (selector) => overlay.querySelector(selector)
    const $$ = (selector) => [...overlay.querySelectorAll(selector)]
    const fire = (element, type) => element.dispatchEvent(new window.Event(type, { bubbles: true }))
    const chooseFile = (input, file) => {
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      fire(input, 'change')
    }
    const fileOf = (name, type) => new window.File([new Uint8Array([1, 2, 3, 4])], name, { type })

    // The other finished clip in the Video library is offered; the open clip is not.
    await waitFor(() => $$('#ve-add-source option').some((option) => option.value === 'lib:vid-tl-0002'), 'the library clip option')
    assert.match($$('#ve-add-source option').find((option) => option.value === 'lib:vid-tl-0002').textContent, /Library: Waves at dusk/)
    assert.equal($$('#ve-add-source option').some((option) => /Lantern/.test(option.textContent)), false, 'the clip already on the timeline is not offered again')

    // One clip by default: nothing to transition from, move or remove.
    assert.equal($$('.ve-tl-clip').length, 1)
    assert.equal($('#ve-transition').disabled, true, 'the first clip cannot transition in')
    assert.equal($('#ve-transition-ms').disabled, true)
    assert.equal($('#ve-clip-left').disabled, true)
    assert.equal($('#ve-clip-right').disabled, true)
    assert.equal($('#ve-clip-remove').disabled, true, 'the only clip cannot be removed')
    assert.equal($('#ve-export').textContent.trim(), 'Export clip')
    assert.equal($('#ve-export').disabled, true)

    // Add the second clip from the library: it is selected and previewed.
    $('#ve-add-source').value = 'lib:vid-tl-0002'
    fire($('#ve-add-source'), 'change')
    assert.equal($('#ve-add-source').value, 'lib:vid-tl-0002', 'a library pick waits for Add clip')
    $('#ve-add-clip').click()
    await waitFor(() => $$('.ve-tl-clip').length === 2, 'the second clip block')
    assert.equal($('#ve-add-source').value, '', 'the picker resets after adding')
    assert.equal($$('.ve-tl-clip')[1].classList.contains('is-selected'), true)
    assert.equal($('#ve-preview').getAttribute('src'), '/api/videos/vid-tl-0002/file', 'the preview switches to the added clip')
    assert.match($('#ve-clip-title').textContent, /^Clip 2: Waves at dusk$/)
    assert.match($('#ve-meta').textContent, /Timeline: 2 clips/)
    assert.match($('#ve-meta').textContent, /clips not played yet count as up to 120s each/, 'lengths the preview has not read yet are not guessed silently')
    assert.match($('#ve-tl-count').textContent, /2 of 12/)
    assert.equal($('#ve-export').textContent.trim(), 'Export timeline')
    assert.equal($('#ve-export').disabled, true, 'jsdom still has no MediaRecorder')
    assert.match($('#ve-note').textContent, /cannot export video because MediaRecorder is not available/)
    assert.equal($('#ve-clip-remove').disabled, false)
    assert.equal($('#ve-clip-left').disabled, false)
    assert.equal($('#ve-clip-right').disabled, true, 'the last clip cannot move later')
    assert.equal($('#ve-transition').disabled, false)
    assert.equal($('#ve-transition').value, 'cut')
    assert.equal($('#ve-transition-ms').disabled, true, 'a cut has no length')

    // Pick a crossfade: a default length fills in, the timeline badge shows it, and the length is capped.
    $('#ve-transition').value = 'fade'
    fire($('#ve-transition'), 'change')
    assert.equal($('#ve-transition-ms').value, '500')
    assert.equal($('#ve-transition-ms').disabled, false)
    assert.match($('.ve-tl-clip[data-index="1"] .ve-tl-tr').textContent, /Crossfade 500ms/)
    $('#ve-transition-ms').value = '1200'
    fire($('#ve-transition-ms'), 'change')
    assert.equal($('#ve-transition-ms').value, '1200')
    assert.match($('.ve-tl-clip[data-index="1"] .ve-tl-tr').textContent, /Crossfade 1200ms/)
    $('#ve-transition-ms').value = '99999'
    fire($('#ve-transition-ms'), 'change')
    assert.equal($('#ve-transition-ms').value, '4000', 'a transition is never longer than 4s')
    assert.equal($('#ve-transition-ms').max, '4000')
    assert.match($('.ve-tl-clip[data-index="1"] .ve-tl-tr').textContent, /Crossfade 4000ms/)
    $('#ve-transition').value = 'wipe'
    fire($('#ve-transition'), 'change')
    assert.equal($('#ve-transition-ms').value, '4000', 'switching type keeps the length')
    assert.match($('.ve-tl-clip[data-index="1"] .ve-tl-tr').textContent, /Wipe 4000ms/)

    // Reorder: the selected clip moves to the front, where it has no transition in…
    $('#ve-clip-left').click()
    await waitFor(() => /^Clip 1: Waves at dusk$/.test($('#ve-clip-title').textContent), 'the moved clip to become first')
    assert.equal($$('.ve-tl-clip')[0].classList.contains('is-selected'), true)
    assert.equal($$('.ve-tl-clip')[0].querySelector('.ve-tl-name').textContent, 'Waves at dusk')
    assert.equal($('#ve-transition').disabled, true, 'first place has no transition in')
    assert.equal($('#ve-transition').value, 'cut')
    assert.equal($('#ve-clip-left').disabled, true)
    assert.equal($('#ve-clip-right').disabled, false)
    assert.equal($$('.ve-tl-tr').length, 0, 'no clip on the timeline has a transition after the move')
    // …and moving back leaves it a cut: the transition that was lost in first place is not restored.
    $('#ve-clip-right').click()
    await waitFor(() => /^Clip 2: Waves at dusk$/.test($('#ve-clip-title').textContent), 'the clip to move back to second')
    assert.equal($('#ve-transition').disabled, false)
    assert.equal($('#ve-transition').value, 'cut')
    assert.equal($('#ve-clip-right').disabled, true)

    // Background music from the device: added locally, volume and looping work, oversized files are refused.
    chooseFile($('#ve-music-file'), fileOf('theme.mp3', 'audio/mpeg'))
    assert.match($('#ve-music-info').textContent, /Music: theme\.mp3 · volume 35% · loops to the end/)
    assert.equal($('#ve-music-remove').disabled, false)
    assert.equal($('#ve-music-volume').disabled, false)
    assert.match($('#ve-tl-audio').textContent, /Music: theme\.mp3/)
    $('#ve-music-volume').value = '0.5'
    fire($('#ve-music-volume'), 'change')
    assert.match($('#ve-music-info').textContent, /volume 50%/)
    $('#ve-music-loop').checked = false
    fire($('#ve-music-loop'), 'change')
    assert.match($('#ve-music-info').textContent, /plays once/)
    const huge = fileOf('huge.wav', 'audio/wav')
    Object.defineProperty(huge, 'size', { value: 16 * 1024 * 1024 })
    chooseFile($('#ve-music-file'), huge)
    assert.equal($('#ve-error').hidden, false)
    assert.match($('#ve-error').textContent, /Audio files can be up to 15 MB/)
    assert.match($('#ve-music-info').textContent, /theme\.mp3/, 'a refused file leaves the existing music alone')
    assert.equal(calls.filter((call) => call.method === 'POST').length, 0, 'nothing about the music was uploaded')

    // Voice-over files: several can be listed, each has a start time and volume, and any can be removed.
    chooseFile($('#ve-voice-file'), fileOf('take1.wav', 'audio/wav'))
    assert.equal($$('.ve-vo-row').length, 1)
    assert.equal($('#ve-error').hidden, true)
    assert.match($('#ve-voice-info').textContent, /Voice-over 1 of 1 starts at 0\.0s of/)
    assert.match($('#ve-tl-audio').textContent, /Voice-over: take1\.wav @ 0\.0s/)
    $('#ve-voice-start').value = '1500'
    fire($('#ve-voice-start'), 'change')
    assert.match($('#ve-voice-info').textContent, /starts at 1\.5s/)
    assert.match($('#ve-tl-audio').textContent, /take1\.wav @ 1\.5s/)
    $('#ve-voice-volume').value = '0.6'
    fire($('#ve-voice-volume'), 'change')
    assert.match($('#ve-voice-info').textContent, /volume 60%/)
    chooseFile($('#ve-voice-file'), fileOf('take2.wav', 'audio/wav'))
    assert.equal($$('.ve-vo-row').length, 2)
    assert.match($('#ve-voice-info').textContent, /Voice-over 2 of 2 starts at 0\.0s/)
    assert.equal($$('.ve-vo-row')[1].querySelector('.ve-vo-pick').classList.contains('is-selected'), true)
    $$('.ve-vo-remove')[0].click()
    assert.equal($$('.ve-vo-row').length, 1)
    assert.match($('#ve-voice-info').textContent, /Voice-over 1 of 1 starts at 0\.0s of/)
    assert.match($('#ve-tl-audio').textContent, /take2\.wav/)
    assert.equal($('#ve-tl-audio').textContent.includes('take1.wav'), false)

    // Removing the selected second clip falls back to the first clip; music and voice-over stay.
    $('#ve-clip-remove').click()
    await waitFor(() => $$('.ve-tl-clip').length === 1, 'the clip to be removed')
    assert.match($('#ve-clip-title').textContent, /^Clip 1: ComfyUI_00011_\.mp4$/, 'the open clip is back in front, named by its file')
    assert.equal($('#ve-preview').getAttribute('src'), '/api/videos/vid-tl-0001/file')
    assert.equal($('#ve-export').textContent.trim(), 'Export clip')
    assert.equal($('#ve-clip-remove').disabled, true)
    assert.match($('#ve-meta').textContent, /Clip length is not known yet/)
    assert.match($('#ve-music-info').textContent, /theme\.mp3/)
    assert.equal($$('.ve-vo-row').length, 1)
    assert.equal($('#ve-error').hidden, true)

    // The AI planner was never called for any of this, and closing restores the page.
    assert.equal(videoState.planCalls.length, 0)
    modalButton('Close').click()
    await flush(20)
    assert.equal(modal(), null, 'the dialog is gone after Close')
  } finally {
    const leftover = modal()
    if (leftover) modalButton('Close')?.click()
    host.remove()
    resetVideoState()
  }
})

/* ------------------------------ Document exports -------------------------- */

// The export dialog builds files in the browser and starts a download from a
// blob URL. jsdom has no download behaviour, so capture the anchor click and
// keep the generated Blob so the real bytes can be inspected.
function stubDownloads() {
  const downloads = []
  const blobs = []
  const saved = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, click: window.HTMLAnchorElement.prototype.click }
  URL.createObjectURL = (blob) => { blobs.push(blob); return `blob:sable-test/${blobs.length}` }
  URL.revokeObjectURL = () => {}
  window.HTMLAnchorElement.prototype.click = function click() { downloads.push({ name: this.download, href: this.href }) }
  const restore = () => {
    URL.createObjectURL = saved.create
    URL.revokeObjectURL = saved.revoke
    window.HTMLAnchorElement.prototype.click = saved.click
  }
  return { downloads, blobs, restore }
}

function pickExportFormat(overlay, id) {
  const input = overlay.querySelector(`input[name="export-format"][value="${id}"]`)
  assert.ok(input, `format option ${id} is listed`)
  input.checked = true
  input.dispatchEvent(new window.Event('change', { bubbles: true }))
}

const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer())
const startOf = async (blob, text) => (await bytesOf(blob)).slice(0, text.length).every((byte, index) => byte === text.charCodeAt(index))
const utf8Of = async (blob) => new TextDecoder().decode(await bytesOf(blob))

await test('Export transcript… in the sidebar row menu builds and downloads real PDF and Word files without uploading', async () => {
  calls.length = 0
  const { downloads, blobs, restore } = stubDownloads()
  try {
    const row = rowFor('c-code')
    swipeRow(row, -150)
    await flush(10)
    panelButton(row, 'more').click()
    await flush(40)
    menuItem('Export transcript…').click()
    await flush(50)

    assert.ok(calls.some((call) => call.method === 'GET' && call.path === '/api/conversations/c-code/transcript'))
    const overlay = modal()
    assert.ok(overlay, 'export dialog opened')
    assert.equal(overlay.querySelector('.modal-title').textContent, 'Export transcript')
    assert.match(overlay.querySelector('.export-intro').textContent, /nothing is uploaded/i)
    const options = [...overlay.querySelectorAll('.export-option')]
    assert.deepEqual(options.map((option) => option.querySelector('input').value), ['docx', 'xlsx', 'pptx', 'pdf', 'md', 'txt'])
    assert.equal(options.length, 6)
    assert.equal(options[0].querySelector('.export-option-title').textContent, 'Word (.docx)')
    assert.ok(options.every((option) => option.querySelector('.export-option-note').textContent.length > 20), 'each format explains itself')
    assert.equal(options[0].querySelector('input').checked, true, 'Word is preselected')
    const download = overlay.querySelector('#export-download')
    assert.equal(download.textContent, 'Download .docx')

    // Picking PDF updates the button and downloads real PDF bytes.
    pickExportFormat(overlay, 'pdf')
    assert.equal(download.textContent, 'Download .pdf')
    download.click()
    await flush(60)
    assert.equal(modal(), null, 'dialog closes after a successful download')
    assert.equal(downloads.length, 1)
    assert.equal(downloads[0].name, 'sable-transcript-launch-budget-and-invite-list.pdf')
    assert.equal(downloads[0].href, 'blob:sable-test/1')
    assert.ok(await startOf(blobs[0], '%PDF-1.4'), 'generated file starts with a PDF header')
    assert.ok(blobs[0].size > 500)
    const pdfText = new TextDecoder('latin1').decode(await bytesOf(blobs[0]))
    assert.ok(pdfText.includes('Launch budget and invite list') && pdfText.includes('Exact wording.'), 'transcript text is in the PDF')
    assert.ok(toasts().some((text) => text.includes('Saved sable-transcript-launch-budget-and-invite-list.pdf.')))
    assert.ok(!calls.some((call) => call.method !== 'GET'), 'nothing is uploaded; only the transcript is fetched')

    // A second export with the default format downloads a real .docx package.
    calls.length = 0
    swipeRow(rowFor('c-code'), -150)
    await flush(10)
    panelButton(rowFor('c-code'), 'more').click()
    await flush(40)
    menuItem('Export transcript…').click()
    await flush(50)
    const again = modal()
    assert.ok(again, 'dialog opens again')
    again.querySelector('#export-download').click()
    await flush(60)
    assert.equal(modal(), null)
    assert.equal(downloads.length, 2)
    assert.equal(downloads[1].name, 'sable-transcript-launch-budget-and-invite-list.docx')
    assert.ok(await startOf(blobs[1], 'PK\x03\x04'), 'generated file is a ZIP package')
    const docxText = await utf8Of(blobs[1])
    assert.ok(docxText.includes('word/document.xml') && docxText.includes('Exact wording.'), 'document.xml carries the transcript')
    assert.ok(docxText.includes('word/styles.xml'), 'Word package has its styles part')
  } finally {
    restore()
    const leftover = modal()
    if (leftover) modalButton('Cancel')?.click()
  }
})

await test('Export reply… from a reply’s context menu exports that reply; user messages have no export action', async () => {
  calls.length = 0
  const { downloads, blobs, restore } = stubDownloads()
  const conv = { id: 'c-export', surface: 'chat', title: 'Export check', model: 'auto', pinned: false, archived: false, messageCount: 2, snippet: 'Summarise the results', updatedAt: (clock -= 10) }
  const reply = '## Results\n\n- **Alpha** ready\n- Beta pending\n\n| Name | Score |\n| --- | ---: |\n| Alpha | 12.5 |\n| Beta | 7 |\n'
  state.conversations.push(conv)
  skillState.sessions.set('c-export', [
    { id: 'm-export-u', role: 'user', content: 'Summarise the results', status: 'complete', createdAt: clock - 20 },
    { id: 'm-export-a', role: 'assistant', content: reply, status: 'complete', model: 'openai:gpt-4o-mini', createdAt: clock - 19 },
  ])
  window.history.replaceState(null, '', '/app/chat/c-export')
  const host = document.createElement('div')
  document.body.appendChild(host)
  try {
    host.appendChild(await chatPage({ surface: 'chat', id: 'c-export' }))
    await flush(20)

    // The user's message offers Copy but no Export.
    const userArticle = host.querySelector('article[data-message-id="m-export-u"]')
    userArticle.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 }))
    await flush(30)
    assert.ok(document.querySelector('.ctx-menu'), 'user context menu opened')
    assert.equal([...document.querySelectorAll('.ctx-menu .menu-item')].some((item) => item.textContent.includes('Export reply')), false)
    document.body.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }))
    await flush(10)
    assert.equal(document.querySelector('.ctx-menu'), null, 'context menu closed')

    // The assistant reply has Export reply…
    const replyArticle = host.querySelector('article[data-message-id="m-export-a"]')
    assert.ok(replyArticle, 'reply rendered')
    replyArticle.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 }))
    await flush(30)
    const exportItem = [...document.querySelectorAll('.ctx-menu .menu-item')].find((item) => item.textContent.includes('Export reply…'))
    assert.ok(exportItem, 'reply context menu lists Export reply…')
    assert.ok(exportItem.textContent.includes('X'), 'keyboard shortcut is shown')
    exportItem.click()
    await flush(30)

    const overlay = modal()
    assert.ok(overlay, 'export dialog opened')
    assert.equal(overlay.querySelector('.modal-title').textContent, 'Export reply')
    const download = overlay.querySelector('#export-download')
    assert.equal(download.textContent, 'Download .docx')
    pickExportFormat(overlay, 'pdf')
    assert.equal(download.textContent, 'Download .pdf')
    pickExportFormat(overlay, 'xlsx')
    assert.equal(download.textContent, 'Download .xlsx')
    download.click()
    await flush(60)

    assert.equal(modal(), null, 'dialog closes after downloading')
    assert.equal(downloads.length, 1)
    assert.equal(downloads[0].name, 'sable-reply-export-check.xlsx')
    assert.ok(await startOf(blobs[0], 'PK\x03\x04'), 'workbook is a ZIP package')
    assert.equal(blobs[0].type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    const workbook = await utf8Of(blobs[0])
    assert.ok(workbook.includes('xl/workbook.xml') && workbook.includes('xl/worksheets/sheet2.xml'), 'table becomes its own sheet')
    assert.ok(workbook.includes('Alpha') && workbook.includes('12.5') && workbook.includes('Beta'), 'reply text is in the workbook')
    assert.ok(toasts().some((text) => text.includes('Saved sable-reply-export-check.xlsx.')))
    assert.ok(!calls.some((call) => call.method === 'POST' || call.method === 'PUT'), 'nothing was sent to the server')
  } finally {
    restore()
    const leftover = modal()
    if (leftover) modalButton('Cancel')?.click()
    host.remove()
    window.history.replaceState(null, '', '/')
  }
})


const { createWorkspace } = await import('../public/js/workspace.js')

await test('workspace panel: renders, opens a file, previews, and reports unconfigured runs honestly', async () => {
  const originalFetch = globalThis.fetch
  const originalPrompt = window.prompt
  try {
    globalThis.fetch = async (url, options = {}) => {
      const parsed = new URL(String(url), 'https://sable.test')
      const path = parsed.pathname
      const method = (options.method || 'GET').toUpperCase()
      const body = options.body ? JSON.parse(options.body) : undefined
      if (method === 'GET' && path === '/api/code/projects') {
        return new Response(JSON.stringify({ projects: [{ id: 'p-1', name: 'Demo', createdAt: 1, updatedAt: 1 }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (method === 'GET' && path === '/api/code/projects/p-1') {
        return new Response(JSON.stringify({ project: { id: 'p-1', name: 'Demo', createdAt: 1, updatedAt: 1 }, files: [{ id: 'f-1', projectId: 'p-1', path: 'index.html', content: '<h1>hi</h1>', updatedAt: 1 }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (method === 'GET' && path === '/api/code/projects/p-1/files/f-1') {
        return new Response(JSON.stringify({ file: { id: 'f-1', projectId: 'p-1', path: 'index.html', content: '<h1>hi</h1>', updatedAt: 1 } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (method === 'GET' && path === '/api/code/projects/p-1/preview') {
        return new Response(JSON.stringify({ html: '<h1>preview</h1>' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (method === 'POST' && path === '/api/code/run') {
        return new Response(JSON.stringify({ error: 'Server-side code execution is not set up on this deployment.', code: 'not_configured', missing: ['SANDBOX_URL', 'SANDBOX_TOKEN'] }), { status: 503, headers: { 'Content-Type': 'application/json' } })
      }
      if (method === 'PUT' && path === '/api/code/projects/p-1/files/f-1') {
        return new Response(JSON.stringify({ file: { id: 'f-1', projectId: 'p-1', path: 'index.html', content: body?.content ?? '', updatedAt: 2 } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
    }
    window.prompt = () => 'New project'
    const host = document.createElement('div')
    document.body.appendChild(host)
    const ws = createWorkspace()
    host.appendChild(ws.el)
    await flush(30)
    assert.ok(host.textContent.includes('Demo'), 'project appears in selector')
    const select = host.querySelector('.workspace-project-select')
    assert.ok(select, 'project select rendered')
    // open the file
    const fileBtn = host.querySelector('.workspace-file-btn')
    assert.ok(fileBtn, 'file button rendered')
    fileBtn.click()
    await flush(20)
    const editor = host.querySelector('.workspace-editor')
    assert.ok(editor, 'editor rendered')
    assert.equal(editor.value, '<h1>hi</h1>', 'file content loaded')
    // preview
    const previewBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Preview')
    assert.ok(previewBtn, 'preview button rendered')
    previewBtn.click()
    await flush(20)
    const frame = host.querySelector('.workspace-preview')
    assert.ok(frame, 'preview iframe rendered')
    assert.match(frame.getAttribute('srcdoc') || '', /preview/, 'preview srcdoc set')
    // run (unconfigured)
    const runBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Run')
    assert.ok(runBtn, 'run button rendered')
    runBtn.click()
    await flush(20)
    const output = host.querySelector('.workspace-output')
    assert.ok(output, 'output rendered')
    assert.match(output.textContent, /not set up/, 'honest unconfigured message shown')
    host.remove()
  } finally {
    globalThis.fetch = originalFetch
    window.prompt = originalPrompt
  }
})


/* --------------------------------- Summary -------------------------------- */

const failed = results.filter((result) => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} shell checks passed`)
if (failed.length) console.log('Failed: ' + failed.map((result) => result.name).join('; '))
// Timers (toasts, swipe springs, modal focus) may still be pending; exit explicitly.
process.exit(failed.length ? 1 : 0)
