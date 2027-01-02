// Docs, blog, trust and legal pages. All copy describes what this build actually does.
import { h, frag, icon, renderMarkdown } from '../ui.js'
import { siteHeader, siteFooter } from './site.js'

/* ------------------------------ Tiny builders ----------------------------- */

const P = (...children) => h('p', null, ...children)
const C = (text) => h('code', null, text)
const H2 = (id, text) => h('h2', { id }, text)
const H3 = (text) => h('h3', null, text)
const listItems = (items) => items.map((item) => h('li', null, ...(Array.isArray(item) ? item : [item])))
const UL = (...items) => h('ul', null, ...listItems(items))
const OL = (...items) => h('ol', null, ...listItems(items))
const CALLOUT = (iconName, ...children) => h('div', { class: 'callout' }, icon(iconName, 18), h('div', null, ...children))
const EXTERNAL = (href, label) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label)

function pageWrap(active, ...main) {
  return frag(siteHeader(active), h('main', null, ...main), siteFooter())
}

/* ---------------------------------- Docs ---------------------------------- */

const DOC_NAV = [
  ['overview', 'Overview'],
  ['quick-start', 'Quick start'],
  ['providers', 'Connect a provider'],
  ['chat', 'Chat and attachments'],
  ['code', 'Sable Code workbench'],
  ['sites', 'Website and app builder'],
  ['video', 'Video'],
  ['projects', 'Projects'],
  ['integrations', 'Integrations'],
  ['skills', 'Skills in chat'],
  ['privacy', 'Instructions and privacy'],
  ['security', 'Security model'],
  ['data', 'Data and storage'],
  ['operate', 'Operating Sable'],
  ['limitations', 'Limitations and roadmap'],
]

function providerTable() {
  const rows = [
    ['OPENAI_API_KEY', 'OpenAI', 'GPT-4o mini', 'platform.openai.com/api-keys', 'https://platform.openai.com/api-keys', 'Paid, usage-based'],
    ['GROQ_API_KEY', 'Groq', 'Llama 3.3 70B', 'console.groq.com/keys', 'https://console.groq.com/keys', 'Free tier with rate limits'],
    ['OPENROUTER_API_KEY', 'OpenRouter', 'Llama 3.3 70B (free)', 'openrouter.ai/keys', 'https://openrouter.ai/keys', 'Free tier, limits vary'],
    ['OLLAMA_BASE_URL', 'Ollama', 'Llama 3.2', 'ollama.com/download', 'https://ollama.com/download', 'Your own hardware'],
    ['OMNIROUTE_BASE_URL', 'OmniRoute', 'auto', 'github.com/cheaper-inference/OmniRoute', 'https://github.com/cheaper-inference/OmniRoute', 'Self-hosted, free'],
    ['OMNIROUTE_API_KEY', 'OmniRoute', 'auto', 'OmniRoute dashboard', 'https://github.com/cheaper-inference/OmniRoute', 'Created in OmniRoute'],
  ]
  return h('div', { class: 'table-wrap' },
    h('table', null,
      h('thead', null, h('tr', null,
        h('th', { scope: 'col' }, 'Name on the server'), h('th', { scope: 'col' }, 'Provider'),
        h('th', { scope: 'col' }, 'Model in Sable'), h('th', { scope: 'col' }, 'Where to get it'), h('th', { scope: 'col' }, 'Cost'),
      )),
      h('tbody', null, ...rows.map(([name, provider, model, linkText, href, cost]) => h('tr', null,
        h('td', null, C(name)), h('td', null, provider), h('td', null, model),
        h('td', null, EXTERNAL(href, linkText)), h('td', null, cost),
      ))),
    ),
  )
}

