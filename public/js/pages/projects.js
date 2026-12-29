// Projects: group related conversations into calm, durable workspaces.
import { api, ApiError } from '../api.js'
import { h, icon, toast, relativeTime, formatDate, openModal, confirmDialog } from '../ui.js'
import { workspaceShell } from '../shell.js'
import { navigate } from '../router.js'

/* ------------------------------- Shared bits ------------------------------ */

function showError(el, message) {
  if (!el) return
  el.replaceChildren(icon('alert', 17), h('span', null, message))
  el.hidden = false
}

function hideError(el) {
  if (!el) return
  el.hidden = true
  el.replaceChildren()
}

async function duplicateProject(project, { open = true } = {}) {
  try {
    const data = await api(`/api/projects/${encodeURIComponent(project.id)}/duplicate`, { method: 'POST' })
    const copied = data.copiedConversations || 0
    toast(`Duplicated “${project.name}” with ${copied} conversation${copied === 1 ? '' : 's'}.`, 'success')
    if (open) navigate(`/app/projects/${data.project.id}`)
    return data.project
  } catch (error) {
    toast(error.message || 'The project could not be duplicated.', 'error')
    return null
  }
}

async function setProjectStatus(project, status) {
  try {
    await api(`/api/projects/${encodeURIComponent(project.id)}`, { method: 'PATCH', body: { status } })
    toast(status === 'archived' ? 'Project archived. You can restore it any time.' : 'Project restored.', 'success')
    return true
  } catch (error) {
    toast(error.message || 'The project could not be updated.', 'error')
    return false
  }
}

async function deleteProject(project, { fromDetail = false } = {}) {
  const linked = project.conversationCount
  const message = linked
    ? `“${project.name}” will be deleted permanently. Its ${linked} linked conversation${linked === 1 ? '' : 's'} will stay in your workspace, but will no longer belong to a project.`
    : `“${project.name}” will be deleted permanently. This cannot be undone.`
  const ok = await confirmDialog({
    title: 'Delete this project?',
    message,
    confirmLabel: 'Delete project',
    danger: true,
  })
  if (!ok) return false
  try {
    await api(`/api/projects/${encodeURIComponent(project.id)}`, { method: 'DELETE' })
    toast('Project deleted.', 'success')
    if (fromDetail) navigate('/app/projects', { replace: true })
    return true
  } catch (error) {
    toast(error.message || 'The project could not be deleted.', 'error')
    return false
  }
}

function createProjectDialog() {
  const name = h('input', {
    class: 'input', id: 'project-name', name: 'name', type: 'text', maxlength: '80', required: true,
    autocomplete: 'off', placeholder: 'For example: Launch plan',
  })
  const counter = h('span', { class: 'hint', style: { marginLeft: 'auto' } }, '0 / 600')
  const description = h('textarea', {
    class: 'input textarea', id: 'project-description', name: 'description', maxlength: '600', rows: '4',
    placeholder: 'What is this project for? A sentence or two is plenty.',
  })
  description.addEventListener('input', () => { counter.textContent = `${description.value.length} / 600` })
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true })

  const cancel = h('button', { type: 'button', class: 'btn btn-secondary' }, 'Cancel')
  const create = h('button', { type: 'button', class: 'btn btn-primary' }, icon('plus', 16), 'Create project')

  let busy = false
  async function submit() {
    if (busy) return
    hideError(error)
    const trimmed = name.value.replace(/\s+/g, ' ').trim()
    if (!trimmed) {
      showError(error, 'Give the project a name (up to 80 characters).')
      name.focus()
      return
    }
    busy = true
    create.disabled = true
    create.replaceChildren('Creating…')
    try {
      const data = await api('/api/projects', {
        method: 'POST',
        body: { name: trimmed, description: description.value },
      })
      modal.close()
      toast('Project created.', 'success')
      navigate(`/app/projects/${data.project.id}`)
    } catch (failure) {
      busy = false
      create.disabled = false
      create.replaceChildren(icon('plus', 16), 'Create project')
      showError(error, failure.message || 'The project could not be created. Try again.')
    }
  }

  const modal = openModal({
    title: 'New project',
    content: h('form', { novalidate: true, onSubmit: (event) => { event.preventDefault(); submit() } },
      error,
      h('div', { class: 'field' }, h('label', { for: 'project-name' }, 'Name'), name),
      h('div', { class: 'field' },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '8px' } }, h('label', { for: 'project-description' }, 'Description (optional)'), counter),
        description,
      ),
      h('button', { type: 'submit', hidden: true, tabindex: '-1', 'aria-hidden': 'true' }, 'Create'),
    ),
    footer: [cancel, create],
  })
  cancel.addEventListener('click', () => modal.close())
  create.addEventListener('click', submit)
  return modal
}

