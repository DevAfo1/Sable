// Models: what is connected, what each model is good for, and how to add a provider key.
import { ensureModels } from '../store.js'
import { h, icon, toast } from '../ui.js'
import { workspaceShell } from '../shell.js'
import { navigate } from '../router.js'

const PROVIDER_LINKS = {
  openai: { label: 'platform.openai.com/api-keys', href: 'https://platform.openai.com/api-keys' },
  groq: { label: 'console.groq.com/keys', href: 'https://console.groq.com/keys' },
  openrouter: { label: 'openrouter.ai/keys', href: 'https://openrouter.ai/keys' },
  ollama: { label: 'ollama.com/download', href: 'https://ollama.com/download' },
  omniroute: { label: 'github.com/cheaper-inference/OmniRoute', href: 'https://github.com/cheaper-inference/OmniRoute' },
}

const ENV_ROWS = [
  ['OPENAI_API_KEY', 'OpenAI', 'API key from your OpenAI account. Usage is billed by OpenAI.', 'openai'],
  ['GROQ_API_KEY', 'Groq', 'API key from Groq Cloud. A free tier with rate limits is available.', 'groq'],
  ['OPENROUTER_API_KEY', 'OpenRouter', 'API key from OpenRouter. The free model has daily limits.', 'openrouter'],
  ['OLLAMA_BASE_URL', 'Ollama', 'Public HTTPS base URL of your Ollama server (no /v1 suffix). Sable appends /v1 itself.', 'ollama'],
  ['OMNIROUTE_BASE_URL', 'OmniRoute', 'Public HTTPS base URL of your OmniRoute server (no /v1 suffix). Sable appends /v1 itself.', 'omniroute'],
  ['OMNIROUTE_API_KEY', 'OmniRoute', 'API key from the OmniRoute dashboard (API Keys page).', 'omniroute'],
]

function contextLabel(size) {
  if (!size) return '—'
  if (size >= 1_000_000) return `${Math.round(size / 1_000_000)}M tokens`
  if (size >= 1000) return `${Math.round(size / 1000)}k tokens`
  return `${size} tokens`
}

function titleCase(value) {
  if (value === 'pdf') return 'PDF'
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : '—'
}

function statusBadge(model) {
  if (model.available) return h('span', { class: 'badge badge-ok' }, icon('check', 12), 'Ready')
  return h('span', { class: 'badge badge-warn' }, icon('key', 12), `Needs ${model.requirement}`)
}

function modelCard(model) {
  return h('article', { class: 'model-card', 'aria-labelledby': `model-${model.id.replace(/[^a-z0-9]+/gi, '-')}` },
    h('div', { class: 'model-card-head' },
      h('div', { style: { minWidth: 0 } },
        h('h2', { id: `model-${model.id.replace(/[^a-z0-9]+/gi, '-')}` }, model.label),
        h('p', { class: 'model-provider' }, model.providerName),
      ),
      statusBadge(model),
    ),
    h('code', { class: 'model-id' }, `${model.provider} · ${model.model}`),
    h('p', { class: 'model-note' }, model.note),
    h('dl', { class: 'model-specs' },
      h('div', null, h('dt', null, 'Context'), h('dd', null, contextLabel(model.contextWindow))),
      h('div', null, h('dt', null, 'Inputs'), h('dd', null, (model.modalities || []).map(titleCase).join(', ') || 'Text')),
      h('div', null, h('dt', null, 'Coding'), h('dd', null, titleCase(model.coding))),
    ),
    model.available
      ? null
      : h('p', { class: 'card-sub', style: { margin: 0, fontSize: '13px' } },
        'Add ', h('code', { class: 'code-name' }, model.requirement), ' to this deployment to connect it.'),
  )
}

function setupSteps() {
  const code = (text) => h('code', { class: 'code-name' }, text)
  return h('ol', { class: 'step-list' },
    h('li', null, h('div', null,
      h('strong', null, 'Choose a provider and create a credential. '),
      'Use the links in the table above. OpenAI is paid per use; Groq, OpenRouter and Ollama have free options. For Ollama, you need a server that is reachable from the internet over HTTPS. OmniRoute is a separate self-hosted gateway: run it with npm or Docker, connect your providers, create an API key, and set both OmniRoute variables.',
    )),
    h('li', null, h('div', null,
      h('strong', null, 'Store it as a server secret. '),
      'In Freecode, open Project Secrets and add the variable name from the table with your key as its value. On your own Cloudflare account, run ',
      code('npx wrangler secret put OPENAI_API_KEY'), ' (or the matching name) in the project folder and paste the value when prompted. Never put real keys in source files, screenshots or chat.',
    )),
    h('li', null, h('div', null,
      h('strong', null, 'Publish or redeploy. '),
      'Secrets are injected when the Worker runs, so a new or changed key takes effect on the next deployment. The development preview cannot make outbound requests, so live replies are verified on the published site or on your own machine.',
    )),
    h('li', null, h('div', null,
      h('strong', null, 'Check the status here. '),
      'Press “Reload status”. Connected providers show a green Ready badge; Buffy, Chat and Code can then use them immediately, with no further configuration.',
    )),
  )
}