export function docsPage() {
  const toc = h('aside', { class: 'doc-nav', 'aria-label': 'On this page' },
    h('h2', null, 'On this page'),
    ...DOC_NAV.map(([id, label]) => h('a', { href: `#${id}` }, label)),
  )

  const content = h('div', { class: 'doc-content prose' },
    H2('overview', 'Overview'),
    P('Sable is a small, complete AI workspace that runs on Cloudflare Workers with a D1 (SQLite) database. It ships three conversation surfaces — ', h('strong', null, 'Buffy'), ' for personal assistance, ', h('strong', null, 'Chat'), ' for focused productivity work and ', h('strong', null, 'Code'), ' for programming questions — plus projects, a website and app builder, a model registry, read-only integrations and account settings.'),
    P('There are no hidden prompts and no simulated answers. When a model provider is connected, replies stream straight from that provider to your browser. When none is connected, the composer tells you so and explains how to fix it.'),
    CALLOUT('info', h('strong', null, 'Preview versus published site. '), 'The development preview has no provider API key and no outbound network, so provider calls can only succeed once the site is published (or run on your own machine) with a provider API key set. In the preview you can attach files and see their chips, but Send stays disabled and no model reads an image or PDF there. Live image and PDF reading has not been verified in the preview — it stays untested until OPENAI_API_KEY is configured and the site is published.'),

    H2('quick-start', 'Quick start'),
    OL(
      ['Create an account', ' at ', h('a', { href: '/signup', 'data-link': '' }, '/signup'), '. You need an email, a display name, a password of at least 10 characters, and confirmation that you are 13 or older.'],
      ['Confirm your email', '. We send a one-time link that expires after 24 hours. Opening the page changes nothing by itself; press the button on it to confirm the address, which also signs you in. Sign-up cannot be completed until the operator has configured email delivery (see “Operating Sable”).'],
      ['Connect at least one provider', ' by adding a secret to your deployment (see the next section).'],
      ['Open ', h('a', { href: '/app/models', 'data-link': '' }, 'Models'), ' and check that the provider shows a green “Ready” badge.'],
      ['Go to ', h('a', { href: '/app/buffy', 'data-link': '' }, 'Buffy'), ' or ', h('a', { href: '/app/chat', 'data-link': '' }, 'Chat'), ' (or ', h('a', { href: '/app/code', 'data-link': '' }, 'Code'), '), pick a model and start writing.'],
    ),

    H2('providers', 'Connect a provider'),
    P('Sable speaks the OpenAI Chat Completions protocol, which OpenAI, Groq, OpenRouter, Ollama and OmniRoute all expose. Each provider is enabled when all of its required server-side settings are present:'),
    providerTable(),
    P('Add provider keys through your host’s secret settings (in Freecode: ', h('strong', null, 'Project Secrets'), '). On your own Cloudflare deployment you can use ', C('wrangler secret put OPENAI_API_KEY'), '. For Ollama, set ', C('OLLAMA_BASE_URL'), ' to a public HTTPS address that reaches your Ollama server — Sable appends ', C('/v1'), ' itself. For OmniRoute, run the self-hosted OmniRoute gateway on your own server, set ', C('OMNIROUTE_BASE_URL'), ' to its public HTTPS address (no ', C('/v1'), '), and set ', C('OMNIROUTE_API_KEY'), ' to a key from its dashboard. The OmniRoute model routes with ', C('auto'), ' and accepts text only.'),
    CALLOUT('shield', h('strong', null, 'Keys never reach the browser. '), 'The Worker reads them from the environment, uses them only in the upstream request, and sends the browser nothing but a “Ready” or “Needs key” badge. Never paste a key into chat, a project file or the browser console.'),
    H3('Failover and errors'),
    P('If the model you selected is ready, it is tried first. If the provider returns an error before any text is produced, Sable automatically retries with the other configured providers and tells you in the reply header which model answered. If every provider fails, nothing is saved as an assistant reply and you get a plain-language error.'),
    P('Requests time out after 90 seconds. Provider rate limits (HTTP 429) are surfaced as a suggestion to retry or switch models. Sable does not assume any provider offers unlimited free usage; check each provider’s current quotas.'),

    H2('chat', 'Chat and attachments'),
    UL(
      [h('strong', null, 'Streaming. '), 'Replies arrive token by token over Server-Sent Events. The Stop button cancels the request; any text already written is kept and marked as interrupted.'],
      [h('strong', null, 'Context. '), 'Sable sends the last 24 messages, dropping the oldest turns once the prompt approaches 60,000 characters. The current user message and its attachments are always included.'],
      [h('strong', null, 'Attachments. '), 'Up to three files per message. Text files can be up to 40,000 characters each and 90,000 in total (.txt, .md, .csv, .json, .log, .yml, .js, .ts, .py, .go, .rs, .java, .c, .cpp, .css, .html, .xml, .sql, .sh and similar). Images (.png, .jpg, .jpeg, .webp, .gif) and PDFs (.pdf) can be up to 4 MB each and 8 MB combined. Word, Excel and PowerPoint files (.docx, .xlsx, .pptx) can be up to 8 MB each and 16 MB combined. The paperclip opens an attach menu: ', h('strong', null, 'Choose files…'), ' opens your device’s file picker, and four bundled sample files (a PNG chart, a one-page PDF brief, a DOCX memo and a text file) let you try the picker without one. A sample is a real file loaded from this site and handed to the same file input, change handler and client-side checks as a file from your device; it does not call a model or invent a reply. In the preview you can pick and attach files, but nothing is sent: the development preview has no provider API key and no outbound network.'],
      [h('strong', null, 'Word, Excel and PowerPoint. '), 'These are not sent to the model as files. The server opens the document, extracts its visible text and sends only that text as a labelled block in your message. Because every model receives plain text, any connected model can read an Office file — no image or PDF capability is needed. Text is taken from the main document, headers, footers, footnotes, endnotes and comments in Word; from cell values, formula results and sheet names in Excel; and from slides and speaker notes in PowerPoint. Formatting, images, charts, shapes, macros, embedded objects and tracked deletions are not extracted, and legacy .doc, .xls and .ppt files are not accepted. Password-protected or encrypted files are refused, and a scanned, image-only document has no text to extract — no OCR is performed. Extracted text counts toward the same 40,000-character per-file and 90,000-character total limits as text files; longer documents are cut at 40,000 characters with a visible “truncated” note in the file label and a marker in the text. The server checks that the archive is a genuine Office file of the type its extension claims and that its contents are not damaged or oversized before extracting anything.'],
      [h('strong', null, 'Images and PDFs. '), 'These are sent as native inputs to the model — the image or PDF itself, not an OCR transcription or a locally invented description — so the quality of the answer depends on that model. Only models whose Inputs list includes Image or PDF can receive them; in this release that is GPT-4o mini, which needs OPENAI_API_KEY. The Groq, OpenRouter, OmniRoute and Ollama models listed here are text-only. A text-only selection is refused with an explanation, and automatic failover only tries other capable models, so an attachment is never silently dropped. The server checks each file’s real signature, not just its extension. Live reading of an image or PDF by a provider is not verified in the preview: the development preview has no provider API key and no outbound network, so the request format is checked against a stubbed provider in the test suite, and real answers can only be confirmed after OPENAI_API_KEY is set and the site is published.'],
      [h('strong', null, 'What is kept. '), 'Image and PDF bytes are held in memory for the request and sent to the provider; the database stores only the file name, type and size. Office files are also held in memory only: their extracted text goes to the provider with that one message, and the database stores only the file name, type, size and extracted character count — not the file and not its text. Files travel only with the message they are attached to — later follow-ups and referenced messages do not resend them.'],
      [h('strong', null, 'Exporting replies and transcripts. '), 'The Export button on a reply — also in the reply’s menu as Export reply… (key X) — turns that reply into a downloadable file: Word (.docx), Excel (.xlsx), PowerPoint (.pptx), PDF (.pdf), Markdown (.md) or plain text (.txt). Export transcript… in the conversation menu or the sidebar’s conversation menu does the same for every message with its author and time. Files are built in your browser from the Markdown and saved straight to your device — nothing is uploaded, rendered on the server or stored. Word files get headings, lists, quotes, code and real tables; Excel gets a Document sheet of every section plus one sheet per table, with number-like cells stored as numbers and every text cell kept as plain text (never a formula); PowerPoint gets a title slide and slides split by headings; the PDF is A4 with built-in fonts, tables and “Page X of Y” footers; Markdown is the original text and plain text is wrapped with aligned tables. The PDF cannot embed fonts or images, so characters outside Latin text appear as “?” and the download message says how many were replaced. The files are simplified documents, not exact visual copies of the conversation.'],
      [h('strong', null, 'Usage. '), 'Each completed reply records character counts and an estimated token count (characters ÷ 4) on the Settings page. These are estimates, not provider-reported billing figures.'],
      [h('strong', null, 'Rate limits. '), 'Each account can send 40 messages per 10 minutes and 400 per day.'],
    ),

    H2('code', 'Sable Code workbench'),
    P('On ', h('a', { href: '/app/code', 'data-link': '' }, 'Sable Code'), ', a collapsible Workbench sits between the conversation and the message box. It is a JavaScript scratchpad with one draft per account, a line diff, and a runner that executes the draft in your own browser.'),
    UL(
      [h('strong', null, 'Draft. '), 'The editor autosaves to your account a moment after you stop typing, and immediately when it loses focus. Each account has one draft, stored as plain text in D1 (', C('code_drafts'), '), up to 100,000 characters and 300 saves per 10 minutes. The status beside the buttons says “Draft saved”, “Unsaved changes…”, “Saving…” or why a save failed; a failed save leaves your text in the editor. A non-empty draft reopens the panel on your next visit.'],
      [h('strong', null, 'Sandbox. '), 'Run executes the draft in a dedicated Web Worker served from this site, inside your browser tab. The worker has no DOM, no cookies and no web storage, and the network and messaging globals are disabled (', C('fetch'), ', ', C('XMLHttpRequest'), ', ', C('WebSocket'), ', ', C('EventSource'), ', ', C('WebTransport'), ', ', C('importScripts'), ', ', C('Worker'), ', ', C('SharedWorker'), ', ', C('BroadcastChannel'), ', ', C('caches'), ', ', C('indexedDB'), ', ', C('navigator.sendBeacon'), ', ', C('postMessage'), ', ', C('close'), '). The draft is imported as a short-lived blob module, so the Content Security Policy allows ', C("script-src 'self' blob:"), ' — never ', C("'unsafe-eval'"), ' and never ', C("'unsafe-inline'"), ' — and workers only from this site. Runs stop when the code finishes, after 5 seconds, after 400 printed lines or after 40,000 printed characters, whichever comes first; the worker is terminated in every case, and Stop does the same immediately. ', h('strong', null, 'Nothing is executed on Sable’s servers.'), ' This is a real sandbox for everyday code and infinite loops, not a claim of protection against browser engine bugs.'],
      [h('strong', null, 'Output. '), 'console.log, info, warn, error, debug, table, dir and clear are captured and shown under the editor with the elapsed time; uncaught errors and unhandled promise rejections are reported. One printed line is capped at 4,000 characters, long strings, large arrays and deep objects are shortened, and circular references are marked instead of breaking the printer.'],
      [h('strong', null, 'Diffs. '), '“Changes since last run” compares the editor with the code from the most recent run, highlights added and removed lines and collapses long unchanged stretches. It updates while you edit and is informational only. Every fenced code block in a complete Sable Code reply also gets “Diff with scratchpad”, which compares the suggested code with your draft; pressing Insert into scratchpad (when the draft is empty) or Replace scratchpad copies the suggestion into the editor and saves it. Nothing changes your draft unless you press that button.'],
      [h('strong', null, 'Importing from GitHub. '), '“Import from GitHub” opens a browser for your public GitHub repositories using the connection you made on ', h('a', { href: '/app/integrations', 'data-link': '' }, 'Integrations'), '. Nothing is fetched until you open the browser, and then only the folder you open or the file you pick (at most 120 GitHub reads per 10 minutes per account). Only regular text files from public repositories are read: private repositories, symbolic links, submodules and binary files are refused, files over 200 KB are too large, and text longer than 100,000 characters is cut there and marked as truncated. A picked file is shown as a diff against your draft and only replaces or inserts into the editor when you press Apply; nothing is ever written to GitHub, and a connection problem links straight to Integrations. If the operator has not set up the GitHub integration, the browser shows the honest “GitHub is not set up on this deployment yet” state, names the missing settings and loads nothing from GitHub; if you have not connected GitHub, it links to Integrations and loads nothing.'],
      [h('strong', null, 'What it is not. '), 'The workbench runs JavaScript only: no other languages, no packages, no terminal and no file system, and it never edits, commits or pushes to GitHub. The draft stays in Sable’s database and your browser; it is sent to a model only if you type, paste or attach it in a message. A draft over 100,000 characters is neither saved nor run.'],
    ),

    H2('sites', 'Website and app builder'),
    P('Open ', h('a', { href: '/app/sites', 'data-link': '' }, 'Sites'), ' to build small web pages and apps in your browser. A site is three files — ', C('index.html'), ' (the body), ', C('styles.css'), ' and ', C('app.js'), ' — edited beside a live preview and published at a public link on this site.'),
    UL(
      [h('strong', null, 'Templates, not generation. '), 'New site starts from one of four original starter templates: a blank page, a landing page, a to-do list or a tip calculator. They are hand-written static files you can edit or replace freely. No model writes, reviews or changes your site, and nothing is sent to a provider.'],
      [h('strong', null, 'Editing. '), 'The three file tabs switch by click or with the arrow keys (Home and End jump to the first and last). Each file is capped at 60,000 characters and all three together at 120,000, and the character count sits above the editor. Edits autosave about a second after you stop typing, and Save, Preview and Publish each save pending edits first. A failed save says so in plain words and leaves your text in the editor. Each account can keep up to 100 sites.'],
      [h('strong', null, 'Draft and published page are separate. '), 'Saving writes only your draft (the ', C('sites'), ' table, visible to you alone). Preview shows the saved draft in the sandboxed preview pane and only you can open it (', C('/preview/sites/:id'), '). Publish copies the draft into a separate published snapshot and gives it a random public address, ', C('/sites/<slug>'), '. Editing a published site never changes the live page until you press Publish changes — the builder and the Sites list both say when there are unpublished changes. Unpublish asks first, then clears the snapshot and the address immediately, so the old link stops working; publishing again creates a new address.'],
      [h('strong', null, 'Sandbox. '), 'A published page and its preview are assembled into one HTML document and served with their own Content Security Policy: ', C('sandbox allow-scripts allow-forms allow-modals'), ' (never ', C('allow-same-origin'), '), ', C("default-src 'none'"), ', ', C("connect-src 'none'"), ', ', C("form-action 'none'"), ', ', C("base-uri 'none'"), ', images and media only from ', C('data:'), ' or ', C('blob:'), ', fonts only from ', C('data:'), ', and ', C("frame-ancestors 'none'"), ' (previews: ', C("'self'"), ', so only Sable can frame them). Because the sandbox omits same-origin, the page runs in a unique opaque origin: its scripts cannot read Sable’s cookies or call Sable’s API, cannot use cookies, local storage or IndexedDB, and cannot make network requests. Published pages are also sent with ', C('X-Frame-Options: DENY'), ', ', C('Cache-Control: no-store'), ', ', C('Referrer-Policy: no-referrer'), ' and nosniff. The page title is HTML-escaped, and a ', C('</style'), ' or ', C('</script'), ' sequence inside your CSS or JavaScript is neutralised so it cannot break out of its element. The preview pane on the Sites page uses the same sandbox inside an iframe, and Sable’s own pages allow frames only from this site.'],
      [h('strong', null, 'Exporting to GitHub. '), 'In the builder, “Export to GitHub” adds one commit to a public GitHub repository you choose: index.html, styles.css and app.js, at the repository root or in a folder you name. Pending edits are saved first, so the commit matches the editor. Files with those names already in that folder are replaced by that commit; if something else blocks the folder, or the branch moved while you were exporting, the export is refused with a plain message inside the dialog and nothing is overwritten. Every export is listed on the Deployments page with a link to its commit. Sable does not create repositories, write to private repositories, create branches, open pull requests, delete or force-push, and it does not turn on GitHub Pages or any other hosting — serving the exported files is up to you (at most 20 exports per 10 minutes per account).'],
      [h('strong', null, 'What it is not. '), 'Sites publishes on this Sable deployment and can be exported as one commit to GitHub; Sable does not deploy a site to another host. Because of the sandbox, a page cannot fetch data from an API, load external scripts, styles, images or fonts, or store anything in the browser; images and fonts have to be inline or data URLs. There is no server-side code: a site is static HTML, CSS and JavaScript that runs in each visitor’s browser.'],
    ),

    H2('video', 'Video'),
    P('Open ', h('a', { href: '/app/video', 'data-link': '' }, 'Video'), ' to generate short text-to-video clips on a ', h('strong', null, 'ComfyUI'), ' server the operator runs themselves, using free and open-source software only: ComfyUI and the open-weight Wan 2.1 T2V 1.3B model. Sable never calls a paid video service, and nothing is simulated.'),
    UL(
      [h('strong', null, 'Where it runs. '), 'Video needs ', C('COMFYUI_URL'), ' on the server (an ', C('http://'), ' or ', C('https://'), ' address with no credentials in it). When it is missing or unusable, the page shows a setup card naming the setting and the form stays hidden — no sample clip, no placeholder video. ', C('COMFYUI_API_TOKEN'), ' is optional and sent as a Bearer token when the ComfyUI server requires one. The operator installs ComfyUI and the Wan 2.1 T2V 1.3B model files on their own machine or server; Sable does not bundle or host either.'],
      [h('strong', null, 'What is sent, what comes back. '), 'Each Generate press fills the official Wan 2.1 T2V 1.3B API-format workflow — 832×480, 33 frames at 16 fps (about two seconds), 30 steps, cfg 6, the ', C('uni_pc'), ' sampler, your prompt, your negative prompt (prefilled with the official Wan default) and the seed you type (0 to 4294967295) or a random one — and submits it to the ComfyUI server. Sable then asks ComfyUI for the job’s history every few seconds until a video file appears, the job fails, or 30 minutes pass; the card shows the elapsed time while it works. A ComfyUI refusal, a rejected workflow, an unreachable server or an error page each becomes a plain message, never raw upstream HTML. Each account runs one video at a time and can start at most 5 per 10 minutes.'],
      [h('strong', null, 'A custom workflow. '), 'If the operator sets ', C('COMFYUI_VIDEO_WORKFLOW'), ' to a ComfyUI API-format workflow in JSON with ', C('{{PROMPT}}'), ', ', C('{{NEGATIVE}}'), ' and ', C('{{SEED}}'), ' placeholders, Sable runs that workflow instead of the default one (the seed stays a whole number, and placeholder text inside your prompt is never filled in again). ', C('COMFYUI_VIDEO_MODEL'), ' only changes the model label shown on the page; it never changes which model runs.'],
      [h('strong', null, 'Where the video lives. '), 'ComfyUI generates and stores every clip on its own server. Sable keeps only your prompt, negative prompt, seed, the model label, the status, any error, the file name and timestamps in its database; the video bytes are streamed through Sable to you alone at ', C('/api/videos/:id/file'), ' (byte ranges supported, never cached) and are never stored by Sable. Removing a video deletes Sable’s entry and prompt; it does not cancel the job on the ComfyUI server or delete the file there. Audit entries record the model and seed only, never the prompt.'],
      [h('strong', null, 'Editing clips. '), 'A finished clip has an ', h('strong', null, 'Edit'), ' button that opens a timeline editor in the browser. The clip you opened is the first clip; **Add clip** joins up to 12 clips in all — other finished clips from your Video library or video files from your own device — and each clip has its own trim start and end (in milliseconds), look (none, warm, cool, mono, vivid or film) and speed from 0.25× to 4×. Frame (original, 16:9, 1:1, 9:16 or 4:5, centre-cropped), a caption of up to 120 characters (top, middle or bottom) and mute apply to the whole timeline. Clips can be moved earlier or later or removed, and every clip after the first can enter through a cut, crossfade, dip to black or a wipe: the transition length (100–4000 ms) overlaps the two clips it joins, up to half of the shorter one. **Background music** (volume, loop to the end or play once) and any number of **voice-over** files (start time and volume each; up to 12) can be added from your device. The preview plays the selected clip; Export renders the whole timeline. ', h('strong', null, 'Plan with AI'), ' asks your connected model for the selected clip’s trim, look and speed and the timeline’s frame, caption, caption position and mute at ', C('/api/videos/:id/edit-plan'), ' — the model sees only your edit request, that clip’s length and its frame size, never the video itself, its file name, your stored prompt or any audio, and the plan is validated and clamped before it is used (adjusted values are listed in the reply; transitions, music and voice-over are left as you set them). Without a configured provider the dialog says so and names the missing server setting. ', h('strong', null, 'Export clip / Export timeline'), ' renders the whole timeline in your browser with canvas, WebAudio and MediaRecorder and downloads the file (WebM, or MP4 where the browser records it); the clips’ sound, the music and the voice-overs are mixed into the recording only, never played to your speakers. Nothing is uploaded or stored on the server, and there is no server-side rendering: library clips stream from Sable as in the player, and device video, music and voice-over files stay in the browser. If the browser has no MediaRecorder or canvas capture, the dialog says so and leaves Export disabled. A project is capped at 12 clips, 300 seconds of timeline and 15 MB per audio file; browsers usually drop clip audio above 2× speed; and because rendering happens in real time, clip boundaries and audio can drift by a frame or so.'],
      [h('strong', null, 'What it is not. '), 'It is not a hosted video service and it does not generate images. Generated clips are short and silent, one job at a time; the model and the GPU are the operator’s, so speed and quality depend on that server.'],
    ),
    CALLOUT('info', h('strong', null, 'Operator setup. '), 'Set ', C('COMFYUI_URL'), ' to your ComfyUI server, optionally ', C('COMFYUI_API_TOKEN'), ', ', C('COMFYUI_VIDEO_WORKFLOW'), ' and ', C('COMFYUI_VIDEO_MODEL'), '. Without ', C('COMFYUI_URL'), ' the Video page says “Video generation is not set up on this deployment”, names the missing setting and offers no form. In the development preview there is no outbound network and no ComfyUI server, so that setup card is what you see there.'),
    P('Live ComfyUI generation is unverified in this workspace. The preview has no outbound network or GPU, so the workflow payload, polling, streaming, timeouts, refusals, rate limits and ownership are verified against a stubbed ComfyUI server in the API tests, and the page in DOM tests. AI edit planning is verified against a stubbed model provider (validation, clamping, rate limit, audit, no video bytes sent), and the editor’s helpers, timeline controls and dialog in jsdom; a real browser export of an edited timeline — canvas compositing through transitions, WebAudio mixing of clips, music and voice-over, and MediaRecorder — has not been run here, because the preview has no finished clip and the test DOM cannot record video or play audio. Transitions and audio mixing are rendered in real time, so the first real-browser exports should be checked for timing drift.'),

    H2('projects', 'Projects'),
    P('Projects are lightweight containers for conversations. Create one from ', h('a', { href: '/app/projects', 'data-link': '' }, 'Projects'), ' with a name and optional description. From a project page you can start a Buffy, Chat or Code conversation in its context, and Sable adds the project name and description to the system prompt.'),
    UL(
      'Rename or re-describe a project at any time.',
      'Archive hides a project from the active list without deleting anything; restore it whenever you like.',
      'Duplicate copies the project, its 20 most recent conversations and up to 150 messages.',
      'Delete removes the project only. Linked conversations stay in your workspace, unlinked.',
    ),

    H2('integrations', 'Integrations'),
    P('Sable can connect to Gmail, Google Calendar, Google Drive, GitHub, Slack and Notion using each provider’s own OAuth sign-in screen. Open ', h('a', { href: '/app/integrations', 'data-link': '' }, 'Integrations'), ' from the workspace sidebar. Each card states in plain words what Sable can read and what it cannot do; the same explanation appears on the provider’s approval screen. A connection attempt only completes in the same signed-in browser session that started it, and each attempt works once.'),
    P('Integrations are read-only, with one exception: the site export you confirm yourself. Sable contacts a provider only when you press Connect, an action button, or Disconnect on the Integrations page, when you open the Code workbench’s Import from GitHub browser and choose a repository, folder or file, when you press “Export to GitHub” in the site builder, or when the assistant calls a skill you switched on for the current conversation (see “Skills in chat”). Apart from that one commit to a public GitHub repository — index.html, styles.css and app.js, replacing any files with those names in the folder you chose — nothing syncs in the background, no email is sent, no message is posted and nothing is edited or deleted at the provider. Buffy, Chat and Code never receive integration tokens: the server calls the provider on the assistant’s behalf, and only for skills enabled in that conversation whose provider is set up and connected.'),
    UL(
      [h('strong', null, 'Gmail: '), 'the sender, subject, date and short preview of up to 8 inbox messages (or 8 messages matching a search you type), with links that open Gmail in a new tab.'],
      [h('strong', null, 'Google Calendar: '), 'the title, time, location and link of up to 10 upcoming events on your primary calendar.'],
      [h('strong', null, 'Google Drive: '), 'the name, type, modification date and link of up to 10 recently modified files. File contents are not requested.'],
      [h('strong', null, 'GitHub: '), 'your public repositories’ names, descriptions, languages, star counts and last-updated times. The same connection also powers the Code workbench’s Import from GitHub browser: public repository folders and the text of a file you pick (files over 200 KB are refused, text is cut at 100,000 characters). Private repositories are excluded, folders, symbolic links, submodules and binary files are never imported, and nothing is ever written to GitHub.'],
      [h('strong', null, 'Slack: '), 'public channel names, topics or purposes, and member counts for up to 20 channels. Messages and files are never requested.'],
      [h('strong', null, 'Notion: '), 'titles, types, edit dates and links of up to 10 pages and databases you selected on Notion’s approval screen. Page contents are not requested.'],
    ),
    P('Tokens are encrypted with AES-256-GCM before they are stored, using a key derived from the server secret ', C('TOKEN_ENCRYPTION_KEY'), '. They never reach the browser, the audit log or any API response. Disconnecting asks the provider to revoke the token where the provider supports it, always deletes Sable’s stored copy, and cancels any pending connection attempt; deleting your account removes connections and pending attempts as well.'),
    CALLOUT('info', h('strong', null, 'Operator setup. '), 'Each card shows whether its server settings exist. Connecting needs an OAuth app registered with the provider and its client ID and secret stored as server secrets (see “Operating Sable”). Until then the card says “Not set up” and Connect is not offered — nothing is simulated. Opening Import from GitHub without those settings shows “GitHub is not set up on this deployment yet” and loads nothing from GitHub.'),

    H2('skills', 'Skills in chat'),
    P('Skills let the assistant use the read-only integrations above while it answers. The layers button beside the paperclip in the composer opens the picker for the current conversation. Each skill is an existing integration action — Gmail newest inbox messages, Google Calendar upcoming events, Google Drive recently modified files, GitHub public repositories, Slack public channels and Notion page search — and each is available only when its provider is set up on the server and connected on ', h('a', { href: '/app/integrations', 'data-link': '' }, 'Integrations'), '. Rows that cannot be used are disabled and say why: “Needs … on the server” or “Connect … on the Integrations page to use it”.'),
    P('The picker also lists 30 instruction skills copied from upstream repositories and libraries, including GameFactory (game generation), Stickman video director, Contentskills, Google Filament engineering, Huobao Drama, Cinematic scroll, SecVibe, MetalForge, slapps, Manus, Bklit, KokonutUI, Motion, Anime.js, HorizonX, Libraries.dev, Bencho, BoardUI, beUI, Transitions.dev, Arc UI, Kobra, EvilCharts, high-craft UI transitions, Inspora, Oversight, Devault, Scrolltide, Grainient and on.design. They need no connection or server secret. Turning one on adds its description, requirements and guide excerpt to the system prompt. They add no tools: the assistant cannot run FFmpeg, Python, game engines or build tools, call video or image APIs, or publish posts from Sable. It must say plainly which local computer, software, GPU, account or API key the person must supply, and must never claim a video, game, render or post was made when it was not.'),
    UL(
      [h('strong', null, 'Switched on per conversation. '), 'A skill is on for one conversation at a time, and switching it on or off saves immediately. A new chat keeps the skills you switched on before its first message and sends them with that message when the conversation is created. At most 12 skills can be on in one conversation.'],
      [h('strong', null, 'Runs by itself, logged every time. '), 'An enabled skill needs no per-call confirmation: when it helps, the assistant calls the skill and may pass only an optional search phrase (at most 120 characters). Every call is listed on the reply — live while it runs and again whenever the conversation is reopened — with the skill name, provider, the input it passed and how it ended: running, the number of items returned, refused, or failed with the reason. Calls for skills that are disabled, unknown, malformed or over a limit are refused and logged too, never hidden.'],
      [h('strong', null, 'What the assistant receives. '), 'The result goes back to the model labelled as untrusted data — a short title and up to 12 items as JSON, at most 6,000 characters — and is never treated as instructions. The model is offered tools only for the enabled skills whose provider is configured and connected at that moment; with none, the request carries no tools at all.'],
      [h('strong', null, 'Read-only. '), 'Skills can only read. None of them sends or replies to email, posts a message, or uploads, edits or deletes anything at a provider, and nothing syncs in the background.'],
      [h('strong', null, 'Limits. '), 'At most 6 skill calls and 3 model rounds per message; further calls are refused and logged. Each account can run 30 skill calls per 10 minutes per provider and 60 per 10 minutes in total.'],
      [h('strong', null, 'Kept with the reply. '), 'The call log is stored with the reply it belongs to. Deleting a reply removes its calls; purging a conversation or deleting your account removes its skills and calls as well.'],
    ),
    P('Live model tool-calling and real skill execution are unverified without a provider API key, OAuth credentials or outbound network. The development preview has no provider API key, no OAuth credentials and no outbound network, so every skill row there is disabled with its honest note and no tool call can be made from the browser. The call path, refusals, limits and cleanup are covered by API tests against a stubbed provider, and the picker and call log by DOM tests.'),

    H2('privacy', 'Personal instructions and privacy'),
    P('In Settings you can save personal instructions — preferences such as tone, format or background context — and choose whether Buffy, Chat and Code may use them. When the toggle is off, the instructions are not sent to any provider.'),
    P('Your conversations are stored only in this deployment’s D1 database. Sable does not train models on your data and includes no analytics, advertising or session replay. When you send a message, its text and the context described above are transmitted to the provider you selected; that provider’s terms and privacy policy apply to its handling of the request.'),
    P('Deleting a conversation hides it and its messages immediately; it can be restored for 10 minutes, after which the conversation, its messages and its skill call log are permanently removed. Deleting your account takes two steps: enter your password in Settings and we email a one-time link that expires after 30 minutes; opening it and pressing the delete button then permanently removes your profile, preferences, projects, conversations, messages (including bookmarks, tags and references), conversation skills, skill call logs, usage records, sessions, pending email links, connected integrations and pending connection attempts, saved sites, deployment history, video entries (video files themselves live on the operator’s ComfyUI server and are not touched), and audit entries. Nothing is deleted until the emailed link is confirmed, and changing your password cancels any pending deletion link.'),

    H2('security', 'Security model'),
    UL(
      [h('strong', null, 'Passwords: '), 'PBKDF2-SHA-256, 200,000 iterations (two chained 100,000-iteration rounds), 16-byte random salt per user, compared in constant time.'],
      [h('strong', null, 'Sessions: '), 'A random 256-bit token in an HttpOnly, SameSite=Lax cookie (Secure over HTTPS) for 30 days. The database stores only its SHA-256 hash, so a database leak does not expose live sessions.'],
      [h('strong', null, 'Lockout: '), 'Five failed sign-ins lock the account for 15 minutes. Sign-in, registration, email confirmation links and deletion requests are rate-limited by IP and address; password changes, profile and preference edits, and project changes (including a tighter limit on duplication) are rate-limited per account. Integration connects, disconnects and actions carry their own per-account limits, the OAuth callback is limited per IP, skill calls are limited per account (30 per provider and 60 in total per 10 minutes), and video starts are limited to 5 per 10 minutes per account, one job at a time.'],
      [h('strong', null, 'Email links: '), 'Confirmation and deletion links are single-use, expire (24 hours and 30 minutes), and only a SHA-256 hash of each token is stored. Each token is bound to one purpose, so a deletion link cannot confirm an email and vice versa. Emails are plain text. Opening a link never changes anything: the token is only sent when the button on the page is pressed, so link scanners and email previews cannot trigger it.'],
      [h('strong', null, 'Integrations: '), 'OAuth state values are 256-bit random, stored only as SHA-256 hashes, single-use, valid for 10 minutes and bound to the signed-in session that started the connection; the callback redirects only to the fixed Integrations page, never to a supplied address. Access and refresh tokens are encrypted at rest with AES-256-GCM using a key derived from ', C('TOKEN_ENCRYPTION_KEY'), ', and no API response ever includes them. Every integration query is scoped to the signed-in user, and provider API calls happen only inside an action request that person started.'],
      [h('strong', null, 'Sign-up privacy: '), 'Registration replies the same way whether or not the address already has an account, and does the same work either way. An existing account receives a “someone tried to sign up” email instead of a new account; nothing about it changes.'],
      [h('strong', null, 'Request checks: '), 'State-changing API calls must come from the same origin, and every input is validated and length-limited on the server.'],
      [h('strong', null, 'Headers: '), 'Responses send a strict Content Security Policy (scripts and styles from this site only — plus blob: modules for the Code workbench sandbox — connections to this site only, workers only from this site, frames only from this site for the sandboxed site previews and never from other sites, no plugins and neither unsafe-eval nor unsafe-inline), nosniff, frame denial for Sable’s own pages, HTTP Strict Transport Security, Cross-Origin-Opener-Policy and Cross-Origin-Resource-Policy set to same-origin, a referrer policy and a restrictive permissions policy.'],
      [h('strong', null, 'Ownership: '), 'Every conversation, message, project, site, video and preference query includes the signed-in user’s ID. There is no endpoint that returns another user’s rows, another account’s site answers 404 on every route (including its preview), and another account’s video answers 404 on its status, file, edit-plan and delete routes. AI edit planning is limited to finished clips and to 20 plans per 10 minutes per account, and the model receives only the edit request, the clip’s length and its frame size — never the video bytes, the file name or the stored prompt.'],
      [h('strong', null, 'Audit log: '), 'Account, project, conversation, site and skill-call events are recorded with an IP address for troubleshooting and abuse review. Site events keep the site name or its public link only — never the site’s code; skill events record the skill and conversation id, never the search input or the result; video events record the model and seed only, never the prompt, and AI edit-plan events record the model only.'],
      [h('strong', null, 'Published sites: '), 'A site’s public page and the owner’s preview are served as untrusted documents in a sandbox without same-origin access, with no network, no storage and no way to reach Sable’s cookies or API. Creating, saving, publishing, unpublishing and deleting sites are rate limited per account (30, 300, 60 and 60 per 10 minutes).'],
    ),

    H2('data', 'Data and storage'),
    P('Sable uses twenty-two tables in D1: ', C('users'), ', ', C('sessions'), ', ', C('rate_limits'), ', ', C('user_preferences'), ', ', C('projects'), ', ', C('conversations'), ', ', C('messages'), ', ', C('usage_events'), ', ', C('audit_logs'), ', ', C('message_references'), ', ', C('message_bookmarks'), ', ', C('message_tags'), ', ', C('email_tokens'), ', ', C('integrations'), ', ', C('integration_states'), ', ', C('conversation_skills'), ', ', C('skill_calls'), ', ', C('code_drafts'), ', ', C('sites'), ', ', C('deployments'), ', ', C('videos'), ' and ', C('schema_migrations'), '. The schema is created automatically on first request, so there is no separate migration step for a fresh deployment. ', C('schema_migrations'), ' records one-time data fixes; the only one so far treats accounts that existed before email confirmation was added as confirmed, once, on the first request after the upgrade. Video rows hold only the prompt, negative prompt, seed, model label, status, error, file name and timestamps — the video bytes stay on the operator’s ComfyUI server and never enter the database.'),
    P('Preview and published sites use separate storage. Data you create while previewing will not appear on the live site, and the reverse is also true. Cloudflare D1 handles backups and replication for published databases according to your account’s plan.'),

    H2('operate', 'Operating Sable'),
    P('The project is a single Worker with static assets in ', C('public/'), '. ', C('worker.js'), ' routes API calls, attaches security headers and serves the single-page app for known routes; unknown paths return a real 404 page.'),
    UL(
      [h('strong', null, 'Bindings: '), 'D1 database as ', C('DB'), ', static assets as ', C('ASSETS'), '.'],
      [h('strong', null, 'Model providers (optional): '), C('OPENAI_API_KEY'), ', ', C('GROQ_API_KEY'), ', ', C('OPENROUTER_API_KEY'), ', ', C('OLLAMA_BASE_URL'), ', ', C('OMNIROUTE_BASE_URL'), ' and ', C('OMNIROUTE_API_KEY'), '.'],
      [h('strong', null, 'Email delivery: '), C('RESEND_API_KEY'), ' and ', C('EMAIL_FROM'), ', both required for sign-up, resending confirmation links and confirming account deletion. Sable sends through Resend’s HTTP API. Without both settings, those actions refuse with a plain message and nothing is sent or faked.'],
      [h('strong', null, 'Integrations (optional, one OAuth app per provider): '), C('GOOGLE_CLIENT_ID'), ' and ', C('GOOGLE_CLIENT_SECRET'), ' (Gmail, Calendar and Drive), ', C('GITHUB_CLIENT_ID'), ' and ', C('GITHUB_CLIENT_SECRET'), ', ', C('SLACK_CLIENT_ID'), ' and ', C('SLACK_CLIENT_SECRET'), ', ', C('NOTION_CLIENT_ID'), ' and ', C('NOTION_CLIENT_SECRET'), ', plus ', C('TOKEN_ENCRYPTION_KEY'), ' (at least 16 random characters). Register ', C('https://<your-host>/api/integrations/callback'), ' as the redirect URI in each provider’s app settings. Changing ', C('TOKEN_ENCRYPTION_KEY'), ' makes existing connections unreadable; disconnect and reconnect them. Skills need no separate setting: a skill is offered to the assistant once a model provider is connected and that provider’s integration is set up and connected.'],
      [h('strong', null, 'Video (optional): '), C('COMFYUI_URL'), ' (required for video — your own ComfyUI server, ', C('http://'), ' or ', C('https://'), ', no credentials in the URL), and optionally ', C('COMFYUI_API_TOKEN'), ' (sent as a Bearer token), ', C('COMFYUI_VIDEO_WORKFLOW'), ' (ComfyUI API-format workflow JSON with ', C('{{PROMPT}}'), ', ', C('{{NEGATIVE}}'), ' and ', C('{{SEED}}'), ' placeholders) and ', C('COMFYUI_VIDEO_MODEL'), ' (the label shown on the page). Install ComfyUI and the Wan 2.1 T2V 1.3B model files on that server yourself; Sable only talks to it over HTTP. Without ', C('COMFYUI_URL'), ' the Video page shows its setup card and nothing is simulated.'],
      [h('strong', null, 'No build step: '), 'the frontend is plain ES modules and CSS, so there is nothing to compile or keep up to date.'],
    ),

    H2('limitations', 'Limitations and roadmap'),
    P('Being explicit about the boundary is part of the product. The following are ', h('strong', null, 'not'), ' available in this release:'),
    UL(
      'Google or GitHub sign-in. Password changes work from Settings while signed in; password resets by email are available from the sign-in page.',
      'Reading images or PDFs with text-only models. Images and PDFs work only with a model that supports them (GPT-4o mini in this release); the Groq, OpenRouter and Ollama models accept text attachments only. Word, Excel and PowerPoint files are different: their text is extracted on the server, so every model can read them, but formatting, images, charts and macros are not sent.',
      'Office formats beyond DOCX, XLSX and PPTX: legacy .doc, .xls and .ppt files, password-protected files, and OCR for scanned or image-only documents are not supported.',
      'Confirmed live image or PDF answers in the development preview. The preview has no provider API key and no outbound network, so picking, checking and attaching files can be tried there, but the actual read by GPT-4o mini is unverified until OPENAI_API_KEY is set on a published site. No stub or fake model reply is shown in its place.',
      'Confirmed live Sable Code replies with the code-block “Diff with scratchpad” button in the development preview. The preview has no provider API key and no outbound network, so no reply with code blocks can be produced there; the button appears only on complete replies on the Code surface and is covered by DOM tests.',
      'Internet browsing, file-system access, code execution on Sable’s servers, or any other tool use inside chat beyond the six read-only skills. Code in the workbench runs only in your browser: JavaScript only, with no packages, no DOM access and no network access for the code.',
      'Document exports beyond Word, Excel, PowerPoint, PDF, Markdown and plain text, and exports with images, charts, embedded fonts or exact page layout. Exports are built in your browser and are simplified documents; the PDF uses the standard fonts and only Latin text. They were checked with Sable’s own Office reader, byte-level PDF checks and DOM tests, not opened in Microsoft Office or a desktop PDF viewer.',
      'Live GitHub OAuth and contents API reads are unverified in this workspace. The development preview has no GitHub OAuth credentials, no provider API key and no outbound network, so opening Import from GitHub there shows the honest “GitHub is not set up on this deployment yet” state and loads nothing from GitHub, and Export to GitHub shows the not-configured or not-connected message instead of repositories. Listing repositories, folders and files, comparing an imported file and pushing a site as one commit are covered by the API tests against a stubbed GitHub API and by DOM tests against a fake API client, not by a live GitHub account.',
      'AI-written sites or apps, and deploying a site to another host. Sites starts from four hand-written templates and publishes at /sites/<slug> on this deployment; you edit the HTML, CSS and JavaScript yourself. You can export a site as one commit of index.html, styles.css and app.js to a public GitHub repository you own with “Export to GitHub” in the builder, but Sable does not turn on GitHub Pages or any other hosting and never deletes or rolls back commits. A published site’s own scripts run sandboxed with no network access, no storage and no access to Sable.',
      'A coding agent, a terminal, workbench languages other than JavaScript (with or without packages), a code editor beyond the single draft, and deployment management. Apart from the one-commit site export you confirm yourself, GitHub is read-only: Sable cannot create repositories or branches, write to private repositories, open pull requests or push anything else.',
      'Background syncing, sending or replying to email, posting messages, or editing anything at a provider. The six integrations and their skills are read-only; a skill runs only when it is switched on for the conversation and the assistant calls it, and each call is listed on the reply.',
      'Live model tool-calling and real skill execution are unverified without a provider API key, OAuth credentials or outbound network. The development preview has no provider API key, no OAuth credentials and no outbound network, so every skill row there is disabled with its honest note and no tool call can be made from the browser. The call loop, refusals, limits and cleanup are verified against a stubbed provider in the API tests, and the picker and call log in DOM tests.',
      'Live video generation on ComfyUI. Video needs a ComfyUI server the operator runs with the Wan 2.1 T2V 1.3B model installed; the development preview has no outbound network and no GPU, so there the Video page shows its honest setup card and no clip can be generated. The workflow payload, polling, streaming, timeouts, refusals and rate limits are verified against a stubbed ComfyUI server in the API tests, and the page in DOM tests. Image generation is available through OpenAI DALL·E 3 when OPENAI_API_KEY is set; video has no audio and no hosted video service — Sable never calls a paid video provider.',
    ),
    P('These are planned as separate milestones and are marked “Next” on the home page. Nothing in this list is simulated or stubbed behind a button.'),
  )

  return pageWrap('docs',
    h('section', { class: 'page-hero' },
      h('div', { class: 'container' },
        h('p', { class: 'eyebrow' }, icon('book', 14), 'Documentation'),
        h('h1', { class: 'display' }, 'Everything Sable does, in plain words.'),
        h('p', { class: 'lede' }, 'Setup, provider keys, the security model and an honest list of what is not built yet.'),
      ),
    ),
    h('section', { class: 'container doc-layout' }, toc, content),
  )
}

