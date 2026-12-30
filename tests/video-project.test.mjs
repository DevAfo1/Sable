import assert from 'node:assert/strict'
import { SCHEMA_VERSION, validateVideoProject } from '../lib/video-project.js'

const valid = {
  title: 'Launch teaser',
  aspectRatio: '9:16',
  width: 1080,
  height: 1920,
  frameRate: 30,
  durationSeconds: 30,
  status: 'ready',
  media: [{ mediaId: 'm1', source: 'pixabay', url: 'https://example.com/v.mp4', name: 'clip' }],
  scenes: [{ sceneId: 's1', startSeconds: 0, endSeconds: 5, mediaId: 'm1', caption: 'Meet Sable' }],
}

const first = validateVideoProject(valid)
assert.equal(first.errors.length, 0, 'a complete project validates')
assert.equal(first.value.schemaVersion, SCHEMA_VERSION)
assert.equal(first.value.media.length, 1)
assert.equal(first.value.scenes.length, 1)

const missingTitle = validateVideoProject({ aspectRatio: '16:9' })
assert.ok(missingTitle.errors.includes('title is required'), 'missing title is rejected')

const badResolution = validateVideoProject({ title: 'x', width: 8, height: 8 })
assert.ok(badResolution.errors.includes('resolution must be at least 16 pixels'), 'tiny resolution is rejected')

const badMedia = validateVideoProject({ title: 'x', media: [{ mediaId: 'm1', source: 'pixabay', url: 'not-a-url', name: 'clip' }] })
assert.ok(badMedia.errors.some((error) => error.includes('invalid url')), 'bad media url is rejected')

const badScene = validateVideoProject({ title: 'x', scenes: [{ sceneId: 's1', startSeconds: 2, endSeconds: 2 }] })
assert.ok(badScene.errors.some((error) => error.includes('must end after it starts')), 'empty scene range is rejected')

const longTitle = validateVideoProject({ title: 'x'.repeat(121) })
assert.ok(longTitle.errors.includes('title must be 120 characters or fewer'), 'long title is rejected')

console.log('video-project schema checks passed')