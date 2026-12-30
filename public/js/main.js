// Sable application entry: route table, auth guards, metadata and page mounting.
import { ApiError } from './api.js'
import { store, ensureUser, clearStore } from './store.js'
import { h, icon, setMeta, syncTheme } from './ui.js'
import { initRouter, startRouter, navigate } from './router.js'
import { workspaceShell } from './shell.js'
import { landingPage } from './pages/site.js'
import {
  docsPage, blogPage, blogPostPage, trustPage, privacyPage, termsPage, cookiesPage, refundPolicyPage, notFoundPage,
} from './pages/content.js'
import { loginPage, signupPage, forgotPasswordPage } from './pages/auth.js'
import { verifyEmailPage, confirmDeletionPage, resetPasswordPage } from './pages/verify.js'
import { chatPage } from './pages/chat.js'
import { projectsPage, projectDetailPage } from './pages/projects.js'
import { modelsPage } from './pages/models.js'
import { integrationsPage } from './pages/integrations.js'
import { settingsPage } from './pages/settings.js'
import { sitesPage, siteBuilderPage } from './pages/sites.js'
import { deploymentsPage } from './pages/deployments.js'
import { videoPage } from './pages/video.js'
import { imagesPage } from './pages/images.js'
import { videoProjectsPage } from './pages/video-projects.js'
import { videoStudioPage } from './pages/video-studio.js'

const DEFAULT_TITLE = 'Sable — One quiet workspace for thinking and building with AI'
const DEFAULT_DESCRIPTION = 'Sable is a private, model-agnostic AI workspace. Bring your own provider, keep your conversations and projects in one calm place.'

function safeDecode(value) {
  try { return decodeURIComponent(value) } catch { return value }
}

function safeNext() {
  const next = new URLSearchParams(location.search).get('next') || ''
  return next.startsWith('/app') && !next.startsWith('//') && !next.includes('\\') ? next : ''
}

/* --------------------------------- Routes --------------------------------- */