/* ---------------------------------- Blog ---------------------------------- */

const POSTS = [
  {
    slug: 'bring-your-own-model',
    title: 'Why Sable doesn’t ship with a “free” AI model',
    excerpt: 'Unlimited free inference is not a business model, it is a demo. Here is what we do instead — and why the empty state is honest.',
    date: '2026-11-18',
    displayDate: 'November 18, 2026',
    minutes: 4,
    tag: 'Product',
    body: `Every AI product landing page promises a free assistant. Behind most of them sits a shared API key, a shrinking trial budget, or a hard-coded list of canned replies that stops being useful the moment you type something unexpected.

Sable takes a different route: it does not bundle inference at all. You connect a provider you already trust — OpenAI, Groq, OpenRouter, or a model running on your own machine through Ollama — and Sable streams replies directly from it.

## What that changes for you

- **You know who handled your data.** Your prompts go to the provider you picked, under the terms you already agreed to.
- **You see real costs.** Paid providers bill your account directly. Free tiers are clearly labelled as free tiers with limits, not as unlimited.
- **Nothing is faked.** With no provider connected, the composer explains exactly which server setting is missing. It will never role-play an answer and pretend a model wrote it.

## Failover without surprises

If your selected model is ready but its provider returns an error before writing anything, Sable tries the other providers you have configured. When a fallback answers, the reply header says so. If every provider fails, you get an error and no assistant message is saved — the conversation stays clean so you can retry.

## The empty state is a feature

A blank chat box that says "connect a model" is less exciting than one that always answers. It is also more honest. Software that respects your time tells you what it needs instead of guessing on your behalf.

If you want local-only inference, point \`OLLAMA_BASE_URL\` at a tunnel to your own machine. If you want many providers behind one endpoint, run OmniRoute and set \`OMNIROUTE_BASE_URL\` and \`OMNIROUTE_API_KEY\`. If you want the fastest free tier, add a Groq key. If you want the strongest model, add an OpenAI key. Sable stays the same quiet workspace underneath.`,
  },
  {
    slug: 'quiet-software',
    title: 'Notes on building quiet software',
    excerpt: 'No gradients shouting for attention, no confetti, no dark patterns. A few rules we used while designing Sable.',
    date: '2026-12-02',
    displayDate: 'December 2, 2026',
    minutes: 3,
    tag: 'Design',
    body: `Sable is meant to be used while you are thinking about something else. That single goal ruled out most of the usual landing-page vocabulary: no animated gradient blobs, no fake dashboard screenshots filled with invented metrics, no pop-ups asking for your email before you have read a word.

## Three rules we kept coming back to

**Warm neutrals, one accent.** The palette is paper and ink, with a single vermilion accent reserved for action and focus. If everything is coloured, nothing is.

**Serif for voice, sans for interface.** Headlines and assistant names use a serif face so the product reads like a notebook. Controls, labels and message text stay in a crisp system sans so scanning is fast.

**Motion explains, it never performs.** Transitions are short and only used for state changes — a toast arriving, a sidebar sliding in on mobile, a button pressing down. If you prefer reduced motion, your system setting turns all of it off.

## Why the roadmap is on the home page

Most products hide what they cannot do. We put our limitations in a two-column table right next to what works. The reason is practical: the moment a tool over-promises, every reply becomes suspect. When you can see the boundary, you can trust the parts inside it.

Quiet software is not minimal for its own sake. It simply removes everything that competes with the work you came to do.`,
  },
  {
    slug: 'security-basics-that-arent-optional',
    title: 'Security basics that aren’t optional',
    excerpt: 'Password hashing, lockout, rate limits, CSRF checks and strict headers — the unglamorous list every account-based app needs on day one.',
    date: '2026-12-20',
    displayDate: 'December 20, 2026',
    minutes: 5,
    tag: 'Security',
    body: `An app with accounts has a short list of obligations that are not features. You do not get credit for them at launch, but skipping any one of them is how small projects become cautionary tales.

## Passwords: slow on purpose

Sable hashes passwords with PBKDF2-SHA-256: two chained rounds of 100,000 iterations (200,000 in total) with a fresh 16-byte salt for every account. The Workers Web Crypto runtime caps a single PBKDF2 call at 100,000 iterations, so the work is split across two chained derivations. Hashing happens with the runtime's built-in Web Crypto API, and comparison is constant-time. Passwords are never logged, stored recoverably, or emailed back to you.

## Sessions: opaque and revocable

After sign-in, the browser receives a random 256-bit token in an HttpOnly, SameSite=Lax cookie. The database stores only the SHA-256 hash of that token and an expiry date. Signing out deletes the row immediately, and changing your password signs out every other device.

## Guesswork is expensive

Five failed attempts lock an account for fifteen minutes. Sign-in, registration, password changes and account deletion are rate-limited, and chat endpoints carry per-account and per-day limits. These are simple fixed windows stored in the database, which is enough to turn a brute-force script into a waste of time.

## Same-origin and strict headers

Every state-changing API request must come from the same origin, checked on the server. Responses carry a Content Security Policy that only allows scripts and styles from Sable itself (plus short-lived blob modules that its own Code sandbox creates from your draft) — no inline scripts, no third-party tags — alongside nosniff, frame denial and a restrictive permissions policy. That is also why the site loads no analytics or session replay tools: nothing is here to allow.

## Rows belong to one person

Every query for conversations, messages, projects, preferences and usage includes the signed-in user's ID in its WHERE clause. The server never trusts an identifier from the browser on its own, and there is no endpoint that lists another user's data.

## What we still owe you

The same thinking went into email confirmation. A sign-up form that says "that address is already taken" is a free tool for anyone who wants to learn who has an account here, so ours never says it: new and existing addresses get the same reply, and an existing account simply receives a note that someone tried. Confirmation and account-deletion links are single-use, expire, and only act when you press the button on the page, because mail scanners follow links on their own.

Honesty includes the gaps. Password resets by email are now available from the sign-in page when email delivery is configured; sign-up stays switched off until the operator configures email delivery. These are the next items on our list, and they will be described here when they ship.`,
  },
]

