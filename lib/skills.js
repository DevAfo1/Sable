// Skills: named, read-only actions the assistant may call on its own during a
// reply, once a person has enabled them for that conversation. Every skill maps
// to one existing integration action, runs with the same encrypted connection
// the Integrations page uses, and is recorded in skill_calls so the person can
// see exactly which skill ran, with what input, and how it ended.
//
// Nothing here runs on a schedule, nothing writes to a third-party service, and
// nothing is simulated: a refused or failed call is logged as refused or failed.
import { ApiError } from './http.js'
import { audit, rateLimit, uuid } from './db.js'
import {
  IntegrationError, PROVIDERS, PROVIDER_KEYS, accessTokenFor, cleanQuery, missingEnv, runAction,
} from './integrations.js'
import { INSTRUCTION_SKILLS, instructionSkillById, isInstructionSkillId } from './instruction-skills.js'

export const MAX_SKILLS_PER_CONVERSATION = 12
// Hard stops for one user message, enforced in the chat route as well.
export const MAX_SKILL_CALLS_PER_MESSAGE = 6
export const MAX_SKILL_ROUNDS = 3
// Same fixed window as a manual integration run, per account.
const SKILL_LIMIT_PER_PROVIDER = 30
const SKILL_LIMIT_TOTAL = 60
const SKILL_WINDOW_SECONDS = 600
const MAX_TOOL_RESULT_CHARS = 6000

// Plain-words copy for each skill. The tool name is always `<provider>_<action>`
// because function names sent to model providers may only contain letters,
// digits, underscores and hyphens.
const SKILL_COPY = {
  gmail_recent: {
    name: 'Gmail: newest inbox messages',
    description: 'Read up to 8 of the newest messages in the connected Gmail inbox: subject, sender, date and a short preview. Optional "query" uses Gmail search syntax, for example from:billing newer_than:30d. Read-only: cannot send, reply, label, archive or delete, and cannot read attachments.',
  },
  calendar_upcoming: {
    name: 'Google Calendar: upcoming events',
    description: 'Read the next 10 upcoming events on the primary Google Calendar: title, time, location and link. Read-only: cannot create, edit, move or delete events, or invite anyone.',
  },
  drive_recent: {
    name: 'Google Drive: recently modified files',
    description: 'List the 10 most recently modified files in the connected Google Drive: name, type, modification date and link. Read-only: cannot open file contents, upload, move, share or delete files.',
  },
  github_repos: {
    name: 'GitHub: recently updated repositories',
    description: 'List the 10 most recently updated public repositories of the connected GitHub account: name, description, language, stars and link. Read-only: cannot read private repositories, push code, or open, close or change anything.',
  },
  slack_channels: {
    name: 'Slack: public channels',
    description: 'List the public channels in the connected Slack workspace: name, topic or purpose, and member count. Read-only: cannot read channel messages or files, post or react, or join or leave channels.',
  },
  notion_search: {
    name: 'Notion: search shared pages',
    description: 'Search the pages and databases the person shared with Sable in Notion, newest edit first: title, type, edit date and link. Optional "query" narrows the search by words. Read-only: cannot read page contents or create or edit pages.',
  },
}

/** Every skill, derived from the integration registry so the two never drift apart. */
export const SKILLS = []
for (const providerKey of PROVIDER_KEYS) {
  const def = PROVIDERS[providerKey]
  for (const action of def.actions) {
    const id = `${providerKey}_${action.key}`
    const copy = SKILL_COPY[id]
    SKILLS.push({
      id,
      provider: providerKey,
      providerName: def.name,
      providerIcon: def.icon,
      action: action.key,
      name: copy?.name || `${def.name}: ${action.label}`,
      description: copy?.description || action.label,
      query: action.query ? { label: action.query.label, placeholder: action.query.placeholder } : null,
    })
  }
}

export const SKILL_IDS = SKILLS.map((skill) => skill.id)
const SKILL_BY_ID = new Map(SKILLS.map((skill) => [skill.id, skill]))

export function skillById(id) {
  if (typeof id !== 'string') return null
  return SKILL_BY_ID.get(id) || instructionSkillById(id) || null
}

/** Validate a list of skill ids from a request body. Unknown ids are refused, duplicates dropped. */
export function normalizeSkillIds(value) {
  if (!Array.isArray(value)) throw new ApiError(400, 'Skills must be a list of skill names.', { code: 'invalid_skills' })
  if (value.length > MAX_SKILLS_PER_CONVERSATION) {
    throw new ApiError(400, `A conversation can enable at most ${MAX_SKILLS_PER_CONVERSATION} skills.`, { code: 'invalid_skills' })
  }
  const out = []
  for (const raw of value) {
    const skill = skillById(typeof raw === 'string' ? raw.trim() : raw)
    if (!skill) throw new ApiError(400, 'That skill does not exist.', { code: 'unknown_skill' })
    if (!out.includes(skill.id)) out.push(skill.id)
  }
  return out
}

