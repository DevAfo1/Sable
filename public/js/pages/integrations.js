// Integrations: connect Gmail, Calendar, Drive, GitHub, Slack and Notion with OAuth,
// then run read-only actions one at a time. Nothing here runs on its own.
import { api } from '../api.js'
import { h, icon, toast, confirmDialog, relativeTime, formatDate } from '../ui.js'
import { workspaceShell } from '../shell.js'

const CALLBACK_ERRORS = {
  denied: 'You cancelled at the provider, so nothing was connected.',
  state: 'That connection attempt expired or was already used. Press Connect to start again.',
  config: 'This integration is not fully set up on this deployment, so the connection could not be saved.',
  exchange: 'The provider did not complete the sign-in. Nothing was connected — try again in a moment.',
  server: 'Something went wrong while saving the connection. Nothing was changed — try again in a moment.',
}

function codeList(names) {
  const codes = names.map((name) => h('code', { class: 'code-name' }, name))
  return codes.flatMap((code, index) => (index ? [', ', code] : [code]))
}

function resultPanel(result) {
  const items = Array.isArray(result?.items) ? result.items : []
  return h('div', { class: 'integration-result-inner' },
    h('div', { class: 'integration-result-head' },
      h('h3', null, result?.title || 'Result'),
      h('span', { class: 'integration-result-time' }, `Read ${formatDate(result?.fetchedAt, { time: true })}`),
    ),
    items.length
      ? h('ul', { class: 'integration-items' }, ...items.map((item) => {
        const safeLink = typeof item.url === 'string' && /^https:\/\//.test(item.url)
        const heading = safeLink
          ? h('a', { href: item.url, target: '_blank', rel: 'noopener noreferrer' }, item.title || '(untitled)', icon('arrow-up-right', 13))
          : h('span', { class: 'integration-item-title' }, item.title || '(untitled)')
        const meta = [item.meta, item.time ? formatDate(item.time, { time: true }) : ''].filter(Boolean).join(' · ')
        return h('li', null,
          h('div', { class: 'integration-item-title-row' }, heading),
          item.sub ? h('p', { class: 'integration-item-sub' }, item.sub) : null,
          meta ? h('p', { class: 'integration-item-meta' }, meta) : null,
        )
      }))
      : h('p', { class: 'integration-empty' }, 'The provider returned nothing for this request.'),
  )
}

