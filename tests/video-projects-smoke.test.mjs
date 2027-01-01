// Browser-level smoke test for the Video projects page.
//
// Runs the real public/js/pages/video-projects.js module inside jsdom with a
// stubbed fetch, so list, create, edit and OpenReel export are exercised through
// the actual DOM and event handlers without a browser or network.
//
// Run with: npm install --no-save jsdom@26 && node tests/video-projects-smoke.test.mjs

import assert from 'node:assert/strict'

let JSDOM
try {
  ;({ JSDOM } = await import('jsdom'))
} catch {
  console.log('skip video-projects-smoke.test.mjs: jsdom is not installed (run: npm install --no-save jsdom@26)')
  process.exit(0)
}

const dom = new JSDOM('<!doctype html><html><head></head><body><div id="toasts"></div></body></html>', {
  url: 'https://sable.test/app/video-projects',
  pretendToBeVisual: true,
})
const { window } = dom

window.matchMedia = (query) => ({
  matches: false,
  media: query,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
})
window.Element.prototype.scrollIntoView = function scrollIntoView() {}
window.URL.createObjectURL = () => 'blob:video-project'
window.URL.revokeObjectURL = () => {}
window.HTMLAnchorElement.prototype.click = function click() {}

for (const key of ['window', 'document', 'HTMLElement', 'Node', 'CustomEvent', 'Event', 'MouseEvent', 'KeyboardEvent', 'location', 'history', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'Blob', 'URL']) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: window[key] })
}
Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: window.navigator })
Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: window.localStorage })

const { setUser } = await import('../public/js/store.js')
setUser({ displayName: 'Smoke Tester', email: 'smoke@example.com' })

const createdObjectUrls = []
window.URL.createObjectURL = (blob) => {
  createdObjectUrls.push(blob)
  return 'blob:video-project'
}
Object.defineProperty(globalThis, 'URL', { configurable: true, writable: true, value: window.URL })

let projects = []
const fetchCalls = []

global.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : String(input?.url || input)
  const method = String(init.method || 'GET').toUpperCase()
  let body = null
  if (init.body) {
    try { body = JSON.parse(init.body) } catch { body = init.body }
  }
  fetchCalls.push({ url, method, body })

  const respond = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })

  if (url === '/api/conversations') return respond({ conversations: [] })
  if (url === '/api/video-projects' && method === 'GET') return respond({ projects })
  if (url === '/api/video-projects' && method === 'POST') {
    const project = {
      projectId: 'vp-smoke',
      title: body.title,
      aspectRatio: body.aspectRatio,
      width: 1080,
      height: 1920,
      frameRate: 30,
      durationSeconds: body.durationSeconds,
      script: body.script || '',
      status: 'draft',
      scenes: [],
      media: [],
    }
    projects = [project]
    return respond({ project }, 201)
  }
  if (url === '/api/video-projects/vp-smoke' && method === 'PATCH') {
    const project = { ...projects[0], ...body }
    projects = [project]
    return respond({ project })
  }
  if (url === '/api/video-projects/vp-smoke/openreel') {
    return respond({ openreel: { title: projects[0]?.title || 'Smoke project' } })
  }
  return respond({ error: 'not found' }, 404)
}

const { videoProjectsPage } = await import('../public/js/pages/video-projects.js')

const flush = async (count = 8) => {
  for (let i = 0; i < count; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

const root = await videoProjectsPage()
document.body.appendChild(root)
await flush(12)

// No scene or media editors exist on the simplified page.
assert.equal(document.querySelector('.video-scenes, .video-media'), null, 'no scene or media editor blocks render')
for (const label of ['Add scene', 'Add media', 'Scenes', 'Media', 'Versions', 'Delete']) {
  const found = Array.from(document.querySelectorAll('button, h2, h3, h4')).some((element) =>
    (element.textContent || '').trim() === label,
  )
  assert.equal(found, false, `no "${label}" control renders`)
}

// Edit form is not on the page until a project is created.
const titleInput = document.querySelector('input[placeholder="Project title"]')
assert.ok(titleInput, 'title input renders')
titleInput.value = 'Smoke project'
document.querySelector('select[aria-label="Aspect ratio"]').value = '16:9'
document.querySelector('input[aria-label="Duration (seconds)"]').value = '25'
document.querySelector('textarea[placeholder="Script or brief"]').value = 'Hook. Body. CTA.'

const createButton = Array.from(document.querySelectorAll('button')).find((button) =>
  button.textContent.includes('Create project'),
)
assert.ok(createButton, 'create button renders')
createButton.click()
await flush(12)

const postCall = fetchCalls.find((call) => call.url === '/api/video-projects' && call.method === 'POST')
assert.ok(postCall, 'create posts to the video projects API')
assert.deepEqual(postCall.body, {
  title: 'Smoke project',
  aspectRatio: '16:9',
  durationSeconds: 25,
  script: 'Hook. Body. CTA.',
})

// The created project appears in the list with editable fields.
const item = document.querySelector('.video-project-item')
assert.ok(item, 'created project renders in the list')
const projectTitleInput = item.querySelector('input[placeholder="Project title"]')
assert.ok(projectTitleInput, 'project title input renders')
assert.equal(projectTitleInput.value, 'Smoke project')
assert.equal(item.querySelector('select[aria-label="Aspect ratio"]').value, '16:9')
assert.equal(item.querySelector('input[aria-label="Duration (seconds)"]').value, '25')
assert.equal(item.querySelector('textarea[placeholder="Script or brief"]').value, 'Hook. Body. CTA.')

// Edit the project fields and save.
projectTitleInput.value = 'Edited smoke project'
item.querySelector('select[aria-label="Aspect ratio"]').value = '9:16'
item.querySelector('input[aria-label="Duration (seconds)"]').value = '45'
item.querySelector('textarea[placeholder="Script or brief"]').value = 'New script.'

const saveButton = Array.from(item.querySelectorAll('button')).find((button) =>
  button.textContent.trim() === 'Save',
)
assert.ok(saveButton, 'save button renders')
saveButton.click()
await flush(12)

const patchCall = fetchCalls.find(
  (call) => call.url === '/api/video-projects/vp-smoke' && call.method === 'PATCH',
)
assert.ok(patchCall, 'save patches the project')
assert.deepEqual(patchCall.body, {
  title: 'Edited smoke project',
  aspectRatio: '9:16',
  width: 1080,
  height: 1920,
  durationSeconds: 45,
  script: 'New script.',
})
assert.equal('scenes' in patchCall.body, false, 'save does not send scenes')
assert.equal('media' in patchCall.body, false, 'save does not send media')
assert.ok(
  Array.from(document.querySelectorAll('.video-project-item input[placeholder="Project title"]'))
    .some((input) => input.value === 'Edited smoke project'),
  'edited title renders after reload',
)

// Export the OpenReel JSON.
const exportItem = document.querySelector('.video-project-item')
const exportButton = Array.from(exportItem.querySelectorAll('button')).find((button) =>
  button.textContent.includes('Export OpenReel'),
)
assert.ok(exportButton, 'export button renders')
exportButton.click()
await flush(12)

assert.ok(
  fetchCalls.some((call) => call.url === '/api/video-projects/vp-smoke/openreel'),
  'export requests OpenReel JSON',
)
assert.ok(createdObjectUrls.length > 0, 'export creates a downloadable blob')

console.log('video projects smoke checks passed')
