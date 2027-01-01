// Models, conversations, messages, references and the streaming message endpoint.
import { ApiError, clientIp, json, readJson, sseHeaders } from '../lib/http.js'
import { OFFICE_TYPES, OfficeError, extractOfficeText } from '../lib/office.js'
import { audit, rateLimit, uuid } from '../lib/db.js'
import { requireUser } from '../lib/security.js'
import {
  MODELS, UpstreamError, buildMediaParts, buildProviderMessages, buildSystemPrompt, candidatesFor, formatReferenceBlock,
  getModel, openUpstream, providerTextLength, publicModels, requirementFor, supportsMedia,
} from '../lib/ai.js'
import {
  MAX_SKILL_CALLS_PER_MESSAGE, MAX_SKILL_ROUNDS, assertSkillsEnableable, getConversationSkills, logRefusedSkill,
  mapSkillCallRow, normalizeSkillIds, parseSkillArguments, publicSkillCall, runSkill, saveConversationSkills,
  skillById, toolDefinitions, toolResultContent, usableSkills,
} from '../lib/skills.js'
import { instructionSkillsFor } from '../lib/instruction-skills.js'

const SURFACES = new Set(['buffy', 'chat', 'code'])
const ASSISTANT_NAMES = { buffy: 'Buffy', chat: 'Sable Chat', code: 'Sable Code' }
const DEFAULT_TITLE = 'New conversation'
const HISTORY_LIMIT = 24
const MAX_REFERENCES = 5
const MAX_TAGS = 8
const MAX_TAG_LENGTH = 24
const CONTEXT_CLIP = 600
// Soft-deleted conversations stay restorable for this long, then are purged lazily.
const DELETED_CONVERSATION_GRACE_MS = 10 * 60 * 1000
const MAX_ATTACHMENTS = 3
const MAX_ATTACHMENT_CHARS = 40_000
const MAX_ATTACHMENT_TOTAL = 90_000
const ATTACHMENT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'csv', 'json', 'log', 'yml', 'yaml', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'go',
  'rs', 'java', 'c', 'h', 'cpp', 'css', 'html', 'xml', 'sql', 'sh', 'toml', 'ini',
])
const IMAGE_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
}
// Raw bytes before base64 encoding. Three attachments can total at most 8 MB of media.
const MAX_MEDIA_BYTES = 4 * 1024 * 1024
const MAX_MEDIA_TOTAL_BYTES = 8 * 1024 * 1024
// Office files are read on the server and only their extracted text is sent.
const MAX_OFFICE_BYTES = 8 * 1024 * 1024
const MAX_OFFICE_TOTAL_BYTES = 16 * 1024 * 1024
// Three Office files can total 16 MB (about 21.4 MB as base64) plus JSON framing.
const MAX_MESSAGE_BODY_BYTES = 24_000_000

function mapConversation(row) {
  return {
    id: row.id,
    projectId: row.project_id || null,
    surface: row.surface,
    title: row.title,
    model: row.model || 'auto',
    pinned: !!row.pinned,
    archived: !!row.archived,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    messageCount: row.message_count ?? undefined,
    snippet: row.snippet ? String(row.snippet).replace(/\s+/g, ' ').trim().slice(0, 140) : undefined,
  }
}

function mapMessage(row, extras = {}) {
  if (row.deleted_at) {
    // Tombstone only: the content was cleared when the message was deleted.
    return { id: row.id, role: row.role, deleted: true, editedAt: row.edited_at || null, createdAt: row.created_at }
  }
  let meta = null
  if (row.meta) { try { meta = JSON.parse(row.meta) } catch { meta = null } }
  const out = {
    id: row.id,
    role: row.role,
    content: row.content,
    status: row.status,
    model: row.model || null,
    meta,
    createdAt: row.created_at,
    editedAt: row.edited_at || null,
    bookmarked: !!extras.bookmarked,
    tags: extras.tags || [],
  }
  // Skill calls are attached only when the reply made (or attempted) any, so
  // the shape of every other message is unchanged.
  if (Array.isArray(extras.skillCalls) && extras.skillCalls.length) out.skillCalls = extras.skillCalls
  return out
}

async function loadConversation(env, userId, id, { includeDeleted = false } = {}) {
  const row = await env.DB.prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?').bind(id, userId).first()
  if (!row || (row.deleted_at && !includeDeleted)) throw new ApiError(404, 'That conversation does not exist or was deleted.')
  return row
}

/** Load a message only if it belongs to this user and to a live conversation of theirs. */
async function loadOwnedMessage(env, userId, id) {
  const row = await env.DB.prepare(
    `SELECT m.*, c.surface AS conversation_surface, c.deleted_at AS conversation_deleted_at
       FROM messages m JOIN conversations c ON c.id = m.conversation_id AND c.user_id = m.user_id
      WHERE m.id = ? AND m.user_id = ?`,
  ).bind(id, userId).first()
  if (!row || row.conversation_deleted_at) throw new ApiError(404, 'That message does not exist or was deleted.')
  return row
}

async function writeLimit(env, userId) {
  const result = await rateLimit(env, `messages:write:${userId}`, 180, 600)
  if (!result.ok) throw new ApiError(429, `You are making changes quickly. Try again in ${result.retryAfter} seconds.`, { retryAfter: result.retryAfter })
}

