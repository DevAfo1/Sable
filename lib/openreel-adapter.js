// Adapter from the canonical Sable video project to OpenReel's project JSON.
import { SCHEMA_VERSION as SABLE_SCHEMA } from './video-project.js'

export const OPENREEL_SCHEMA_VERSION = '1.2.0'

function id(prefix) {
  return `${prefix}_${crypto.randomUUID()}`
}

function mediaType(url) {
  const lower = String(url || '').toLowerCase()
  if (/\.(png|jpg|jpeg|gif|webp|bmp|svg)$/.test(lower)) return 'image'
  if (/\.(mp3|wav|aac|ogg|m4a|flac)$/.test(lower)) return 'audio'
  return 'video'
}

function transform() {
  return {
    position: { x: 0.5, y: 0.5 },
    scale: { x: 1, y: 1 },
    rotation: 0,
    anchor: { x: 0.5, y: 0.5 },
    opacity: 1,
  }
}

export function toOpenReelProject(project, now = Date.now()) {
  const mediaById = new Map((project.media || []).map((item) => [item.mediaId, item]))
  const mediaItems = (project.media || []).map((item) => ({
    id: item.mediaId,
    name: item.name,
    type: mediaType(item.url),
    fileHandle: null,
    blob: null,
    metadata: {
      duration: 0,
      width: project.width,
      height: project.height,
      frameRate: project.frameRate,
      codec: 'unknown',
      sampleRate: 48000,
      channels: 2,
      fileSize: 0,
      hasVideo: mediaType(item.url) === 'video' || mediaType(item.url) === 'image',
      hasAudio: mediaType(item.url) === 'video' || mediaType(item.url) === 'audio',
    },
    thumbnailUrl: null,
    waveformData: null,
    isPlaceholder: true,
    originalUrl: item.url,
  }))

  const clips = (project.scenes || [])
    .filter((scene) => scene.mediaId && mediaById.has(scene.mediaId))
    .map((scene) => ({
    id: id('clip'),
    mediaId: scene.mediaId,
    trackId: 'track_video_1',
    startTime: scene.startSeconds,
    duration: Math.max(0.1, scene.endSeconds - scene.startSeconds),
    inPoint: 0,
    outPoint: Math.max(0.1, scene.endSeconds - scene.startSeconds),
    effects: [],
    audioEffects: [],
    transform: transform(),
    volume: 1,
    keyframes: [],
  }))

  const track = {
    id: 'track_video_1',
    type: 'video',
    name: 'Video 1',
    clips,
    transitions: [],
    locked: false,
    hidden: false,
    muted: false,
    solo: false,
  }

  const subtitles = (project.captions || []).map((caption) => ({
    id: id('subtitle'),
    text: caption.text || '',
    startTime: caption.startSeconds || 0,
    endTime: caption.endSeconds || 0,
  }))

  return {
    version: OPENREEL_SCHEMA_VERSION,
    minimumReaderVersion: '1.2.0',
    capabilities: ['universal-tracks'],
    project: {
      id: project.projectId || id('project'),
      name: project.title,
      createdAt: now,
      modifiedAt: now,
      settings: {
        width: project.width,
        height: project.height,
        frameRate: project.frameRate,
        sampleRate: 48000,
        channels: 2,
      },
      mediaLibrary: { items: mediaItems },
      timeline: {
        tracks: [track],
        subtitles,
        duration: project.durationSeconds,
        markers: [],
      },
      textClips: [],
      captions: [],
    },
    sable: {
      schemaVersion: SABLE_SCHEMA,
      objective: project.objective || '',
      audience: project.audience || '',
      script: project.script || '',
    },
  }
}