// Public site chrome (header/footer) and the landing page.
import { h, frag, icon, brandMark, logo, themeToggleButton } from '../ui.js'

const NAV = [
  { key: 'docs', label: 'Docs', href: '/docs' },
  { key: 'blog', label: 'Blog', href: '/blog' },
  { key: 'trust', label: 'Trust', href: '/trust' },
  { key: 'video', label: 'Video', href: '/app/video' },
  { key: 'video-projects', label: 'Video projects', href: '/app/video-projects' },
  { key: 'video-studio', label: 'Video studio', href: '/app/video-studio' },
  { key: 'images', label: 'Images', href: '/app/images' },
  { key: 'sites', label: 'Sites', href: '/app/sites' },
  { key: 'code', label: 'Code', href: '/app/code' },
  { key: 'projects', label: 'Projects', href: '/app/projects' },
]

export function siteHeader(active = '') {
  const navToggle = h('button', {
    type: 'button', class: 'btn btn-ghost btn-icon nav-toggle', 'aria-label': 'Open menu', 'aria-expanded': 'false', 'aria-controls': 'mobile-nav',
  }, icon('menu', 20))

  const mobileNav = h('nav', { class: 'mobile-nav', id: 'mobile-nav', 'aria-label': 'Mobile', hidden: true },
    h('ul', null,
      ...NAV.map((item) => h('li', null, h('a', { href: item.href, 'data-link': '', 'aria-current': active === item.key ? 'page' : null }, item.label))),
    ),
    h('div', { class: 'mobile-cta' },
      h('a', { class: 'btn btn-secondary btn-lg', href: '/login', 'data-link': '' }, 'Sign in'),
      h('a', { class: 'btn btn-primary btn-lg', href: '/signup', 'data-link': '' }, 'Start free'),
    ),
  )

  navToggle.addEventListener('click', () => {
    const isOpen = mobileNav.hasAttribute('hidden')
    if (isOpen) mobileNav.removeAttribute('hidden')
    else mobileNav.setAttribute('hidden', '')
    navToggle.setAttribute('aria-expanded', String(isOpen))
    navToggle.setAttribute('aria-label', isOpen ? 'Close menu' : 'Open menu')
    navToggle.replaceChildren(icon(isOpen ? 'x' : 'menu', 20))
  })

  const header = h('header', { class: 'site-header' },
    h('div', { class: 'container site-header-inner' },
      logo(),
      h('nav', { class: 'site-nav nav-desktop', 'aria-label': 'Primary' },
        ...NAV.map((item) => h('a', {
          class: 'nav-link', href: item.href, 'data-link': '', 'aria-current': active === item.key ? 'page' : null,
        }, item.label)),
      ),
      h('div', { class: 'site-actions' },
        themeToggleButton(),
        h('a', { class: 'btn btn-ghost nav-desktop', href: '/login', 'data-link': '' }, 'Sign in'),
        h('a', { class: 'btn btn-primary nav-desktop', href: '/signup', 'data-link': '' }, 'Start free'),
        navToggle,
      ),
    ),
    mobileNav,
  )
  return header
}

export function siteFooter() {
  const year = new Date().getFullYear()
  const column = (title, links) => h('div', { class: 'footer-col' },
    h('h3', null, title),
    h('ul', null, ...links.map(([label, href]) => h('li', null, h('a', { href, 'data-link': '' }, label)))),
  )
  return h('footer', { class: 'site-footer' },
    h('div', { class: 'container' },
      h('div', { class: 'footer-grid' },
        h('div', { class: 'footer-brand' },
          logo(),
          h('p', null, 'A private, model-agnostic AI workspace. Your keys, your conversations, your data.'),
        ),
        column('Product', [
          ['Overview', '/#product'],
          ['How it works', '/#how'],
          ['What\'s live', '/#roadmap'],
          ['Documentation', '/docs'],
        ]),
        column('Resources', [
          ['Docs', '/docs'],
          ['Blog', '/blog'],
          ['Trust & security', '/trust'],
          ['Video', '/app/video'],
          ['Images', '/app/images'],
          ['Sites', '/app/sites'],
          ['Code', '/app/code'],
          ['Projects', '/app/projects'],
          ['Create account', '/signup'],
        ]),
        column('Legal', [
          ['Privacy policy', '/privacy-policy'],
          ['Terms of service', '/terms-of-service'],
          ['Cookie policy', '/cookies'],
          ['Refund policy', '/refund-policy'],
          ['Security overview', '/trust'],
        ]),
      ),
      h('div', { class: 'footer-bottom' },
        h('span', null, `© ${year} Sable. All rights reserved.`),
        h('span', null, 'No analytics. No session replay. No third-party scripts.'),
      ),
    ),
  )
}

