// Starter templates for the Sable website and app builder.
//
// Each template is plain body HTML, CSS and browser JavaScript with no external
// resources and no storage: published and previewed pages run in a sandboxed,
// network-free origin (see routes/sites.js), so templates must work entirely
// inside one page load.

export const MAX_SITE_NAME_CHARS = 60
export const MAX_SITE_FILE_CHARS = 60_000
export const MAX_SITE_TOTAL_CHARS = 120_000

const BLANK = {
  id: 'blank',
  name: 'Blank page',
  description: 'A minimal page with a heading and one button. A clean place to start.',
  defaultName: 'Untitled site',
  html: `<main class="page">
  <p class="eyebrow">Your site</p>
  <h1>Hello, world</h1>
  <p>Edit the HTML, CSS and JavaScript tabs, then press Preview to see your changes.</p>
  <button id="hello" type="button">Say hello</button>
  <p id="reply" class="reply" role="status" aria-live="polite"></p>
</main>`,
  css: `:root { color-scheme: light; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #f5f0e6; color: #26231d; }
.page { width: min(100%, 560px); }
.eyebrow { margin: 0 0 10px; font-size: 12px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: #8a6a3f; }
h1 { margin: 0 0 12px; font-family: Georgia, "Times New Roman", serif; font-weight: 500; font-size: clamp(2rem, 7vw, 3rem); line-height: 1.05; letter-spacing: -.02em; }
p { margin: 0 0 18px; line-height: 1.6; color: #4c463c; }
button { padding: 10px 18px; border: 0; border-radius: 999px; background: #26231d; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
button:hover { background: #8a6a3f; }
button:focus-visible { outline: 3px solid #c79a5b; outline-offset: 3px; }
.reply { min-height: 1.6em; margin: 14px 0 0; font-weight: 600; color: #26231d; }`,
  js: `const button = document.getElementById('hello')
const reply = document.getElementById('reply')
button.addEventListener('click', () => {
  reply.textContent = 'Hello from your site. This button runs your own JavaScript.'
})`,
}

const LANDING = {
  id: 'landing',
  name: 'Landing page',
  description: 'A warm one-page site with a hero, an email form and three feature cards.',
  defaultName: 'Landing page',
  html: `<header class="nav">
  <a class="brand" href="#top">Fieldnote</a>
  <a class="nav-link" href="#join">Join the list</a>
</header>
<main id="top">
  <section class="hero">
    <p class="kicker">Weekly planning, without the noise</p>
    <h1>A calmer way to plan the week.</h1>
    <p class="lede">Fieldnote is a small planner for people who would rather finish three meaningful things than manage forty open tabs.</p>
    <form id="join-form" class="join" novalidate>
      <label class="sr-only" for="email">Email address</label>
      <input id="email" name="email" type="email" placeholder="you@example.com" autocomplete="off" required>
      <button type="submit">Join the list</button>
    </form>
    <p id="join-note" class="note" role="status" aria-live="polite"></p>
  </section>
  <section class="features" aria-label="What Fieldnote does">
    <article>
      <h2>One page per week</h2>
      <p>Three priorities, a short list of notes and room to breathe. Nothing else competes for attention.</p>
    </article>
    <article>
      <h2>Evening shutdown</h2>
      <p>A five-minute ritual that closes the day: tick what is done, move what is not, write one line about tomorrow.</p>
    </article>
    <article>
      <h2>Quiet by default</h2>
      <p>No streaks, no badges, no notifications after lunch. The plan stays on your desk, not in your pocket.</p>
    </article>
  </section>
</main>
<footer class="foot">
  <p>Fieldnote is a template for your Sable site. Replace this copy with your own.</p>
</footer>`,
  css: `:root { color-scheme: light; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; --ink: #1e2a22; --ink-2: #4b5a4f; --paper: #f7f3ea; --green: #234d3a; --gold: #b8863b; }
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body { margin: 0; background: var(--paper); color: var(--ink); line-height: 1.6; }
a { color: inherit; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
.nav { display: flex; align-items: center; justify-content: space-between; gap: 16px; max-width: 1040px; margin: 0 auto; padding: 22px 24px; }
.brand { font-family: Georgia, "Times New Roman", serif; font-size: 1.35rem; letter-spacing: -.02em; text-decoration: none; }
.nav-link { padding-bottom: 2px; border-bottom: 1px solid var(--gold); font-size: 14px; font-weight: 600; text-decoration: none; }
main { max-width: 1040px; margin: 0 auto; padding: 0 24px; }
.hero { padding: clamp(40px, 9vw, 104px) 0 clamp(44px, 7vw, 80px); max-width: 760px; }
.kicker { margin: 0 0 14px; font-size: 12px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; color: var(--gold); }
h1 { margin: 0 0 18px; font-family: Georgia, "Times New Roman", serif; font-weight: 500; font-size: clamp(2.4rem, 7vw, 4.4rem); line-height: 1.02; letter-spacing: -.03em; }
.lede { max-width: 34em; margin: 0 0 28px; font-size: clamp(1rem, 2vw, 1.15rem); color: var(--ink-2); }
.join { display: flex; flex-wrap: wrap; gap: 10px; max-width: 480px; }
.join input { flex: 1 1 220px; min-width: 0; height: 46px; padding: 0 14px; border: 1px solid #c9c0ad; border-radius: 12px; background: #fffdf8; color: var(--ink); font: inherit; }
.join input:focus { outline: none; border-color: var(--green); box-shadow: 0 0 0 3px rgba(35, 77, 58, .16); }
.join button { height: 46px; padding: 0 20px; border: 0; border-radius: 12px; background: var(--green); color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
.join button:hover { background: #193a2b; }
.note { min-height: 1.6em; margin: 12px 0 0; font-size: 14px; font-weight: 550; color: var(--green); }
.features { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; padding-bottom: 56px; }
.features article { padding: 22px; border: 1px solid #ddd4c2; border-radius: 16px; background: #fffdf8; }
.features h2 { margin: 0 0 8px; font-family: Georgia, "Times New Roman", serif; font-weight: 500; font-size: 1.35rem; letter-spacing: -.015em; }
.features p { margin: 0; font-size: 14.5px; color: var(--ink-2); }
.foot { max-width: 1040px; margin: 0 auto; padding: 22px 24px 40px; border-top: 1px solid #ddd4c2; color: var(--ink-2); font-size: 13px; }
.foot p { margin: 0; }
@media (max-width: 760px) { .features { grid-template-columns: 1fr; } }`,
  js: `const form = document.getElementById('join-form')
const email = document.getElementById('email')
const note = document.getElementById('join-note')
form.addEventListener('submit', (event) => {
  event.preventDefault()
  const value = email.value.trim()
  if (!value || !email.checkValidity()) {
    note.textContent = 'Enter an email address first.'
    email.focus()
    return
  }
  note.textContent = 'Thanks — this template keeps the address in the page only. Nothing was sent anywhere.'
  form.reset()
})`,
}