async function connectedProviders(env, userId) {
  const { results } = await env.DB.prepare('SELECT provider FROM integrations WHERE user_id = ?').bind(userId).all()
  return new Set((results || []).map((row) => row.provider))
}

/** Every skill with its availability for this account: integration skills need a configured, connected provider; instruction skills are always listed. */
export async function listPublicSkills(env, userId) {
  const connected = await connectedProviders(env, userId)
  const integration = SKILLS.map((skill) => {
    const def = PROVIDERS[skill.provider]
    const missing = missingEnv(env, def)
    const configured = missing.length === 0
    return {
      id: skill.id,
      name: skill.name,
      description: skill.description,
      provider: skill.provider,
      providerName: def.name,
      providerIcon: def.icon,
      providerSummary: def.summary,
      cannot: def.cannot,
      action: skill.action,
      query: skill.query,
      configured,
      missing,
      connected: connected.has(skill.provider),
      available: configured && connected.has(skill.provider),
    }
  })
  const instruction = INSTRUCTION_SKILLS.map((skill) => ({
    id: skill.id,
    name: skill.name,
    description: skill.description,
    provider: 'instruction',
    providerName: 'Instruction skills',
    providerIcon: 'book',
    providerSummary: skill.requires,
    cannot: 'Does not add tools, network calls or local programs. The assistant cannot render, build or publish from Sable.',
    action: 'instructions',
    query: null,
    kind: 'instruction',
    folder: skill.folder,
    source: skill.source,
    license: skill.license,
    configured: true,
    missing: [],
    connected: true,
    available: true,
  }))
  return [...integration, ...instruction]
}

/** Refuse to enable a skill whose provider is not set up or not connected for this account. */
export async function assertSkillsEnableable(env, userId, ids) {
  if (!ids.length) return
  const connected = await connectedProviders(env, userId)
  for (const id of ids) {
    const skill = skillById(id)
    if (isInstructionSkillId(skill.id)) continue
    const def = PROVIDERS[skill.provider]
    const missing = missingEnv(env, def)
    if (missing.length) {
      throw new ApiError(503, `${def.name} is not set up on this deployment yet. The operator needs to set ${missing.join(', ')}.`, { code: 'not_configured', missing })
    }
    if (!connected.has(skill.provider)) {
      throw new ApiError(409, `Connect ${def.name} on the Integrations page before enabling this skill.`, { code: 'not_connected', provider: skill.provider })
    }
  }
}

export async function getConversationSkills(env, userId, conversationId) {
  const { results } = await env.DB.prepare(
    'SELECT skill FROM conversation_skills WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC, rowid ASC',
  ).bind(conversationId, userId).all()
  return (results || []).map((row) => row.skill).filter((id) => Boolean(skillById(id)))
}

/** Replace the enabled skills for one conversation in a single batch. */
export async function saveConversationSkills(env, userId, conversationId, ids) {
  const now = Date.now()
  const statements = [env.DB.prepare('DELETE FROM conversation_skills WHERE conversation_id = ? AND user_id = ?').bind(conversationId, userId)]
  for (const id of ids) {
    statements.push(env.DB.prepare('INSERT INTO conversation_skills (conversation_id, user_id, skill, created_at) VALUES (?, ?, ?, ?)').bind(conversationId, userId, id, now))
  }
  await env.DB.batch(statements)
}

/**
 * Which enabled skills can actually run right now: known, configured and connected.
 * Sent to the model as tools and re-checked when a call comes back.
 */
export async function usableSkills(env, userId, enabledIds) {
  if (!enabledIds.length) return []
  const { results } = await env.DB.prepare('SELECT provider FROM integrations WHERE user_id = ?').bind(userId).all()
  const connected = new Set((results || []).map((row) => row.provider))
  const usable = []
  for (const id of enabledIds) {
    const skill = skillById(id)
    if (!skill || isInstructionSkillId(skill.id)) continue
    const def = PROVIDERS[skill.provider]
    if (missingEnv(env, def).length) continue
    if (!connected.has(skill.provider)) continue
    usable.push({ skill, def })
  }
  return usable
}

/** One-line facts about a usable skill, for the system prompt. */
export function skillPromptEntry(skill) {
  return `- ${skill.name} (tool name ${skill.id}): ${skill.description}`
}