function featureCard(iconName, title, text, tags) {
  return h('article', { class: 'feature-card' },
    h('span', { class: 'feature-icon' }, icon(iconName, 21)),
    h('h3', null, title),
    h('p', null, text),
    h('div', { class: 'feature-meta' }, ...tags.map((tag) => h('span', { class: 'tag' }, tag))),
  )
}

function checkItem(iconName, title, sub, extraClass = '') {
  return h('li', { class: extraClass || null },
    icon(iconName, 17),
    h('span', null, h('strong', null, title), sub ? h('small', null, sub) : null),
  )
}

function heroMock() {
  return h('div', { class: 'hero-art' },
    h('div', { class: 'app-mock', role: 'img', 'aria-label': 'Illustration of the Sable workspace: a conversation with Buffy about a newsletter launch plan' },
      h('div', { class: 'mock-bar', 'aria-hidden': 'true' },
        h('span', { class: 'mock-dot' }), h('span', { class: 'mock-dot' }), h('span', { class: 'mock-dot' }),
      ),
      h('div', { class: 'mock-body', 'aria-hidden': 'true' },
        h('div', { class: 'mock-side' },
          h('span', { class: 'active' }),
          h('span', { class: 'w80' }), h('span', { class: 'w60' }), h('span', { class: 'w90' }), h('span', { class: 'w70' }), h('span', { class: 'w50' }),
        ),
        h('div', { class: 'mock-main' },
          h('div', { class: 'mock-msg user' }, 'Sketch a three-week launch plan for my newsletter.'),
          h('div', { class: 'mock-msg ai' },
            h('strong', null, 'Buffy'),
            'Week 1 — sharpen the promise and rewrite the welcome email. Week 2 — publish two teaser issues and open early-bird signups. Week 3 — launch, then follow up with anyone who didn\'t open.',
          ),
          h('div', { class: 'mock-input' },
            h('span', null, 'Ask Buffy anything…'),
            h('span', { class: 'mock-send' }, icon('arrowup', 14)),
          ),
        ),
      ),
    ),
    h('p', { class: 'hero-caption' }, 'Illustration of the Sable workspace.'),
  )
}