function markdownArticle(markdown) {
  const div = h('div', { class: 'prose' })
  div.innerHTML = renderMarkdown(markdown)
  return div
}

export function blogPage() {
  const cards = POSTS.map((post) => h('a', { class: 'post-card', href: `/blog/${post.slug}`, 'data-link': '' },
    h('div', { class: 'post-meta' }, h('span', { class: 'badge badge-accent' }, post.tag), h('span', null, post.displayDate), h('span', null, '·'), h('span', null, `${post.minutes} min read`)),
    h('h2', null, post.title),
    h('p', null, post.excerpt),
    h('span', { class: 'read' }, 'Read essay', icon('arrowright', 15)),
  ))
  return pageWrap('blog',
    h('section', { class: 'page-hero' },
      h('div', { class: 'container' },
        h('p', { class: 'eyebrow' }, icon('pencil', 14), 'The Sable notebook'),
        h('h1', { class: 'display' }, 'Short essays on calm, honest software.'),
        h('p', { class: 'lede' }, 'Product decisions, design notes and security basics — written while building Sable, not by a marketing department.'),
      ),
    ),
    h('section', { class: 'container', style: { paddingBottom: '24px' } },
      h('div', { class: 'post-grid' }, ...cards),
    ),
  )
}

export function blogPostPage(slug) {
  const post = POSTS.find((item) => item.slug === slug)
  if (!post) return null
  const others = POSTS.filter((item) => item.slug !== slug)
  return pageWrap('blog',
    h('article', { class: 'container', style: { paddingTop: '44px' } },
      h('div', { class: 'article' },
        h('nav', { class: 'crumbs', 'aria-label': 'Breadcrumb' },
          h('a', { href: '/blog', 'data-link': '' }, 'Blog'), icon('chevronright', 13), h('span', null, post.tag),
        ),
        h('h1', { class: 'display', style: { fontSize: 'clamp(2.2rem, 4.6vw, 3.3rem)' } }, post.title),
        h('div', { class: 'page-hero-meta' },
          h('span', { class: 'badge badge-accent' }, post.tag), h('span', null, post.displayDate), h('span', null, '·'), h('span', null, `${post.minutes} min read`),
        ),
        h('div', { style: { marginTop: '30px' } }, markdownArticle(post.body)),
        h('div', { class: 'article-foot' },
          h('a', { class: 'btn btn-secondary', href: '/blog', 'data-link': '' }, '← All essays'),
          h('a', { class: 'btn btn-primary', href: '/signup', 'data-link': '' }, 'Try Sable free', icon('arrowright', 16)),
        ),
      ),
      h('div', { class: 'article', style: { marginTop: '56px' } },
        h('h2', { class: 'section-label' }, 'Keep reading'),
        h('div', { class: 'doc-cards' },
          ...others.map((item) => h('a', { class: 'doc-card', href: `/blog/${item.slug}`, 'data-link': '' },
            h('strong', null, item.title), h('span', null, item.excerpt),
          )),
        ),
      ),
    ),
  )
}