function integrationCard(def, onChanged) {
  let busy = false
  const resultHost = h('div', { class: 'integration-result', 'aria-live': 'polite' })

  function setBusy(activeButton, on, busyLabel = 'Working…') {
    busy = on
    card.setAttribute('aria-busy', on ? 'true' : 'false')
    for (const control of card.querySelectorAll('button, input')) control.disabled = on
    if (!activeButton) return
    if (on) {
      activeButton.dataset.idle = activeButton.innerHTML
      activeButton.replaceChildren(busyLabel)
    } else if (activeButton.dataset.idle) {
      activeButton.innerHTML = activeButton.dataset.idle
    }
  }

  function showProblem(message) {
    resultHost.replaceChildren(h('div', { class: 'form-error', role: 'alert' }, icon('alert', 16), h('span', null, message)))
  }

  async function startConnect(button) {
    if (busy) return
    setBusy(button, true, 'Opening…')
    try {
      const data = await api(`/api/integrations/${encodeURIComponent(def.key)}/start`, { method: 'POST' })
      if (typeof data?.authorizeUrl !== 'string' || !data.authorizeUrl.startsWith('https://')) {
        throw new Error('The server did not return a sign-in link. Try again in a moment.')
      }
      // Leaving the app for the provider's own consent screen is a full navigation, not a router change.
      window.location.assign(data.authorizeUrl)
    } catch (error) {
      setBusy(button, false)
      const message = error?.message || `Could not start the ${def.name} connection.`
      showProblem(message)
      toast(message, 'error')
    }
  }

  async function runRead(action, button, queryInput) {
    if (busy) return
    setBusy(button, true, 'Reading…')
    resultHost.replaceChildren(h('p', { class: 'integration-pending' }, icon('clock', 15), `Asking ${def.name} for this now…`))
    try {
      const body = { action: action.key }
      if (queryInput && queryInput.value.trim()) body.query = queryInput.value.trim()
      const data = await api(`/api/integrations/${encodeURIComponent(def.key)}/run`, { method: 'POST', body })
      setBusy(button, false)
      resultHost.replaceChildren(resultPanel(data?.result))
    } catch (error) {
      setBusy(button, false)
      const message = error?.message || `${def.name} did not answer this request.`
      showProblem(message)
      toast(message, 'error')
      if (error?.data?.code === 'not_connected') {
        try { await onChanged() } catch { /* the problem is already on screen */ }
      }
    }
  }

  async function disconnect(button) {
    if (busy) return
    const confirmed = await confirmDialog({
      title: `Disconnect ${def.name}?`,
      message: h('div', { class: 'stack', style: { gap: '10px' } },
        h('p', { class: 'modal-text' }, `Sable will ask ${def.name} to revoke its access and will permanently delete the encrypted tokens it stored for this account.`),
        h('p', { class: 'modal-text' }, 'Your messages, files and repositories are not touched. You can connect again at any time.'),
      ),
      confirmLabel: 'Disconnect',
      cancelLabel: 'Keep connected',
      danger: true,
    })
    if (!confirmed) return
    setBusy(button, true, 'Disconnecting…')
    try {
      await api(`/api/integrations/${encodeURIComponent(def.key)}/disconnect`, { method: 'POST' })
      toast(`${def.name} disconnected and its stored tokens deleted.`, 'success')
      try { await onChanged() } catch { window.location.reload() }
    } catch (error) {
      setBusy(button, false)
      const message = error?.message || `Could not disconnect ${def.name}.`
      showProblem(message)
      toast(message, 'error')
    }
  }

  const badge = def.connected
    ? h('span', { class: 'badge badge-ok' }, icon('check', 12), 'Connected')
    : def.configured
      ? h('span', { class: 'badge badge-accent' }, icon('key', 12), 'Ready to connect')
      : h('span', { class: 'badge badge-warn' }, icon('lock', 12), 'Not set up')

  const scopeBlock = h('dl', { class: 'integration-scope' },
    h('div', null, h('dt', null, def.key === 'github' ? 'What Sable can read — and the one write' : 'What Sable can read'), h('dd', null, def.scopeNote)),
    h('div', null, h('dt', null, 'What it cannot do'), h('dd', null, def.cannot)),
  )

  const parts = [
    h('div', { class: 'integration-head' },
      h('div', { class: 'integration-title' },
        h('span', { class: 'integration-mark' }, icon(def.icon || 'layers', 20)),
        h('div', { style: { minWidth: 0 } },
          h('h2', null, def.name),
          h('p', { class: 'model-provider' }, def.group),
        ),
      ),
      badge,
    ),
    h('p', { class: 'model-note' }, def.summary),
    scopeBlock,
  ]

  if (!def.connected) {
    if (def.configured) {
      const connectButton = h('button', { type: 'button', class: 'btn btn-primary', onClick: () => startConnect(connectButton) },
        icon('key', 16), `Connect ${def.name}`)
      parts.push(
        h('p', { class: 'integration-explain' }, `Pressing Connect takes you to ${def.group} to sign in and approve the access above. Nothing is shared with Sable until you approve there.`),
        h('div', { class: 'integration-actions' }, connectButton),
      )
    } else {
      parts.push(
        h('div', { class: 'notice notice-warn' },
          icon('alert', 18),
          h('div', null,
            h('strong', null, 'Not set up on this deployment. '),
            'The operator needs to add ', codeList(def.missing || []), ' as server secrets before this integration can be connected. Nothing is simulated, so Connect stays off until then.',
          ),
        ),
      )
    }
  } else {
    const metaBits = [
      def.account ? `Connected as ${def.account}` : 'Connected',
      def.connectedAt ? `since ${formatDate(def.connectedAt)}` : '',
      def.lastUsedAt ? `last read ${relativeTime(def.lastUsedAt)}` : 'not used yet',
    ].filter(Boolean)
    parts.push(h('p', { class: 'integration-account' }, icon('shield', 15), h('span', null, metaBits.join(' · '))))

    if (!def.configured) {
      parts.push(
        h('div', { class: 'notice notice-warn' },
          icon('alert', 18),
          h('div', null,
            h('strong', null, 'Actions are paused. '),
            'This connection is still stored, but the operator removed ', codeList(def.missing || []), ' from this deployment. Disconnect and reconnect after the settings are restored.',
          ),
        ),
      )
    }

    const actionControls = []
    if (def.configured) {
      for (const action of def.actions || []) {
        let queryInput = null
        if (action.query) {
          const inputId = `int-${def.key}-${action.key}-query`
          queryInput = h('input', {
            id: inputId, type: 'text', class: 'input', maxlength: 120, autocomplete: 'off',
            placeholder: action.query.placeholder || '', 'aria-label': action.query.label || 'Optional search',
          })
          actionControls.push(h('div', { class: 'integration-query' },
            h('label', { for: inputId }, action.query.label || 'Optional search'),
            queryInput,
          ))
        }
        const actionButton = h('button', {
          type: 'button', class: 'btn btn-secondary', onClick: () => runRead(action, actionButton, queryInput),
        }, icon('eye', 15), action.label)
        actionControls.push(h('div', { class: 'integration-actions' }, actionButton))
      }
      parts.push(...actionControls)
    }

    const disconnectButton = h('button', { type: 'button', class: 'btn btn-ghost integration-disconnect', onClick: () => disconnect(disconnectButton) },
      icon('trash', 15), 'Disconnect')
    parts.push(
      h('div', { class: 'integration-foot' },
        h('span', { class: 'integration-foot-note' }, def.key === 'github'
          ? 'Read-only for browsing and skills. The one write is Export to GitHub in the Sites builder: one commit to a public repository you choose. Sable never deletes, force-pushes or changes settings.'
          : 'Read-only. Sable never sends, posts or edits through this connection.'),
        disconnectButton,
      ),
    )
  }

  parts.push(resultHost)

  const card = h('article', { class: 'integration-card', 'aria-labelledby': `int-title-${def.key}`, 'aria-busy': 'false' }, ...parts)
  // Keep the heading id unique and tied to the card for assistive technology.
  card.querySelector('h2').id = `int-title-${def.key}`
  return card
}