function emptyState({ archived = false } = {}) {
  return h('div', { class: 'empty-state' },
    h('span', { class: 'empty-mark' }, icon(archived ? 'archive' : 'folder', 24)),
    h('h3', null, archived ? 'Nothing archived.' : 'No projects yet.'),
    h('p', null, archived
      ? 'Archived projects will wait here. Archiving keeps a project and its links intact while clearing it out of your active list.'
      : 'Projects gather related conversations around one goal — a launch, a client, a book, a move. Create your first one and start a chat inside it.'),
    archived ? null : h('button', { type: 'button', class: 'btn btn-primary', onClick: () => createProjectDialog() }, icon('plus', 17), 'Create a project'),
  )
}

function projectCard(project, { onChanged } = {}) {
  const archived = project.status === 'archived'
  const count = project.conversationCount || 0
  const titleId = `project-title-${project.id}`

  return h('article', { class: 'project-card', 'aria-labelledby': titleId },
    h('div', { class: 'project-card-top' },
      h('span', { class: 'project-glyph' }, icon('folder', 18)),
      archived ? h('span', { class: 'badge' }, icon('archive', 12), 'Archived') : null,
    ),
    h('h3', { class: 'project-name', id: titleId },
      h('a', { href: `/app/projects/${project.id}`, 'data-link': '' }, project.name),
    ),
    h('p', { class: `project-desc${project.description ? '' : ' empty'}` }, project.description || 'No description yet.'),
    h('div', { class: 'project-meta' },
      h('span', null, icon('chat', 13), `${count} conversation${count === 1 ? '' : 's'}`),
      h('span', null, icon('clock', 13), `Updated ${relativeTime(project.updatedAt)}`),
    ),
    h('div', { class: 'project-actions' },
      h('a', { class: 'btn btn-ghost', href: `/app/projects/${project.id}`, 'data-link': '' }, icon('arrowright', 14), 'Open'),
      h('button', { type: 'button', class: 'btn btn-ghost', onClick: async () => { if (await duplicateProject(project)) onChanged?.() } }, icon('copy', 14), 'Duplicate'),
      h('button', {
        type: 'button', class: 'btn btn-ghost',
        onClick: async () => {
          if (await setProjectStatus(project, archived ? 'active' : 'archived')) onChanged?.()
        },
      }, icon(archived ? 'refresh' : 'archive', 14), archived ? 'Restore' : 'Archive'),
      h('button', {
        type: 'button', class: 'btn btn-ghost', style: { color: 'var(--danger)' },
        'aria-label': `Delete ${project.name}`,
        onClick: async () => { if (await deleteProject(project)) onChanged?.() },
      }, icon('trash', 14), 'Delete'),
    ),
  )
}

/* ------------------------------ Projects list ----------------------------- */