/** OpenAI-compatible function tool definition for one skill. */
export function toolDefinition(skill) {
  const properties = {}
  if (skill.query) {
    properties.query = {
      type: 'string',
      description: `${skill.query.label}. Up to 120 characters. Example: ${skill.query.placeholder}`,
    }
  }
  return {
    type: 'function',
    function: {
      name: skill.id,
      description: skill.description,
      parameters: { type: 'object', properties, additionalProperties: false },
    },
  }
}

export function toolDefinitions(skills) {
  return skills.map(({ skill }) => toolDefinition(skill))
}

/**
 * Validate the JSON arguments a model produced for a skill. Only `query` is
 * accepted, only for skills that declare one; anything else is a refusal.
 */
export function parseSkillArguments(skill, raw) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return { ok: true, params: {}, input: null }
  let parsed
  try { parsed = JSON.parse(text) } catch { return { ok: false, error: 'The skill input was not valid JSON.' } }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: 'The skill input must be a JSON object.' }
  const keys = Object.keys(parsed).filter((key) => parsed[key] !== undefined && parsed[key] !== null)
  const unknown = keys.filter((key) => key !== 'query')
  if (unknown.length) return { ok: false, error: `That skill does not accept ${unknown.slice(0, 3).join(', ')}.` }
  if (!keys.includes('query')) return { ok: true, params: {}, input: null }
  if (!skill.query) return { ok: false, error: `${skill.name} does not take any input.` }
  if (typeof parsed.query !== 'string') return { ok: false, error: 'The query must be text.' }
  const query = cleanQuery(parsed.query)
  return query ? { ok: true, params: { query }, input: query } : { ok: true, params: {}, input: null }
}

function trimText(value, max) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

/** What the skill call looks like outside the server (SSE events, done payload, history). */
export function publicSkillCall(record) {
  return {
    id: record.id,
    skill: record.skill,
    skillName: record.skillName,
    provider: record.provider,
    providerName: record.providerName,
    action: record.action,
    input: record.input ?? null,
    status: record.status,
    itemCount: record.itemCount ?? null,
    error: record.error ?? null,
    createdAt: record.createdAt,
    finishedAt: record.finishedAt,
  }
}

/** Turn a stored skill_calls row into the same shape as a live call. */
export function mapSkillCallRow(row) {
  const skill = SKILL_BY_ID.get(row.skill)
  return {
    id: row.id,
    skill: row.skill,
    skillName: skill ? skill.name : row.skill,
    provider: row.provider,
    providerName: skill ? skill.providerName : row.provider,
    action: row.action,
    input: row.input ?? null,
    status: row.status,
    itemCount: row.item_count ?? null,
    error: row.error ?? null,
    createdAt: row.created_at,
    finishedAt: row.finished_at ?? null,
  }
}

/**
 * The tool message sent back to the model. Results are plain data from an
 * external service: bounded in size, never containing tokens, and the system
 * prompt tells the model to treat them as data rather than instructions.
 */
export function toolResultContent(skill, record) {
  if (record.status !== 'ok') {
    const label = skill?.name || record.skillName || 'The skill'
    return JSON.stringify({ ok: false, skill: record.skill, error: `${label} could not be used: ${trimText(record.error || 'unknown error', 240)}` })
  }
  let items = (record.result?.items || []).slice(0, 12).map((item) => ({
    title: trimText(item.title, 160),
    sub: trimText(item.sub, 200),
    meta: trimText(item.meta, 160),
    time: item.time || null,
    url: item.url || null,
  }))
  const title = trimText(record.result?.title, 200)
  const build = () => JSON.stringify({ ok: true, skill: record.skill, title, items })
  let json = build()
  while (json.length > MAX_TOOL_RESULT_CHARS && items.length > 1) {
    items = items.slice(0, Math.max(1, Math.floor(items.length / 2)))
    json = build()
  }
  return json
}

function safeSkillName(skillId) {
  return typeof skillId === 'string' ? skillId.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64) || 'unknown' : 'unknown'
}

