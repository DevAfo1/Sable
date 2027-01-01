---
name: contentskills
description: ContentSkills playbooks for AI agents. Use when the person asks for short-form content: scripts, hooks, short vertical video plans or edits, graphics and themes, sound design, quality checks, repurposing and social posts. Guidance only: the hosted ContentSkills tools (contentskills_*), the local FFmpeg/Node/Python pipeline and social publishing accounts are not in Sable. The agent gives the plan, storyboard, prompts and checklist; the person must supply the ContentSkills service, local tools and provider keys to render or publish.
---

# Contentskills

Upstream: https://github.com/blotato/contentskills (MIT, license in `.agents/licenses/contentskills-LICENSE`). Upstream `skills/` markdown files are copied under [`skills/`](skills/). Helper scripts, images and example media are not copied.

## Available skill files

- `skills/make-video/SKILL.md` — storyboard, edit, captions, effects, review and make workflow.
- `skills/generate/SKILL.md` — generate images and video clips with model presets (`skills/generate/models/`, `skills/generate/presets/`).
- `skills/apply-graphics/SKILL.md`, `skills/sound-design/SKILL.md`, `skills/quality-check/SKILL.md`, `skills/capture-broll/SKILL.md`, `skills/find-broll/SKILL.md`.
- `skills/edit-first-draft/SKILL.md`, `skills/viral-hooks/SKILL.md`, `skills/brand-brief/SKILL.md`, `skills/content-coach/SKILL.md`, `skills/reverse-engineer/SKILL.md`, `skills/repurpose/SKILL.md`, `skills/reaction-video/SKILL.md`.
- `skills/post-writer/SKILL.md`, `skills/post-grader/SKILL.md`, `skills/post-scheduler/SKILL.md`, `skills/seo-agent/SKILL.md`.
- `skills/automate-facebook/SKILL.md`, `skills/automate-instagram/SKILL.md`, `skills/automate-linkedin/SKILL.md`, `skills/automate-twitter/SKILL.md`, `skills/automate-youtube/SKILL.md`.
- `skills/personal-brand-os/SKILL.md` with `skills/personal-brand-os/references/`.
- `skills/setup/SKILL.md` — connect the hosted service and tools.

## What the person must supply

The hosted ContentSkills service tools (`contentskills_get_settings`, `contentskills_create_project`, `contentskills_start_job`, `contentskills_update_settings` and the rest) are MCP tools that Sable does not have. The local path needs Node.js, Python and FFmpeg on a local computer, plus provider keys for image/video/voice models and the person's own social accounts to publish. Sable can write scripts, storyboards, prompts and captions for the person to run there. It cannot render the video or publish a post.

## Sable Chat note

This is an instruction skill, not a tool. Sable Chat runs in a Cloudflare Worker. It cannot run FFmpeg, Node.js or Python, call the ContentSkills service, upload media or post to social networks. Follow the playbooks to plan the work and hand over exact steps. Never claim a video was edited, rendered or a post was published when it was not.
