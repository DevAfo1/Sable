// Sign-in and registration screens.
import { api } from '../api.js'
import { setUser } from '../store.js'
import { h, frag, icon, logo, themeToggleButton, passwordStrength, toast } from '../ui.js'
import { navigate } from '../router.js'

function aside(quote, points) {
  return h('aside', { class: 'auth-aside', 'aria-hidden': 'true' },
    logo({ link: false }),
    h('div', null,
      h('p', { class: 'auth-quote' }, quote),
      h('ul', { class: 'auth-points', style: { marginTop: '28px' } },
        ...points.map((text) => h('li', null, icon('check', 17), h('span', null, text))),
      ),
    ),
    h('p', { class: 'aside-foot' }, 'Sable · Private by design · Bring your own model'),
  )
}

function authLayout({ form, quote, points }) {
  return h('div', { class: 'auth-layout' },
    h('div', { class: 'auth-panel' },
      h('div', { class: 'auth-panel-top' },
        h('a', { class: 'auth-back', href: '/', 'data-link': '' }, '← Back to home'),
        themeToggleButton(),
      ),
      h('div', { class: 'auth-form-wrap' }, form),
    ),
    aside(quote, points),
  )
}

function errorBox() {
  const box = h('div', { class: 'form-error', role: 'alert', hidden: true })
  return {
    el: box,
    show(message) {
      box.replaceChildren(icon('alert', 17), h('span', null, message))
      box.hidden = false
    },
    hide() { box.hidden = true; box.replaceChildren() },
  }
}

function safeNext() {
  const next = new URLSearchParams(location.search).get('next') || ''
  return next.startsWith('/app') && !next.startsWith('//') ? next : ''
}

function setBusy(button, busy, idleLabel, busyLabel) {
  button.disabled = busy
  button.replaceChildren(busy ? busyLabel : idleLabel)
  if (!busy && idleLabel === 'Sign in') button.appendChild(icon('arrowright', 17))
}

export function loginPage() {
  const email = h('input', { class: 'input', id: 'login-email', name: 'email', type: 'email', autocomplete: 'email', inputmode: 'email', required: true, placeholder: 'you@example.com' })
  const password = h('input', { class: 'input', id: 'login-password', name: 'password', type: 'password', autocomplete: 'current-password', required: true, placeholder: 'Your password' })
  const error = errorBox()
  const submit = h('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, 'Sign in', icon('arrowright', 17))
  const resend = h('button', { class: 'btn btn-secondary', type: 'button', hidden: true }, 'Send me a new confirmation link')
  const resendNote = h('p', { class: 'hint', role: 'status', hidden: true, style: { marginTop: '8px' } })
  const resendBox = h('div', { class: 'notice notice-warn', hidden: true, style: { flexDirection: 'column', alignItems: 'flex-start', gap: '10px', marginBottom: '14px' } },
    h('span', null, 'This address has not been confirmed yet. Open the link in the email we sent, or ask for a new one.'),
    resend,
    resendNote,
  )
  const next = safeNext()

  resend.addEventListener('click', async () => {
    if (!email.value.trim()) {
      error.show('Enter your email address first.')
      email.focus()
      return
    }
    resend.disabled = true
    resend.replaceChildren('Sending…')
    resendNote.hidden = true
    try {
      const data = await api('/api/auth/resend-verification', { method: 'POST', body: { email: email.value } })
      resendNote.textContent = data.message
      resendNote.hidden = false
      resend.replaceChildren('Send it again')
    } catch (failure) {
      resendNote.textContent = failure.message || 'We could not send the email right now. Try again in a few minutes.'
      resendNote.hidden = false
      resend.replaceChildren('Send me a new confirmation link')
    }
    resend.disabled = false
  })

  const form = h('form', { novalidate: true, onSubmit: handleSubmit },
    h('h1', null, 'Welcome back.'),
    h('p', { class: 'auth-sub' }, 'Sign in to pick up your conversations, projects and model settings.'),
    error.el,
    resendBox,
    h('div', { class: 'field' }, h('label', { for: 'login-email' }, 'Email'), email),
    h('div', { class: 'field' }, h('label', { for: 'login-password' }, 'Password'), password),
    h('p', { class: 'auth-alt', style: { marginTop: '-6px', marginBottom: '14px', textAlign: 'right' } }, h('a', { class: 'link', href: '/forgot-password', 'data-link': '' }, 'Forgot password?')),
    submit,
    h('p', { class: 'auth-alt' }, 'New to Sable? ', h('a', { class: 'link-accent', href: `/signup${next ? `?next=${encodeURIComponent(next)}` : ''}`, 'data-link': '' }, 'Create an account')),
    h('p', { class: 'auth-foot' }, 'New accounts confirm their email before signing in. Forgot your password? Use the link above to reset it by email.'),
  )

  async function handleSubmit(event) {
    event.preventDefault()
    error.hide()
    resendBox.hidden = true
    if (!email.value.trim() || !password.value) {
      error.show('Enter your email and password.')
      ;(email.value.trim() ? password : email).focus()
      return
    }
    submit.disabled = true
    submit.replaceChildren('Signing in…')
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: { email: email.value, password: password.value } })
      setUser(data.user)
      password.value = ''
      toast(`Welcome back, ${data.user.displayName.split(' ')[0]}.`, 'success')
      navigate(next || '/app/buffy', { replace: true })
    } catch (failure) {
      error.show(failure.message || 'Sign-in failed. Try again.')
      submit.disabled = false
      submit.replaceChildren('Sign in', icon('arrowright', 17))
      if (failure.data?.code === 'email_unverified') {
        resendBox.hidden = false
        resendNote.hidden = true
        resend.disabled = false
        resend.replaceChildren('Send me a new confirmation link')
        resend.focus()
      } else {
        password.select()
      }
    }
  }

  return authLayout({
    form,
    quote: 'A calm place for the thinking that comes before the work.',
    points: [
      'Streaming replies from the model provider you choose',
      'Projects that keep related threads together',
      'No analytics, no session replay, no ads — ever',
    ],
  })
}