const TODO = {
  id: 'todo',
  name: 'To-do list',
  description: 'An interactive list that adds, checks off and removes tasks. Kept in the page only.',
  defaultName: 'To-do list',
  html: `<main class="app">
  <header class="head">
    <p class="kicker">Today</p>
    <h1>Small steps</h1>
    <p class="lede">A short list that stays in this page. Reloading starts fresh.</p>
  </header>
  <form id="add-form" class="add" novalidate>
    <label class="sr-only" for="task">New task</label>
    <input id="task" name="task" type="text" maxlength="120" placeholder="What needs doing?" autocomplete="off">
    <button type="submit">Add</button>
  </form>
  <p id="form-note" class="note" role="status" aria-live="polite"></p>
  <ul id="list" class="list" aria-label="Tasks"></ul>
  <p id="empty" class="empty">Nothing here yet. Add the smallest next step.</p>
  <p id="count" class="count" aria-live="polite"></p>
</main>`,
  css: `:root { color-scheme: light; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; --ink: #2a2620; --ink-2: #625a4e; --paper: #f4efe4; --card: #fffdf8; --line: #dcd3c2; --accent: #9a4f2c; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; background: var(--paper); color: var(--ink); }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
.app { width: min(100% - 32px, 600px); margin: 0 auto; padding: clamp(32px, 8vw, 72px) 0 56px; }
.kicker { margin: 0 0 8px; font-size: 12px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; color: var(--accent); }
h1 { margin: 0 0 10px; font-family: Georgia, "Times New Roman", serif; font-weight: 500; font-size: clamp(2.2rem, 8vw, 3.2rem); line-height: 1.05; letter-spacing: -.025em; }
.lede { margin: 0 0 24px; color: var(--ink-2); line-height: 1.6; }
.add { display: flex; gap: 8px; }
.add input { flex: 1; min-width: 0; height: 46px; padding: 0 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--card); color: var(--ink); font: inherit; }
.add input:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px rgba(154, 79, 44, .15); }
.add button { height: 46px; padding: 0 20px; border: 0; border-radius: 12px; background: var(--ink); color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
.add button:hover { background: var(--accent); }
.note { min-height: 1.6em; margin: 8px 0 4px; font-size: 13.5px; color: var(--accent); }
.list { display: grid; gap: 8px; margin: 8px 0 0; padding: 0; list-style: none; }
.item { display: flex; align-items: flex-start; gap: 10px; padding: 12px 12px 12px 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--card); }
.item input { width: 18px; height: 18px; margin: 2px 0 0; accent-color: var(--accent); flex-shrink: 0; }
.item-text { flex: 1; min-width: 0; line-height: 1.5; overflow-wrap: anywhere; }
.item.done .item-text { color: var(--ink-2); text-decoration: line-through; }
.item button { flex-shrink: 0; padding: 3px 8px; border: 0; border-radius: 8px; background: transparent; color: var(--ink-2); font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
.item button:hover { background: #f3e2d9; color: var(--accent); }
.empty { margin: 18px 0 0; padding: 22px; border: 1px dashed var(--line); border-radius: 12px; color: var(--ink-2); text-align: center; }
.count { margin: 16px 0 0; color: var(--ink-2); font-size: 13px; font-weight: 600; }`,
  js: `const tasks = []
let nextId = 1
const form = document.getElementById('add-form')
const input = document.getElementById('task')
const note = document.getElementById('form-note')
const list = document.getElementById('list')
const empty = document.getElementById('empty')
const count = document.getElementById('count')
function render() {
  list.replaceChildren()
  tasks.forEach((task) => {
    const item = document.createElement('li')
    item.className = task.done ? 'item done' : 'item'
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = task.done
    box.setAttribute('aria-label', 'Mark "' + task.text + '" as ' + (task.done ? 'not done' : 'done'))
    box.addEventListener('change', () => { task.done = box.checked; render() })
    const text = document.createElement('span')
    text.className = 'item-text'
    text.textContent = task.text
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.textContent = 'Remove'
    remove.setAttribute('aria-label', 'Remove "' + task.text + '"')
    remove.addEventListener('click', () => {
      const index = tasks.findIndex((entry) => entry.id === task.id)
      if (index !== -1) tasks.splice(index, 1)
      render()
    })
    item.append(box, text, remove)
    list.appendChild(item)
  })
  empty.hidden = tasks.length > 0
  const done = tasks.filter((task) => task.done).length
  count.textContent = tasks.length ? done + ' of ' + tasks.length + ' done' : ''
}
form.addEventListener('submit', (event) => {
  event.preventDefault()
  const text = input.value.replace(/\\s+/g, ' ').trim()
  if (!text) {
    note.textContent = 'Type a task first.'
    input.focus()
    return
  }
  note.textContent = ''
  tasks.push({ id: nextId++, text: text, done: false })
  input.value = ''
  input.focus()
  render()
})
render()`,
}

