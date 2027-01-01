// Network-free checks for explicit-reference prompt assembly.
// Run with: node tests/prompt.test.mjs   (lib/ai.js is copied to a .mjs file by the runner)
import assert from 'node:assert/strict'
import { buildMediaParts, buildProviderMessages, buildSystemPrompt, formatReferenceBlock, providerTextLength, REFERENCE_INTRO } from '../lib/ai.js'
import { INSTRUCTION_SKILLS, instructionSkillsFor, instructionSkillPromptBlock } from '../lib/instruction-skills.js'

const exact = 'Ship the beta on 14 March. Budget cap: £2,400 — do NOT exceed it. Code name: "Quiet Harbor".'
const stamp = Date.UTC(2026, 2, 1, 9, 30, 0)

const reference = {
  id: 'msg-first-001',
  role: 'user',
  author: 'Tobi Afolayan',
  createdAt: stamp,
  content: exact,
  before: null,
  after: { id: 'msg-second-002', role: 'assistant', author: 'Buffy', createdAt: stamp + 60_000, content: 'Noted. I will keep the cap at £2,400.', truncated: false },
}

const block = formatReferenceBlock(reference)
assert.ok(block.includes('id="msg-first-001"'), 'reference block carries the exact message ID')
assert.ok(block.includes('author="Tobi Afolayan"'), 'reference block carries the author')
assert.ok(block.includes('timestamp="2026-03-01T09:30:00.000Z"'), 'reference block carries the ISO timestamp')
assert.ok(block.includes(exact), 'reference block embeds the exact content verbatim')
assert.ok(block.includes('Immediately after'), 'reference block includes surrounding context when present')

const assistantBlock = formatReferenceBlock({ ...reference, id: 'msg-a', role: 'assistant', author: 'Buffy', before: null, after: null })
assert.ok(assistantBlock.includes('role="assistant"'), 'assistant references are labelled as assistant')
assert.ok(assistantBlock.includes('Surrounding context: none'), 'missing context is stated, not invented')

// A long history must never push the explicit reference out of the payload.
const history = []
for (let i = 0; i < 60; i++) history.push({ role: i % 2 ? 'assistant' : 'user', content: `Older turn ${i}: ` + 'x'.repeat(1500) })
const system = buildSystemPrompt({ surface: 'code', preferences: null, project: null, now: new Date(stamp) })
assert.ok(system.includes('Sable Code'), 'code surface gets its own brief')

const messages = buildProviderMessages({
  system,
  history,
  content: 'What was the exact budget cap and code name I set?',
  referenceBlocks: [block],
})
assert.equal(messages[0].role, 'system')
const current = messages[messages.length - 1]
assert.equal(current.role, 'user')
assert.ok(current.content.startsWith('What was the exact budget cap and code name I set?'), 'user text comes first')
assert.ok(current.content.includes(REFERENCE_INTRO), 'explicit reference instruction is present')
assert.ok(current.content.includes(exact), 'exact referenced content survives history trimming')
assert.ok(current.content.includes('msg-first-001'), 'message ID survives history trimming')

const totalOlder = messages.slice(1, -1).reduce((sum, m) => sum + m.content.length, 0)
assert.ok(totalOlder < 60_000, 'automatic history is still trimmed to the budget')
assert.ok(messages.length < 62, 'old turns are dropped when over budget')

// References take priority over automatic retrieval: even with a zero budget the
// current turn and reference are kept, and only history is dropped.
const tight = buildProviderMessages({ system, history, content: 'Use the reference.', referenceBlocks: [block], budget: 100 })
assert.equal(tight.length, 2, 'with no room, only system + current turn remain')
assert.ok(tight[1].content.includes(exact), 'reference is kept even when the budget is tiny')

// Without references the payload is unchanged apart from no reference block.
const plain = buildProviderMessages({ system, history: history.slice(0, 2), content: 'Hello there' })
assert.equal(plain.length, 4)
assert.ok(!plain[3].content.includes('<referenced_message'), 'no reference block when nothing was referenced')

// Multiple references are all kept and stay in order.
const second = formatReferenceBlock({ ...reference, id: 'msg-late-777', content: 'Second exact quote: "amber lighthouse".', before: null, after: null })
const multi = buildProviderMessages({ system, history, content: 'Compare both.', referenceBlocks: [block, second] })
const multiCurrent = multi[multi.length - 1].content
assert.ok(multiCurrent.indexOf('msg-first-001') < multiCurrent.indexOf('msg-late-777'), 'multiple references stay in order')
assert.ok(multiCurrent.includes('Second exact quote: "amber lighthouse".'), 'second reference content is kept verbatim')