export async function integrationsPage() {
  const data = await api('/api/integrations')
  let integrations = Array.isArray(data?.integrations) ? data.integrations : []

  const summaryHost = h('div', { class: 'stack', style: { gap: '10px' } })
  const grid = h('div', { class: 'integration-grid', style: { marginTop: '18px' } })

  function renderSummary() {
    const configured = integrations.filter((item) => item.configured).length
    const connected = integrations.filter((item) => item.connected).length
    const notice = !configured
      ? h('div', { class: 'notice notice-warn', role: 'status' },
        icon('alert', 18),
        h('div', null,
          h('strong', null, 'No integration is set up on this deployment yet. '),
          'Each card below names the server secrets it needs. Nothing here is simulated, so every Connect button stays off until the operator adds those secrets.',
        ),
      )
      : connected
        ? h('div', { class: 'notice', role: 'status' },
          icon('check', 18),
          h('div', null,
            h('strong', null, `${connected} connected, ${configured} of ${integrations.length} available on this deployment. `),
            'Press an action on a connected card to ask that provider for fresh, read-only information.',
          ),
        )
        : h('div', { class: 'notice', role: 'status' },
          icon('info', 18),
          h('div', null,
            h('strong', null, `${configured} of ${integrations.length} integrations can be connected here. `),
            'Nothing is connected to your account yet. Press Connect on a card to approve read-only access at the provider.',
          ),
        )
    summaryHost.replaceChildren(notice)
  }

  function renderCards() {
    renderSummary()
    grid.replaceChildren(...integrations.map((item) => integrationCard(item, refresh)))
  }

  async function refresh() {
    const fresh = await api('/api/integrations')
    integrations = Array.isArray(fresh?.integrations) ? fresh.integrations : []
    renderCards()
  }

  // One-time notices for a returning OAuth round-trip. The query is cleared so a
  // refresh or shared screenshot does not replay the message.
  const params = new URLSearchParams(window.location.search)
  const connectedKey = params.get('connected')
  const errorKey = params.get('error')
  if (connectedKey || errorKey) {
    try { window.history.replaceState(null, '', '/app/integrations') } catch { /* address bar only */ }
    if (connectedKey) {
      const found = integrations.find((item) => item.key === connectedKey)
      if (found && found.connected) toast(`${found.name} is connected. Press an action to read from it.`, 'success')
      else toast('The connection finished, but no account is connected. Reload the page and try again.', 'error')
    } else if (errorKey) {
      toast(CALLBACK_ERRORS[errorKey] || CALLBACK_ERRORS.server, 'error')
    }
  }

  const page = h('div', { class: 'page' },
    h('div', { class: 'page-inner' },
      h('div', { class: 'page-head' },
        h('div', null,
          h('h1', null, 'Integrations'),
          h('p', null, 'Connect Gmail, Google Calendar, Google Drive, GitHub, Slack or Notion with the provider’s own sign-in screen, then read what you need one action at a time.'),
        ),
      ),

      h('div', { class: 'notice notice-accent', role: 'note' },
        icon('shield', 18),
        h('div', null,
          h('strong', null, 'Read-only, and logged — with one exception. '),
          'Sable contacts a provider only when you press Connect or an action button on this page, when the assistant calls a skill you switched on for the current conversation, or — for GitHub — when you press Export to GitHub in the builder and confirm the dialog: that adds one commit to a public repository you pick and nothing else. Nothing syncs in the background and nothing is sent or posted for you. Access tokens are stored encrypted on the server, never sent to this browser and never given to the model; every skill call is listed on the reply with the input it used and how it ended.',
        ),
      ),

      h('div', { style: { marginTop: '12px' } }, summaryHost),
      grid,

      h('div', { class: 'notice', style: { marginTop: '18px' } },
        icon('info', 18),
        h('div', null,
          h('strong', null, 'If a provider says “access blocked” or refuses a connection, '),
          'disconnect the card and connect it again from this page. If an action reports that the connection was refused, the approval was probably removed at the provider — disconnect, then reconnect to grant it again.',
        ),
      ),
    ),
  )

  renderCards()

  return workspaceShell({
    active: 'integrations',
    title: 'Integrations',
    sub: 'Read-only actions, one at a time — plus one-commit site export on GitHub',
    children: page,
  })
}
