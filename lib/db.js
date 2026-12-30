// D1 schema bootstrap, rate limiting and audit helpers.
import { ApiError } from './http.js'

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    display_name TEXT NOT NULL,
    age_confirmed INTEGER NOT NULL DEFAULT 0,
    terms_accepted_at INTEGER,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER,
    email_verified INTEGER NOT NULL DEFAULT 0,
    email_verified_at INTEGER
  )`,
  // One-time links sent by email. Only the SHA-256 hash of the token is stored.
  // purpose: 'verify' (confirm an address) or 'delete' (confirm account deletion).
  `CREATE TABLE IF NOT EXISTS email_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    email TEXT NOT NULL,
    purpose TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_email_tokens_user ON email_tokens(user_id, purpose)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    user_agent TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS rate_limits (
    key TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    window_start INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user_preferences (
    user_id TEXT PRIMARY KEY,
    theme TEXT NOT NULL DEFAULT 'system',
    personal_instructions TEXT NOT NULL DEFAULT '',
    use_personal_instructions INTEGER NOT NULL DEFAULT 1,
    default_model TEXT NOT NULL DEFAULT 'auto',
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id, status, updated_at)`,
  `CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    project_id TEXT,
    surface TEXT NOT NULL DEFAULT 'buffy',
    title TEXT NOT NULL DEFAULT 'New conversation',
    model TEXT NOT NULL DEFAULT 'auto',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'complete',
    model TEXT,
    meta TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS usage_events (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    provider TEXT,
    model TEXT,
    prompt_chars INTEGER NOT NULL DEFAULT 0,
    completion_chars INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_events(user_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    action TEXT NOT NULL,
    detail TEXT,
    ip TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(user_id, created_at)`,
  // Explicit references between messages. Both sides are always checked against
  // the owning user and conversation before any content is resolved.
  `CREATE TABLE IF NOT EXISTS message_references (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    referenced_message_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS message_bookmarks (
    message_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS message_tags (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    tag TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (message_id, tag)
  )`,
  // One-time data migrations that must run exactly once per database, tracked
  // here so they never depend on which isolate happened to add a column.
  `CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at INTEGER NOT NULL
  )`,
  // Connected third-party accounts. Only encrypted tokens are stored; the
  // plaintext never reaches the database, the browser or the audit log.
  `CREATE TABLE IF NOT EXISTS integrations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    account TEXT,
    scopes TEXT,
    access_enc TEXT NOT NULL,
    refresh_enc TEXT,
    expires_at INTEGER,
    connected_at INTEGER NOT NULL,
    last_used_at INTEGER,
    UNIQUE (user_id, provider)
  )`,
  // Pending OAuth round-trips: one row per Connect click, keyed by the SHA-256
  // hash of the state value, single-use and short-lived.
  `CREATE TABLE IF NOT EXISTS integration_states (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  )`,
  // The Sable Code workbench scratchpad: one plain-text JavaScript draft per
  // account. It is only ever sent to the browser that owns it; no model sees
  // it unless the person attaches or types it into a message.
  `CREATE TABLE IF NOT EXISTS code_drafts (
    user_id TEXT PRIMARY KEY,
    content TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL
  )`,
  // Website and app builder projects. The draft columns are what the owner
  // edits; the published_* columns are a separate snapshot served publicly at
  // /sites/:slug, so saving never changes a live page until Publish is pressed.
  // Unpublishing clears the slug and snapshot; republishing mints a new slug.
  // Server-side code workspaces: one project holds many files. Execution happens
  // only through a separately configured sandbox (never on this Worker).
  `CREATE TABLE IF NOT EXISTS code_projects (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_code_projects_user ON code_projects(user_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS code_files (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    path TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL,
    UNIQUE (project_id, path)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_code_files_project ON code_files(project_id, path)`,
  `CREATE INDEX IF NOT EXISTS idx_code_files_user ON code_files(user_id, project_id)`,
  `CREATE TABLE IF NOT EXISTS sites (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    html TEXT NOT NULL DEFAULT '',
    css TEXT NOT NULL DEFAULT '',
    js TEXT NOT NULL DEFAULT '',
    template TEXT NOT NULL DEFAULT 'blank',
    slug TEXT UNIQUE,
    published_at INTEGER,
    published_name TEXT,
    published_html TEXT,
    published_css TEXT,
    published_js TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sites_user ON sites(user_id, updated_at)`,
  // One row per export of a site to a public GitHub repository: a single commit
  // on the repository's default branch. Sable keeps the commit's id and link so
  // the Deployments page can point back to it; it never deletes or rolls back
  // anything on GitHub. Rows go when the site or the account goes.
  `CREATE TABLE IF NOT EXISTS deployments (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    site_id TEXT NOT NULL,
    site_name TEXT NOT NULL,
    repo_owner TEXT NOT NULL,
    repo_name TEXT NOT NULL,
    branch TEXT NOT NULL,
    path TEXT NOT NULL DEFAULT '',
    commit_sha TEXT NOT NULL,
    commit_url TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_deployments_user ON deployments(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_deployments_site ON deployments(site_id)`,
  // One row per video generated on the operator's self-hosted ComfyUI server.
  // Sable keeps the prompt, settings, job id and the finished file's name and
  // location, never the video bytes: those stay on ComfyUI and are streamed to
  // the owner through /api/videos/:id/file.
  `CREATE TABLE IF NOT EXISTS videos (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    prompt TEXT NOT NULL,
    negative_prompt TEXT NOT NULL DEFAULT '',
    seed INTEGER NOT NULL,
    model TEXT NOT NULL,
    backend TEXT NOT NULL DEFAULT 'comfyui',
    status TEXT NOT NULL,
    provider_job_id TEXT NOT NULL,
    filename TEXT,
    subfolder TEXT,
    file_type TEXT,
    mime TEXT,
    error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    finished_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_videos_user ON videos(user_id, created_at)`,
  // Skills a person has switched on for one conversation. The assistant may
  // call any enabled skill without asking again; each call is logged below.
  `CREATE TABLE IF NOT EXISTS conversation_skills (
    conversation_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    skill TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (conversation_id, skill)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_conversation_skills_user ON conversation_skills(user_id, conversation_id)`,
  // One row per skill call the assistant made (or was refused). The input is
  // the cleaned search text the model passed; never tokens or provider payloads.
  `CREATE TABLE IF NOT EXISTS skill_calls (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    message_id TEXT,
    skill TEXT NOT NULL,
    provider TEXT NOT NULL,
    action TEXT NOT NULL,
    input TEXT,
    status TEXT NOT NULL,
    item_count INTEGER,
    error TEXT,
    created_at INTEGER NOT NULL,
    finished_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_skill_calls_conversation ON skill_calls(user_id, conversation_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_skill_calls_message ON skill_calls(message_id)`,
  // Canonical Sable video projects. Complex nested data is stored as JSON text.
  `CREATE TABLE IF NOT EXISTS video_projects (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    objective TEXT,
    audience TEXT,
    aspect_ratio TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    frame_rate INTEGER NOT NULL,
    duration_seconds INTEGER NOT NULL,
    script TEXT,
    storyboard TEXT,
    brand TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_video_projects_user ON video_projects(user_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS video_scenes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    scene_id TEXT NOT NULL,
    start_seconds REAL NOT NULL,
    end_seconds REAL NOT NULL,
    media_id TEXT,
    caption TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_video_scenes_project ON video_scenes(project_id, start_seconds)`,
  `CREATE TABLE IF NOT EXISTS video_media (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    media_id TEXT NOT NULL,
    source TEXT NOT NULL,
    url TEXT NOT NULL,
    name TEXT NOT NULL,
    attribution TEXT,
    license TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_video_media_project ON video_media(project_id, media_id)`,
  // Named snapshots of a canonical video project. The full project is stored as
  // JSON so an older version can be restored without losing newer schema fields.
  `CREATE TABLE IF NOT EXISTS video_project_versions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'manual',
    data TEXT NOT NULL,
    bytes INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_video_project_versions_project ON video_project_versions(project_id, created_at)`,
]

// Columns added after the first release. CREATE TABLE IF NOT EXISTS does not
// touch tables that already exist, so these are applied with ALTER TABLE when
// missing. Idempotent: safe on fresh databases and on existing preview data.
const COLUMN_MIGRATIONS = [
  ['users', 'email_verified', 'INTEGER NOT NULL DEFAULT 0'],
  ['users', 'email_verified_at', 'INTEGER'],
  ['conversations', 'pinned', 'INTEGER NOT NULL DEFAULT 0'],
  ['conversations', 'archived', 'INTEGER NOT NULL DEFAULT 0'],
  ['conversations', 'deleted_at', 'INTEGER'],
  ['messages', 'deleted_at', 'INTEGER'],
  ['messages', 'edited_at', 'INTEGER'],
]

const POST_MIGRATION_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_conversations_user_live ON conversations(user_id, deleted_at, updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_messages_live ON messages(conversation_id, deleted_at, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_refs_message ON message_references(message_id)',
  'CREATE INDEX IF NOT EXISTS idx_refs_referenced ON message_references(referenced_message_id)',
  'CREATE INDEX IF NOT EXISTS idx_refs_conversation ON message_references(conversation_id)',
  'CREATE INDEX IF NOT EXISTS idx_bookmarks_user ON message_bookmarks(user_id, conversation_id)',
  'CREATE INDEX IF NOT EXISTS idx_tags_user ON message_tags(user_id, conversation_id)',
  'CREATE INDEX IF NOT EXISTS idx_integration_states_expiry ON integration_states(expires_at)',
]

let ready = null

async function migrate(env) {
  for (const [table, column, ddl] of COLUMN_MIGRATIONS) {
    const { results } = await env.DB.prepare(`PRAGMA table_info(${table})`).all()
    if (results.some((row) => row.name === column)) continue
    try {
      await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`).run()
    } catch (error) {
      // Another isolate may have added the column between the check and the ALTER.
      if (!/duplicate column/i.test(String(error?.message || ''))) throw error
    }
  }
  // Accounts created before email confirmation existed were never asked to
  // confirm, so they are grandfathered as verified — exactly once per
  // database. The marker row and the update are one transaction, and the
  // NOT EXISTS guard makes a second isolate's batch a no-op, so an account
  // created after this point is never swept up later.
  const GRANDFATHER = 'email_verified_grandfathered'
  const done = await env.DB.prepare('SELECT name FROM schema_migrations WHERE name = ?').bind(GRANDFATHER).first()
  if (!done) {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE users SET email_verified = 1, email_verified_at = created_at
         WHERE email_verified = 0 AND email_verified_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM schema_migrations WHERE name = ?)`,
      ).bind(GRANDFATHER),
      env.DB.prepare('INSERT OR IGNORE INTO schema_migrations (name, applied_at) VALUES (?, ?)').bind(GRANDFATHER, Date.now()),
    ])
  }
  await env.DB.batch(POST_MIGRATION_INDEXES.map((sql) => env.DB.prepare(sql)))
}

/**
 * Create every table and apply migrations unconditionally. Exported so the
 * test suite can migrate a second database inside the same process; routes
 * should use ensureSchema, which runs this once per isolate.
 */
export async function migrateDatabase(env) {
  await env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)))
  await migrate(env)
}

/** Create tables and apply column migrations on first use. Cached per isolate; retried if the first attempt fails. */
export function ensureSchema(env) {
  if (!ready) {
    ready = migrateDatabase(env).catch((error) => {
      ready = null
      throw error
    })
  }
  return ready
}

/**
 * Fixed-window limiter stored in D1. Returns { ok, retryAfter }.
 * Keys are namespaced by the caller, e.g. "login:ip:1.2.3.4".
 */
export async function rateLimit(env, key, max, windowSeconds) {
  const now = Date.now()
  const resetAt = now + windowSeconds * 1000
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, count, window_start, expires_at) VALUES (?, 1, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN rate_limits.expires_at <= ? THEN 1 ELSE rate_limits.count + 1 END,
       window_start = CASE WHEN rate_limits.expires_at <= ? THEN ? ELSE rate_limits.window_start END,
       expires_at = CASE WHEN rate_limits.expires_at <= ? THEN ? ELSE rate_limits.expires_at END
     RETURNING count, expires_at`,
  )
    .bind(key, now, resetAt, now, now, now, now, resetAt)
    .first()
  const ok = row.count <= max
  return { ok, retryAfter: ok ? 0 : Math.max(1, Math.ceil((row.expires_at - now) / 1000)) }
}

/**
 * Apply a fixed-window limit and throw a 429 ApiError when it is exceeded.
 * Keys that belong to an account should end with ":" + the user id, so deleting
 * the account can remove its counters in the same transaction.
 */
export async function enforceRateLimit(env, key, max, windowSeconds, message) {
  const result = await rateLimit(env, key, max, windowSeconds)
  if (!result.ok) {
    const minutes = Math.max(1, Math.ceil(result.retryAfter / 60))
    throw new ApiError(429, message || `Too many attempts. Try again in ${minutes} minute(s).`, { retryAfter: result.retryAfter })
  }
  return result
}

export async function audit(env, { userId = null, action, detail = null, ip = null }) {
  try {
    await env.DB.prepare('INSERT INTO audit_logs (id, user_id, action, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), userId, action, detail ? String(detail).slice(0, 300) : null, ip, Date.now())
      .run()
  } catch (error) {
    console.error('audit log failed', error)
  }
}

export function uuid() {
  return crypto.randomUUID()
}