// Images and PDFs become native content parts beside the text turn, while text
// attachments stay in the text block. The current turn is never trimmed, and the
// character count includes the base64 payload that is actually sent.
const mediaParts = buildMediaParts([
  { name: 'chart.png', kind: 'image', mime: 'image/png', data: 'iVBORw0KGgo=' },
  { name: 'brief.pdf', kind: 'pdf', mime: 'application/pdf', data: 'JVBERi0xLjQ=' },
  { name: 'notes.txt', kind: 'text', text: 'ignored here' },
])
assert.equal(mediaParts.length, 2, 'only images and PDFs become media parts')
assert.deepEqual(mediaParts[0], { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=', detail: 'auto' } })
assert.deepEqual(mediaParts[1], { type: 'file', file: { filename: 'brief.pdf', file_data: 'data:application/pdf;base64,JVBERi0xLjQ=' } })

const multimodal = buildProviderMessages({
  system,
  history,
  content: 'What is in these?',
  attachmentBlocks: ['[Attached file: notes.txt]\n```\nAlpha note\n```'],
  referenceBlocks: [block],
  mediaParts,
  budget: 2000,
})
const mediaTurn = multimodal[multimodal.length - 1]
assert.ok(Array.isArray(mediaTurn.content), 'a turn with media uses a content-part array')
assert.equal(mediaTurn.content[0].type, 'text')
assert.ok(mediaTurn.content[0].text.startsWith('What is in these?'), 'user text stays first')
assert.ok(mediaTurn.content[0].text.includes('Alpha note'), 'plain text attachments stay in the text part')
assert.ok(mediaTurn.content[0].text.includes(exact), 'references stay in the text part')
assert.deepEqual(mediaTurn.content.slice(1), mediaParts, 'media parts follow the text part unchanged')
const historyOnly = multimodal.slice(1, -1)
assert.ok(historyOnly.every((turn) => typeof turn.content === 'string'), 'older history stays plain text')
assert.ok(historyOnly.reduce((sum, turn) => sum + turn.content.length, 0) < 2000, 'history is still trimmed by the budget when media is present')
assert.ok(providerTextLength(multimodal) > multimodal.reduce((sum, m) => sum + (typeof m.content === 'string' ? m.content.length : 0), 0), 'prompt length includes base64 media')

const tightMedia = buildProviderMessages({ system, history, content: 'Look.', referenceBlocks: [block], mediaParts, budget: 10 })
assert.equal(tightMedia.length, 2, 'media does not stop history trimming to just system + current turn')
assert.deepEqual(tightMedia[1].content.slice(1), mediaParts, 'media survives a tiny history budget')

console.log('prompt tests passed:', {
  referenceChars: block.length,
  historyTurnsKept: messages.length - 2,
  tightTurns: tight.length - 1,
  multipleReferences: 2,
  mediaParts: mediaParts.length,
})

// Instruction skills add written guidance and plain limits, never tools.
const instructionSkills = instructionSkillsFor(['cinematic-scroll', 'filament'])
assert.equal(instructionSkills.length, 2, 'only enabled instruction skills are selected')
assert.deepEqual(instructionSkills.map((skill) => skill.id), ['filament', 'cinematic-scroll'], 'catalog order is kept')
const withGuide = buildSystemPrompt({ surface: 'chat', preferences: null, project: null, instructionSkills, now: new Date(stamp) })
assert.ok(withGuide.includes('Instruction skills do not give you tools'), 'prompt says instruction skills are not tools')
assert.ok(withGuide.includes('cinematic-scroll') && withGuide.includes('filament'), 'enabled instruction skills are listed')
assert.ok(withGuide.includes('What the person must supply'), 'prompt names what the person must supply')
assert.ok(withGuide.includes('Never say a video, game, render, image, website or post was made'), 'prompt forbids pretending')
assert.ok(!withGuide.includes('gamefactory'), 'disabled instruction skills are not mentioned')
assert.ok(INSTRUCTION_SKILLS.every((skill) => skill.description.length > 80 && skill.requires.length > 40), 'every instruction skill has a description and requirements')
assert.ok(instructionSkillPromptBlock(instructionSkills[0]).includes('Guide excerpt:'), 'guide text is included when present')
console.log('instruction skill prompt checks passed:', instructionSkills.length)
