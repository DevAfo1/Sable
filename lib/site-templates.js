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

export const SITE_TEMPLATES = [BLANK, LANDING, TODO, TIP]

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