const routes = [
  {
    pattern: /^\/$/,
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    render: () => landingPage(),
  },
  {
    pattern: /^\/docs\/?$/,
    title: 'Docs · Sable',
    description: 'How Sable works: connect a model provider, use Buffy, Chat and Code, organize projects, and understand the security model.',
    render: () => docsPage(),
  },
  {
    pattern: /^\/blog\/?$/,
    title: 'The Sable notebook · Sable',
    description: 'Short essays on calm, honest software, product decisions and security basics — written while building Sable.',
    render: () => blogPage(),
  },
  {
    pattern: /^\/blog\/([^/]+)\/?$/,
    title: 'The Sable notebook · Sable',
    description: 'An essay from the Sable notebook on calm, honest software and security.',
    render: (match) => blogPostPage(safeDecode(match[1])),
  },
  {
    pattern: /^\/trust\/?$/,
    title: 'Trust & security · Sable',
    description: 'How Sable handles your data, where it goes, which protections exist, and what the product deliberately does not do.',
    render: () => trustPage(),
  },
  {
    pattern: /^\/privacy-policy\/?$/,
    title: 'Privacy Policy · Sable',
    description: 'What Sable collects, why, where it is stored, and the choices you have.',
    render: () => privacyPage(),
  },
  {
    pattern: /^\/terms-of-service\/?$/,
    title: 'Terms of Service · Sable',
    description: 'The terms that apply when you use Sable.',
    render: () => termsPage(),
  },
  {
    pattern: /^\/cookies\/?$/,
    title: 'Cookie policy · Sable',
    description: 'The one cookie Sable sets, the one browser preference it stores, and what it does not track.',
    render: () => cookiesPage(),
  },
  {
    pattern: /^\/refund-policy\/?$/,
    title: 'Refund policy · Sable',
    description: 'Sable does not charge for access. Here is how billing and refunds work for this deployment and its model providers.',
    render: () => refundPolicyPage(),
  },
  {
    pattern: /^\/login\/?$/,
    publicOnly: true,
    title: 'Sign in · Sable',
    description: 'Sign in to your Sable workspace.',
    render: () => loginPage(),
  },
  {
    pattern: /^\/signup\/?$/,
    publicOnly: true,
    title: 'Create your account · Sable',
    description: 'Create a Sable account and bring your own model provider.',
    render: () => signupPage(),
  },
  {
    pattern: /^\/verify-email\/?$/,
    title: 'Confirm your email · Sable',
    description: 'Confirm the email address for your Sable account to finish setting it up.',
    render: () => verifyEmailPage(),
  },
  {
    pattern: /^\/forgot-password\/?$/,
    publicOnly: true,
    title: 'Forgot password · Sable',
    description: 'Request a link to reset your Sable password.',
    render: () => forgotPasswordPage(),
  },
  {
    pattern: /^\/reset-password\/?$/,
    title: 'Reset password · Sable',
    description: 'Choose a new password for your Sable account.',
    render: () => resetPasswordPage(),
  },
  {
    pattern: /^\/confirm-deletion\/?$/,
    title: 'Confirm account deletion · Sable',
    description: 'Confirm the request to permanently delete your Sable account and its data.',
    render: () => confirmDeletionPage(),
  },
  {
    pattern: /^\/app\/(buffy|chat|code)\/?$/,
    private: true,
    title: 'Workspace · Sable',
    description: 'Your private Sable workspace.',
    render: (match) => chatPage({ surface: match[1], id: null }),
  },
  {
    pattern: /^\/app\/(buffy|chat|code)\/([^/]+)\/?$/,
    private: true,
    title: 'Workspace · Sable',
    description: 'Your private Sable workspace.',
    render: (match) => chatPage({ surface: match[1], id: safeDecode(match[2]) }),
  },
  {
    pattern: /^\/app\/sites\/?$/,
    private: true,
    title: 'Sites · Sable',
    description: 'Build small web pages and apps from starter templates, preview them in a sandbox and publish them at a public link.',
    render: () => sitesPage(),
  },
  {
    pattern: /^\/app\/sites\/([^/]+)\/?$/,
    private: true,
    title: 'Site builder · Sable',
    description: 'Edit a site’s HTML, CSS and JavaScript beside a sandboxed preview, then save or publish it.',
    render: (match) => siteBuilderPage({ id: safeDecode(match[1]) }),
  },
  {
    pattern: /^\/app\/deployments\/?$/,
    private: true,
    title: 'Deployments · Sable',
    description: 'Every export of a Sable site to your own public GitHub repository, with a link to each commit.',
    render: () => deploymentsPage(),
  },
  {
    pattern: /^\/app\/video\/?$/,
    private: true,
    title: 'Video · Sable',
    description: 'Generate short text-to-video clips on a self-hosted ComfyUI server with free, open-source Wan models.',
    render: () => videoPage(),
  },
  {
    pattern: /^\/app\/images\/?$/,
    private: true,
    title: 'Images · Sable',
    description: 'Generate images with OpenAI DALL·E 3.',
    render: () => imagesPage(),
  },
  {
    pattern: /^\/app\/video-projects\/?$/,
    private: true,
    title: 'Video projects · Sable',
    description: 'Create, edit, and export canonical video projects.',
    render: () => videoProjectsPage(),
  },
  {
    pattern: /^\/app\/video-studio\/?$/,
    private: true,
    title: 'Video studio · Sable',
    description: 'Turn an idea into a canonical video project.',
    render: () => videoStudioPage(),
  },
  {
    pattern: /^\/app\/projects\/?$/,
    private: true,
    title: 'Projects · Sable',
    description: 'Organize related conversations into projects.',
    render: () => projectsPage(),
  },
  {
    pattern: /^\/app\/projects\/([^/]+)\/?$/,
    private: true,
    title: 'Project · Sable',
    description: 'Project details and linked conversations.',
    render: (match) => projectDetailPage({ id: safeDecode(match[1]) }),
  },
  {
    pattern: /^\/app\/models\/?$/,
    private: true,
    title: 'Models · Sable',
    description: 'See which model providers are connected and how to add a key.',
    render: () => modelsPage(),
  },
  {
    pattern: /^\/app\/integrations\/?$/,
    private: true,
    title: 'Integrations · Sable',
    description: 'Connect Gmail, Calendar, Drive, GitHub, Slack or Notion for read-only actions — start them yourself or switch them on as skills the assistant can call.',
    render: () => integrationsPage(),
  },
  {
    pattern: /^\/app\/settings\/?$/,
    private: true,
    title: 'Settings · Sable',
    description: 'Manage your Sable profile, preferences, password and account data.',
    render: () => settingsPage(),
  },
  {
    pattern: /^\/app(?:\/.*)?$/,
    private: true,
    title: 'Page not found · Sable',
    description: DEFAULT_DESCRIPTION,
    render: () => workspaceNotFound(),
  },
]

/* ------------------------------- Error views ------------------------------ */

function messageForChat(surface) {
  if (surface === 'buffy') return 'Buffy'
  if (surface === 'code') return 'Sable Code'
  return 'Chat'
}

async function workspaceNotFound() {
  const page = h('div', { class: 'page' },
    h('div', { class: 'page-inner narrow' },
      h('div', { class: 'error-state' },
        h('span', { class: 'empty-mark' }, icon('alert', 24)),
        h('h1', null, 'This workspace page does not exist.'),
        h('p', null, 'The address may be mistyped or the page may have moved. Your conversations, projects and settings are unaffected.'),
        h('div', { class: 'hero-actions', style: { justifyContent: 'center' } },
          h('a', { class: 'btn btn-primary', href: '/app/buffy', 'data-link': '' }, icon('sparkles', 16), 'Open Buffy'),
          h('a', { class: 'btn btn-secondary', href: '/app/projects', 'data-link': '' }, 'Go to projects'),
        ),
      ),
    ),
  )
  return workspaceShell({ active: '', title: 'Page not found', children: page })
}

