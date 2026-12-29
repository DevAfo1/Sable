// Landing pages for the two one-time email links: address confirmation and
// account-deletion confirmation. Opening the link never changes anything by
// itself — mail scanners and link previews fetch URLs automatically, so the
// token is only sent when the visitor presses the button on the page.
import { api } from '../api.js'
import { setUser, clearStore } from '../store.js'
import { h, icon, themeToggleButton, toast } from '../ui.js'

function shell(form) {
  return h('div', { class: 'auth-layout auth-solo' },
    h('div', { class: 'auth-panel' },
      h('div', { class: 'auth-panel-top' },
        h('a', { class: 'auth-back', href: '/', 'data-link': '' }, '← Back to home'),
        themeToggleButton(),
      ),
      h('div', { class: 'auth-form-wrap' }, form),
    ),
  )
}

function tokenFromUrl() {
  return new URLSearchParams(location.search).get('token') || ''
}

function notice(kind, ...children) {
  return h('div', { class: `notice ${kind === 'warn' ? 'notice-warn' : kind === 'ok' ? 'form-success' : 'notice-accent'}`, role: kind === 'warn' ? 'alert' : 'status', style: { marginBottom: '16px' } },
    icon(kind === 'ok' ? 'check' : 'alert', 17),
    h('div', null, ...children),
  )
}

function errorLine() {
  const el = h('div', { class: 'form-error', role: 'alert', hidden: true })
  return {
    el,
    show(message) {
      el.replaceChildren(icon('alert', 17), h('span', null, message))
      el.hidden = false
    },
  }
}

function focusHeading(form) {
  const heading = form.querySelector('h1')
  if (heading) { heading.setAttribute('tabindex', '-1'); heading.focus({ preventScroll: true }) }
}

function signedInElsewhere() {
  return h('p', { class: 'auth-foot' }, 'Already signed in on another device? ', h('a', { class: 'link', href: '/app/settings', 'data-link': '' }, 'Open Settings'), ' to manage your account.')
}

/* ------------------------------ Verify email ------------------------------ */

export function verifyEmailPage() {
  const token = tokenFromUrl()
  const error = errorLine()
  const button = h('button', { class: 'btn btn-primary btn-lg', type: 'button' }, 'Confirm my email', icon('arrowright', 17))
  const form = h('div', null,
    h('h1', null, 'Confirm your email.'),
    h('p', { class: 'auth-sub' }, 'One click and your workspace is ready to sign in to.'),
  )

  if (!token) {
    form.append(
      notice('warn', h('strong', null, 'This link is missing its code. '), 'Open the full link from the email, or sign in and ask for a new confirmation link.'),
      h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } },
        h('a', { class: 'btn btn-primary', href: '/login', 'data-link': '' }, 'Go to sign in'),
        h('a', { class: 'btn btn-secondary', href: '/signup', 'data-link': '' }, 'Create an account'),
      ),
    )
    return shell(form)
  }

  form.append(
    h('div', { class: 'notice notice-accent', style: { marginBottom: '18px' } },
      icon('mail', 17),
      h('div', null, 'For your safety this page does nothing until you press the button below. Link scanners and email previews cannot confirm the address for you.'),
    ),
    error.el,
    button,
    h('p', { class: 'auth-foot', style: { textAlign: 'left', marginTop: '16px' } }, 'The link works once and expires 24 hours after it was sent. If it has expired, sign in with your email and password to request a new one.'),
  )

  button.addEventListener('click', async () => {
    error.el.hidden = true
    button.disabled = true
    button.replaceChildren('Confirming…')
    try {
      const data = await api('/api/auth/verify-email', { method: 'POST', body: { token } })
      setUser(data.user)
      // Drop the spent token from the address bar and history.
      history.replaceState(null, '', location.pathname)
      form.replaceChildren(
        h('h1', null, 'You’re confirmed.'),
        notice('ok', h('strong', null, 'Email confirmed. '), 'You are signed in and your workspace is ready.'),
        h('p', { class: 'auth-sub' }, 'Buffy, Chat and Code are waiting. You can close this tab if you opened the link on another device.'),
        h('a', { class: 'btn btn-primary btn-lg', href: '/app/buffy', 'data-link': '' }, 'Open your workspace', icon('arrowright', 17)),
      )
      focusHeading(form)
      toast('Email confirmed. Welcome to Sable.', 'success')
    } catch (failure) {
      button.disabled = false
      button.replaceChildren('Try again')
      error.show(failure.message || 'This link could not be confirmed. Request a new one and try again.')
    }
  })

  return shell(form)
}