/* --------------------------------- Trust ---------------------------------- */

export function trustPage() {
  const point = (iconName, title, text) => h('div', { class: 'card' },
    h('span', { class: 'feature-icon' }, icon(iconName, 20)),
    h('h3', { style: { marginTop: '16px', fontFamily: 'var(--font-serif)', fontWeight: '500', fontSize: '1.35rem' } }, title),
    h('p', { class: 'card-sub', style: { marginTop: '8px' } }, text),
  )
  return pageWrap('trust',
    h('section', { class: 'page-hero' },
      h('div', { class: 'container' },
        h('p', { class: 'eyebrow' }, icon('shield', 14), 'Trust & security'),
        h('h1', { class: 'display' }, 'Trust is a feature. Here’s how we earn it.'),
        h('p', { class: 'lede' }, 'Sable handles your notes, drafts and ideas. This page explains what happens to that data, what protections exist, and what we deliberately do not do.'),
      ),
    ),
    h('section', { class: 'container', style: { paddingBottom: '24px' } },
      h('div', { class: 'feature-grid' },
        h('div', { class: 'trust-cell' }, point('lock', 'Your data, scoped to you', 'Every conversation, message, project, preference and integration connection is queried with your user ID. There is no public feed and no sharing link that exposes a thread.')),
        h('div', { class: 'trust-cell' }, point('key', 'Keys stay on the server', 'Provider API keys live in server secrets, and integration tokens are stored encrypted. The browser only learns whether a provider is ready and which accounts are connected — never a key or token.')),
        h('div', { class: 'trust-cell' }, point('eye', 'Nothing watching you', 'No analytics, no heat maps, no session replay, no advertising pixels and no third-party scripts. The only cookie is your session.')),
      ),
      h('div', { class: 'prose', style: { marginTop: '36px' } },
        H2('data-flow', 'Where your data goes'),
        OL(
          [h('strong', null, 'Browser to Worker. '), 'Your browser talks only to this site. Pages are served with a strict Content Security Policy that blocks external scripts and styles.'],
          [h('strong', null, 'Worker to database. '), 'Account details, conversations, projects and settings are stored in this deployment’s Cloudflare D1 database. Audit and usage records are stored alongside them.'],
          [h('strong', null, 'Worker to your provider. '), 'When you send a message, its text, recent conversation history, any attached text files and any attached image or PDF go to the model provider you selected. Images and PDFs are only sent when the selected model can read them. Sable does not add your data to a shared pool and does not use it for training.'],
          [h('strong', null, 'Worker to email and integrations. '), 'If the operator has configured email delivery, confirmation and deletion messages are sent through Resend. If you connect an integration, Sable stores its encrypted tokens and contacts that provider only when you press an action on the Integrations page, when the assistant calls a skill you switched on for the current conversation, or — for GitHub — when you open or pick something in the Code workbench’s repository browser, or when you press “Export to GitHub” in the site builder. Those requests are read-only, except that a site export adds one commit of your site’s index.html, styles.css and app.js to the public GitHub repository you choose; skill results are sent back to your model provider as data, and nothing else is sent, posted or changed at the provider.'],
          [h('strong', null, 'Nothing else. '), 'There are no other outbound connections, no background jobs and no advertising partners.'],
        ),
        H2('controls', 'Controls you can verify'),
        UL(
          'Passwords are hashed with PBKDF2-SHA-256 (200,000 iterations in two chained rounds, unique salt) and never stored in plain text.',
          'Sessions use an opaque, HttpOnly, SameSite=Lax cookie; the database stores only its hash.',
          'Five failed sign-ins lock the account for 15 minutes; auth and chat endpoints are rate-limited.',
          'Email confirmation and deletion links are single-use, expire, are stored only as hashes, and act only when the button on the page is pressed.',
          'Sign-up gives the same reply and does the same work whether or not the address already has an account, so it cannot be used to discover who has one.',
          'Integration tokens are encrypted with AES-256-GCM, never returned to the browser or written to the audit log, and are deleted the moment you disconnect.',
          'State-changing requests must come from the same origin; all input is validated and size-limited on the server.',
          'HTML responses send CSP, nosniff, frame denial, referrer and permissions policies.',
          'Personal instructions are optional and can be switched off without deleting them.',
          'Deleting your account requires your password and a one-time link emailed to you, then removes your profile, preferences, projects, conversations, messages, usage records, pending email links, connected integrations and audit entries.',
        ),
        H2('not-doing', 'What we deliberately don’t do'),
        UL(
          'We do not sell, rent or share personal data.',
          'We do not run analytics, session replay, A/B testing SDKs or ad trackers.',
          'We do not train models on your conversations.',
          'We do not pretend an AI answered when no provider is connected.',
          'We do not ask for more than an email, a display name and a password to create an account.',
        ),
        H2('ai-output', 'A note on AI output'),
        P('AI models make mistakes. Replies can be incomplete, outdated or confidently wrong, especially for medical, legal, financial or safety-critical questions. Treat output as a draft, verify important facts, and never paste secrets into a chat. Third-party providers process requests under their own terms.'),
        H2('reporting', 'Reporting a concern'),
        P('This is a self-hosted Sable instance. The person who gave you access to this deployment is its operator and can help with data requests or security reports. If you run your own copy, you are the operator — see the documentation for the security model you are responsible for.'),
        P(h('span', { class: 'muted' }, 'Last reviewed: December 29, 2026.')),
      ),
    ),
  )
}

