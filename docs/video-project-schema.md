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

```json
{
  "schemaVersion": "sable-video/1.0",
  "projectId": "string",
  "ownerId": "string",
  "title": "string",
  "objective": "string",
  "audience": "string",
  "aspectRatio": "9:16 | 1:1 | 16:9",
  "resolution": { "width": 1080, "height": 1920 },
  "frameRate": 30,
  "durationSeconds": 30,
  "script": "string",
  "storyboard": [
    {
      "sceneId": "string",
      "durationSeconds": 5,
      "visual": "string",
      "camera": "string",
      "transition": "cut | fade | dip | wipe"
    }
  ],
  "scenes": [
    {
      "sceneId": "string",
      "startSeconds": 0,
      "endSeconds": 5,
      "mediaId": "string",
      "caption": "string"
    }
  ],
  "media": [
    {
      "mediaId": "string",
      "source": "pixabay | upload | comfyui",
      "url": "string",
      "name": "string",
      "attribution": "string",
      "license": "string"
    }
  ],
  "narration": {
    "provider": "piper | browser",
    "voice": "string",
    "segments": [
      { "sceneId": "string", "text": "string" }
    ]
  },
  "captions": [
    { "sceneId": "string", "text": "string", "startSeconds": 0, "endSeconds": 5 }
  ],
  "audio": {
    "musicId": "string | null",
    "volume": 0.2
  },
  "transitions": [
    { "from": "string", "to": "string", "type": "string", "durationSeconds": 0.5 }
  ],
  "brand": {
    "primaryColor": "string",
    "font": "string",
    "logoUrl": "string | null"
  },
  "status": "draft | ready | exported",
  "createdAt": "ISO-8601",
  "updatedAt": "ISO-8601"
}
```

## Rules
- Every project has one owner.
- Media bytes are never stored in D1.
- Attribution and license are required for Pixabay media.
- Scenes reference media by `mediaId`.
- Timeline state can be stored separately for editor recovery.
- Schema changes must be versioned and migrated.