const TIP = {
  id: 'tip',
  name: 'Tip calculator',
  description: 'Split a bill between friends with a tip percentage and a per-person total.',
  defaultName: 'Tip calculator',
  html: `<main class="app">
  <header class="head">
    <p class="kicker">Quick maths</p>
    <h1>Tip calculator</h1>
    <p class="lede">Split a bill fairly, right in the page.</p>
  </header>
  <form id="tip-form" class="panel" novalidate>
    <div class="field">
      <label for="bill">Bill amount</label>
      <input id="bill" type="text" inputmode="decimal" value="48.00" autocomplete="off">
    </div>
    <fieldset class="tips">
      <legend>Tip</legend>
      <label class="pill"><input type="radio" name="tip" value="10"><span>10%</span></label>
      <label class="pill"><input type="radio" name="tip" value="15" checked><span>15%</span></label>
      <label class="pill"><input type="radio" name="tip" value="20"><span>20%</span></label>
    </fieldset>
    <div class="field">
      <label for="people">People</label>
      <input id="people" type="number" inputmode="numeric" min="1" max="20" step="1" value="2">
    </div>
    <button type="submit">Calculate</button>
    <p id="note" class="note" role="status" aria-live="polite"></p>
  </form>
  <section class="result" aria-live="polite">
    <p class="result-label">Each person pays</p>
    <p id="each" class="result-value">£27.60</p>
    <p id="breakdown" class="breakdown"></p>
  </section>
</main>`,
  css: `:root { color-scheme: light; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; --ink: #202522; --ink-2: #5b655f; --paper: #eef2ed; --card: #ffffff; --green: #1f5a45; --line: #d3ddd6; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; background: var(--paper); color: var(--ink); }
.app { width: min(100% - 32px, 520px); margin: 0 auto; padding: clamp(32px, 8vw, 72px) 0 56px; }
.kicker { margin: 0 0 8px; font-size: 12px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; color: var(--green); }
h1 { margin: 0 0 10px; font-family: Georgia, "Times New Roman", serif; font-weight: 500; font-size: clamp(2.2rem, 8vw, 3rem); line-height: 1.05; letter-spacing: -.025em; }
.lede { margin: 0 0 22px; color: var(--ink-2); line-height: 1.6; }
.panel { display: grid; gap: 16px; padding: 22px; border: 1px solid var(--line); border-radius: 18px; background: var(--card); box-shadow: 0 10px 30px rgba(31, 90, 69, .07); }
.field { display: grid; gap: 6px; }
.field label, .tips legend { font-size: 13px; font-weight: 650; color: var(--ink-2); }
.field input { height: 46px; padding: 0 13px; border: 1px solid var(--line); border-radius: 11px; background: #fbfdfb; color: var(--ink); font: inherit; }
.field input:focus { outline: none; border-color: var(--green); box-shadow: 0 0 0 3px rgba(31, 90, 69, .14); }
.tips { display: flex; flex-wrap: wrap; gap: 8px; margin: 0; padding: 0; border: 0; }
.tips legend { width: 100%; margin-bottom: 6px; padding: 0; }
.pill { position: relative; cursor: pointer; }
.pill input { position: absolute; opacity: 0; }
.pill span { display: inline-flex; align-items: center; height: 40px; padding: 0 16px; border: 1px solid var(--line); border-radius: 999px; background: #fbfdfb; font-weight: 600; font-size: 14px; }
.pill input:checked + span { border-color: var(--green); background: #e3f0e9; color: #143d2e; }
.pill input:focus-visible + span { outline: 3px solid rgba(31, 90, 69, .35); outline-offset: 2px; }
.panel button { height: 46px; border: 0; border-radius: 12px; background: var(--green); color: #fff; font: inherit; font-weight: 650; cursor: pointer; }
.panel button:hover { background: #164535; }
.note { min-height: 1.5em; margin: 0; font-size: 13.5px; color: #a23b2a; }
.result { margin-top: 18px; padding: 22px; border-radius: 18px; background: var(--green); color: #fff; }
.result-label { margin: 0 0 4px; font-size: 12px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: #b9dccd; }
.result-value { margin: 0; font-family: Georgia, "Times New Roman", serif; font-size: clamp(2.1rem, 8vw, 2.8rem); line-height: 1.1; }
.breakdown { margin: 10px 0 0; color: #d7ebe2; font-size: 14px; line-height: 1.6; }`,
  js: `const form = document.getElementById('tip-form')
const billInput = document.getElementById('bill')
const peopleInput = document.getElementById('people')
const note = document.getElementById('note')
const each = document.getElementById('each')
const breakdown = document.getElementById('breakdown')
function money(value) {
  return '£' + value.toFixed(2)
}
form.addEventListener('submit', (event) => {
  event.preventDefault()
  const bill = Number(String(billInput.value).replace(',', '.'))
  const people = Math.floor(Number(peopleInput.value))
  const picked = document.querySelector('input[name="tip"]:checked')
  const rate = picked ? Number(picked.value) : 15
  if (!Number.isFinite(bill) || bill < 0 || String(billInput.value).trim() === '') {
    note.textContent = 'Enter a bill amount of zero or more.'
    billInput.focus()
    return
  }
  if (!Number.isFinite(people) || people < 1 || people > 20) {
    note.textContent = 'Enter a number of people between 1 and 20.'
    peopleInput.focus()
    return
  }
  const tip = bill * rate / 100
  const total = bill + tip
  note.textContent = ''
  each.textContent = money(total / people)
  breakdown.textContent = 'Bill ' + money(bill) + ' · Tip ' + money(tip) + ' (' + rate + '%) · Total ' + money(total)
})`,
}