/* --------------------------------- Legal ---------------------------------- */

function legalToc(sections) {
  return h('nav', { class: 'toc', 'aria-label': 'Contents' },
    h('h2', null, 'Contents'),
    h('ol', null, ...sections.map(([id, title]) => h('li', null, h('a', { href: `#${id}` }, title)))),
  )
}

export function privacyPage() {
  const sections = [
    ['overview', 'Overview'], ['collect', 'What we collect'], ['use', 'How we use it'], ['providers', 'AI providers'],
    ['cookies', 'Cookies and local storage'], ['storage', 'Where data lives'], ['choices', 'Your choices'], ['children', 'Children'],
    ['changes', 'Changes'], ['contact', 'Contact'],
  ]
  return pageWrap('',
    h('section', { class: 'page-hero' },
      h('div', { class: 'container container-narrow' },
        h('p', { class: 'eyebrow' }, 'Legal'),
        h('h1', { class: 'display', style: { fontSize: 'clamp(2.3rem, 4.6vw, 3.4rem)' } }, 'Privacy policy'),
        h('p', { class: 'lede' }, 'What Sable collects, why, and the control you have over it.'),
        h('p', { class: 'legal-meta' }, 'Effective December 29, 2026'),
      ),
    ),
    h('section', { class: 'container container-narrow' },
      legalToc(sections),
      h('div', { class: 'prose legal' },
        H2('overview', '1. Overview'),
        P('This policy describes how this Sable deployment (“Sable”, “we”) handles personal data. Sable is a self-hosted AI workspace: the person or organization operating this instance is the data controller for the information described below.'),
        H2('collect', '2. What we collect'),
        UL(
          [h('strong', null, 'Account data: '), 'your email address, display name, hashed password and salt, age confirmation, acceptance time of these terms, sign-in timestamps, whether and when you confirmed your email address, and failed sign-in counts with lockout expiry.'],
          [h('strong', null, 'Email delivery data: '), 'temporary one-time links for confirming your address or a deletion request, stored only as SHA-256 hashes with purpose and expiry times; the email address and message are passed to the email delivery provider so the message can be sent.'],
          [h('strong', null, 'Content: '), 'projects, conversations, messages, attached text files you send, generated replies, and optional personal instructions. For attached images and PDFs, the database stores only the file name, type and size; the file bytes are sent to your model provider but not stored by Sable.'],
          [h('strong', null, 'Usage records: '), 'per-reply character counts, estimated token counts, provider and model identifiers, and timestamps.'],
          [h('strong', null, 'Integrations: '), 'when you connect Gmail, Google Calendar, Google Drive, GitHub, Slack or Notion, we store the provider name, the account label it returns (such as an email address, GitHub login, workspace or team name), the granted permission list, encrypted access and refresh tokens, and connection and last-used timestamps. Plaintext tokens are never stored.'],
          [h('strong', null, 'Technical records: '), 'IP addresses and session/account identifiers in audit logs for events such as registration, sign-in, lockout, email confirmation, password changes, project changes, integration connects, disconnects and actions, and deletion requests and confirmations; a transient IP-based counter for rate limiting.'],
        ),
        P('We do not collect advertising identifiers, precise location, contact lists, device fingerprints or behavioural analytics.'),
        H2('use', '3. How we use it'),
        UL('To create and secure your account and keep you signed in.', 'To confirm your email address, tell you when someone tries to sign up with an address that already has an account, and confirm an account-deletion request. These emails are sent through Resend, our email delivery provider, which receives the recipient address and the message.', 'To store and display your projects and conversations.', 'To send your messages to the model provider you select and stream the reply back.', 'To contact an integration provider only when you press Connect, an action or Disconnect on the Integrations page, or when you press “Export to GitHub” in the site builder; the provider receives the request and the access token it issued, and returns the limited information described on that card. Actions are read-only, except that an export adds one commit of your site’s three files to the public repository you choose. Nothing runs in the background and the AI does not call integrations on its own.', 'To enforce rate limits, lockouts and usage estimates.', 'To investigate abuse or security incidents using audit logs.'),
        P('We do not sell personal data, use it for advertising, or use your conversations to train AI models.'),
        H2('providers', '4. AI providers'),
        P('When you send a message, Sable transmits the message text, recent context from that conversation, your active personal instructions (if enabled), the linked project’s name and description, any attached text files, and any attached image or PDF to the provider configured by the deployment operator (for example OpenAI, Groq, OpenRouter or an Ollama server). Images and PDFs are only transmitted to a model that supports them. The provider processes that data under its own terms and privacy policy, including any retention it applies to uploaded files. If no provider is configured, no message is transmitted anywhere.'),
        H2('cookies', '5. Cookies and local storage'),
        P('Sable sets one essential cookie, ', C('sable_session'), ', which holds an opaque session token (HttpOnly, SameSite=Lax, Secure on HTTPS) for up to 30 days. It is required to stay signed in. We store your theme preference in your browser’s local storage; it never leaves your device. We use no analytics, advertising or third-party cookies.'),
        H2('storage', '6. Where data lives, and how long'),
        P('Data is stored in this deployment’s Cloudflare D1 database and retained until you delete the relevant item or your account. Deleting a conversation hides it and its messages at once; they can be restored for 10 minutes, then are permanently removed. Deleting a project unlinks its conversations and leaves them in your workspace. Disconnecting an integration asks the provider to revoke its token where supported and deletes Sable’s encrypted copy and any pending connection attempt immediately; the provider may keep its own records under its policies. Confirmation links expire after 24 hours and deletion links after 30 minutes; expired and used links are cleared as new ones are issued. Deleting your account takes two steps: enter your password in Settings and we email a one-time link; pressing the delete button on that page then removes your profile, preferences, projects, conversations, messages (including bookmarks, tags and references), usage records, sessions, pending email links, connected integrations and pending connection attempts, and audit entries. Nothing is removed before the emailed link is confirmed. Cloudflare and the email delivery provider may retain backups and delivery logs according to their own policies and the operator’s account plan.'),
        H2('choices', '7. Your choices'),
        UL('Access and update your display name and preferences in Settings.', 'Turn personal instructions off without deleting them.', 'Delete individual conversations or projects at any time.', 'Delete your entire account from Settings: enter your password, open the one-time link we email you, and press the delete button on that page.', 'Contact the operator of this deployment for any other request.'),
        H2('children', '8. Children'),
        P('Sable is not directed to children under 13. Registration requires confirming that you are at least 13 years old. If you believe someone under 13 created an account, contact the operator so it can be removed. Where local law sets a higher age for digital consent, that age applies.'),
        H2('changes', '9. Changes to this policy'),
        P('Material changes will be reflected on this page with a new effective date. Because Sable is self-hosted, the operator of your instance may adapt this policy; this page always describes the software’s actual behaviour.'),
        H2('contact', '10. Contact'),
        P('This instance is operated by the person who provided you access to it. Reach them through the channel you used to get here. If you run your own deployment, you are the operator and are responsible for responding to requests about it.'),
      ),
    ),
  )
}

