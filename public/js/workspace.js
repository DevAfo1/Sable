import { h, icon, toast } from './ui.js'
import { api } from './api.js'

const MAX_FILE_CHARS = 100000

export function createWorkspace() {
  const root = h('section', { class: 'workspace-panel' })
  const status = h('span', { class: 'workspace-status' }, 'Loading…')
  const projectSelect = h('select', { class: 'workspace-project-select' })
  const newProjectBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-sm' }, 'New project')
  const newFileInput = h('input', { type: 'text', placeholder: 'path/to/file.js', class: 'workspace-newfile' })
  const newFileBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-sm' }, 'Add file')
  const fileList = h('ul', { class: 'workspace-file-list' })
  const editor = h('textarea', { class: 'workspace-editor', spellcheck: 'false' })
  const saveBtn = h('button', { type: 'button', class: 'btn btn-primary btn-sm' }, 'Save file')
  const runCmd = h('input', { type: 'text', value: 'node index.js', class: 'workspace-runcmd' })
  const runBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-sm' }, 'Run')
  const buildBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-sm' }, 'Build')
  const testBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-sm' }, 'Test')
  const previewBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-sm' }, 'Preview')
  const output = h('pre', { class: 'workspace-output' }, '')
  const previewFrame = h('iframe', { class: 'workspace-preview', sandbox: 'allow-scripts allow-forms allow-modals', title: 'Project preview' })

  let projects = []
  let currentProject = null
  let currentFile = null

  async function loadProjects() {
    try {
      const data = await api('/api/code/projects')
      projects = data.projects || []
      renderProjectSelect()
      if (projects.length && !currentProject) await selectProject(projects[0].id)
      status.textContent = projects.length ? 'Ready' : 'No projects yet'
    } catch (err) {
      status.textContent = err?.message || 'Could not load projects'
    }
  }

  function renderProjectSelect() {
    projectSelect.replaceChildren()
    for (const p of projects) {
      const opt = h('option', { value: p.id }, p.name)
      if (currentProject && p.id === currentProject.id) opt.selected = true
      projectSelect.appendChild(opt)
    }
    if (!projects.length) {
      const opt = h('option', { value: '' }, '— create a project —')
      projectSelect.appendChild(opt)
    }
  }

  async function selectProject(id) {
    if (!id) { currentProject = null; fileList.replaceChildren(); editor.value = ''; return }
    try {
      const data = await api(`/api/code/projects/${encodeURIComponent(id)}`)
      currentProject = data.project
      renderFiles(data.files || [])
      status.textContent = 'Ready'
    } catch (err) {
      status.textContent = err?.message || 'Could not open project'
    }
  }

  function renderFiles(files) {
    fileList.replaceChildren()
    for (const f of files) {
      const li = h('li', null,
        h('button', { type: 'button', class: 'workspace-file-btn', onClick: () => openFile(f) }, f.path))
      fileList.appendChild(li)
    }
    if (!files.length) {
      fileList.appendChild(h('li', { class: 'muted' }, 'No files yet'))
    }
  }

  async function openFile(f) {
    try {
      const data = await api(`/api/code/projects/${encodeURIComponent(currentProject.id)}/files/${encodeURIComponent(f.id)}`)
      currentFile = data.file
      editor.value = data.file.content || ''
    } catch (err) {
      toast(err?.message || 'Could not open file', 'error')
    }
  }

  async function createProject() {
    const name = prompt('Project name')?.trim()
    if (!name) return
    try {
      const data = await api('/api/code/projects', { method: 'POST', body: { name } })
      projects.unshift(data.project)
      currentProject = data.project
      renderProjectSelect()
      projectSelect.value = data.project.id
      await selectProject(data.project.id)
      toast('Project created', 'success')
    } catch (err) {
      toast(err?.message || 'Could not create project', 'error')
    }
  }

  async function addFile() {
    if (!currentProject) { toast('Create or select a project first', 'error'); return }
    const path = newFileInput.value.trim()
    if (!path) { toast('Enter a file path', 'error'); return }
    try {
      const data = await api(`/api/code/projects/${encodeURIComponent(currentProject.id)}/files`, { method: 'POST', body: { path, content: '' } })
      newFileInput.value = ''
      await selectProject(currentProject.id)
      await openFile(data.file)
      toast('File added', 'success')
    } catch (err) {
      toast(err?.message || 'Could not add file', 'error')
    }
  }

  async function saveFile() {
    if (!currentProject || !currentFile) { toast('Open a file first', 'error'); return }
    const content = editor.value
    if (content.length > MAX_FILE_CHARS) { toast('File too large', 'error'); return }
    try {
      const data = await api(`/api/code/projects/${encodeURIComponent(currentProject.id)}/files/${encodeURIComponent(currentFile.id)}`, { method: 'PUT', body: { content } })
      currentFile = data.file
      toast('Saved', 'success')
    } catch (err) {
      toast(err?.message || 'Could not save file', 'error')
    }
  }

  async function runWithTask(task, command) {
    if (!currentProject) { toast('Select a project first', 'error'); return }
    output.textContent = `${task}…`
    try {
      const data = await api('/api/code/run', { method: 'POST', body: { projectId: currentProject.id, command, task } })
      let text = ''
      if (data.buildOutput) text += `[build]\n${data.buildOutput}\n`
      if (data.testOutput) text += `[tests]\n${data.testOutput}\n`
      if (data.stdout) text += `[stdout]\n${data.stdout}\n`
      if (data.stderr) text += `[stderr]\n${data.stderr}\n`
      text += `[exit ${data.exitCode}] (${data.durationMs} ms)`
      output.textContent = text
    } catch (err) {
      const extra = err?.data
      if (extra?.code === 'not_configured') {
        output.textContent = 'Server-side execution is not set up on this deployment. Set SANDBOX_URL and SANDBOX_TOKEN to enable it.'
      } else {
        output.textContent = err?.message || 'Run failed'
      }
    }
  }

  async function runCode() { await runWithTask('run', runCmd.value) }
  async function buildCode() { await runWithTask('build', runCmd.value || 'npm run build') }
  async function testCode() { await runWithTask('test', runCmd.value || 'npm test') }

  async function previewProject() {
    if (!currentProject) { toast('Select a project first', 'error'); return }
    try {
      const data = await api(`/api/code/projects/${encodeURIComponent(currentProject.id)}/preview`)
      previewFrame.srcdoc = data.html
    } catch (err) {
      toast(err?.message || 'Could not build preview', 'error')
    }
  }

  projectSelect.addEventListener('change', (e) => selectProject(e.target.value))
  newProjectBtn.addEventListener('click', createProject)
  newFileBtn.addEventListener('click', addFile)
  saveBtn.addEventListener('click', saveFile)
  runBtn.addEventListener('click', runCode)
  buildBtn.addEventListener('click', buildCode)
  testBtn.addEventListener('click', testCode)
  previewBtn.addEventListener('click', previewProject)

  root.append(
    h('div', { class: 'workspace-head' },
      h('strong', null, 'Server workspace'),
      status,
    ),
    h('div', { class: 'workspace-row' },
      projectSelect,
      newProjectBtn,
    ),
    h('div', { class: 'workspace-row' },
      newFileInput,
      newFileBtn,
    ),
    h('div', { class: 'workspace-body' },
      fileList,
      editor,
    ),
    h('div', { class: 'workspace-row' },
      saveBtn,
      runCmd,
      runBtn,
      buildBtn,
      testBtn,
      previewBtn,
    ),
    output,
    previewFrame,
  )

  loadProjects()
  return { el: root }
}