const EDGE_GLOW = {
  id: 'edge-glow',
  name: 'Edge glow button',
  description: 'A button with an animated conic-gradient glow that travels around its edge. Pure CSS, no JavaScript.',
  defaultName: 'Edge glow',
  html: `<main class="page">
  <h1>Edge glow</h1>
  <p>A conic gradient travels around the button. Toggle it on and off.</p>
  <label class="switch">
    <input type="checkbox" id="glow-toggle" checked>
    <span class="track"><span class="thumb"></span></span>
    <span class="label">Glow</span>
  </label>
  <button class="glow-btn" type="button">Hover me</button>
</main>`,
  css: `:root { color-scheme: dark; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; --bg: #0b0f19; --fg: #e2e8f0; --a: #3d7bfa; --b: #9a5cf6; --c: #ef4f98; --d: #f7a531; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--fg); }
.page { text-align: center; }
h1 { margin: 0 0 8px; font-size: 2rem; }
p { margin: 0 0 24px; color: #94a3b8; }
.switch { display: inline-flex; align-items: center; gap: 10px; margin-bottom: 28px; cursor: pointer; }
.switch input { position: absolute; opacity: 0; }
.track { width: 44px; height: 24px; border-radius: 999px; background: #1e293b; position: relative; transition: background .2s; }
.switch input:checked + .track { background: #334155; }
.thumb { position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: #fff; transition: transform .2s; }
.switch input:checked + .track .thumb { transform: translateX(20px); }
.label { font-size: 14px; font-weight: 600; }
@property --glow-angle { syntax: "<angle>"; inherits: true; initial-value: 0deg; }
.glow-btn { position: relative; padding: 14px 32px; border: 0; border-radius: 12px; background: #1e293b; color: #fff; font: inherit; font-weight: 600; cursor: pointer; overflow: hidden; }
.glow-btn::before { content: ''; position: absolute; inset: -2px; border-radius: 14px; background: conic-gradient(from var(--glow-angle), var(--a), var(--b), var(--c), var(--d), var(--a)); opacity: 0; transition: opacity .3s; animation: spin 3s linear infinite; }
.glow-btn::after { content: ''; position: absolute; inset: 2px; border-radius: 10px; background: #1e293b; }
.glow-btn span { position: relative; z-index: 1; }
.glow-btn:hover::before { opacity: 1; }
body:has(#glow-toggle:checked) .glow-btn::before { opacity: 1; }
@keyframes spin { to { --glow-angle: 360deg; } }`,
  js: `const btn = document.querySelector('.glow-btn')
btn.innerHTML = '<span>Hover me</span>'`,
}