async function purgeDeletedConversations(env, userId) {
  const cutoff = Date.now() - DELETED_CONVERSATION_GRACE_MS
  const { results } = await env.DB.prepare('SELECT id FROM conversations WHERE user_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?')
    .bind(userId, cutoff).all()
  if (!results.length) return
  const statements = []
  for (const { id } of results) {
    statements.push(env.DB.prepare('DELETE FROM message_references WHERE conversation_id = ? AND user_id = ?').bind(id, userId))
    statements.push(env.DB.prepare('DELETE FROM message_tags WHERE conversation_id = ? AND user_id = ?').bind(id, userId))
    statements.push(env.DB.prepare('DELETE FROM message_bookmarks WHERE conversation_id = ? AND user_id = ?').bind(id, userId))
    statements.push(env.DB.prepare('DELETE FROM skill_calls WHERE conversation_id = ? AND user_id = ?').bind(id, userId))
    statements.push(env.DB.prepare('DELETE FROM conversation_skills WHERE conversation_id = ? AND user_id = ?').bind(id, userId))
    statements.push(env.DB.prepare('DELETE FROM messages WHERE conversation_id = ? AND user_id = ?').bind(id, userId))
    statements.push(env.DB.prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?').bind(id, userId))
  }
  await env.DB.batch(statements)
}

function cleanTitle(value) {
  if (typeof value !== 'string') return null
  const title = value.replace(/\s+/g, ' ').trim().slice(0, 100)
  return title || null
}

function deriveTitle(content, attachments, references) {
  let base = (content || '').replace(/\s+/g, ' ').trim()
  if (!base && attachments.length) base = `Files: ${attachments.map((file) => file.name).join(', ')}`
  if (!base && references.length) base = 'Follow-up on an earlier message'
  if (!base) return DEFAULT_TITLE
  return base.length > 60 ? base.slice(0, 60).trimEnd() + '…' : base
}

function startsWithBytes(bytes, signature) {
  if (bytes.length < signature.length) return false
  for (let i = 0; i < signature.length; i++) if (bytes[i] !== signature[i]) return false
  return true
}

/** Check the file's real signature against its extension; a renamed file is refused. */
function hasValidSignature(ext, bytes) {
  const ascii = (start, length) => String.fromCharCode(...bytes.slice(start, start + length))
  if (ext === 'png') return startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (ext === 'jpg' || ext === 'jpeg') return startsWithBytes(bytes, [0xff, 0xd8, 0xff])
  if (ext === 'gif') return ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a'
  if (ext === 'webp') return bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP'
  if (ext === 'pdf') return bytes.length >= 5 && ascii(0, 5) === '%PDF-'
  // Office Open XML files are ZIP archives (an empty archive is still a valid ZIP).
  if (Object.hasOwn(OFFICE_TYPES, ext)) return startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWithBytes(bytes, [0x50, 0x4b, 0x05, 0x06])
  return false
}

function decodeBase64Bytes(name, data, maxBytes) {
  if (typeof data !== 'string' || !data) throw new ApiError(400, `${name} could not be read.`)
  // Reject oversized payloads before decoding them.
  if (data.length > Math.ceil(maxBytes / 3) * 4 + 4) throw new ApiError(400, `${name} is larger than ${Math.round(maxBytes / (1024 * 1024))} MB.`)
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new ApiError(400, `${name} could not be read.`)
  let binary
  try { binary = atob(data) } catch { throw new ApiError(400, `${name} could not be read.`) }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  if (!bytes.length) throw new ApiError(400, `${name} is empty.`)
  if (bytes.length > maxBytes) throw new ApiError(400, `${name} is larger than ${Math.round(maxBytes / (1024 * 1024))} MB.`)
  return { bytes, binary }
}

async function validateAttachments(input) {
  if (input === undefined) return []
  if (!Array.isArray(input)) throw new ApiError(400, 'Attachments must be a list.')
  if (input.length > MAX_ATTACHMENTS) throw new ApiError(400, `Attach at most ${MAX_ATTACHMENTS} files per message.`)
  const files = []
  let textTotal = 0
  let mediaTotal = 0
  let officeTotal = 0
  for (const item of input) {
    if (!item || typeof item !== 'object') throw new ApiError(400, 'One of the attachments was not readable.')
    const name = String(item.name || '').split(/[\\/]/).pop().slice(0, 120).trim()
    const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : ''
    const isImage = Object.hasOwn(IMAGE_TYPES, ext)
    const isPdf = ext === 'pdf'
    const isOffice = Object.hasOwn(OFFICE_TYPES, ext)
    if (!name || (!ATTACHMENT_EXTENSIONS.has(ext) && !isImage && !isPdf && !isOffice)) {
      throw new ApiError(400, `Unsupported attachment type${name ? `: ${name}` : ''}. Attach text-based files (for example .txt, .md, .csv, .py), images (.png, .jpg, .jpeg, .webp, .gif), a PDF, or a Word, Excel or PowerPoint file (.docx, .xlsx, .pptx).`)
    }
    if (ATTACHMENT_EXTENSIONS.has(ext)) {
      if (typeof item.text !== 'string') throw new ApiError(400, `${name} could not be read as text.`)
      if (item.text.length > MAX_ATTACHMENT_CHARS) throw new ApiError(400, `${name} is larger than ${MAX_ATTACHMENT_CHARS.toLocaleString()} characters.`)
      textTotal += item.text.length
      if (textTotal > MAX_ATTACHMENT_TOTAL) throw new ApiError(400, 'Attached text is too large in total. Keep text files and text extracted from Office files under 90,000 characters.')
      files.push({ name, kind: 'text', text: item.text })
      continue
    }
    if (isOffice) {
      const info = OFFICE_TYPES[ext]
      const { bytes } = decodeBase64Bytes(name, item.data, MAX_OFFICE_BYTES)
      if (!hasValidSignature(ext, bytes)) {
        throw new ApiError(400, `${name} is not a valid ${info.label} file. Its contents do not match its .${ext} extension.`)
      }
      officeTotal += bytes.length
      if (officeTotal > MAX_OFFICE_TOTAL_BYTES) throw new ApiError(400, 'Office files are too large in total. Keep them under 16 MB combined.')
      let extracted
      try {
        extracted = await extractOfficeText(ext, bytes, { maxChars: MAX_ATTACHMENT_CHARS })
      } catch (error) {
        if (error instanceof OfficeError) throw new ApiError(400, `${name} could not be read: it ${error.message}.`)
        throw error
      }
      if (!extracted.text.trim()) {
        throw new ApiError(400, `${name} has no readable text. Image-only or scanned documents are not converted by OCR.`)
      }
      // Extracted Office text counts toward the same 40,000 / 90,000 character limits as text files.
      textTotal += extracted.text.length
      if (textTotal > MAX_ATTACHMENT_TOTAL) throw new ApiError(400, 'Attached text is too large in total. Keep text files and text extracted from Office files under 90,000 characters.')
      files.push({ name, kind: 'office', ext, mime: info.mime, label: info.label, bytes: bytes.length, text: extracted.text, truncated: extracted.truncated })
      continue
    }
    const mime = isPdf ? 'application/pdf' : IMAGE_TYPES[ext]
    const { bytes, binary } = decodeBase64Bytes(name, item.data, MAX_MEDIA_BYTES)
    if (!hasValidSignature(ext, bytes)) {
      throw new ApiError(400, `${name} is not a valid ${isPdf ? 'PDF file' : `${ext.toUpperCase()} image`}. Its contents do not match its extension.`)
    }
    mediaTotal += bytes.length
    if (mediaTotal > MAX_MEDIA_TOTAL_BYTES) throw new ApiError(400, 'Images and PDFs are too large in total. Keep them under 8 MB combined.')
    // btoa(binary) is the canonical base64 for the exact validated bytes.
    files.push({ name, kind: isPdf ? 'pdf' : 'image', mime, bytes: bytes.length, data: btoa(binary) })
  }
  return files
}

function attachmentMeta(file) {
  if (file.kind === 'text') return { name: file.name, kind: 'text', chars: file.text.length }
  if (file.kind === 'office') return { name: file.name, kind: 'office', ext: file.ext, mime: file.mime, bytes: file.bytes, chars: file.text.length }
  return { name: file.name, kind: file.kind, mime: file.mime, bytes: file.bytes }
}

/** The prompt block for a text file or an Office file's server-extracted text. */
function attachmentBlock(file) {
  if (file.kind === 'office') {
    return `[Attached file: ${file.name} — ${file.label} document; text extracted on the server${file.truncated ? ', truncated' : ''}]\n\`\`\`\n${file.text}\n\`\`\``
  }
  return `[Attached file: ${file.name}]\n\`\`\`\n${file.text}\n\`\`\``
}

function mediaKindWords(kinds) {
  const list = [...kinds]
  if (list.length === 2) return 'images or PDFs'
  return list[0] === 'pdf' ? 'PDFs' : 'images'
}

function unsupportedAttachmentMessage(entry, kinds) {
  const words = mediaKindWords(kinds)
  const alternatives = MODELS.filter((model) => supportsMedia(model, kinds))
  const names = alternatives.map((model) => `${model.label} (needs ${requirementFor(model)})`).join(' or ')
  if (entry) {
    return `${entry.label} cannot read ${words}. ${names ? `Switch to ${names}, or remove the attachment.` : 'Remove the attachment to send with this model.'}`
  }
  return `None of the connected models can read ${words}. Connect ${names || 'a model that supports them'}, or remove the attachment.`
}

function validateReferenceIds(input) {
  if (input === undefined || input === null) return []
  if (!Array.isArray(input)) throw new ApiError(400, 'References must be a list of message IDs.')
  const ids = []
  for (const value of input) {
    if (typeof value !== 'string' || !value.trim() || value.length > 80) throw new ApiError(400, 'One of the referenced messages has an invalid ID.')
    const id = value.trim()
    if (!ids.includes(id)) ids.push(id)
  }
  if (ids.length > MAX_REFERENCES) throw new ApiError(400, `Reference at most ${MAX_REFERENCES} messages in one reply.`)
  return ids
}

function normalizeTags(input) {
  if (!Array.isArray(input)) throw new ApiError(400, 'Tags must be a list.')
  const tags = []
  const seen = new Set()
  for (const value of input) {
    if (typeof value !== 'string') continue
    const tag = value.replace(/\s+/g, ' ').trim().replace(/^#+/, '').slice(0, MAX_TAG_LENGTH).trim()
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
    if (tags.length >= MAX_TAGS) break
  }
  return tags
}

function clip(text, max = CONTEXT_CLIP) {
  const value = String(text ?? '')
  return value.length > max ? { content: value.slice(0, max) + '…', truncated: true } : { content: value, truncated: false }
}

function authorFor(role, user, surface) {
  return role === 'user' ? (user.displayName || 'You') : (ASSISTANT_NAMES[surface] || 'Assistant')
}

/**
 * Resolve explicit references for a send request. Every referenced message must
 * belong to this user and to this exact conversation, and must not be deleted.
 * Missing or deleted references are reported back and never replaced with
 * guessed content.
 */
async function resolveReferences(env, user, conversation, ids) {
  if (!ids.length) return { references: [], missing: [] }
  const { results } = await env.DB.prepare(
    `SELECT id, role, content, created_at, deleted_at FROM messages
      WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 2000`,
  ).bind(conversation.id, user.id).all()
  const byId = new Map(results.map((row) => [row.id, row]))
  const references = []
  const missing = []
  for (const id of ids) {
    const row = byId.get(id)
    if (!row) { missing.push({ id, reason: 'not_found' }); continue }
    if (row.deleted_at) { missing.push({ id, reason: 'deleted' }); continue }
    const index = results.indexOf(row)
    let before = null
    for (let i = index - 1; i >= 0; i--) {
      if (!results[i].deleted_at) {
        const piece = clip(results[i].content)
        before = { id: results[i].id, role: results[i].role, author: authorFor(results[i].role, user, conversation.surface), createdAt: results[i].created_at, ...piece }
        break
      }
    }
    let after = null
    for (let i = index + 1; i < results.length; i++) {
      if (!results[i].deleted_at) {
        const piece = clip(results[i].content)
        after = { id: results[i].id, role: results[i].role, author: authorFor(results[i].role, user, conversation.surface), createdAt: results[i].created_at, ...piece }
        break
      }
    }
    references.push({
      id: row.id,
      role: row.role,
      author: authorFor(row.role, user, conversation.surface),
      createdAt: row.created_at,
      content: row.content,
      before,
      after,
    })
  }
  return { references, missing }
}

function referenceSnapshot(reference) {
  const flat = reference.content.replace(/\s+/g, ' ').trim()
  return {
    id: reference.id,
    role: reference.role,
    author: reference.author,
    createdAt: reference.createdAt,
    excerpt: flat ? (flat.length > 160 ? flat.slice(0, 160).trimEnd() + '…' : flat) : '(no text)',
  }
}

function buildTranscript(conversation, messages, user) {
  const lines = [
    conversation.title,
    `Exported from Sable · ${new Date().toISOString().slice(0, 10)}`,
    `${messages.length} message${messages.length === 1 ? '' : 's'}`,
    '────────────────────────────────────────',
    '',
  ]
  for (const message of messages) {
    if (message.deleted_at) continue
    const author = authorFor(message.role, user, conversation.surface)
    const when = new Date(message.created_at).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
    let meta = null
    if (message.meta) { try { meta = JSON.parse(message.meta) } catch { meta = null } }
    lines.push(`${author} · ${when}${message.edited_at ? ' · edited' : ''}`)
    if (Array.isArray(meta?.references) && meta.references.length) {
      for (const ref of meta.references) lines.push(`  ↪ In reply to ${ref.author || 'message'} (${ref.id}): “${ref.excerpt || ''}”`)
    }
    if (Array.isArray(meta?.attachments) && meta.attachments.length) {
      lines.push(`  📎 ${meta.attachments.map((file) => file.name).join(', ')}`)
    }
    lines.push(message.content || '(no text)')
    lines.push('')
  }
  return lines.join('\n').trimEnd() + '\n'
}

function sse(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

function upstreamFailureMessage(failures) {
  if (!failures.length) return 'No model provider completed the request.'
  const last = failures[failures.length - 1]
  if (last.status === 401 || last.status === 403) return 'The model provider rejected the server API key. Check the Worker secret for that provider.'
  if (last.status === 429) return 'The model provider rate-limited this request. Wait a moment, then try again or pick another model.'
  if (last.status === 404) return 'The configured model was not found at the provider. The model name may have changed.'
  if (last.status === 0) return 'The model provider could not be reached from this deployment. Check the provider URL and network access.'
  return 'The model provider could not complete the request. Try again or switch models.'
}

export function registerChatRoutes(router) {
  router.get('/api/models', async (ctx) => {
    await requireUser(ctx)
    const models = publicModels(ctx.env)
    return json({ models, configured: models.some((model) => model.available) })
  })

  router.get('/api/conversations', async (ctx) => {
    const user = await requireUser(ctx)
    await purgeDeletedConversations(ctx.env, user.id)
    const surface = ctx.url.searchParams.get('surface')
    const projectId = ctx.url.searchParams.get('projectId')
    const q = (ctx.url.searchParams.get('q') || '').trim().slice(0, 80)
    let sql = `SELECT c.*,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.user_id = c.user_id AND m.deleted_at IS NULL) AS message_count,
        (SELECT m.content FROM messages m WHERE m.conversation_id = c.id AND m.user_id = c.user_id AND m.role = 'user' AND m.deleted_at IS NULL ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) AS snippet
      FROM conversations c WHERE c.user_id = ? AND c.deleted_at IS NULL`
    const binds = [user.id]
    if (surface && SURFACES.has(surface)) { sql += ' AND c.surface = ?'; binds.push(surface) }
    if (projectId) { sql += ' AND c.project_id = ?'; binds.push(projectId) }
    if (q) {
      sql += ` AND (instr(lower(c.title), lower(?)) > 0 OR EXISTS (
        SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.user_id = c.user_id AND m.deleted_at IS NULL AND instr(lower(m.content), lower(?)) > 0))`
      binds.push(q, q)
    }
    sql += ' ORDER BY c.pinned DESC, c.updated_at DESC LIMIT 150'
    const { results } = await ctx.env.DB.prepare(sql).bind(...binds).all()
    return json({ conversations: results.map(mapConversation) })
  })

  router.post('/api/conversations', async (ctx) => {
    const user = await requireUser(ctx)
    const body = await readJson(ctx.request)
    const surface = body.surface === undefined ? 'buffy' : body.surface
    if (!SURFACES.has(surface)) throw new ApiError(400, 'Unknown workspace surface.')
    let model = body.model === undefined ? 'auto' : body.model
    if (model !== 'auto' && !getModel(model)) throw new ApiError(400, 'Unknown model.')
    let projectId = body.projectId || null
    if (projectId) {
      const project = await ctx.env.DB.prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?').bind(projectId, user.id).first()
      if (!project) throw new ApiError(404, 'That project does not exist.')
    }
    const title = cleanTitle(body.title) || DEFAULT_TITLE
    // A new conversation can be created with skills already enabled, so a
    // first message in a brand-new chat can use them without a second request.
    let skillIds = []
    if (body.skills !== undefined) {
      skillIds = normalizeSkillIds(body.skills)
      await assertSkillsEnableable(ctx.env, user.id, skillIds)
    }
    const id = uuid()
    const now = Date.now()
    await ctx.env.DB.prepare(
      'INSERT INTO conversations (id, user_id, project_id, surface, title, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, user.id, projectId, surface, title, model, now, now).run()
    if (skillIds.length) await saveConversationSkills(ctx.env, user.id, id, skillIds)
    return json({
      conversation: mapConversation({ id, project_id: projectId, surface, title, model, created_at: now, updated_at: now }),
      skills: skillIds,
    }, 201)
  })

  router.get('/api/conversations/:id', async (ctx) => {
    const user = await requireUser(ctx)
    const conversation = await loadConversation(ctx.env, user.id, ctx.params.id)
    const [messageResult, bookmarkResult, tagResult, skillResult, enabledSkills] = await Promise.all([
      ctx.env.DB.prepare(
        `SELECT * FROM (
           SELECT rowid AS seq, * FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 300
         ) ORDER BY created_at ASC, seq ASC`,
      ).bind(conversation.id, user.id).all(),
      ctx.env.DB.prepare('SELECT message_id FROM message_bookmarks WHERE user_id = ? AND conversation_id = ?').bind(user.id, conversation.id).all(),
      ctx.env.DB.prepare('SELECT message_id, tag FROM message_tags WHERE user_id = ? AND conversation_id = ? ORDER BY created_at ASC, rowid ASC').bind(user.id, conversation.id).all(),
      ctx.env.DB.prepare('SELECT * FROM skill_calls WHERE user_id = ? AND conversation_id = ? ORDER BY created_at ASC, rowid ASC').bind(user.id, conversation.id).all(),
      getConversationSkills(ctx.env, user.id, conversation.id),
    ])
    const bookmarked = new Set(bookmarkResult.results.map((row) => row.message_id))
    const tagsByMessage = new Map()
    for (const row of tagResult.results) {
      if (!tagsByMessage.has(row.message_id)) tagsByMessage.set(row.message_id, [])
      tagsByMessage.get(row.message_id).push(row.tag)
    }
    const skillCallsByMessage = new Map()
    for (const row of skillResult.results || []) {
      if (!row.message_id) continue
      if (!skillCallsByMessage.has(row.message_id)) skillCallsByMessage.set(row.message_id, [])
      skillCallsByMessage.get(row.message_id).push(mapSkillCallRow(row))
    }
    const messages = messageResult.results.map((row) => mapMessage(row, {
      bookmarked: bookmarked.has(row.id),
      tags: tagsByMessage.get(row.id) || [],
      skillCalls: skillCallsByMessage.get(row.id) || [],
    }))
    return json({ conversation: mapConversation(conversation), messages, skills: enabledSkills })
  })

  router.get('/api/conversations/:id/transcript', async (ctx) => {
    const user = await requireUser(ctx)
    const conversation = await loadConversation(ctx.env, user.id, ctx.params.id)
    const { results } = await ctx.env.DB.prepare(
      'SELECT * FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC, rowid ASC',
    ).bind(conversation.id, user.id).all()
    const transcript = buildTranscript(conversation, results, user)
    return json({ id: conversation.id, title: conversation.title, transcript, messageCount: results.filter((row) => !row.deleted_at).length })
  })

  router.patch('/api/conversations/:id', async (ctx) => {
    const user = await requireUser(ctx)
    const conversation = await loadConversation(ctx.env, user.id, ctx.params.id)
    const body = await readJson(ctx.request)
    let title = conversation.title
    let model = conversation.model
    let projectId = conversation.project_id
    let pinned = conversation.pinned ? 1 : 0
    let archived = conversation.archived ? 1 : 0
    if (body.title !== undefined) {
      title = cleanTitle(body.title)
      if (!title) throw new ApiError(400, 'Give the conversation a title between 1 and 100 characters.')
    }
    if (body.model !== undefined) {
      if (body.model !== 'auto' && !getModel(body.model)) throw new ApiError(400, 'Unknown model.')
      model = body.model
    }
    if (body.projectId !== undefined) {
      if (body.projectId === null || body.projectId === '') projectId = null
      else {
        const project = await ctx.env.DB.prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?').bind(body.projectId, user.id).first()
        if (!project) throw new ApiError(404, 'That project does not exist.')
        projectId = project.id
      }
    }
    if (body.pinned !== undefined) {
      if (typeof body.pinned !== 'boolean') throw new ApiError(400, 'Pinned must be true or false.')
      pinned = body.pinned ? 1 : 0
    }
    if (body.archived !== undefined) {
      if (typeof body.archived !== 'boolean') throw new ApiError(400, 'Archived must be true or false.')
      archived = body.archived ? 1 : 0
      if (archived) pinned = 0
    }
    // Enabled skills for this conversation: a full replacement list. Every
    // skill must exist and its provider must be configured and connected.
    let skills = null
    if (body.skills !== undefined) {
      skills = normalizeSkillIds(body.skills)
      await assertSkillsEnableable(ctx.env, user.id, skills)
    }
    await ctx.env.DB.prepare('UPDATE conversations SET title = ?, model = ?, project_id = ?, pinned = ?, archived = ? WHERE id = ? AND user_id = ?')
      .bind(title, model, projectId, pinned, archived, conversation.id, user.id).run()
    if (skills !== null) await saveConversationSkills(ctx.env, user.id, conversation.id, skills)
    const payload = { conversation: mapConversation({ ...conversation, title, model, project_id: projectId, pinned, archived }) }
    if (skills !== null) payload.skills = skills
    return json(payload)
  })

  // Soft delete: the conversation disappears at once but stays restorable for a short
  // grace period, then is purged lazily (see purgeDeletedConversations).
  router.delete('/api/conversations/:id', async (ctx) => {
    const user = await requireUser(ctx)
    const conversation = await loadConversation(ctx.env, user.id, ctx.params.id)
    const now = Date.now()
    await ctx.env.DB.prepare('UPDATE conversations SET deleted_at = ?, pinned = 0, archived = 0 WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
      .bind(now, conversation.id, user.id).run()
    await audit(ctx.env, { userId: user.id, action: 'conversation.deleted', detail: conversation.title, ip: clientIp(ctx.request) })
    return json({ ok: true, id: conversation.id, deletedAt: now, undoUntil: now + DELETED_CONVERSATION_GRACE_MS })
  })

  router.post('/api/conversations/:id/restore', async (ctx) => {
    const user = await requireUser(ctx)
    const conversation = await loadConversation(ctx.env, user.id, ctx.params.id, { includeDeleted: true })
    if (!conversation.deleted_at) return json({ conversation: mapConversation(conversation) })
    if (conversation.deleted_at < Date.now() - DELETED_CONVERSATION_GRACE_MS) {
      throw new ApiError(410, 'That conversation was deleted too long ago to restore.')
    }
    const now = Date.now()
    await ctx.env.DB.prepare('UPDATE conversations SET deleted_at = NULL, updated_at = ? WHERE id = ? AND user_id = ?')
      .bind(now, conversation.id, user.id).run()
    await audit(ctx.env, { userId: user.id, action: 'conversation.restored', detail: conversation.title, ip: clientIp(ctx.request) })
    return json({ conversation: mapConversation({ ...conversation, deleted_at: null, updated_at: now }) })
  })

  /* ------------------------------ Messages ------------------------------- */

  router.patch('/api/messages/:id', async (ctx) => {
    const user = await requireUser(ctx)
    await writeLimit(ctx.env, user.id)
    const row = await loadOwnedMessage(ctx.env, user.id, ctx.params.id)
    if (row.deleted_at) throw new ApiError(409, 'That message was deleted and can no longer be edited.')
    if (row.role !== 'user') throw new ApiError(403, 'Only your own messages can be edited. AI replies stay as they were written.')
    const body = await readJson(ctx.request)
    const content = typeof body.content === 'string' ? body.content.trim() : ''
    if (!content) throw new ApiError(400, 'A message cannot be empty. Delete it instead if you no longer want it.')
    if (content.length > 12_000) throw new ApiError(400, 'Messages are limited to 12,000 characters.')
    const now = Date.now()
    await ctx.env.DB.prepare('UPDATE messages SET content = ?, edited_at = ? WHERE id = ? AND user_id = ?').bind(content, now, row.id, user.id).run()
    const bookmark = await ctx.env.DB.prepare('SELECT 1 AS ok FROM message_bookmarks WHERE message_id = ? AND user_id = ?').bind(row.id, user.id).first()
    const tagResult = await ctx.env.DB.prepare('SELECT tag FROM message_tags WHERE message_id = ? AND user_id = ? ORDER BY created_at ASC, rowid ASC').bind(row.id, user.id).all()
    await audit(ctx.env, { userId: user.id, action: 'message.edited', detail: row.id, ip: clientIp(ctx.request) })
    return json({
      message: mapMessage({ ...row, content, edited_at: now }, { bookmarked: !!bookmark, tags: tagResult.results.map((tag) => tag.tag) }),
    })
  })

  router.delete('/api/messages/:id', async (ctx) => {
    const user = await requireUser(ctx)
    await writeLimit(ctx.env, user.id)
    const row = await loadOwnedMessage(ctx.env, user.id, ctx.params.id)
    if (!row.deleted_at) {
      const now = Date.now()
      await ctx.env.DB.batch([
        ctx.env.DB.prepare('DELETE FROM message_tags WHERE message_id = ? AND user_id = ?').bind(row.id, user.id),
        ctx.env.DB.prepare('DELETE FROM message_bookmarks WHERE message_id = ? AND user_id = ?').bind(row.id, user.id),
        ctx.env.DB.prepare('DELETE FROM message_references WHERE message_id = ? AND user_id = ?').bind(row.id, user.id),
        ctx.env.DB.prepare('DELETE FROM message_references WHERE referenced_message_id = ? AND user_id = ?').bind(row.id, user.id),
        ctx.env.DB.prepare('DELETE FROM skill_calls WHERE message_id = ? AND user_id = ?').bind(row.id, user.id),
        // Clear the content itself; the row remains only as a tombstone so references can report it as deleted.
        ctx.env.DB.prepare("UPDATE messages SET content = '', meta = NULL, status = 'deleted', deleted_at = ? WHERE id = ? AND user_id = ?").bind(now, row.id, user.id),
      ])
      await audit(ctx.env, { userId: user.id, action: 'message.deleted', detail: row.id, ip: clientIp(ctx.request) })
    }
    return json({ ok: true, id: row.id })
  })

  router.post('/api/messages/:id/bookmark', async (ctx) => {
    const user = await requireUser(ctx)
    await writeLimit(ctx.env, user.id)
    const row = await loadOwnedMessage(ctx.env, user.id, ctx.params.id)
    if (row.deleted_at) throw new ApiError(409, 'Deleted messages cannot be bookmarked.')
    const body = await readJson(ctx.request)
    if (typeof body.bookmarked !== 'boolean') throw new ApiError(400, 'Send bookmarked: true or false.')
    if (body.bookmarked) {
      await ctx.env.DB.prepare('INSERT OR IGNORE INTO message_bookmarks (message_id, user_id, conversation_id, created_at) VALUES (?, ?, ?, ?)')
        .bind(row.id, user.id, row.conversation_id, Date.now()).run()
    } else {
      await ctx.env.DB.prepare('DELETE FROM message_bookmarks WHERE message_id = ? AND user_id = ?').bind(row.id, user.id).run()
    }
    return json({ id: row.id, bookmarked: body.bookmarked })
  })

  router.post('/api/messages/:id/tags', async (ctx) => {
    const user = await requireUser(ctx)
    await writeLimit(ctx.env, user.id)
    const row = await loadOwnedMessage(ctx.env, user.id, ctx.params.id)
    if (row.deleted_at) throw new ApiError(409, 'Deleted messages cannot be tagged.')
    const body = await readJson(ctx.request)
    const tags = normalizeTags(body.tags)
    const now = Date.now()
    const statements = [ctx.env.DB.prepare('DELETE FROM message_tags WHERE message_id = ? AND user_id = ?').bind(row.id, user.id)]
    for (const tag of tags) {
      statements.push(ctx.env.DB.prepare('INSERT INTO message_tags (id, message_id, user_id, conversation_id, tag, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(uuid(), row.id, user.id, row.conversation_id, tag, now))
    }
    await ctx.env.DB.batch(statements)
    return json({ id: row.id, tags })
  })

  /* ------------------------------ Send / stream ---------------------------- */

  router.post('/api/conversations/:id/messages', async (ctx) => {
    const { request, env, url } = ctx
    const user = await requireUser(ctx)
    const conversation = await loadConversation(env, user.id, ctx.params.id)
    const body = await readJson(request, MAX_MESSAGE_BODY_BYTES)
    const content = typeof body.content === 'string' ? body.content.trim() : ''
    const attachments = await validateAttachments(body.attachments)
    const referenceIds = validateReferenceIds(body.references)
    if (!content && !attachments.length) throw new ApiError(400, 'Write a message or attach a file first.')
    if (content.length > 12_000) throw new ApiError(400, 'Messages are limited to 12,000 characters.')

    const requested = typeof body.model === 'string' && body.model ? body.model : conversation.model || 'auto'
    let resolved = candidatesFor(requested, env)
    if (resolved === null) throw new ApiError(400, 'Unknown model.')
    if (!Array.isArray(resolved)) {
      const entry = resolved.unavailable
      throw new ApiError(409, `${entry.label} is not connected on this server yet. Add ${requirementFor(entry)} in Project Secrets, or choose another model.`, { code: 'model_unavailable', requirement: requirementFor(entry) })
    }
    if (!resolved.length) {
      throw new ApiError(409, 'No AI provider is connected yet. Add a provider key (for example OPENAI_API_KEY or GROQ_API_KEY) in Project Secrets, then try again.', { code: 'provider_not_configured' })
    }

    // Images and PDFs only go to a model that declares support for them. A
    // selected text-only model is refused rather than silently switched, and
    // failover is limited to other capable models so the files are never dropped.
    const mediaKinds = new Set(attachments.filter((file) => file.kind === 'image' || file.kind === 'pdf').map((file) => file.kind))
    if (mediaKinds.size) {
      if (requested !== 'auto') {
        const chosenEntry = getModel(requested)
        if (chosenEntry && !supportsMedia(chosenEntry, mediaKinds)) {
          throw new ApiError(409, unsupportedAttachmentMessage(chosenEntry, mediaKinds), { code: 'attachments_unsupported', kinds: [...mediaKinds] })
        }
      }
      const capable = resolved.filter((entry) => supportsMedia(entry, mediaKinds))
      if (!capable.length) {
        throw new ApiError(409, unsupportedAttachmentMessage(null, mediaKinds), { code: 'attachments_unsupported', kinds: [...mediaKinds] })
      }
      resolved = capable
    }

    const perMinute = await rateLimit(env, `chat:user:${user.id}`, 40, 600)
    if (!perMinute.ok) throw new ApiError(429, `You are sending messages quickly. Try again in ${perMinute.retryAfter} seconds.`, { retryAfter: perMinute.retryAfter })
    const perDay = await rateLimit(env, `chat:day:${user.id}`, 400, 86_400)
    if (!perDay.ok) throw new ApiError(429, 'Daily message limit reached for this workspace. Try again tomorrow.', { retryAfter: perDay.retryAfter })

    // Explicit references are resolved from the database before anything is sent.
    // A deleted or foreign message is reported, never silently replaced.
    const { references, missing } = await resolveReferences(env, user, conversation, referenceIds)
    if (missing.length) {
      const deleted = missing.filter((item) => item.reason === 'deleted').length
      const unavailable = missing.length - deleted
      const parts = []
      if (deleted) parts.push(`${deleted} was deleted`)
      if (unavailable) parts.push(`${unavailable} could not be found in this conversation`)
      throw new ApiError(409, `A referenced message is no longer available (${parts.join('; ')}). Remove that reference and try again.`, { code: 'reference_unavailable', missing })
    }

    const [prefs, project, historyResult, enabledSkills] = await Promise.all([
      env.DB.prepare('SELECT * FROM user_preferences WHERE user_id = ?').bind(user.id).first(),
      conversation.project_id
        ? env.DB.prepare('SELECT name, description FROM projects WHERE id = ? AND user_id = ?').bind(conversation.project_id, user.id).first()
        : Promise.resolve(null),
      env.DB.prepare(
        `SELECT role, content FROM messages
          WHERE conversation_id = ? AND user_id = ? AND deleted_at IS NULL AND NOT (role = 'assistant' AND content = '')
          ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      ).bind(conversation.id, user.id, HISTORY_LIMIT).all(),
      getConversationSkills(env, user.id, conversation.id),
    ])

    // Only skills enabled for this conversation whose provider is configured and
    // connected right now become tools. With none, the request has no tools at
    // all and the prompt keeps its original "no tools" wording.
    const usable = await usableSkills(env, user.id, enabledSkills)
    const instructionSkills = instructionSkillsFor(enabledSkills)
    const tools = toolDefinitions(usable)
    const enabledSet = new Set(enabledSkills)

    const system = buildSystemPrompt({
      surface: conversation.surface, preferences: prefs, project,
      skills: usable.map(({ skill }) => skill), instructionSkills,
    })
    // Text files and the server-extracted text of Office files travel as plain
    // text blocks, so every model can read them; images and PDFs stay native parts.
    const attachmentBlocks = attachments
      .filter((file) => file.kind === 'text' || file.kind === 'office')
      .map(attachmentBlock)
    const mediaParts = buildMediaParts(attachments)
    const referenceBlocks = references.map((reference) => formatReferenceBlock(reference))
    const providerMessages = buildProviderMessages({
      system,
      history: historyResult.results.reverse(),
      content: content || 'See the attached file(s).',
      attachmentBlocks,
      referenceBlocks,
      mediaParts,
    })
    const promptChars = providerTextLength(providerMessages)

    // Try the selected model first, then other configured providers. Nothing is saved until a provider accepts the request.
    const failures = []
    let opened = null
    for (const entry of resolved) {
      try {
        opened = await openUpstream(entry, env, providerMessages, request.signal, { tools })
        break
      } catch (error) {
        if (request.signal.aborted) return new Response(null, { status: 499 })
        if (error instanceof UpstreamError) {
          failures.push({ model: entry.id, status: error.status, reason: error.message })
          continue
        }
        throw error
      }
    }
    if (!opened) {
      throw new ApiError(502, upstreamFailureMessage(failures), { code: 'upstream_failed', attempts: failures.map(({ model, status }) => ({ model, status })) })
    }

    const chosen = opened.entry
    const now = Date.now()
    const userMessageId = uuid()
    const nextTitle = conversation.title === DEFAULT_TITLE || !conversation.title ? deriveTitle(content, attachments, references) : conversation.title
    const metaObject = {}
    if (attachments.length) metaObject.attachments = attachments.map(attachmentMeta)
    if (references.length) metaObject.references = references.map(referenceSnapshot)
    const meta = Object.keys(metaObject).length ? JSON.stringify(metaObject) : null

    const statements = [
      env.DB.prepare('INSERT INTO messages (id, conversation_id, user_id, role, content, status, model, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(userMessageId, conversation.id, user.id, 'user', content, 'complete', null, meta, now),
      // Sending a message brings an archived conversation back into the active list.
      env.DB.prepare('UPDATE conversations SET title = ?, model = ?, archived = 0, updated_at = ? WHERE id = ? AND user_id = ?')
        .bind(nextTitle, requested, now, conversation.id, user.id),
    ]
    for (const reference of references) {
      statements.push(env.DB.prepare('INSERT INTO message_references (id, user_id, conversation_id, message_id, referenced_message_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(uuid(), user.id, conversation.id, userMessageId, reference.id, now))
    }
    await env.DB.batch(statements)

    const encoder = new TextEncoder()
    let assistantText = ''
    let streamError = null
    const envRef = env
    const requestIp = clientIp(request)

    const stream = new ReadableStream({
      async start(controller) {
        let closed = false
        const send = (event, data) => {
          if (closed) return
          try { controller.enqueue(encoder.encode(sse(event, data))) } catch { closed = true }
        }
        send('meta', {
          conversationId: conversation.id,
          userMessageId,
          title: nextTitle,
          model: chosen.id,
          label: chosen.label,
          provider: chosen.providerName,
          fallback: chosen.id !== requested,
        })
        // One user message can involve several provider rounds: the model asks
        // for a skill, the server runs it and logs it, the result goes back to
        // the model, and the model writes the answer. Bounded by rounds and calls.
        const skillRecords = []
        let roundMessages = providerMessages
        let current = opened
        let rounds = 0
        let callsMade = 0
        try {
          while (current) {
            let roundText = ''
            for await (const delta of current.deltas()) {
              roundText += delta
              assistantText += delta
              send('delta', { text: delta })
              if (assistantText.length > 200_000) break
            }
            const asked = current.toolCalls.slice()
            current.cleanup()
            current = null
            if (!asked.length) break

            // Echo the assistant's tool-call turn back so the provider can continue.
            roundMessages = [...roundMessages, {
              role: 'assistant',
              content: roundText || null,
              tool_calls: asked.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments || '{}' } })),
            }]
            for (const call of asked) {
              const known = skillById(call.name)
              const preview = known ? parseSkillArguments(known, call.arguments) : { ok: false }
              const callId = uuid()
              send('skill_start', {
                callId,
                skill: known ? known.id : String(call.name || 'unknown').slice(0, 64),
                skillName: known ? known.name : 'Unknown skill',
                provider: known ? known.provider : 'unknown',
                providerName: known ? known.providerName : 'Unknown',
                input: preview.ok ? preview.input : null,
              })
              let record
              if (callsMade >= MAX_SKILL_CALLS_PER_MESSAGE) {
                record = await logRefusedSkill(envRef, {
                  id: callId, userId: user.id, conversationId: conversation.id, skillId: call.name, rawArguments: call.arguments,
                  error: `A single message can use at most ${MAX_SKILL_CALLS_PER_MESSAGE} skill calls.`,
                })
              } else {
                callsMade++
                record = await runSkill(envRef, {
                  userId: user.id, conversationId: conversation.id, skillId: call.name, rawArguments: call.arguments,
                  enabledSkills: enabledSet, ip: requestIp, callId,
                })
              }
              skillRecords.push(record)
              send('skill_result', publicSkillCall(record))
              roundMessages = [...roundMessages, { role: 'tool', tool_call_id: call.id, content: toolResultContent(known, record) }]
            }
            if (rounds + 1 >= MAX_SKILL_ROUNDS) {
              if (!assistantText) streamError = 'The assistant asked to use skills more times than one message allows. Try a narrower question.'
              break
            }
            rounds++
            try {
              current = await openUpstream(chosen, envRef, roundMessages, request.signal, { tools })
            } catch (error) {
              if (request.signal.aborted) throw error
              if (error instanceof UpstreamError) {
                console.error('skill follow-up failed', error)
                streamError = `${chosen.providerName} could not continue after the skills ran. The skill calls above are logged; try again or pick another model.`
                break
              }
              throw error
            }
          }
        } catch (error) {
          streamError = 'The provider stopped responding before the reply finished.'
          console.error('stream interrupted', error)
        } finally {
          try { current?.cleanup() } catch { /* already closed */ }
          opened.cleanup()
        }

        const sentChars = providerTextLength(roundMessages)
        const createdAt = Date.now()
        const assistantId = uuid()
        if (!assistantText && !streamError) streamError = 'The provider returned an empty reply.'
        const status = streamError ? 'error' : 'complete'
        try {
          // Save the reply when there is text, and also when skills were called
          // but the model never wrote an answer: the logged calls stay attached
          // to a visible error message instead of vanishing from history.
          if (assistantText || skillRecords.length) {
            const persist = [
              envRef.DB.prepare('INSERT INTO messages (id, conversation_id, user_id, role, content, status, model, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
                .bind(assistantId, conversation.id, user.id, 'assistant', assistantText, status, chosen.id, streamError ? JSON.stringify({ error: streamError }) : null, createdAt),
              envRef.DB.prepare('UPDATE conversations SET updated_at = ? WHERE id = ? AND user_id = ?').bind(createdAt, conversation.id, user.id),
              envRef.DB.prepare('INSERT INTO usage_events (id, user_id, provider, model, prompt_chars, completion_chars, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
                .bind(uuid(), user.id, chosen.provider, chosen.model, sentChars, assistantText.length, createdAt),
            ]
            // Tie each logged call to the reply that made it, so history shows it again.
            for (const record of skillRecords) {
              persist.push(envRef.DB.prepare('UPDATE skill_calls SET message_id = ? WHERE id = ? AND user_id = ?').bind(assistantId, record.id, user.id))
            }
            await envRef.DB.batch(persist)
          }
        } catch (error) {
          console.error('failed to persist assistant message', error)
          if (!streamError) streamError = 'The reply finished but could not be saved. Refresh and try again.'
        }

        send('done', {
          assistantMessageId: assistantText ? assistantId : null,
          status: streamError ? 'error' : 'complete',
          error: streamError,
          model: chosen.id,
          label: chosen.label,
          createdAt,
          skillCalls: skillRecords.map(publicSkillCall),
          usage: { promptChars: sentChars, completionChars: assistantText.length, estimatedTokens: Math.ceil((sentChars + assistantText.length) / 4) },
        })
        try { controller.close() } catch { /* already closed */ }
      },
      cancel() {
        try { opened.cleanup() } catch { /* already closed */ }
      },
    })

    audit(env, { userId: user.id, action: 'message.sent', detail: `${chosen.id} in ${conversation.id}`, ip: clientIp(request) })
    return new Response(stream, { status: 200, headers: sseHeaders() })
  })
}