export async function projectsPage() {
  const data = await api('/api/projects')
  const all = data.projects || []
  const active = all.filter((project) => project.status === 'active')
  const archived = all.filter((project) => project.status === 'archived')
  const refresh = () => navigate('/app/projects', { replace: true })

  const page = h('div', { class: 'page' },
    h('div', { class: 'page-inner' },
      h('div', { class: 'page-head' },
        h('div', null,
          h('h1', null, 'Projects'),
          h('p', null, 'Give related conversations a shared home. Projects are private to your account and can be archived, duplicated or removed whenever you like.'),
        ),
        h('div', { class: 'head-actions' },
          h('button', { type: 'button', class: 'btn btn-primary', onClick: () => createProjectDialog() }, icon('plus', 17), 'New project'),
        ),
      ),

      !all.length
        ? emptyState()
        : h('div', { class: 'stack' },
          h('section', { 'aria-label': 'Active projects' },
            active.length
              ? h('div', { class: 'project-grid' }, ...active.map((project) => projectCard(project, { onChanged: refresh })))
              : h('div', { class: 'empty-state' },
                h('span', { class: 'empty-mark' }, icon('folder', 24)),
                h('h3', null, 'No active projects.'),
                h('p', null, 'Everything here is archived. Restore one below, or start something new.'),
                h('button', { type: 'button', class: 'btn btn-primary', onClick: () => createProjectDialog() }, icon('plus', 17), 'New project'),
              ),
          ),
          archived.length
            ? h('section', { 'aria-label': 'Archived projects' },
              h('h2', { class: 'section-label' }, `Archived · ${archived.length}`),
              h('div', { class: 'project-grid' }, ...archived.map((project) => projectCard(project, { onChanged: refresh }))),
            )
            : null,
        ),
    ),
  )

  return workspaceShell({
    active: 'projects',
    title: 'Projects',
    sub: `${all.length} total`,
    children: page,
  })
}

/* ----------------------------- Project detail ----------------------------- */

function missingProject(id) {
  return h('div', { class: 'page' },
    h('div', { class: 'page-inner narrow' },
      h('div', { class: 'error-state' },
        h('span', { class: 'empty-mark' }, icon('alert', 24)),
        h('h1', null, 'Project not found'),
        h('p', null, 'It may have been deleted, or the link is incomplete. Nothing else in your workspace was affected.'),
        h('div', { class: 'hero-actions', style: { justifyContent: 'center' } },
          h('a', { class: 'btn btn-primary', href: '/app/projects', 'data-link': '' }, 'Back to projects'),
          h('a', { class: 'btn btn-secondary', href: '/app/buffy', 'data-link': '' }, 'Open Buffy'),
        ),
      ),
      h('span', { class: 'sr-only' }, `Missing project ${id}`),
    ),
  )
}