const TEXT_MORPH = {
  id: 'text-morph',
  name: 'Text morph label',
  description: 'A button label that morphs between two words by keeping shared letters and cross-blurring the rest.',
  defaultName: 'Text morph',
  html: `<main class="page">
  <h1>Text morph</h1>
  <p>Click the button. Shared letters stay; the rest cross-blurs.</p>
  <button id="morph-btn" class="morph-btn" type="button">Copy code</button>
</main>`,
  css: `:root { color-scheme: light; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; --ink: #1e2a22; --paper: #f7f3ea; --accent: #234d3a; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--paper); color: var(--ink); }
.page { text-align: center; }
h1 { margin: 0 0 8px; font-size: 2rem; }
p { margin: 0 0 24px; color: #4b5a4f; }
.morph-btn { padding: 12px 28px; border: 0; border-radius: 12px; background: var(--accent); color: #fff; font: inherit; font-weight: 600; cursor: pointer; min-width: 140px; }
.morph-swap { display: inline-grid; }
.morph-swap > span { grid-area: 1/1; }
.morph-old, .morph-new { transition: opacity .3s, filter .3s; }
.morph-new { opacity: 0; filter: blur(4px); }
.is-morphing .morph-old { opacity: 0; filter: blur(4px); }
.is-morphing .morph-new { opacity: 1; filter: blur(0); }`,
  js: `const btn = document.getElementById('morph-btn')
const words = ['Copy code', 'Copied']
let idx = 0
function morph(next) {
  const text = btn.textContent
  // find shared prefix and suffix
  let pre = 0
  while (pre < text.length && pre < next.length && text[pre] === next[pre]) pre++
  let suf = 0
  while (suf < text.length - pre && suf < next.length - pre && text[text.length - 1 - suf] === next[next.length - 1 - suf]) suf++
  const oldMid = text.slice(pre, text.length - suf || undefined)
  const newMid = next.slice(pre, next.length - suf || undefined)
  btn.innerHTML = text.slice(0, pre) + '<span class="morph-swap"><span class="morph-old">' + oldMid + '</span><span class="morph-new">' + newMid + '</span></span>' + (suf ? text.slice(-suf) : '')
  const swap = btn.querySelector('.morph-swap')
  swap.style.width = oldMid.length + 'ch'
  void swap.offsetWidth
  swap.style.width = newMid.length + 'ch'
  btn.classList.add('is-morphing')
  setTimeout(() => { btn.textContent = next; btn.classList.remove('is-morphing') }, 320)
}
btn.addEventListener('click', () => {
  idx = (idx + 1) % words.length
  morph(words[idx])
})`,
}

const ODOMETER = {
  id: 'odometer',
  name: 'Odometer counter',
  description: 'A number that rolls like an odometer when it changes, with spring physics.',
  defaultName: 'Odometer',
  html: `<main class="page">
  <h1>Odometer</h1>
  <p>Click to increment. Each digit rolls to its new value.</p>
  <div class="odo" id="odo">0</div>
  <button id="inc" type="button">+1</button>
</main>`,
  css: `:root { color-scheme: light; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; --ink: #1e2a22; --paper: #f7f3ea; --accent: #234d3a; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--paper); color: var(--ink); }
.page { text-align: center; }
h1 { margin: 0 0 8px; font-size: 2rem; }
p { margin: 0 0 24px; color: #4b5a4f; }
.odo { font-size: 4rem; font-weight: 700; font-variant-numeric: tabular-nums; letter-spacing: .05em; margin-bottom: 24px; min-height: 4rem; display: inline-flex; gap: 2px; }
.odo .digit { display: inline-block; height: 4rem; overflow: hidden; position: relative; }
.odo .digit span { display: block; height: 4rem; line-height: 4rem; transition: transform .6s cubic-bezier(.19,1,.22,1); }
button { padding: 10px 24px; border: 0; border-radius: 999px; background: var(--accent); color: #fff; font: inherit; font-weight: 600; cursor: pointer; }`,
  js: `const odo = document.getElementById('odo')
const btn = document.getElementById('inc')
let value = 0
function render(n) {
  const str = String(n)
  odo.innerHTML = ''
  for (const ch of str) {
    const d = document.createElement('span')
    d.className = 'digit'
    const s = document.createElement('span')
    s.textContent = '0123456789'
    const offset = parseInt(ch, 10)
    s.style.transform = 'translateY(-' + (offset * 4) + 'rem)'
    d.appendChild(s)
    odo.appendChild(d)
  }
}
render(0)
btn.addEventListener('click', () => {
  value++
  render(value)
})`,
}