/** Insert one skill_calls row and return the public record for it. */
async function writeSkillCall(env, { id, userId, conversationId, skillId, rawArguments = '', startedAt, finishedAt, input = null, status, itemCount = null, error = null }) {
  const skill = skillById(skillId)
  const safeName = safeSkillName(skillId)
  const record = {
    id,
    skill: skill ? skill.id : safeName,
    skillName: skill ? skill.name : safeName,
    provider: skill ? skill.provider : 'unknown',
    providerName: skill ? skill.providerName : 'Unknown',
    providerIcon: skill ? skill.providerIcon : 'alert',
    action: skill ? skill.action : 'unknown',
    input: input ?? null,
    status,
    itemCount: itemCount ?? null,
    error: error ?? null,
    createdAt: startedAt,
    finishedAt,
  }
  try {
    await env.DB.prepare(
      `INSERT INTO skill_calls (id, user_id, conversation_id, message_id, skill, provider, action, input, status, item_count, error, created_at, finished_at)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, userId, conversationId, record.skill, record.provider, record.action, record.input, record.status, record.itemCount, record.error, startedAt, finishedAt).run()
  } catch (failure) {
    console.error('skill call log failed', failure)
  }
  return record
}

/** Log a refused call that was never attempted (for example, past the per-message limit). */
export async function logRefusedSkill(env, { id = null, userId, conversationId, skillId, rawArguments = '', error }) {
  const startedAt = Date.now()
  const skill = skillById(skillId)
  const parsed = skill ? parseSkillArguments(skill, rawArguments) : { ok: false }
  return writeSkillCall(env, {
    id: id || uuid(), userId, conversationId, skillId, rawArguments, startedAt, finishedAt: Date.now(),
    input: parsed.ok ? parsed.input : null, status: 'refused', error,
  })
}

/**
 * Run one skill call the assistant asked for: validate, rate-limit, decrypt the
 * person's own connection, call the read-only action, and always leave a row in
 * skill_calls (ok, error or refused). Never throws for an expected failure.
 */
export async function runSkill(env, { userId, conversationId, skillId, rawArguments, enabledSkills, ip = null, callId = null }) {
  const startedAt = Date.now()
  const id = callId || uuid()
  const skill = skillById(skillId)

  const finish = async (fields) => {
    const finishedAt = Date.now()
    const record = await writeSkillCall(env, {
      id, userId, conversationId, skillId, rawArguments, startedAt, finishedAt, ...fields,
    })
    return { ...record, ...(fields.result ? { result: fields.result } : {}) }
  }

  const refuse = (error, input = null) => finish({ status: 'refused', error, input })
  if (!skill) return refuse('That skill does not exist.')
  if (!enabledSkills || !enabledSkills.has(skill.id)) return refuse('That skill is not enabled in this conversation.')
  if (isInstructionSkillId(skill.id)) return refuse('Instruction skills are guidance in the prompt and cannot be called as tools.')

  const parsed = parseSkillArguments(skill, rawArguments)
  if (!parsed.ok) return refuse(parsed.error)
  const input = parsed.input

  const def = PROVIDERS[skill.provider]
  const missing = missingEnv(env, def)
  if (missing.length) {
    return refuse(`${def.name} is not set up on this deployment yet. The operator needs to set ${missing.join(', ')}.`, input)
  }

  // Fixed windows per account: one per provider and one overall across skills.
  const perProvider = await rateLimit(env, `skill:run:${skill.provider}:${userId}`, SKILL_LIMIT_PER_PROVIDER, SKILL_WINDOW_SECONDS)
  const overall = await rateLimit(env, `skill:run:${userId}`, SKILL_LIMIT_TOTAL, SKILL_WINDOW_SECONDS)
  if (!perProvider.ok || !overall.ok) {
    const seconds = Math.max(1, Math.ceil((perProvider.ok ? overall.retryAfter : perProvider.retryAfter)))
    return refuse(`The skill limit for now was reached. Try again in ${seconds} seconds.`, input)
  }

  const row = await env.DB.prepare('SELECT * FROM integrations WHERE user_id = ? AND provider = ?').bind(userId, skill.provider).first()
  if (!row) return refuse(`Connect ${def.name} on the Integrations page before using this skill.`, input)

  let accessToken
  try {
    accessToken = await accessTokenFor(env, def, row, userId)
  } catch (error) {
    if (error instanceof IntegrationError) return refuse(error.message, input)
    throw error
  }

  let result
  try {
    result = await runAction(env, def, skill.action, parsed.params, accessToken)
  } catch (error) {
    if (error instanceof IntegrationError) return finish({ status: 'error', error: error.message, input })
    throw error
  }

  try {
    await env.DB.prepare('UPDATE integrations SET last_used_at = ? WHERE id = ? AND user_id = ?').bind(Date.now(), row.id, userId).run()
  } catch { /* last_used_at is informational */ }
  await audit(env, { userId, action: `skill.${skill.id}`, detail: conversationId, ip })
  return finish({ status: 'ok', input, itemCount: (result.items || []).length, result: { title: result.title, items: result.items || [] } })
}