export function signupPage() {
  const name = h('input', { class: 'input', id: 'signup-name', name: 'name', type: 'text', autocomplete: 'name', required: true, maxlength: '60', placeholder: 'Ada Lovelace' })
  const email = h('input', { class: 'input', id: 'signup-email', name: 'email', type: 'email', autocomplete: 'email', inputmode: 'email', required: true, placeholder: 'you@example.com' })
  const password = h('input', { class: 'input', id: 'signup-password', name: 'password', type: 'password', autocomplete: 'new-password', required: true, minlength: '10', maxlength: '200', placeholder: 'At least 10 characters', 'aria-describedby': 'password-help password-meter-label' })
  const meterBar = h('span')
  const meter = h('div', { class: 'meter', 'data-score': '0', 'aria-hidden': 'true' }, meterBar)
  const meterLabel = h('p', { class: 'hint', id: 'password-meter-label', style: { marginTop: '4px' } }, 'Use a passphrase of three or more words for the best mix of safety and memory.')
  const age = h('input', { type: 'checkbox', id: 'signup-age', required: true })
  const terms = h('input', { type: 'checkbox', id: 'signup-terms', required: true })
  const error = errorBox()
  const submit = h('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, 'Create account', icon('arrowright', 17))
  const next = safeNext()
  // Shown only when the server reports that no email sender is configured. The
  // form stays visible so the page still explains itself, but nothing can be submitted.
  const mailNotice = h('div', { class: 'notice notice-warn', role: 'status', hidden: true, style: { marginBottom: '16px' } },
    icon('alert', 17),
    h('div', null,
      h('strong', null, 'Email delivery is not set up on this deployment. '),
      'Creating an account needs a confirmation email, so sign-up is unavailable until the operator configures email sending.',
    ),
  )

  api('/api/auth/config').then((config) => {
    if (config?.emailConfigured !== false) return
    mailNotice.hidden = false
    submit.disabled = true
    submit.setAttribute('aria-describedby', 'signup-mail-notice')
    mailNotice.id = 'signup-mail-notice'
  }).catch(() => { /* If the check fails, the server still refuses safely on submit. */ })

  password.addEventListener('input', () => {
    const strength = passwordStrength(password.value)
    meter.dataset.score = String(strength.score)
    meterBar.style.width = `${password.value ? Math.max(12, strength.score * 25) : 0}%`
    meterLabel.textContent = password.value
      ? `${strength.label}. ${strength.score >= 3 ? 'Good to go.' : 'A longer passphrase or a few more words will make it stronger.'}`
      : 'Use a passphrase of three or more words for the best mix of safety and memory.'
  })

  const form = h('form', { novalidate: true, onSubmit: handleSubmit },
    h('h1', null, 'Create your workspace.'),
    h('p', { class: 'auth-sub' }, 'One account for Buffy, Chat, Code and every project. Free to start — you bring the model provider.'),
    mailNotice,
    error.el,
    h('div', { class: 'field' }, h('label', { for: 'signup-name' }, 'Your name'), name),
    h('div', { class: 'field' }, h('label', { for: 'signup-email' }, 'Email'), email),
    h('div', { class: 'field' },
      h('label', { for: 'signup-password' }, 'Password'),
      password, meter, meterLabel,
    ),
    h('div', { class: 'field', style: { gap: '10px' } },
      h('label', { class: 'check', for: 'signup-age' }, age, h('span', null, 'I confirm that I am at least 13 years old.')),
      h('label', { class: 'check', for: 'signup-terms' }, terms, h('span', null, 'I agree to the ', h('a', { class: 'link', href: '/terms-of-service', target: '_blank', rel: 'noopener' }, 'Terms of Service'), ' and ', h('a', { class: 'link', href: '/privacy-policy', target: '_blank', rel: 'noopener' }, 'Privacy Policy'), '.')),
    ),
    submit,
    h('p', { class: 'auth-alt' }, 'Already have an account? ', h('a', { class: 'link-accent', href: `/login${next ? `?next=${encodeURIComponent(next)}` : ''}`, 'data-link': '' }, 'Sign in')),
    h('p', { class: 'auth-foot' }, 'We only ask for your name, email and a password. No credit card, no tracking.'),
  )

  // After a successful sign-up the reply is deliberately the same whether the
  // address was new or already had an account, so the only next step we can
  // honestly show is "check your inbox".
  function showPending(message, emailAddress) {
    const resend = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Send me a new link')
    const resendNote = h('p', { class: 'hint', role: 'status', hidden: true, style: { marginTop: '8px' } })
    resend.addEventListener('click', async () => {
      resend.disabled = true
      resend.replaceChildren('Sending…')
      resendNote.hidden = true
      try {
        const data = await api('/api/auth/resend-verification', { method: 'POST', body: { email: emailAddress } })
        resendNote.textContent = data.message
        resendNote.hidden = false
        resend.replaceChildren('Send it again')
      } catch (failure) {
        resendNote.textContent = failure.message || 'We could not send the email right now. Try again in a few minutes.'
        resendNote.hidden = false
        resend.replaceChildren('Send me a new link')
      }
      resend.disabled = false
    })
    form.replaceChildren(
      h('h1', null, 'Check your inbox.'),
      h('p', { class: 'auth-sub' }, message),
      h('div', { class: 'notice notice-accent', style: { marginBottom: '16px' } },
        icon('mail', 17),
        h('div', null,
          'Open the link in the email within 24 hours to confirm your address and finish setting up your workspace. ',
          'If an account already existed for ', h('strong', null, emailAddress), ', the email explains how to sign in instead and nothing was changed.',
        ),
      ),
      h('hr', { style: { border: 0, borderTop: '1px solid var(--line)', margin: '20px 0 16px' } }),
      h('p', { class: 'hint' }, 'Nothing arrived? Check your spam folder, wait a minute, then ask for a new link.'),
      h('div', { style: { marginTop: '12px' } }, resend, resendNote),
      h('p', { class: 'auth-alt', style: { marginTop: '18px' } }, h('a', { class: 'link-accent', href: `/login${next ? `?next=${encodeURIComponent(next)}` : ''}`, 'data-link': '' }, 'Go to sign in')),
    )
    const heading = form.querySelector('h1')
    if (heading) { heading.setAttribute('tabindex', '-1'); heading.focus({ preventScroll: true }) }
  }

  async function handleSubmit(event) {
    event.preventDefault()
    error.hide()
    const issues = []
    if (!name.value.trim()) issues.push(['name', 'Enter the name you want shown in your workspace.'])
    if (!email.value.trim()) issues.push(['email', 'Enter a valid email address.'])
    if (password.value.length < 10) issues.push(['password', 'Use a password of at least 10 characters.'])
    if (!age.checked) issues.push(['age', 'Please confirm that you are at least 13 years old.'])
    if (!terms.checked) issues.push(['terms', 'Please accept the Terms of Service and Privacy Policy.'])
    if (issues.length) {
      error.show(issues[0][1])
      const targets = { name, email, password, age, terms }
      targets[issues[0][0]]?.focus()
      return
    }
    submit.disabled = true
    submit.replaceChildren('Sending your confirmation email…')
    try {
      const data = await api('/api/auth/register', {
        method: 'POST',
        body: { displayName: name.value, email: email.value, password: password.value, ageConfirmed: age.checked, acceptTerms: terms.checked },
      })
      const typedEmail = email.value.trim()
      password.value = ''
      showPending(data?.message || 'If that address can be used for a new account, a confirmation link is on its way.', typedEmail)
    } catch (failure) {
      error.show(failure.message || 'We could not create your account. Try again.')
      submit.disabled = false
      submit.replaceChildren('Create account', icon('arrowright', 17))
    }
  }

  return authLayout({
    form,
    quote: 'Your models. Your conversations. Your database. No lock-in.',
    points: [
      'Bring OpenAI, Groq, OpenRouter or your own Ollama',
      'Buffy for everyday thinking, Chat for focused work, Code for programming',
      'Delete your account and data in one step',
    ],
  })
}

export function forgotPasswordPage() {
  const email = h('input', { class: 'input', id: 'forgot-email', name: 'email', type: 'email', autocomplete: 'email', inputmode: 'email', required: true, placeholder: 'you@example.com' })
  const error = errorBox()
  const submit = h('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, 'Send reset link', icon('arrowright', 17))

  const form = h('form', { novalidate: true, onSubmit: handleSubmit },
    h('h1', null, 'Reset your password.'),
    h('p', { class: 'auth-sub' }, 'Enter the email on your account and we will send a one-time link to choose a new password.'),
    error.el,
    h('div', { class: 'field' }, h('label', { for: 'forgot-email' }, 'Email'), email),
    submit,
    h('p', { class: 'auth-alt' }, 'Remembered it? ', h('a', { class: 'link-accent', href: '/login', 'data-link': '' }, 'Sign in')),
  )

  async function handleSubmit(event) {
    event.preventDefault()
    error.hide()
    if (!email.value.trim()) {
      error.show('Enter your email address.')
      email.focus()
      return
    }
    submit.disabled = true
    submit.replaceChildren('Sending…')
    try {
      const data = await api('/api/auth/forgot-password', { method: 'POST', body: { email: email.value } })
      form.replaceChildren(
        h('h1', null, 'Check your inbox.'),
        h('p', { class: 'auth-sub' }, data?.message || 'If that address has an account, a password reset link is on its way.'),
        h('div', { class: 'notice notice-accent', style: { marginBottom: '16px' } }, icon('mail', 17), h('div', null, 'Open the link within 1 hour to choose a new password. If an account exists for that address, the email explains what to do next.')),
        h('p', { class: 'auth-alt', style: { marginTop: '18px' } }, h('a', { class: 'link-accent', href: '/login', 'data-link': '' }, 'Go to sign in')),
      )
      focusHeading(form)
    } catch (failure) {
      error.show(failure.message || 'We could not send the email right now. Try again in a few minutes.')
      submit.disabled = false
      submit.replaceChildren('Send reset link', icon('arrowright', 17))
    }
  }

  function focusHeading(f) { const heading = f.querySelector('h1'); if (heading) { heading.setAttribute('tabindex', '-1'); heading.focus({ preventScroll: true }) } }

  return authLayout({
    form,
    quote: 'A calm place for the thinking that comes before the work.',
    points: [
      'Streaming replies from the model provider you choose',
      'Projects that keep related threads together',
      'No analytics, no session replay, no ads — ever',
    ],
  })
}