const RING_CHECKBOX = {
  id: 'ring-checkbox',
  name: 'Ring to checkbox',
  description: 'A circular progress ring that fills and becomes a checkmark when complete.',
  defaultName: 'Ring to checkbox',
  html: `<main class="page">
  <h1>Ring to checkbox</h1>
  <p>Click the ring to toggle. It fills, then shows a checkmark.</p>
  <button id="ring" class="ring-btn" type="button" aria-pressed="false">
    <svg viewBox="0 0 48 48" width="64" height="64">
      <circle class="track" cx="24" cy="24" r="20" fill="none" stroke="#dcd3c2" stroke-width="4"/>
      <circle class="fill" cx="24" cy="24" r="20" fill="none" stroke="#234d3a" stroke-width="4" stroke-dasharray="125.66" stroke-dashoffset="125.66" stroke-linecap="round" transform="rotate(-90 24 24)"/>
      <path class="check" d="M14 24 L21 31 L34 18" fill="none" stroke="#234d3a" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="40" stroke-dashoffset="40"/>
    </svg>
  </button>
</main>`,
  css: `:root { color-scheme: light; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; --ink: #1e2a22; --paper: #f7f3ea; --accent: #234d3a; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--paper); color: var(--ink); }
.page { text-align: center; }
h1 { margin: 0 0 8px; font-size: 2rem; }
p { margin: 0 0 24px; color: #4b5a4f; }
.ring-btn { background: none; border: 0; cursor: pointer; padding: 0; }
.ring-btn .fill { transition: stroke-dashoffset .4s ease; }
.ring-btn .check { transition: stroke-dashoffset .3s ease .3s; }
.ring-btn[aria-pressed="true"] .fill { stroke-dashoffset: 0; }
.ring-btn[aria-pressed="true"] .check { stroke-dashoffset: 0; }`,
  js: `const ring = document.getElementById('ring')
ring.addEventListener('click', () => {
  const pressed = ring.getAttribute('aria-pressed') === 'true'
  ring.setAttribute('aria-pressed', pressed ? 'false' : 'true')
})`,
}

const GRADIENT_MESH = {
  id: 'gradient-mesh',
  name: 'Gradient mesh hero',
  description: 'A hero section over an animated mesh gradient background. Pure CSS, no JavaScript.',
  defaultName: 'Gradient mesh',
  html: `<main class="page">
  <section class="hero">
    <p class="kicker">Gradients in motion</p>
    <h1>A hero that moves like light.</h1>
    <p class="lede">An animated mesh gradient sits behind your copy. Tune the colours in the CSS.</p>
    <a class="cta" href="#">Get started</a>
  </section>
</main>`,
  css: `:root { color-scheme: dark; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; --a: #3d7bfa; --b: #9a5cf6; --c: #ef4f98; --d: #f7a531; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; color: #f8fafc; overflow-x: hidden; }
.page { position: relative; min-height: 100vh; display: grid; place-items: center; padding: 24px; }
.page::before { content: ''; position: fixed; inset: -20%; background: radial-gradient(circle at 20% 30%, var(--a), transparent 45%), radial-gradient(circle at 80% 20%, var(--b), transparent 45%), radial-gradient(circle at 70% 80%, var(--c), transparent 45%), radial-gradient(circle at 10% 90%, var(--d), transparent 45%); filter: blur(40px); animation: drift 12s ease-in-out infinite alternate; z-index: -1; }
@keyframes drift { 0% { transform: translate(0,0) scale(1); } 100% { transform: translate(4%, -3%) scale(1.05); } }
.hero { max-width: 640px; text-align: center; }
.kicker { margin: 0 0 12px; font-size: 12px; font-weight: 700; letter-spacing: .16em; text-transform: uppercase; color: #cbd5e1; }
h1 { margin: 0 0 16px; font-size: clamp(2rem, 6vw, 3.4rem); line-height: 1.05; letter-spacing: -.025em; }
.lede { margin: 0 0 28px; color: #cbd5e1; line-height: 1.6; }
.cta { display: inline-block; padding: 12px 26px; border-radius: 999px; background: #fff; color: #0b0f19; font-weight: 600; text-decoration: none; }
.cta:hover { background: #e2e8f0; }`,
  js: ``,
}

const SCROLL_REVEAL = {
  id: 'scroll-reveal',
  name: 'Scroll reveal sections',
  description: 'Sections that fade and slide in as they enter the viewport. Uses IntersectionObserver.',
  defaultName: 'Scroll reveal',
  html: `<main class="page">
  <section class="block reveal"><h2>First section</h2><p>This block fades in as you scroll.</p></section>
  <section class="block reveal"><h2>Second section</h2><p>Each block animates once when it enters view.</p></section>
  <section class="block reveal"><h2>Third section</h2><p>Scroll down to see the effect.</p></section>
</main>`,
  css: `:root { color-scheme: light; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; --ink: #1e2a22; --paper: #f7f3ea; --accent: #234d3a; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); }
.page { max-width: 720px; margin: 0 auto; padding: 80px 24px; display: grid; gap: 120px; }
.block { padding: 32px; border: 1px solid #dcd3c2; border-radius: 16px; background: #fffdf8; }
h2 { margin: 0 0 8px; font-family: Georgia, "Times New Roman", serif; font-weight: 500; font-size: 1.6rem; }
p { margin: 0; color: #4b5a4f; line-height: 1.6; }
.reveal { opacity: 0; transform: translateY(24px); transition: opacity .6s ease, transform .6s ease; }
.reveal.is-visible { opacity: 1; transform: none; }`,
  js: `const blocks = document.querySelectorAll('.reveal')
const io = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (e.isIntersecting) { e.target.classList.add('is-visible'); io.unobserve(e.target) }
  }
}, { threshold: 0.15 })
blocks.forEach((b) => io.observe(b))`,
}