function errorPage(retry) {
  return h('main', { class: 'error-state', style: { minHeight: '100vh' } },
    h('span', { class: 'empty-mark' }, icon('alert', 24)),
    h('h1', null, 'We could not open this page.'),
    h('p', null, 'Check your connection and try again. If you were signing in, your session may have expired.'),
    h('div', { class: 'hero-actions', style: { justifyContent: 'center' } },
      h('button', { type: 'button', class: 'btn btn-primary', onClick: () => retry() }, icon('refresh', 16), 'Try again'),
      h('a', { class: 'btn btn-secondary', href: '/', 'data-link': '' }, 'Back to home'),
    ),
  )
}

/* --------------------------------- Render --------------------------------- */

let renderSeq = 0
let firstRender = true
const appRoot = document.getElementById('app')

function setMetaFor(meta) {
  setMeta(meta.title || DEFAULT_TITLE, meta.description || DEFAULT_DESCRIPTION)
}

function scrollAfterRender() {
  const hash = location.hash && location.hash.length > 1 ? safeDecode(location.hash.slice(1)) : ''
  if (hash) {
    const target = document.getElementById(hash)
    if (target) {
      requestAnimationFrame(() => {
        const top = target.getBoundingClientRect().top + window.scrollY - 84
        window.scrollTo({ top: Math.max(0, top), behavior: 'auto' })
      })
      return
    }
  }
  window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
}

async function render() {
  const seq = ++renderSeq
  const { pathname, search, hash } = location

  // Canonical entry point.
  if (pathname === '/index.html') {
    navigate(`/${search}${hash}`, { replace: true })
    return
  }

  const user = await ensureUser()
  if (seq !== renderSeq) return

  const isApp = pathname === '/app' || pathname.startsWith('/app/')

  if (isApp && !user) {
    const next = encodeURIComponent(pathname + search + hash)
    navigate(`/login?next=${next}`, { replace: true })
    return
  }

  // Signed-in visitors skip the auth screens.
  if ((/^\/login\/?$/.test(pathname) || /^\/signup\/?$/.test(pathname)) && user) {
    navigate(safeNext() || '/app/buffy', { replace: true })
    return
  }

  if (user && (pathname === '/app' || pathname === '/app/')) {
    navigate(`/app/buffy${search}${hash}`, { replace: true })
    return
  }

  let route = null
  let match = null
  for (const candidate of routes) {
    const found = candidate.pattern.exec(pathname)
    if (found) { route = candidate; match = found; break }
  }

  if (!route) {
    setMetaFor({ title: 'Page not found · Sable', description: DEFAULT_DESCRIPTION })
    appRoot.replaceChildren(notFoundPage())
    syncTheme()
    scrollAfterRender()
    firstRender = false
    return
  }

  let page = null
  try {
    page = await route.render(match)
  } catch (error) {
    if (seq !== renderSeq) return
    if (error instanceof ApiError && error.status === 401) {
      clearStore()
      const next = encodeURIComponent(pathname + search + hash)
      navigate(`/login?next=${next}`, { replace: true })
      return
    }
    console.error('Route render failed', error)
    setMetaFor({ title: 'Something went wrong · Sable', description: DEFAULT_DESCRIPTION })
    appRoot.replaceChildren(errorPage(render))
    syncTheme()
    firstRender = false
    return
  }

  // A handler may have navigated elsewhere while loading (for example, surface mismatch).
  if (seq !== renderSeq) return

  if (page == null) {
    setMetaFor({ title: 'Page not found · Sable', description: DEFAULT_DESCRIPTION })
    page = notFoundPage()
  } else {
    setMetaFor(route)
  }

  appRoot.replaceChildren(page)
  syncTheme()

  // Move focus to the new page heading after client-side navigation, for keyboard and screen-reader users.
  if (!firstRender) {
    const heading = appRoot.querySelector('h1')
    if (heading) {
      heading.setAttribute('tabindex', '-1')
      heading.focus({ preventScroll: true })
    }
  }
  firstRender = false

  // Keep chat surfaces descriptive once dynamic content is visible.
  if (route.private && /^\/app\/(buffy|chat|code)/.test(pathname)) {
    const surface = /^\/app\/(buffy|chat|code)/.exec(pathname)[1]
    const chatTitle = document.title === 'Workspace · Sable' ? `${messageForChat(surface)} · Sable` : document.title
    if (chatTitle !== document.title) document.title = chatTitle
  }

  scrollAfterRender()
}

initRouter(render)
startRouter()