/* --------------------------- Confirm deletion ---------------------------- */

export function confirmDeletionPage() {
  const token = tokenFromUrl()
  const error = errorLine()
  const button = h('button', { class: 'btn btn-danger btn-lg', type: 'button' }, icon('trash', 16), 'Permanently delete my account')
  const form = h('div', null,
    h('h1', null, 'Delete your account?'),
    h('p', { class: 'auth-sub' }, 'This is the last step of the request you started in Settings. Nothing has been deleted yet.'),
  )

  if (!token) {
    form.append(
      notice('warn', h('strong', null, 'This link is missing its code. '), 'Open the full link from the email, or sign in and request a new deletion link from Settings.'),
      h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } },
        h('a', { class: 'btn btn-primary', href: '/login', 'data-link': '' }, 'Go to sign in'),
      ),
    )
    return shell(form)
  }

  form.append(
    h('div', { class: 'notice notice-warn', style: { marginBottom: '16px' } },
      icon('alert', 17),
      h('div', null, 'Choosing delete below is final. If you did not ask for this, close this page — your account stays exactly as it is.'),
    ),
    h('p', { class: 'modal-text' }, 'Deleting permanently erases your account and everything tied to it:'),
    h('ul', { class: 'check-list', style: { marginTop: '10px', gap: '8px', fontSize: '14px', marginBottom: '16px' } },
      h('li', null, icon('x', 15), h('span', null, 'Your profile, email and password')),
      h('li', null, icon('x', 15), h('span', null, 'Every project, conversation, message and attachment text')),
      h('li', null, icon('x', 15), h('span', null, 'Bookmarks, tags and references between messages')),
      h('li', null, icon('x', 15), h('span', null, 'Preferences, usage records, sessions and audit entries')),
    ),
    error.el,
    button,
    h('p', { class: 'auth-alt' },
      h('a', { class: 'link-accent', href: '/app/settings', 'data-link': '' }, 'Keep my account'),
      ' — go back to Settings',
    ),
    h('p', { class: 'auth-foot' }, 'The link works once and expires 30 minutes after it was sent.'),
  )

  button.addEventListener('click', async () => {
    error.el.hidden = true
    button.disabled = true
    button.replaceChildren('Deleting your account…')
    try {
      const data = await api('/api/auth/account/confirm-deletion', { method: 'POST', body: { token } })
      history.replaceState(null, '', location.pathname)
      clearStore()
      form.replaceChildren(
        h('h1', null, 'Your account is deleted.'),
        notice('ok', h('strong', null, 'Deleted. '), 'Your account and every piece of data tied to it have been erased. There is no undo and no recovery link.'),
        h('p', { class: 'auth-sub' }, 'No further email will be sent for this account. You can close this tab.'),
        h('a', { class: 'btn btn-primary btn-lg', href: '/', 'data-link': '' }, 'Back to home'),
      )
      focusHeading(form)
      toast(`Account ${data?.email || ''} deleted.`.replace(/\s+/g, ' '), 'success')
    } catch (failure) {
      button.disabled = false
      button.replaceChildren(icon('trash', 16), 'Permanently delete my account')
      error.show(failure.message || 'Your account could not be deleted. Request a new link from Settings and try again.')
      if (failure.data?.code === 'token_invalid') {
        form.insertBefore(signedInElsewhere(), form.lastElementChild)
      }
    }
  })

  return shell(form)
}