const ARC_SQUASH = {
  id: 'arc-squash',
  name: 'Arc path and squash',
  description: 'A ball jumps along a curved arc and squashes on take-off and landing. Shows arc-path motion and squash and stretch.',
  defaultName: 'Arc path and squash',
  html: `<main class="page">
  <h1>Arc path and squash</h1>
  <p>Press Jump. The ball travels in an arc, stretches in the air and squashes on landing.</p>
  <div class="stage" id="stage">
    <span class="mover-x" id="mover-x"><span class="mover-y" id="mover-y"><span class="ball" id="ball"></span></span></span>
  </div>
  <button id="jump" type="button">Jump</button>
</main>`,
  css: `:root { color-scheme: light; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; --ink: #1e2a22; --paper: #f7f3ea; --accent: #234d3a; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--paper); color: var(--ink); }
.page { text-align: center; }
h1 { margin: 0 0 8px; font-size: 2rem; }
p { margin: 0 0 24px; color: #4b5a4f; max-width: 34em; }
.stage { position: relative; width: min(300px, 80vw); height: 180px; margin: 0 auto 20px; border-bottom: 2px solid #dcd3c2; }
.mover-x, .mover-y { display: block; width: 40px; height: 40px; }
.mover-x { position: absolute; left: 0; bottom: 0; }
.mover-y { position: absolute; left: 0; bottom: 0; }
.ball { display: block; width: 40px; height: 40px; border-radius: 50%; background: var(--accent); transform-origin: center bottom; }
.is-jumping .mover-x { animation: arc-x .8s linear forwards; }
.is-jumping .mover-y { animation: arc-y .8s ease-in-out forwards; }
.is-jumping .ball { animation: squash .8s ease-in-out forwards; }
@keyframes arc-x { to { transform: translateX(260px); } }
@keyframes arc-y { 0% { transform: translateY(0); } 50% { transform: translateY(-140px); } 100% { transform: translateY(0); } }
@keyframes squash { 0% { transform: scale(1, 1); } 12% { transform: scale(1.2, .8); } 35% { transform: scale(.9, 1.1); } 65% { transform: scale(.9, 1.1); } 88% { transform: scale(1.2, .8); } 100% { transform: scale(1, 1); } }
button { padding: 10px 24px; border: 0; border-radius: 999px; background: var(--accent); color: #fff; font: inherit; font-weight: 600; cursor: pointer; }`,
  js: `const stage = document.getElementById('stage')
const jump = document.getElementById('jump')
function run() {
  stage.classList.remove('is-jumping')
  void stage.offsetWidth
  stage.classList.add('is-jumping')
}
jump.addEventListener('click', run)
run()`,
}

const STAGGER_SWAP = {
  id: 'stagger-swap',
  name: 'Stagger list and icon swap',
  description: 'A list that enters one item at a time (stagger) and a button whose icon swaps between sun and moon (icon swap).',
  defaultName: 'Stagger list and icon swap',
  html: `<main class="page">
  <h1>Stagger and icon swap</h1>
  <p>Items enter one after another. The button swaps its icon.</p>
  <button id="theme" class="swap" type="button" aria-pressed="false" aria-label="Switch theme">
    <svg class="i sun" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>
    <svg class="i moon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>
  </button>
  <ul class="list" id="list">
    <li class="item" style="--i:0"><strong>One</strong> First item in the list.</li>
    <li class="item" style="--i:1"><strong>Two</strong> Second item, slightly later.</li>
    <li class="item" style="--i:2"><strong>Three</strong> Third item, later still.</li>
    <li class="item" style="--i:3"><strong>Four</strong> Fourth item keeps the rhythm.</li>
  </ul>
  <button id="replay" type="button">Replay</button>
</main>`,
  css: `:root { color-scheme: light; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; --ink: #1e2a22; --paper: #f7f3ea; --accent: #234d3a; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--paper); color: var(--ink); }
.page { text-align: center; width: min(360px, 88vw); }
h1 { margin: 0 0 8px; font-size: 2rem; }
p { margin: 0 0 20px; color: #4b5a4f; }
.swap { display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; margin-bottom: 18px; padding: 0; border: 0; border-radius: 50%; background: var(--accent); color: #fff; cursor: pointer; }
.swap .i { grid-area: 1 / 1; transition: opacity .25s ease, transform .25s ease; }
.swap .moon { opacity: 0; transform: rotate(-40deg) scale(.6); }
.swap[aria-pressed="true"] .sun { opacity: 0; transform: rotate(40deg) scale(.6); }
.swap[aria-pressed="true"] .moon { opacity: 1; transform: none; }
.list { display: grid; gap: 10px; margin: 0 0 18px; padding: 0; list-style: none; text-align: left; }
.item { padding: 14px 16px; border: 1px solid #dcd3c2; border-radius: 12px; background: #fffdf8; opacity: 0; transform: translateY(14px); animation: stagger-in .5s ease forwards; animation-delay: calc(var(--i) * 110ms); }
.item strong { display: block; margin-bottom: 2px; }
.list.replay .item { animation: none; }
@keyframes stagger-in { to { opacity: 1; transform: none; } }
#replay { padding: 10px 24px; border: 0; border-radius: 999px; background: var(--accent); color: #fff; font: inherit; font-weight: 600; cursor: pointer; }`,
  js: `const theme = document.getElementById('theme')
theme.addEventListener('click', () => {
  const on = theme.getAttribute('aria-pressed') === 'true'
  theme.setAttribute('aria-pressed', on ? 'false' : 'true')
})
const list = document.getElementById('list')
const replay = document.getElementById('replay')
replay.addEventListener('click', () => {
  list.classList.add('replay')
  void list.offsetWidth
  list.classList.remove('replay')
})`,
}

