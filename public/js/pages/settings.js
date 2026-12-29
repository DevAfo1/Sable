// Settings: profile, appearance and model preferences, password, usage and account deletion.
import { api } from '../api.js'
import { store, setUser, ensureModels, ensurePreferences } from '../store.js'
import {
  h, icon, toast, applyTheme, openModal, formatNumber, formatDate, initials,
} from '../ui.js'
import { workspaceShell } from '../shell.js'

function feedback(kind) {
  const el = h('div', { class: kind === 'success' ? 'form-success' : 'form-error', role: kind === 'success' ? 'status' : 'alert', hidden: true })
  return {
    el,
    show(message) {
      el.replaceChildren(icon(kind === 'success' ? 'check' : 'alert', 17), h('span', null, message))
      el.hidden = false
    },
    hide() {
      el.hidden = true
      el.replaceChildren()
    },
  }
}

function setBusy(button, busy, idleChildren, busyLabel) {
  button.disabled = busy
  button.replaceChildren(...(busy ? [busyLabel] : idleChildren))
}

function sectionHead(id, title, sub) {
  return [
    h('h2', { id }, title),
    h('p', { class: 'card-sub', style: { marginTop: '6px' } }, sub),
  ]
}

export async function settingsPage() {
  const [modelsData, prefs, overviewData] = await Promise.all([
    ensureModels(),
    ensurePreferences(),
    api('/api/overview'),
  ])
  const models = modelsData.models || []
  const overview = overviewData.overview || {}
  let workspaceEl = null

  /* -------------------------------- Profile ------------------------------- */

  const nameInput = h('input', {
    class: 'input', id: 'settings-name', name: 'name', type: 'text', autocomplete: 'name', maxlength: '60', required: true,
    value: store.user?.displayName || '',
  })
  const emailInput = h('input', {
    class: 'input', id: 'settings-email', name: 'email', type: 'email', value: store.user?.email || '',
    readonly: true, 'aria-describedby': 'settings-email-hint', autocomplete: 'email',
  })
  const profileError = feedback('error')
  const profileSuccess = feedback('success')
  const profileButton = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Save profile')

  function syncSidebarUser() {
    const user = store.user
    if (!workspaceEl || !user) return
    const nameEl = workspaceEl.querySelector('.user-name')
    const mailEl = workspaceEl.querySelector('.user-mail')
    const avatarEl = workspaceEl.querySelector('.avatar')
    if (nameEl) nameEl.textContent = user.displayName
    if (mailEl) mailEl.textContent = user.email
    if (avatarEl) avatarEl.textContent = initials(user.displayName)
  }

  const profileForm = h('form', { novalidate: true, onSubmit: handleProfile },
    profileError.el,
    profileSuccess.el,
    h('div', { class: 'form-row' },
      h('div', { class: 'field' },
        h('label', { for: 'settings-name' }, 'Display name'),
        nameInput,
        h('span', { class: 'hint' }, 'Shown on your messages and in the sidebar.'),
      ),
      h('div', { class: 'field' },
        h('label', { for: 'settings-email' }, 'Email address'),
        emailInput,
        h('span', { class: 'hint', id: 'settings-email-hint' }, 'Used to sign in. Changing your email is not available yet.'),
      ),
    ),
    h('div', { class: 'setting-actions', style: { marginTop: '2px' } }, profileButton),
  )

  async function handleProfile(event) {
    event.preventDefault()
    profileError.hide()
    profileSuccess.hide()
    const displayName = nameInput.value.replace(/\s+/g, ' ').trim()
    if (!displayName) {
      profileError.show('Enter a display name between 1 and 60 characters.')
      nameInput.focus()
      return
    }
    setBusy(profileButton, true, ['Save profile'], 'Saving…')
    try {
      const data = await api('/api/auth/profile', { method: 'PATCH', body: { displayName } })
      setUser({ ...store.user, ...data.user, displayName: data.user?.displayName || displayName })
      nameInput.value = store.user.displayName
      syncSidebarUser()
      profileSuccess.show('Profile updated.')
      toast('Profile updated.', 'success')
    } catch (error) {
      profileError.show(error.message || 'Your profile could not be saved. Try again.')
    } finally {
      setBusy(profileButton, false, ['Save profile'], 'Saving…')
    }
  }

  /* ------------------------------ Preferences ----------------------------- */

  const themeChoices = [
    ['system', 'System', 'monitor'],
    ['light', 'Light', 'sun'],
    ['dark', 'Dark', 'moon'],
  ]
  const effectiveTheme = (() => {
    const current = document.documentElement.dataset.themePref
    return ['light', 'dark', 'system'].includes(current) ? current : (prefs.theme || 'system')
  })()
  let chosenTheme = effectiveTheme
  const themeRadios = themeChoices.map(([value, label, iconName]) => {
    const input = h('input', {
      type: 'radio', name: 'settings-theme', value, checked: effectiveTheme === value,
      onChange: () => {
        chosenTheme = value
        applyTheme(value)
        prefsSuccess.hide()
      },
    })
    return h('label', { class: 'radio-pill' }, input, icon(iconName, 15), label)
  })

  const savedDefault = prefs.defaultModel || 'auto'
  const defaultUsable = savedDefault === 'auto' || models.some((model) => model.id === savedDefault && model.available)
  const defaultModelSelect = h('select', { class: 'input select', id: 'settings-default-model', name: 'defaultModel' },
    h('option', { value: 'auto', selected: defaultUsable && savedDefault === 'auto' }, 'Auto — first connected provider, with failover'),
    ...models.map((model) => h('option', {
      value: model.id,
      disabled: !model.available,
      selected: defaultUsable && savedDefault === model.id,
    }, `${model.label} · ${model.available ? 'Ready' : `needs ${model.requirement}`}`)),
  )

  const instructionsInput = h('textarea', {
    class: 'input textarea', id: 'settings-instructions', name: 'personalInstructions', maxlength: '2000', rows: '4',
    placeholder: 'For example: I prefer concise answers with a short rationale. I write in British English.',
    'aria-describedby': 'settings-instructions-hint',
  }, prefs.personalInstructions || '')
  const instructionsCounter = h('span', { class: 'hint', style: { marginLeft: 'auto' } }, `${(prefs.personalInstructions || '').length} / 2,000`)
  instructionsInput.addEventListener('input', () => {
    instructionsCounter.textContent = `${instructionsInput.value.length} / 2,000`
  })

  const useInstructions = h('input', {
    type: 'checkbox', id: 'settings-use-instructions', name: 'usePersonalInstructions',
    checked: !!prefs.usePersonalInstructions,
  })
  const prefsError = feedback('error')
  const prefsSuccess = feedback('success')
  const prefsButton = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Save preferences')

  const prefsForm = h('form', { novalidate: true, onSubmit: handlePreferences },
    prefsError.el,
    prefsSuccess.el,
    h('div', { class: 'field' },
      h('span', { class: 'label', id: 'theme-label' }, 'Appearance'),
      h('div', { class: 'radio-row', role: 'radiogroup', 'aria-labelledby': 'theme-label' }, ...themeRadios),
      h('span', { class: 'hint', id: 'theme-hint' }, 'Applies immediately on this device and is saved with your preferences.'),
    ),
    h('div', { class: 'field' },
      h('label', { for: 'settings-default-model' }, 'Default model for new conversations'),
      defaultModelSelect,
      h('span', { class: 'hint' }, 'You can still switch models inside any conversation. Unready models are listed but cannot be chosen.'),
    ),
    h('div', { class: 'field' },
      h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '8px' } },
        h('label', { for: 'settings-instructions' }, 'Personal instructions (optional)'),
        instructionsCounter,
      ),
      instructionsInput,
      h('span', { class: 'hint', id: 'settings-instructions-hint' }, 'A short note about how you like replies. It is stored with your account and only included in model requests when the switch below is on.'),
    ),
    h('label', { class: 'check', for: 'settings-use-instructions', style: { marginBottom: '4px' } },
      useInstructions,
      h('span', null, 'Send my personal instructions with each conversation'),
    ),
    h('div', { class: 'setting-actions' }, prefsButton),
  )

  async function handlePreferences(event) {
    event.preventDefault()
    prefsError.hide()
    prefsSuccess.hide()
    const personalInstructions = instructionsInput.value.trim()
    if (personalInstructions.length > 2000) {
      prefsError.show('Personal instructions must be 2,000 characters or fewer.')
      instructionsInput.focus()
      return
    }
    setBusy(prefsButton, true, ['Save preferences'], 'Saving…')
    try {
      const data = await api('/api/preferences', {
        method: 'PATCH',
        body: {
          theme: chosenTheme,
          defaultModel: defaultModelSelect.value,
          personalInstructions,
          usePersonalInstructions: useInstructions.checked,
        },
      })
      store.preferences = data.preferences
      instructionsInput.value = data.preferences.personalInstructions
      instructionsCounter.textContent = `${instructionsInput.value.length} / 2,000`
      applyTheme(data.preferences.theme)
      chosenTheme = data.preferences.theme
      prefsSuccess.show('Preferences saved.')
      toast('Preferences saved.', 'success')
    } catch (error) {
      prefsError.show(error.message || 'Your preferences could not be saved. Try again.')
    } finally {
      setBusy(prefsButton, false, ['Save preferences'], 'Saving…')
    }
  }

  /* -------------------------------- Security ------------------------------ */

  const currentPw = h('input', {
    class: 'input', id: 'settings-current-password', name: 'currentPassword', type: 'password',
    autocomplete: 'current-password', required: true, placeholder: 'Your current password',
  })
  const newPw = h('input', {
    class: 'input', id: 'settings-new-password', name: 'newPassword', type: 'password',
    autocomplete: 'new-password', required: true, minlength: '10', maxlength: '200', placeholder: 'At least 10 characters',
    'aria-describedby': 'settings-new-password-hint',
  })
  const confirmPw = h('input', {
    class: 'input', id: 'settings-confirm-password', name: 'confirmPassword', type: 'password',
    autocomplete: 'new-password', required: true, placeholder: 'Repeat the new password',
  })
  const passwordError = feedback('error')
  const passwordSuccess = feedback('success')
  const passwordButton = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Update password')

  const passwordForm = h('form', { novalidate: true, onSubmit: handlePassword },
    passwordError.el,
    passwordSuccess.el,
    h('div', { class: 'field' },
      h('label', { for: 'settings-current-password' }, 'Current password'),
      currentPw,
    ),
    h('div', { class: 'form-row' },
      h('div', { class: 'field' },
        h('label', { for: 'settings-new-password' }, 'New password'),
        newPw,
        h('span', { class: 'hint', id: 'settings-new-password-hint' }, 'At least 10 characters. A three-word passphrase works well.'),
      ),
      h('div', { class: 'field' },
        h('label', { for: 'settings-confirm-password' }, 'Confirm new password'),
        confirmPw,
      ),
    ),
    h('div', { class: 'setting-actions', style: { marginTop: '2px' } }, passwordButton),
  )

  async function handlePassword(event) {
    event.preventDefault()
    passwordError.hide()
    passwordSuccess.hide()
    if (!currentPw.value) {
      passwordError.show('Enter your current password.')
      currentPw.focus()
      return
    }
    if (newPw.value.length < 10) {
      passwordError.show('Use a new password of at least 10 characters.')
      newPw.focus()
      return
    }
    if (newPw.value !== confirmPw.value) {
      passwordError.show('The new password and its confirmation do not match.')
      confirmPw.focus()
      return
    }
    if (newPw.value === currentPw.value) {
      passwordError.show('Choose a password you have not used here before.')
      newPw.focus()
      return
    }
    setBusy(passwordButton, true, ['Update password'], 'Updating…')
    try {
      const data = await api('/api/auth/password', {
        method: 'POST',
        body: { currentPassword: currentPw.value, newPassword: newPw.value },
      })
      currentPw.value = ''
      newPw.value = ''
      confirmPw.value = ''
      passwordSuccess.show(data.message || 'Password updated. Other devices have been signed out.')
      toast('Password updated.', 'success')
    } catch (error) {
      passwordError.show(error.message || 'Your password could not be changed. Try again.')
    } finally {
      setBusy(passwordButton, false, ['Update password'], 'Updating…')
    }
  }

  /* --------------------------------- Usage -------------------------------- */

  const stat = (value, label) => h('div', { class: 'stat' },
    h('strong', null, formatNumber(value)),
    h('span', null, label),
  )

  const usageCard = h('section', { class: 'card', 'aria-labelledby': 'settings-usage' },
    ...sectionHead('settings-usage', 'Usage', 'A simple count of what is stored in your workspace. Sable does not meter or bill you — your provider bills you directly.'),
    h('div', { class: 'stats-row' },
      stat(overview.projects, 'Active projects'),
      stat(overview.conversations, 'Conversations'),
      stat(overview.assistantMessages, 'AI replies'),
      stat(overview.providerCalls, 'Provider calls'),
    ),
    h('p', { class: 'card-sub', style: { marginTop: '12px', fontSize: '13px' } },
      `Roughly ${formatNumber(overview.estimatedTokens)} tokens processed across all requests, estimated from request and reply characters. Member since ${formatDate(store.user?.createdAt)}.`,
    ),
  )

  /* ------------------------------ Delete account --------------------------- */

  function openDeleteDialog() {
    const accountEmail = store.user?.email || 'your email address'
    const password = h('input', {
      class: 'input', id: 'delete-account-password', name: 'password', type: 'password',
      autocomplete: 'current-password', required: true, placeholder: 'Enter your password to confirm',
    })
    const error = feedback('error')
    const cancel = h('button', { type: 'button', class: 'btn btn-secondary' }, 'Keep my account')
    const confirm = h('button', { type: 'button', class: 'btn btn-danger' }, icon('mail', 16), 'Email me a confirmation link')
    let busy = false

    async function submit() {
      if (busy) return
      error.hide()
      if (!password.value) {
        error.show('Enter your password to request the deletion link.')
        password.focus()
        return
      }
      busy = true
      confirm.disabled = true
      confirm.replaceChildren('Sending the link…')
      try {
        await api('/api/auth/account/delete-request', { method: 'POST', body: { password: password.value } })
        modal.close()
        toast(`Confirmation link sent to ${accountEmail}. Nothing is deleted until you open it.`, 'success', { duration: 7000 })
      } catch (failure) {
        busy = false
        confirm.disabled = false
        confirm.replaceChildren(icon('mail', 16), 'Email me a confirmation link')
        error.show(failure.message || 'The confirmation email could not be sent. Try again.')
        password.select()
      }
    }

    const content = h('form', { onSubmit: (event) => { event.preventDefault(); submit() } },
      error.el,
      h('p', { class: 'modal-text' }, 'Deleting permanently removes your account and everything tied to it:'),
      h('ul', { class: 'check-list', style: { marginTop: '10px', gap: '8px', fontSize: '14px' } },
        h('li', null, icon('x', 15), h('span', null, 'Your profile, email and password')),
        h('li', null, icon('x', 15), h('span', null, 'Every project, conversation, message and attachment text')),
        h('li', null, icon('x', 15), h('span', null, 'Bookmarks, tags and references between messages')),
        h('li', null, icon('x', 15), h('span', null, 'Preferences, usage records, sessions and audit entries')),
      ),
      h('p', { class: 'modal-text', style: { marginTop: '12px' } }, 'We will email a one-time confirmation link to ', h('strong', null, accountEmail), '. Open it within 30 minutes and press the delete button there. Everything in that list is then erased in one step, including conversations you archived or deleted recently. There is no undo and no recovery link.'),
      h('div', { class: 'field', style: { marginTop: '16px', marginBottom: 0 } },
        h('label', { for: 'delete-account-password' }, 'Confirm with your password'),
        password,
      ),
      h('button', { type: 'submit', hidden: true, tabindex: '-1', 'aria-hidden': 'true' }, 'Send the link'),
    )

    const modal = openModal({ title: 'Delete your account?', content, footer: [cancel, confirm] })
    cancel.addEventListener('click', () => modal.close())
    confirm.addEventListener('click', submit)
  }

  /* -------------------------------- Assemble ------------------------------- */

  const page = h('div', { class: 'page' },
    h('div', { class: 'page-inner' },
      h('div', { class: 'page-head' },
        h('div', null,
          h('h1', null, 'Settings'),
          h('p', null, 'Your profile, how Sable behaves, your password, and the data tied to your account.'),
        ),
      ),
      h('div', { class: 'settings-stack' },
        h('section', { class: 'card', 'aria-labelledby': 'settings-profile' },
          ...sectionHead('settings-profile', 'Profile', 'The name shown beside your messages and the email you sign in with.'),
          h('div', { style: { marginTop: '16px' } }, profileForm),
        ),

        h('section', { class: 'card', 'aria-labelledby': 'settings-preferences' },
          ...sectionHead('settings-preferences', 'Preferences', 'Appearance, the default model for new chats, and optional standing instructions.'),
          h('div', { style: { marginTop: '16px' } }, prefsForm),
        ),

        h('section', { class: 'card', 'aria-labelledby': 'settings-security' },
          ...sectionHead('settings-security', 'Password', 'Changing your password signs out every other device. This device stays signed in.'),
          h('div', { style: { marginTop: '16px' } }, passwordForm),
        ),

        usageCard,

        h('section', { class: 'card danger-zone', 'aria-labelledby': 'settings-danger' },
          ...sectionHead('settings-danger', 'Delete account', 'Remove your account and every piece of data attached to it. We email you a link to confirm first; once confirmed, it cannot be undone.'),
          h('div', { class: 'danger-actions' },
            h('button', { type: 'button', class: 'btn btn-outline-danger', onClick: openDeleteDialog }, icon('trash', 16), 'Delete account'),
          ),
        ),
      ),
    ),
  )

  workspaceEl = await workspaceShell({
    active: 'settings',
    title: 'Settings',
    sub: 'Account and workspace',
    children: page,
  })
  return workspaceEl
}
