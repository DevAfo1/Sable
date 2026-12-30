// Transactional email for Sable: address confirmation, "you already have an
// account" notices and account-deletion confirmations.
//
// Sending goes through a Resend-compatible HTTP API and is configured only by
// server secrets: RESEND_API_KEY and EMAIL_FROM. Without both, nothing is sent
// and the routes that need email say so plainly — no message is ever faked.

export function mailConfigured(env) {
  return Boolean(env?.RESEND_API_KEY && env?.EMAIL_FROM)
}

export class MailError extends Error {
  constructor(message) {
    super(message)
    this.name = 'MailError'
  }
}

export async function sendEmail(env, { to, subject, text }) {
  if (!mailConfigured(env)) throw new MailError('Email delivery is not configured on this deployment.')
  let response
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, text }),
      signal: AbortSignal.timeout(10_000),
    })
  } catch (error) {
    throw new MailError(`Could not reach the email service: ${error?.message || error}`)
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new MailError(`Email service returned ${response.status}: ${detail.slice(0, 200)}`)
  }
  return true
}

/* --------------------------------- Letters -------------------------------- */
/* Plain text only: nothing in an email can be styled into a phishing look and
   there is no HTML to get escaping wrong. */

function greeting(displayName) {
  const name = String(displayName || '').replace(/\s+/g, ' ').trim().slice(0, 60)
  return name ? `Hi ${name},` : 'Hi,'
}

export function verificationEmail({ link, displayName }) {
  return {
    subject: 'Confirm your email for Sable',
    text: [
      greeting(displayName),
      '',
      'Confirm this address to finish setting up your Sable workspace:',
      '',
      link,
      '',
      'The link expires in 24 hours and works once. Until it is opened, the account cannot be signed in to.',
      '',
      'If you did not sign up, ignore this email. No account is activated without this confirmation.',
    ].join('\n'),
  }
}

export function accountExistsEmail({ link, displayName }) {
  return {
    subject: 'Someone tried to sign up for Sable with your email',
    text: [
      greeting(displayName),
      '',
      'Someone entered this address in the Sable sign-up form, but an account with this email already exists. Nothing was changed and your password still works.',
      '',
      'Sign in here:',
      '',
      link,
      '',
      'If this was not you, you can ignore this email. If you have forgotten your password, use the “Forgot password” link on the sign-in page to reset it by email.',
    ].join('\n'),
  }
}

export function passwordResetEmail({ link, displayName }) {
  return {
    subject: 'Reset your Sable password',
    text: [
      greeting(displayName),
      '',
      'We received a request to reset the password for your Sable account.',
      '',
      'Choose a new password here:',
      '',
      link,
      '',
      'The link expires in 1 hour and works once. After you choose a new password, all other sessions are signed out.',
      '',
      'If you did not ask for this, ignore this email. Your password will not change.',
    ].join('\n'),
  }
}

export function deletionEmail({ link, displayName }) {
  return {
    subject: 'Confirm deletion of your Sable account',
    text: [
      greeting(displayName),
      '',
      'We received a request to permanently delete your Sable account and all of its data: projects, conversations, messages, bookmarks, tags, preferences, usage records and sign-in sessions.',
      '',
      'Confirm the deletion here:',
      '',
      link,
      '',
      'The link expires in 30 minutes and works once. Nothing is deleted until it is opened and confirmed.',
      '',
      'If you did not ask for this, ignore this email: your account is unchanged. If someone else may have your password, change it in Settings.',
    ].join('\n'),
  }
}