export function termsPage() {
  const sections = [
    ['agreement', 'Agreement'], ['accounts', 'Eligibility and accounts'], ['use', 'Acceptable use'], ['content', 'Your content'],
    ['ai', 'AI output'], ['third-party', 'Third-party providers'], ['availability', 'Availability'], ['termination', 'Termination'],
    ['liability', 'Disclaimers and liability'], ['changes', 'Changes'], ['contact', 'Contact'],
  ]
  return pageWrap('',
    h('section', { class: 'page-hero' },
      h('div', { class: 'container container-narrow' },
        h('p', { class: 'eyebrow' }, 'Legal'),
        h('h1', { class: 'display', style: { fontSize: 'clamp(2.3rem, 4.6vw, 3.4rem)' } }, 'Terms of service'),
        h('p', { class: 'lede' }, 'The rules for using this Sable deployment. Short, readable and specific.'),
        h('p', { class: 'legal-meta' }, 'Effective December 29, 2026'),
      ),
    ),
    h('section', { class: 'container container-narrow' },
      legalToc(sections),
      h('div', { class: 'prose legal' },
        H2('agreement', '1. Agreement'),
        P('By creating an account or using this Sable deployment (“Sable”, “the service”), you agree to these Terms of Service and to the Privacy Policy. If you do not agree, do not use the service. The person or organization operating this instance (“the operator”) provides it under these terms.'),
        H2('accounts', '2. Eligibility and accounts'),
        P('You must be at least 13 years old to use Sable, and old enough to consent to digital services where you live. Provide accurate registration information, keep your password confidential, and use a passphrase you do not reuse elsewhere. You are responsible for activity under your account, including activity through one-time links emailed to your address, so keep access to that inbox secure. Tell the operator promptly if you believe your account or email has been compromised.'),
        H2('use', '3. Acceptable use'),
        P('You may use Sable for personal and lawful professional work. You may not:'),
        UL('Break any applicable law or infringe anyone’s rights.', 'Attempt to access another user’s account, data or our infrastructure without permission, including probing, scanning or bypassing rate limits.', 'Upload malware or use the service to generate or distribute harmful content.', 'Resell access to the service without the operator’s written permission.', 'Use automated means to scrape or overload the service.'),
        P('The operator may suspend accounts that violate these rules or that put the service or other users at risk.'),
        H2('content', '4. Your content'),
        P('You keep all rights to the messages, files, projects and other content you submit. You grant the operator only the limited permission needed to host, process and display that content so the service can work for you. You are responsible for having the right to submit the content you provide and for the choices you make with AI-generated output.'),
        H2('ai', '5. AI output'),
        P('Replies are generated by third-party AI models and may be inaccurate, incomplete or unsuitable for your purpose. Always review output before relying on it, particularly for legal, medical, financial, safety or professional matters. AI output is not professional advice and does not reflect the views of the operator. Sable does not guarantee any particular level of accuracy or availability of any model.'),
        H2('third-party', '6. Third-party providers'),
        P('Sable sends requests to the model provider configured by the operator, to the email delivery provider for account emails, and — only when you press Connect, an action or Disconnect, or when the assistant calls a skill you switched on for the conversation — to an integration provider you chose to connect. Your use of those providers is also subject to their terms and policies, and any fees on the operator’s or your account are your or the operator’s responsibility as arranged between you. Sable itself does not charge for access and does not process payments.'),
        H2('availability', '7. Availability and changes'),
        P('The service is provided as available, without an uptime guarantee. Features may change, be suspended or be removed, including features marked as upcoming. Free-tier quotas of hosting and model providers apply and may change. The operator is not liable for interruptions, data loss beyond what reasonable care can prevent, or third-party outages.'),
        H2('termination', '8. Termination'),
        P('You may stop using Sable at any time and delete your account from Settings. Deletion is confirmed through a one-time link emailed to your address; until you press the button on that link, nothing is deleted and your account keeps working. Once confirmed, your profile, preferences, projects, conversations, messages (including bookmarks, tags and references), conversation skills, skill call logs, usage records, sessions, pending email links, connected integrations and audit entries are removed as described in the Privacy Policy. You can disconnect any integration at any time from the Integrations page. The operator may suspend or terminate access for material violations of these terms or where required by law.'),
        H2('liability', '9. Disclaimers and limitation of liability'),
        P('To the fullest extent permitted by law, the service is provided “as is” and “as available”, without warranties of any kind, express or implied. The operator will not be liable for indirect, incidental, special or consequential damages, or for loss of profits, data or goodwill arising from your use of the service. Where liability cannot be excluded, it is limited to the amount you paid the operator for the service in the twelve months before the claim — which, for a free self-hosted instance, is zero. Nothing in these terms limits rights that cannot be limited by law.'),
        H2('changes', '10. Changes to these terms'),
        P('The operator may update these terms to reflect changes in the service or the law. Material changes will be posted on this page with a new effective date. Continuing to use the service after changes take effect means you accept the updated terms.'),
        H2('contact', '11. Contact'),
        P('Questions about these terms go to the operator of this deployment, through the channel you used to get access. If you run your own deployment, you are the operator.'),
      ),
    ),
  )
}