const GENIE_SEARCH = {
  id: 'genie-search',
  name: 'Genie and search expand',
  description: 'A floating button that genie-morphs open, and a search icon that expands into a search bar.',
  defaultName: 'Genie and search expand',
  html: `<main class="page">
  <h1>Genie and search expand</h1>
  <p>Press the search icon to expand a search bar, and the menu button to genie open.</p>
  <div class="search-wrap">
    <button id="search-btn" class="search-btn" type="button" aria-label="Open search" aria-expanded="false">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
    </button>
    <input id="search-input" class="search-input" type="search" placeholder="Search…" aria-label="Search" tabindex="-1">
  </div>
  <div class="fab-wrap">
    <div id="menu" class="menu" hidden>
      <a href="#">Profile</a>
      <a href="#">Settings</a>
      <a href="#">Help</a>
    </div>
    <button id="fab" class="fab" type="button" aria-label="Open menu" aria-expanded="false">+</button>
  </div>
</main>`,
  css: `:root { color-scheme: light; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; --ink: #1e2a22; --paper: #f7f3ea; --accent: #234d3a; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--paper); color: var(--ink); }
.page { text-align: center; width: min(420px, 90vw); position: relative; min-height: 320px; }
h1 { margin: 0 0 8px; font-size: 2rem; }
p { margin: 0 0 24px; color: #4b5a4f; }
.search-wrap { display: inline-flex; align-items: center; gap: 8px; }
.search-btn { display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 50%; background: var(--accent); color: #fff; cursor: pointer; flex-shrink: 0; }
.search-input { width: 0; height: 44px; padding: 0; border: 1px solid #dcd3c2; border-radius: 999px; background: #fffdf8; color: var(--ink); font: inherit; opacity: 0; transition: width .35s ease, padding .35s ease, opacity .25s ease; }
.search-wrap.is-open .search-input { width: 200px; padding: 0 16px; opacity: 1; }
.fab-wrap { position: absolute; right: 0; bottom: -90px; display: flex; flex-direction: column; align-items: flex-end; gap: 10px; }
.fab { width: 48px; height: 48px; padding: 0; border: 0; border-radius: 50%; background: var(--accent); color: #fff; font-size: 24px; line-height: 1; cursor: pointer; }
.menu { display: grid; gap: 6px; padding: 10px; border: 1px solid #dcd3c2; border-radius: 14px; background: #fffdf8; text-align: left; transform-origin: bottom right; animation: genie .32s ease-out; }
.menu[hidden] { display: none; }
.menu a { padding: 8px 14px; border-radius: 8px; color: var(--ink); text-decoration: none; font-size: 14px; }
.menu a:hover { background: #efe8da; }
@keyframes genie { 0% { opacity: 0; transform: translate(30%, 40%) scale(.15, .1) skewX(14deg); border-radius: 999px; } 100% { opacity: 1; transform: none; border-radius: 14px; } }`,
  js: `const searchWrap = document.querySelector('.search-wrap')
const searchBtn = document.getElementById('search-btn')
const searchInput = document.getElementById('search-input')
searchBtn.addEventListener('click', () => {
  const open = searchWrap.classList.toggle('is-open')
  searchBtn.setAttribute('aria-expanded', open ? 'true' : 'false')
  searchInput.tabIndex = open ? 0 : -1
  if (open) searchInput.focus()
})
const fab = document.getElementById('fab')
const menu = document.getElementById('menu')
fab.addEventListener('click', () => {
  const show = menu.hidden
  menu.hidden = !show
  if (show) {
    menu.style.animation = 'none'
    void menu.offsetWidth
    menu.style.animation = ''
  }
  fab.setAttribute('aria-expanded', show ? 'true' : 'false')
  fab.textContent = show ? '×' : '+'
})`,
}

export const SITE_TEMPLATES = [BLANK, LANDING, TODO, TIP, EDGE_GLOW, TEXT_MORPH, ODOMETER, RING_CHECKBOX, GRADIENT_MESH, SCROLL_REVEAL, ARC_SQUASH, STAGGER_SWAP, GENIE_SEARCH]

export function templateSummaries() {
  return SITE_TEMPLATES.map((template) => ({
    id: template.id,
    name: template.name,
    description: template.description,
    defaultName: template.defaultName,
  }))
}

export function getTemplate(id) {
  return SITE_TEMPLATES.find((template) => template.id === id) || null
}