function routingCard() {
  return h('section', { class: 'card', 'aria-labelledby': 'routing-heading' },
    h('h2', { id: 'routing-heading' }, 'How a reply is chosen'),
    h('div', { class: 'stack', style: { gap: '12px', marginTop: '12px' } },
      h('div', { class: 'setting-row', style: { padding: 0 } },
        h('div', { class: 'grow' },
          h('strong', null, 'Auto'),
          h('p', null, 'Starts with the first connected provider in the order above. If a provider fails before sending text, Sable tries the next connected one and labels the reply as a fallback.'),
        ),
        h('span', { class: 'badge badge-accent' }, icon('zap', 12), 'Default'),
      ),
      h('div', { class: 'setting-row' },
        h('div', { class: 'grow' },
          h('strong', null, 'A specific model'),
          h('p', null, 'Pick any ready model from the model menu in Buffy, Chat or Code. The choice is saved per conversation, and the same failover applies if that provider is unavailable.'),
        ),
      ),
      h('div', { class: 'setting-row' },
        h('div', { class: 'grow' },
          h('strong', null, 'Images and PDFs'),
          h('p', null, 'These are sent only to a model whose Inputs list includes Image or PDF. A text-only selection is refused with an explanation, and automatic failover only tries other capable models, so an attachment is never silently dropped.'),
        ),
      ),
      h('div', { class: 'setting-row' },
        h('div', { class: 'grow' },
          h('strong', null, 'Word, Excel and PowerPoint'),
          h('p', null, 'DOCX, XLSX and PPTX files are read on the server and only their extracted text is sent, so every connected model can work with them. Formatting, images, charts and macros are not sent; a scanned, image-only document has no text to extract.'),
        ),
      ),
      h('div', { class: 'setting-row' },
        h('div', { class: 'grow' },
          h('strong', null, 'No provider connected'),
          h('p', null, 'Nothing is sent anywhere and no placeholder answer is invented. The composer explains what is missing and links back to this page.'),
        ),
      ),
    ),
  )
}

export async function modelsPage() {
  const data = await ensureModels(true)
  const models = data.models || []
  const ready = models.filter((model) => model.available)

  const reloadButton = h('button', { type: 'button', class: 'btn btn-secondary', onClick: reload }, icon('refresh', 16), 'Reload status')
  async function reload() {
    reloadButton.disabled = true
    reloadButton.replaceChildren('Checking…')
    try {
      await ensureModels(true)
      toast('Model status refreshed.', 'success')
      navigate('/app/models', { replace: true })
    } catch (error) {
      toast(error.message || 'Could not refresh model status.', 'error')
      reloadButton.disabled = false
      reloadButton.replaceChildren(icon('refresh', 16), 'Reload status')
    }
  }

  const page = h('div', { class: 'page' },
    h('div', { class: 'page-inner' },
      h('div', { class: 'page-head' },
        h('div', null,
          h('h1', null, 'Models'),
          h('p', null, 'Sable streams replies directly from an OpenAI-compatible provider you control. Connect one or more providers below — keys stay in server secrets and are never sent to the browser.'),
        ),
        h('div', { class: 'head-actions' }, reloadButton),
      ),

      ready.length
        ? h('div', { class: 'notice', role: 'status' },
          icon('check', 18),
          h('div', null,
            h('strong', null, `${ready.length} of ${models.length} model${ready.length === 1 ? ' is' : 's are'} ready. `),
            'Open Buffy or Chat and start writing. You can switch models from the menu beside the conversation title.',
          ),
        )
        : h('div', { class: 'notice notice-warn', role: 'status' },
          icon('alert', 18),
          h('div', null,
            h('strong', null, 'No model provider is connected. '),
            'Buffy, Chat and Code will explain this instead of sending a message. Follow the setup steps below, then reload this page.',
          ),
        ),

      h('div', { class: 'model-grid', style: { marginTop: '18px' } }, ...models.map(modelCard)),

      h('div', { class: 'stack', style: { marginTop: '18px' } },
        routingCard(),

        h('section', { class: 'card', 'aria-labelledby': 'setup-heading' },
          h('h2', { id: 'setup-heading' }, 'Connect a provider'),
          h('p', { class: 'card-sub' }, 'Each provider is enabled by its server-side settings. The table lists the exact names to use and where to get the credential.'),
          h('div', { class: 'prose', style: { maxWidth: 'none' } },
            h('div', { class: 'table-wrap' },
              h('table', null,
                h('thead', null, h('tr', null,
                  h('th', { scope: 'col' }, 'Variable name'),
                  h('th', { scope: 'col' }, 'Provider'),
                  h('th', { scope: 'col' }, 'What to store'),
                  h('th', { scope: 'col' }, 'Where to get it'),
                )),
                h('tbody', null, ...ENV_ROWS.map(([name, provider, detail, key]) => {
                  const link = PROVIDER_LINKS[key]
                  return h('tr', null,
                    h('td', null, h('code', null, name)),
                    h('td', null, provider),
                    h('td', null, detail),
                    h('td', null, h('a', { href: link.href, target: '_blank', rel: 'noopener noreferrer' }, link.label)),
                  )
                })),
              ),
            ),
          ),
          setupSteps(),
          h('div', { class: 'notice', style: { marginTop: '18px' } },
            icon('shield', 18),
            h('div', null,
              h('strong', null, 'What the browser can see. '),
              'Only whether a provider is ready. Keys are read in server code when a request is sent upstream, and error messages from providers are trimmed before they reach you.',
            ),
          ),
        ),
      ),
    ),
  )

  return workspaceShell({
    active: 'models',
    title: 'Models',
    sub: `${ready.length} ready`,
    children: page,
  })
}
