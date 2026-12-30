import assert from 'node:assert/strict'
import { toOpenReelProject } from '../lib/openreel-adapter.js'

const project = {
  projectId: 'p1',
  title: 'Launch teaser',
  aspectRatio: '9:16',
  width: 1080,
  height: 1920,
  frameRate: 30,
  durationSeconds: 30,
  script: 'Hook. Body. CTA.',
  media: [
    { mediaId: 'm1', source: 'pixabay', url: 'https://example.com/v.mp4', name: 'clip', attribution: 'Pixabay', license: 'Pixabay License' },
    { mediaId: 'm2', source: 'pixabay', url: 'https://example.com/i.png', name: 'image', attribution: 'Pixabay', license: 'Pixabay License' },
  ],
  scenes: [
    { sceneId: 's1', startSeconds: 0, endSeconds: 5, mediaId: 'm1', caption: 'Meet Sable' },
    { sceneId: 's2', startSeconds: 5, endSeconds: 10, mediaId: 'missing', caption: 'No media' },
  ],
  captions: [{ sceneId: 's1', text: 'Meet Sable', startSeconds: 0, endSeconds: 5 }],
}

const result = toOpenReelProject(project)
assert.equal(result.version, '1.2.0')
assert.equal(result.project.settings.width, 1080)
assert.equal(result.project.mediaLibrary.items.length, 2)
assert.equal(result.project.mediaLibrary.items[0].isPlaceholder, true)
assert.equal(result.project.mediaLibrary.items[0].originalUrl, 'https://example.com/v.mp4')
assert.equal(result.project.mediaLibrary.items[1].type, 'image')
assert.equal(result.project.timeline.tracks.length, 1)
assert.equal(result.project.timeline.tracks[0].clips.length, 1, 'scenes without matching media are skipped')
assert.equal(result.project.timeline.tracks[0].clips[0].mediaId, 'm1')
assert.equal(result.project.timeline.subtitles.length, 1)
assert.ok(result.project.timeline.tracks[0].clips[0].transform.position.x === 0.5)
console.log('openreel adapter checks passed')