export async function projectDetailPage({ id }) {
  let data
  try {
    data = await api(`/api/projects/${encodeURIComponent(id)}`)
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return workspaceShell({ active: 'projects', title: 'Project not found', children: missingProject(id) })
    }
    throw error
  }

  let project = data.project
  let conversations = data.conversations || []

  /* Header */
  const statusBadge = h('span', { class: `badge ${project.status === 'active' ? 'badge-ok' : ''}` },
    icon(project.status === 'active' ? 'folder' : 'archive', 12),
    project.status === 'active' ? 'Active' : 'Archived',
  )
  const countBadge = h('span', { class: 'badge' }, icon('chat', 12), `${conversations.length} conversation${conversations.length === 1 ? '' : 's'}`)
  const createdBadge = h('span', { class: 'badge' }, icon('clock', 12), `Created ${formatDate(project.createdAt)}`)

  /* Edit form */
  const nameInput = h('input', { class: 'input', id: 'detail-name', type: 'text', maxlength: '80', required: true, value: project.name, autocomplete: 'off' })
  const descCounter = h('span', { class: 'hint', style: { marginLeft: 'auto' } }, `${(project.description || '').length} / 600`)
  const descInput = h('textarea', { class: 'input textarea', id: 'detail-description', maxlength: '600', rows: '4', placeholder: 'What is this project for?' }, project.description || '')
  descInput.addEventListener('input', () => { descCounter.textContent = `${descInput.value.length} / 600` })
  const statusSelect = h('select', { class: 'input select', id: 'detail-status' },
    h('option', { value: 'active', selected: project.status === 'active' }, 'Active'),
    h('option', { value: 'archived', selected: project.status === 'archived' }, 'Archived'),
  )
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Save changes')
  const resetBtn = h('button', { type: 'button', class: 'btn btn-secondary' }, 'Reset')
  const editFeedback = h('div', { class: 'form-error', role: 'alert', hidden: true })
  const editSuccess = h('div', { class: 'form-success', role: 'status', hidden: true })

  function fillForm() {
    nameInput.value = project.name
    descInput.value = project.description || ''
    descCounter.textContent = `${(project.description || '').length} / 600`
    statusSelect.value = project.status
  }

  resetBtn.addEventListener('click', () => { fillForm(); hideError(editFeedback); editSuccess.hidden = true })

  const editForm = h('form', { novalidate: true, onSubmit: handleSave },
    editFeedback,
    editSuccess,
    h('div', { class: 'field' }, h('label', { for: 'detail-name' }, 'Project name'), nameInput),
    h('div', { class: 'field' },
      h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '8px' } }, h('label', { for: 'detail-description' }, 'Description'), descCounter),
      descInput,
    ),
    h('div', { class: 'field' }, h('label', { for: 'detail-status' }, 'Status'), statusSelect,
      h('span', { class: 'hint' }, 'Archived projects stay intact and can be restored at any time.'),
    ),
    h('div', { class: 'setting-actions', style: { marginTop: '4px' } }, saveBtn, resetBtn),
  )

  async function handleSave(event) {
    event.preventDefault()
    hideError(editFeedback)
    editSuccess.hidden = true
    const name = nameInput.value.replace(/\s+/g, ' ').trim()
    if (!name) {
      showError(editFeedback, 'Give the project a name (up to 80 characters).')
      nameInput.focus()
      return
    }
    saveBtn.disabled = true
    resetBtn.disabled = true
    saveBtn.textContent = 'Saving…'
    try {
      const result = await api(`/api/projects/${encodeURIComponent(project.id)}`, {
        method: 'PATCH',
        body: { name, description: descInput.value, status: statusSelect.value },
      })
      project = { ...project, ...result.project, conversationCount: project.conversationCount }
      heading.textContent = project.name
      statusBadge.className = `badge ${project.status === 'active' ? 'badge-ok' : ''}`
      statusBadge.replaceChildren(icon(project.status === 'active' ? 'folder' : 'archive', 12), project.status === 'active' ? 'Active' : 'Archived')
      archiveButton.replaceChildren(icon(project.status === 'active' ? 'archive' : 'refresh', 16), project.status === 'active' ? 'Archive project' : 'Restore project')
      fillForm()
      editSuccess.replaceChildren(icon('check', 17), h('span', null, 'Project saved.'))
      editSuccess.hidden = false
      toast('Project saved.', 'success')
    } catch (error) {
      showError(editFeedback, error.message || 'The project could not be saved. Try again.')
    } finally {
      saveBtn.disabled = false
      resetBtn.disabled = false
      saveBtn.textContent = 'Save changes'
    }
  }

  /* Danger zone actions */
  const archiveButton = h('button', { type: 'button', class: 'btn btn-secondary', onClick: handleArchive },
    icon(project.status === 'active' ? 'archive' : 'refresh', 16),
    project.status === 'active' ? 'Archive project' : 'Restore project',
  )
  const deleteButton = h('button', { type: 'button', class: 'btn btn-danger', onClick: handleDelete }, icon('trash', 16), 'Delete project')
  const duplicateButton = h('button', { type: 'button', class: 'btn btn-secondary', onClick: handleDuplicate }, icon('copy', 16), 'Duplicate project')

  async function handleArchive() {
    archiveButton.disabled = true
    const nextStatus = project.status === 'active' ? 'archived' : 'active'
    const ok = await setProjectStatus(project, nextStatus)
    if (ok) {
      project.status = nextStatus
      statusBadge.className = `badge ${project.status === 'active' ? 'badge-ok' : ''}`
      statusBadge.replaceChildren(icon(project.status === 'active' ? 'folder' : 'archive', 12), project.status === 'active' ? 'Active' : 'Archived')
      archiveButton.replaceChildren(icon(project.status === 'active' ? 'archive' : 'refresh', 16), project.status === 'active' ? 'Archive project' : 'Restore project')
      statusSelect.value = project.status
    }
    archiveButton.disabled = false
  }

  async function handleDuplicate() {
    duplicateButton.disabled = true
    await duplicateProject(project)
    duplicateButton.disabled = false
  }

  async function handleDelete() {
    await deleteProject({ ...project, conversationCount: conversations.length }, { fromDetail: true })
  }

  /* Conversation list */
  const listEl = h('div', { class: 'row-list' })
  function renderConversations() {
    if (!conversations.length) {
      listEl.replaceChildren(h('p', { class: 'card-sub', style: { margin: '4px 0 0' } },
        'No conversations are linked to this project yet. Start one below and it will appear here automatically.',
      ))
      countBadge.replaceChildren(icon('chat', 12), '0 conversations')
      return
    }
    listEl.replaceChildren(...conversations.map((conversation) => h('a', {
      class: 'link-row', href: `/app/${conversation.surface}/${conversation.id}`, 'data-link': '',
    },
      icon(conversation.surface === 'buffy' ? 'sparkles' : conversation.surface === 'code' ? 'code' : 'chat', 17),
      h('span', { class: 'grow' },
        h('span', { class: 'title', style: { display: 'block' } }, conversation.title),
        h('span', { class: 'sub', style: { display: 'block' } },
          `${conversation.surface === 'buffy' ? 'Buffy' : conversation.surface === 'code' ? 'Sable Code' : 'Chat'} · ${conversation.messageCount || 0} message${conversation.messageCount === 1 ? '' : 's'} · Updated ${relativeTime(conversation.updatedAt)}`),
      ),
      icon('chevronright', 16),
    )))
    countBadge.replaceChildren(icon('chat', 12), `${conversations.length} conversation${conversations.length === 1 ? '' : 's'}`)
  }

  const heading = h('h1', null, project.name)

  const page = h('div', { class: 'page' },
    h('div', { class: 'page-inner' },
      h('a', { class: 'back-link', href: '/app/projects', 'data-link': '' }, '← All projects'),
      h('div', { class: 'page-head' },
        h('div', { style: { minWidth: 0 } },
          heading,
          h('p', null, project.description || 'No description yet. Add one below so future-you remembers what this project is for.'),
          h('div', { class: 'detail-stats' }, statusBadge, countBadge, createdBadge),
        ),
        h('div', { class: 'head-actions' },
          h('a', { class: 'btn btn-primary', href: `/app/buffy?project=${encodeURIComponent(project.id)}`, 'data-link': '' }, icon('sparkles', 16), 'Start with Buffy'),
          h('a', { class: 'btn btn-secondary', href: `/app/chat?project=${encodeURIComponent(project.id)}`, 'data-link': '' }, icon('chat', 16), 'Open Chat'),
        ),
      ),

      h('div', { class: 'detail-grid stack' },
        h('section', { class: 'card', 'aria-labelledby': 'conversations-heading' },
          h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px', marginBottom: '12px' } },
            h('h2', { id: 'conversations-heading' }, 'Conversations'),
            h('span', { class: 'card-sub' }, 'New chats started from this page join the project automatically.'),
          ),
          listEl,
        ),

        h('section', { class: 'card', 'aria-labelledby': 'details-heading' },
          h('h2', { id: 'details-heading' }, 'Project details'),
          h('p', { class: 'card-sub', style: { marginBottom: '16px' } }, 'Rename the project, refine its description or change its status. Changes apply as soon as you save.'),
          editForm,
        ),

        h('section', { class: 'card', 'aria-labelledby': 'manage-heading' },
          h('h2', { id: 'manage-heading' }, 'Manage project'),
          h('div', { class: 'setting-row' },
            h('div', { class: 'grow' },
              h('strong', null, 'Duplicate this project'),
              h('p', null, 'Creates an active copy with the same description and up to 20 linked conversations (first 40 messages each).'),
            ),
            duplicateButton,
          ),
        ),

        h('section', { class: 'card danger-zone', 'aria-labelledby': 'danger-heading' },
          h('h2', { id: 'danger-heading' }, 'Danger zone'),
          h('p', { class: 'card-sub' }, project.status === 'active'
            ? 'Archive the project to set it aside without losing anything, or delete it permanently.'
            : 'This project is archived. Restore it to bring it back to your active list, or delete it permanently.'),
          h('div', { class: 'danger-actions' }, archiveButton, deleteButton),
        ),
      ),
    ),
  )

  renderConversations()

  return workspaceShell({
    active: 'projects',
    title: project.name,
    sub: 'Project',
    children: page,
  })
}