export function landingPage() {
  const hero = h('section', { class: 'hero' },
    h('div', { class: 'container hero-grid' },
      h('div', null,
        h('p', { class: 'eyebrow' }, icon('sparkles', 14), 'Private by design · Bring your own model'),
        h('h1', { class: 'display' }, 'One ', h('em', null, 'quiet'), ' workspace for thinking and building.'),
        h('p', { class: 'lede' }, 'Sable brings your AI conversations, projects and model providers into a single calm workspace. Use your own API keys, keep your data in your own database, and switch models without switching tools.'),
        h('div', { class: 'hero-actions' },
          h('a', { class: 'btn btn-primary btn-lg', href: '/signup', 'data-link': '' }, 'Start free', icon('arrowright', 17)),
          h('a', { class: 'btn btn-secondary btn-lg', href: '/docs', 'data-link': '' }, 'Read the docs'),
        ),
        h('ul', { class: 'hero-points' },
          h('li', null, icon('check', 15), 'Email accounts with real sessions'),
          h('li', null, icon('check', 15), 'Streaming replies from your provider'),
          h('li', null, icon('check', 15), 'No trackers, ever'),
        ),
      ),
      heroMock(),
    ),
  )

  const product = h('section', { class: 'section', id: 'product' },
    h('div', { class: 'container' },
      h('div', { class: 'section-head' },
        h('p', { class: 'eyebrow' }, 'What\'s inside'),
        h('h2', { class: 'section-title' }, 'Everything you need to keep momentum. Nothing you don\'t.'),
        h('p', { class: 'lede' }, 'Sable is deliberately small. Each surface does one job well, and all of them share the same account, projects and model settings.'),
      ),
      h('div', { class: 'feature-grid' },
        featureCard('sparkles', 'Buffy, your personal assistant', 'A steady thinking partner for plans, drafts, summaries and decisions. Buffy follows the personal instructions you choose to save — and nothing you don\'t.', ['Streaming', 'Personal instructions', 'Projects']),
        featureCard('chat', 'Chat for focused work', 'A clean room for drafting, analysis and synthesizing research. Attach text files, a screenshot or a PDF for a model that can read it, and keep every thread in a project.', ['Markdown', 'PDF & image input', 'Conversation search']),
        featureCard('folder', 'Projects that hold context', 'Group conversations around a launch, a client or a book. Link threads, pick up where you left off, duplicate a project or archive it when it\'s done.', ['Link threads', 'Duplicate', 'Archive']),
        featureCard('cpu', 'Models on your terms', 'Connect OpenAI, Groq, OpenRouter or a local Ollama instance. Sable reads keys from server secrets, fails over when a provider stumbles, and never invents an answer when none is configured.', ['OpenAI-compatible', 'Failover', 'BYO keys']),
      ),
    ),
  )

  const how = h('section', { class: 'section section-tight', id: 'how' },
    h('div', { class: 'container' },
      h('div', { class: 'section-head' },
        h('p', { class: 'eyebrow' }, 'How it works'),
        h('h2', { class: 'section-title' }, 'From empty page to first reply in three steps.'),
      ),
      h('ol', { class: 'steps', style: { listStyle: 'none', padding: '0', margin: '0' } },
        h('li', { class: 'step' },
          h('div', { class: 'step-num' }, '01'),
          h('h3', null, 'Create your account'),
          h('p', null, 'Sign up with an email and a passphrase. Passwords are hashed with PBKDF2-SHA-256, and sessions live in HttpOnly cookies — never in browser storage.'),
        ),
        h('li', { class: 'step' },
          h('div', { class: 'step-num' }, '02'),
          h('h3', null, 'Connect a provider'),
          h('p', null, 'Add one secret to your deployment, such as ', h('code', null, 'GROQ_API_KEY'), ' or ', h('code', null, 'OPENAI_API_KEY'), '. Or point ', h('code', null, 'OLLAMA_BASE_URL'), ' at your own machine, or connect OmniRoute with ', h('code', null, 'OMNIROUTE_BASE_URL'), ' and ', h('code', null, 'OMNIROUTE_API_KEY'), '. The Models page shows what is ready.'),
        ),
        h('li', { class: 'step' },
          h('div', { class: 'step-num' }, '03'),
          h('h3', null, 'Start a conversation'),
          h('p', null, 'Open Buffy, Chat or Code, pick a model and send a message. Replies stream in as they are written, and every thread is saved to your private workspace.'),
        ),
      ),
    ),
  )

  const honest = h('section', { class: 'section section-tight', id: 'roadmap' },
    h('div', { class: 'container' },
      h('div', { class: 'section-head' },
        h('p', { class: 'eyebrow' }, 'No smoke and mirrors'),
        h('h2', { class: 'section-title' }, 'What\'s live today — and what isn\'t yet.'),
        h('p', { class: 'lede' }, 'Sable is built in milestones. We would rather show you the real boundary than fake a feature.'),
      ),
      h('div', { class: 'honest' },
        h('div', { class: 'honest-col' },
          h('h3', null, icon('check', 15), 'Live in this release'),
          h('ul', { class: 'check-list' },
            checkItem('check', 'Email accounts and sessions', 'PBKDF2-SHA-256 hashing (200,000 iterations), lockout after 5 failed attempts, and IP rate limits.'),
            checkItem('check', 'Buffy, Chat and Code', 'Streaming replies with failover across configured providers. Text attachments up to 40,000 characters each.'),
            checkItem('check', 'Sable Code workbench', 'A JavaScript scratchpad saved to your account, run in a sandboxed Web Worker in your own browser with a 5-second limit, plus line diffs — including suggested code against your draft.'),
            checkItem('check', 'GitHub repository browsing', 'Import from the workbench: browse your public GitHub repositories, open folders and diff a text file against your scratchpad before applying it. Read-only.'),
            checkItem('check', 'Website and app builder', 'Start a small site from an original starter template (blank page, landing page, to-do list or tip calculator), edit its HTML, CSS and JavaScript beside a sandboxed preview, then publish it at a public link on Sable. Templates are static starter files — nothing is generated by a model.'),
            checkItem('check', 'GitHub export for sites', 'From the site builder, add one commit of index.html, styles.css and app.js to a public GitHub repository you choose, with a Deployments page linking to each export. Sable never creates repositories, pushes to private ones, force-pushes or turns on GitHub Pages.'),
            checkItem('check', 'Video on your own ComfyUI server', 'Generate short text-to-video clips with free, open-source software only: ComfyUI and the Wan 2.1 T2V 1.3B model, on a server you run. Clips stream through Sable for their owner and stay on your ComfyUI server. Without COMFYUI_URL the page says so plainly — nothing is simulated and no paid video service is called.'),
            checkItem('check', 'Video timeline editor with AI', 'Join up to 12 clips on a timeline with crossfades, dips to black and wipes, add background music and voice-over, and trim, crop, caption, recolour, speed up or mute in the browser. Plan with AI asks your own connected model for the settings of the selected clip — it never sees the video or audio — and the whole timeline is rendered and downloaded in your browser, never uploaded.'),
            checkItem('check', 'Document exports', 'Download a reply or a full transcript as a real Word, Excel, PowerPoint, PDF, Markdown or plain-text file — built in your browser and saved straight to your device, never uploaded. The PDF uses standard fonts and Latin text only.'),
            checkItem('check', 'Images and PDFs in chat', 'Attach a PNG, JPEG, WebP, GIF or PDF up to 4 MB and send it as a native model input. Only models that can read it receive it — GPT-4o mini in this release.'),
            checkItem('check', 'Image generation', 'Generate images with OpenAI DALL·E 3 from a text prompt.'),
            checkItem('check', 'Video projects', 'Create, edit and attach licensed Pixabay media to canonical video projects.'),
            checkItem('check', 'Video studio', 'Generate a script and storyboard from an idea before creating a project.'),
            checkItem('check', 'Word, Excel and PowerPoint files', 'Attach DOCX, XLSX or PPTX files up to 8 MB. The server extracts their text and sends only that, so every connected model can read them; formatting, images and macros are not sent.'),
            checkItem('check', 'Projects', 'Create, rename, duplicate, archive and delete — conversations stay linked, never deleted with a project.'),
            checkItem('check', 'Model registry', 'Adapters for OpenAI, Groq, OpenRouter and Ollama, configured through server-side secrets.'),
            checkItem('check', 'Privacy controls', 'Personal instructions you can switch off, emailed account-deletion confirmation, and no analytics.'),
            checkItem('check', 'Integrations', 'Gmail, Calendar, Drive, GitHub, Slack and Notion through the provider’s own sign-in screen. Read-only actions you start yourself — no background sync.'),
            checkItem('check', 'Skills in chat', 'Switch read-only integrations on for a conversation and the assistant can call them on its own; every call is listed on the reply with the input it used and how it ended.'),
          ),
        ),
        h('div', { class: 'honest-col next' },
          h('h3', null, icon('clock', 15), 'Next on the roadmap'),
          h('ul', { class: 'check-list' },
            checkItem('clock', 'MP4 export from the browser', 'Render a finished video timeline to an MP4 file locally. Not built yet: timelines render and download in the browser, but only as WebM.', 'next'),
          ),
          h('p', { class: 'small muted', style: { marginTop: '18px' } }, 'Roadmap items are not available yet. Nothing on this list is simulated. Integration cards say plainly when their server settings are still missing.'),
        ),
      ),
    ),
  )

  const strip = h('section', { class: 'strip', 'aria-label': 'Security and privacy' },
    h('div', { class: 'container strip-grid' },
      h('div', { class: 'strip-item' }, icon('lock', 20), h('h3', null, 'Hashed by default'), h('p', null, 'PBKDF2-SHA-256 with 200,000 iterations (two chained rounds) and a unique salt for every account.')),
      h('div', { class: 'strip-item' }, icon('shield', 20), h('h3', null, 'Locked down'), h('p', null, 'Account lockout, IP rate limits, origin checks and a strict Content Security Policy.')),
      h('div', { class: 'strip-item' }, icon('key', 20), h('h3', null, 'Your data stays yours'), h('p', null, 'Every query is scoped to your user ID. Delete your account and everything goes with it.')),
      h('div', { class: 'strip-item' }, icon('eye', 20), h('h3', null, 'No surveillance'), h('p', null, 'No analytics, no session replay and no third-party scripts on any page.')),
    ),
  )

  const cta = h('section', { class: 'section section-tight' },
    h('div', { class: 'container' },
      h('div', { class: 'cta-band' },
        h('div', null,
          h('h2', null, 'Bring your own model. Keep your own data.'),
          h('p', null, 'Create an account, add a provider key to your deployment and start your first conversation in under two minutes. No credit card and no lock-in.'),
        ),
        h('a', { class: 'btn btn-primary btn-lg', href: '/signup', 'data-link': '' }, 'Start free', icon('arrowright', 17)),
        h('span', { class: 'cta-ornament', 'aria-hidden': 'true' }, brandMark(240)),
      ),
    ),
  )

  return frag(
    siteHeader(),
    h('main', null, hero, product, how, honest, strip, cta),
    siteFooter(),
  )
}