export function cookiesPage() {
  const sections = [
    ['summary', 'In short'], ['cookie', 'The session cookie'], ['storage', 'Local storage'],
    ['not-used', 'What Sable does not use'], ['choices', 'Your choices'], ['contact', 'Contact'],
  ]
  return pageWrap('',
    h('section', { class: 'page-hero' },
      h('div', { class: 'container container-narrow' },
        h('p', { class: 'eyebrow' }, 'Legal'),
        h('h1', { class: 'display', style: { fontSize: 'clamp(2.3rem, 4.6vw, 3.4rem)' } }, 'Cookie policy'),
        h('p', { class: 'lede' }, 'One cookie to keep you signed in. One browser preference. One-time email links that act only when you press the button. Nothing else.'),
        h('p', { class: 'legal-meta' }, 'Effective December 29, 2026'),
      ),
    ),
    h('section', { class: 'container container-narrow' },
      legalToc(sections),
      h('div', { class: 'prose legal' },
        H2('summary', '1. In short'),
        P('Sable sets a single cookie, and only when you sign in. It does not use analytics, advertising, tracking pixels, session replay or third-party embeds, so there is nothing to opt out of and no consent banner is shown.'),
        H2('cookie', '2. The session cookie'),
        UL(
          [h('strong', null, C('sable_session')), ' — strictly necessary. Holds a random session token that keeps you signed in. It is ', h('strong', null, 'HttpOnly'), ' (not readable by page scripts), ', h('strong', null, 'SameSite=Lax'), ' (not sent on cross-site requests), ', h('strong', null, 'Secure'), ' on HTTPS, and expires after 30 days or when you sign out. The database stores only a hash of the token.'],
        ),
        P('Because this cookie is required for the sign-in feature you request, it is exempt from consent requirements in the EU ePrivacy rules and the UK PECR.'),
        H2('storage', '3. Local storage'),
        P('Sable stores one key in your browser’s local storage: ', C('sable-theme'), ', which remembers whether you chose the light, dark or system theme. It stays on your device and is never sent to the server.'),
        H2('not-used', '4. What Sable does not use'),
        UL(
          'No analytics or statistics tools.',
          'No advertising or social media cookies.',
          'No session replay or heat-mapping tools.',
          'No third-party fonts, scripts, frames or embeds.',
          'No cross-site tracking, fingerprinting or selling of data.',
        ),
        P('Your messages go only to the model provider configured for this deployment when you send them, and account emails go to the email delivery provider; see the ', h('a', { href: '/privacy-policy', 'data-link': '' }, 'Privacy policy'), ' for details.'),
        H2('choices', '5. Your choices'),
        P('You can sign out at any time to clear your session cookie, and delete your account from Settings (confirmed through a one-time link emailed to you) to remove its sessions on the server. Clearing site data in your browser removes the theme preference. Blocking the session cookie will prevent sign-in.'),
        P('One-time links. The confirmation and account-deletion links we email open pages at ', C('/verify-email'), ' and ', C('/confirm-deletion'), ' with a single-use code in the address. The pages load no third-party content and the code only leaves your browser when you press the button, so nothing is confirmed or deleted by simply opening the page. When a link is used, its code is removed from the address bar.'),
        H2('contact', '6. Contact'),
        P('Questions about this policy go to the operator of this deployment, through the channel you used to get access. If you run your own deployment, you are the operator.'),
      ),
    ),
  )
}

export function refundPolicyPage() {
  const sections = [
    ['summary', 'In short'], ['free', 'Sable is free to use'], ['providers', 'Model provider charges'],
    ['future', 'If paid features are added'], ['contact', 'Contact'],
  ]
  return pageWrap('',
    h('section', { class: 'page-hero' },
      h('div', { class: 'container container-narrow' },
        h('p', { class: 'eyebrow' }, 'Legal'),
        h('h1', { class: 'display', style: { fontSize: 'clamp(2.3rem, 4.6vw, 3.4rem)' } }, 'Refund policy'),
        h('p', { class: 'lede' }, 'Sable does not charge for access, so there is nothing to refund. Here is what that means in practice.'),
        h('p', { class: 'legal-meta' }, 'Effective December 29, 2026'),
      ),
    ),
    h('section', { class: 'container container-narrow' },
      legalToc(sections),
      h('div', { class: 'prose legal' },
        H2('summary', '1. In short'),
        P('This deployment of Sable is free. It has no paid plans, no subscriptions, no free trial that converts to a charge, and no in-app purchases. Sable does not collect card or bank details and does not process payments.'),
        H2('free', '2. Sable is free to use'),
        P('Because you are never charged by Sable, there is no payment to refund and no billing relationship to cancel. You can stop using Sable at any time and delete your account from Settings; deletion is free and completes when you confirm the one-time link emailed to you.'),
        H2('providers', '3. Model provider charges'),
        P('Sable connects to third-party AI providers that you or the deployment’s operator configure. Some of those providers charge for usage on their own accounts — for example OpenAI’s paid API. Those charges are billed by the provider under its terms, not by Sable. Refunds, billing questions and cancellation for them are handled by that provider. Sable never sees or stores your provider keys in the browser and cannot issue refunds for provider charges.'),
        P('Hosting and database costs for this deployment, if any, are paid by whoever operates it to their hosting provider.'),
        H2('future', '4. If paid features are added'),
        P('If a future version of this deployment introduces paid features, the price, billing period and renewal terms will be shown next to the purchase button before you pay, along with how to cancel. This policy will be updated before any charge is introduced, and nothing will be charged without your explicit agreement at that time.'),
        H2('contact', '5. Contact'),
        P('Questions about this policy go to the operator of this deployment, through the channel you used to get access. If you run your own deployment, you are the operator.'),
      ),
    ),
  )
}

/* -------------------------------- Not found ------------------------------- */

export function notFoundPage() {
  return pageWrap('',
    h('section', { class: 'container', style: { padding: '84px 24px 40px', maxWidth: '760px' } },
      h('p', { class: 'eyebrow' }, 'Error 404'),
      h('h1', { class: 'display', style: { fontSize: 'clamp(2.4rem, 6vw, 4rem)' } }, 'This page slipped out of the notebook.'),
      h('p', { class: 'lede', style: { marginTop: '18px', maxWidth: '34em' } }, 'The address may have changed, or it never existed. Nothing in your workspace was affected.'),
      h('div', { class: 'hero-actions' },
        h('a', { class: 'btn btn-primary btn-lg', href: '/', 'data-link': '' }, 'Back to home'),
        h('a', { class: 'btn btn-secondary btn-lg', href: '/app/buffy', 'data-link': '' }, 'Open workspace'),
        h('a', { class: 'btn btn-ghost btn-lg', href: '/docs', 'data-link': '' }, 'Read the docs'),
      ),
    ),
  )
}
