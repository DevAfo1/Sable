# Sable video project schema (v1)

## Audit summary

### Current video editor
- File: `public/js/video-editor.js`.
- Supports up to 12 clips, 300 seconds timeline, 15 MB audio files.
- Supports transitions: cut, crossfade, dip, wipe.
- Supports aspect, filter, caption, speed, mute per clip.
- Supports background music and up to 12 voice-overs.
- Exports in browser with canvas + MediaRecorder and WebAudio.

### Current video generation
- File: `lib/video.js`, `routes/video.js`.
- Uses self-hosted ComfyUI with Wan 2.1 T2V 1.3B.
- No paid video service.
- Stores only metadata, not bytes.

### AI provider abstraction
- File: `lib/ai.js`.
- Providers: OpenAI, Groq, OpenRouter, Ollama.
- Supports Auto selection and failover.
- Modality checks for image and PDF attachments.
- Honest errors when providers are missing.

### Media handling
- Images and PDFs are validated server-side.
- Office files are extracted server-side.
- Video bytes stay on ComfyUI.
- Uploaded files are never stored in D1.

## Canonical schema (sable-video/1.0)

### Top-level fields

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `schemaVersion` | string | yes | Must be `sable-video/1.0`. |
| `projectId` | string | yes | Stable project id. |
| `ownerId` | string | yes | Owner user id. |
| `title` | string | yes | 1-120 characters. |
| `objective` | string | no | Max 500 characters. |
| `audience` | string | no | Max 200 characters. |
| `aspectRatio` | enum | yes | `9:16`, `1:1`, or `16:9`. |
| `width` | integer | yes | 16-7680. |
| `height` | integer | yes | 16-7680. |
| `frameRate` | integer | yes | 1-120. |
| `durationSeconds` | integer | yes | 1-3600. |
| `script` | string | no | Max 50,000 characters. |
| `scenes` | array | no | Array of scene items. |
| `media` | array | no | Array of media items. |
| `status` | enum | yes | `draft`, `ready`, or `exported`. |
| `createdAt` | ISO-8601 string | yes | Creation time. |
| `updatedAt` | ISO-8601 string | yes | Last update time. |

### Scene item

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `sceneId` | string | yes | Scene id. |
| `startSeconds` | number | yes | 0 or greater. |
| `endSeconds` | number | yes | Greater than `startSeconds`. |
| `mediaId` | string | no | Media id or empty. |
| `caption` | string | no | Max 200 characters. |

### Media item

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `mediaId` | string | yes | Media id. |
| `source` | enum | yes | `pixabay` or `upload`. |
| `url` | string | yes | `http:` or `https:` URL. |
| `name` | string | yes | Display name. |
| `attribution` | string | no | Source credit. |
| `license` | string | no | License name. |



| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `from` | string | yes | Source scene id. |
| `to` | string | yes | Target scene id. |
| `type` | string | yes | Transition type. |
| `durationSeconds` | number | yes | Greater than 0. |

## Rules
- Every project has one owner.
- Media bytes are never stored in D1.
- Attribution and license are required for Pixabay media before export.
- Scenes reference media by `mediaId`.
- Timeline state can be stored separately for editor recovery.
- `status` changes only through validated updates.

## Migration rules
- `schemaVersion` must be checked on read.
- Unknown fields must be ignored, not rejected.
- Missing optional fields must be filled with defaults.
- Required fields must be validated before write.
- Schema versions must be migrated in order.
- Older projects must remain readable.
- D1 tables must use `CREATE TABLE IF NOT EXISTS`.
- Column additions must use idempotent `ALTER TABLE` migrations.
- Never delete or overwrite user projects during migration.
- Migration failures must leave the previous data intact.

## Storage mapping
- `video_projects` stores top-level scalar fields.
- `video_scenes` stores one row per scene.
- `video_media` stores one row per media item.
- `script`, `objective`, and `audience` are stored as text.
- `narration`, `captions`, `audio`, and `transitions` can be stored in a future JSON column or separate tables.
## Pixabay setup

Set the Worker secret `PIXABAY_API_KEY` to a Pixabay API key.

The `/api/media/pixabay` route returns video hits with `attribution` and `license`
fields. Each selected item stores those fields with the media row.

AI generation (`/api/video-projects/pipeline` and `/api/video-projects/storyboard`)
also searches Pixabay. The model gives each
scene a short `mediaQuery`. The Worker searches Pixabay for that query, picks a
clip that matches the project aspect ratio and scene length, adds it to `media`
with its `attribution` and `license`, and sets the scene `mediaId`. If a scene
has no query, the Worker uses the scene caption, then the project title. If
`PIXABAY_API_KEY` is not set or one lookup fails, the project is still created
without that clip.
