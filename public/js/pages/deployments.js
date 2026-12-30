// Deployments: every export of a Sable-built site to the owner's own public
// GitHub repository. Each row points at the one commit Sable pushed. Nothing
// here runs on its own: a row only appears after the owner pressed Export to
// GitHub in the builder and the server pushed the saved draft as one commit.
// Sable never deletes or rolls back anything on GitHub, so this page is a log,
// not a control panel for the repository.
import { api } from '../api.js'
import { h, icon, relativeTime } from '../ui.js'
import { workspaceShell } from '../shell.js'
import { navigate } from '../router.js'

function codeList(names) {
  return names
    .map((name) => h('code', { class: 'code-name' }, name))
    .flatMap((code, index) => (index ? [', ', code] : [code]))
}

/** Honest setup cards: say plainly what is missing instead of hiding the page. */
function setupPanel(github) {
  if (!github || github.configured === false) {
    const missing = Array.isArray(github?.missing) ? github.missing : []
    return h('div', { class: 'card deploy-setup', id: 'deploy-setup' },
      h('h2', null, icon('lock', 16), ' GitHub export is not set up on this deployment'),
      h('p', { class: 'card-sub' },
        'Exporting a site needs GitHub set up on the server. The operator needs to set ',
        ...(missing.length ? codeList(missing) : ['the GitHub integration settings']),
        ' before a site can be exported. Nothing is simulated in the meantime.',
      ),
    )
  }
  if (!github.connected) {
    return h('div', { class: 'card deploy-setup', id: 'deploy-setup' },
      h('h2', null, icon('upload', 16), ' Connect GitHub to export a site'),
      h('p', { class: 'card-sub' },
        'Exports go to a public repository on your own GitHub account. Connect GitHub on the Integrations page first: Sable asks for read access to your public repositories and the ability to add a commit when you press Export to GitHub in the builder.',
      ),
      h('div', { class: 'deploy-setup-actions' },
        h('a', { class: 'btn btn-primary', href: '/app/integrations', 'data-link': '' }, icon('layers', 16), 'Open Integrations'),
      ),
    )
  }
  return null
}

function deploymentCard(item) {
  const siteHref = `/app/sites/${encodeURIComponent(item.siteId)}`
  const folder = item.path ? `/${item.path}` : ''
  const shortSha = String(item.commitSha || '').slice(0, 7)
  return h('article', { class: 'deploy-card', dataset: { deploymentId: item.id, siteId: item.siteId } },
    h('div', { class: 'deploy-card-top' },
      h('span', { class: 'project-glyph' }, icon('upload', 18)),
      h('div', { class: 'deploy-card-title' },
        h('h3', null, h('a', { href: siteHref, 'data-link': '' }, item.siteName || 'Untitled site')),
        h('p', { class: 'deploy-card-when' }, `Exported ${relativeTime(item.createdAt)}`),
      ),
      h('span', { class: 'badge badge-ok' }, icon('check', 12), 'On GitHub'),
    ),
    h('dl', { class: 'deploy-facts' },
      h('div', null, h('dt', null, 'Repository'), h('dd', null, h('span', { class: 'deploy-mono' }, `${item.fullName}${folder}`))),
      h('div', null, h('dt', null, 'Branch'), h('dd', null, h('span', { class: 'deploy-mono' }, item.branch || 'default branch'))),
      h('div', null, h('dt', null, 'Commit'), h('dd', null,
        h('a', { class: 'deploy-commit', href: item.commitUrl, target: '_blank', rel: 'noopener noreferrer' },
          h('span', { class: 'deploy-mono' }, shortSha || 'view'), icon('arrow-up-right', 13)),
      )),
    ),
    h('div', { class: 'site-card-actions' },
      h('a', { class: 'btn btn-secondary btn-sm', href: siteHref, 'data-link': '' }, icon('pencil', 14), 'Open builder'),
      h('a', { class: 'btn btn-ghost btn-sm', href: item.commitUrl, target: '_blank', rel: 'noopener noreferrer' }, icon('arrow-up-right', 14), 'Open commit on GitHub'),
    ),
  )
}

export async function deploymentsPage() {
  let data
  try {
    data = await api('/api/deployments')
  } catch (error) {
    if (error?.status === 401) throw error
    const page = h('div', { class: 'page' },
      h('div', { class: 'page-inner narrow' },
        h('div', { class: 'error-state' },
          h('span', { class: 'empty-mark' }, icon('alert', 24)),
          h('h1', null, 'We could not load your deployments.'),
          h('p', null, error?.message || 'Check your connection and try again.'),
          h('div', { class: 'hero-actions', style: { justifyContent: 'center' } },
            h('button', { type: 'button', class: 'btn btn-primary', onClick: () => { navigate('/app/deployments') } }, 'Try again'),
          ),
        ),
      ),
    )
    return workspaceShell({ active: 'deployments', title: 'Deployments', children: page })
  }

  const deployments = (Array.isArray(data?.deployments) ? data.deployments : [])
    .filter((item) => item && typeof item.siteId === 'string' && typeof item.commitUrl === 'string')
  const github = data?.github && typeof data.github === 'object' ? data.github : { configured: false, connected: false, missing: [] }
  const hasHistory = deployments.length > 0

  const listHost = h('div', { class: 'deploy-list', id: 'deploy-list' })
  if (hasHistory) listHost.replaceChildren(...deployments.map(deploymentCard))

  const emptyHost = h('div', { id: 'deployments-empty' },
    h('div', { class: 'empty-state' },
      h('span', { class: 'empty-mark' }, icon('upload', 22)),
      h('h3', null, 'No exports yet'),
      h('p', null, 'Open a site in the builder, press Export to GitHub, and pick one of your public repositories. The saved files go up as one commit — index.html, styles.css and app.js — and the commit will be listed here.'),
      h('a', { class: 'btn btn-primary', href: '/app/sites', 'data-link': '' }, icon('squares', 16), 'Open Sites'),
    ),
  )

  const setup = setupPanel(github)

  const page = h('div', { class: 'page' },
    h('div', { class: 'page-inner' },
      h('div', { class: 'page-head' },
        h('div', null,
          h('h1', null, 'Deployments'),
          h('p', null, 'Every export of a Sable site to your own public GitHub repository. Each export adds one commit to the repository’s default branch; Sable never deletes, rolls back or force-pushes anything.'),
        ),
        h('div', { class: 'head-actions' },
          h('a', { class: 'btn btn-secondary', href: '/app/sites', 'data-link': '' }, icon('squares', 16), 'Sites'),
        ),
      ),
      setup ? h('div', { class: 'deploy-setup-wrap' }, setup) : null,
      hasHistory ? listHost : emptyHost,
      h('div', { class: 'notice', style: { marginTop: '18px' } },
        icon('info', 18),
        h('div', null,
          h('strong', null, 'This page is a log, not a hosting control panel. '),
          'Sable does not turn on GitHub Pages, add a custom domain or set up any other host for you, and deleting a site or disconnecting GitHub here leaves every commit already pushed in place. Exporting again to the same folder replaces only index.html, styles.css and app.js.',
        ),
      ),
    ),
  )

  return workspaceShell({
    active: 'deployments',
    title: 'Deployments',
    sub: hasHistory ? `${deployments.length} export${deployments.length === 1 ? '' : 's'} to GitHub` : 'GitHub exports of your sites',
    children: page,
  })
}
