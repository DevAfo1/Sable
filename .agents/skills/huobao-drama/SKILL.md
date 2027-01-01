---
name: huobao-drama
description: Huobao Drama short-drama agent skills. Use when the person plans a Chinese short drama or needs script-to-storyboard work: extract story entities, rewrite scripts, break scripts into shot segments and write character, prop, scene and video prompts. Guidance only: the huobao-drama backend tools (read_storyboard_context, save_storyboards, update_storyboard) and video/image model keys are not in Sable. The agent writes the plan, prompts and storyboard text; the person must run the huobao-drama app and supply model keys. Upstream is CC BY-NC-SA 4.0 (non-commercial).
---

# Huobao Drama (短剧生成)

Upstream: https://github.com/chatfire-AI/huobao-drama (CC BY-NC-SA 4.0, license in `.agents/licenses/huobao-drama-LICENSE`). The upstream `backend/workspace/skills/` files are copied under [`skills/`](skills/) in Chinese (`SKILL.md`) with English, Japanese and Korean variants (`SKILL.en.md`, `SKILL.ja.md`, `SKILL.ko.md`).

## Skill files

- `skills/extractor/SKILL.md` — extract characters, scenes, props and story entities from a script.
- `skills/script-rewriter/SKILL.md` — rewrite and adapt the script.
- `skills/storyboard-breaker/SKILL.md` — break a script into 8–15 second shot segments with sub-shots, dialogue timing and asset bindings.
- `skills/prompt-generator/character-prompt/SKILL.md` — character prompt and styling cards.
- `skills/prompt-generator/prop-prompt/SKILL.md` — prop prompt.
- `skills/prompt-generator/scene-prompt/SKILL.md` — scene prompt.
- `skills/prompt-generator/video-prompt/SKILL.md` — video prompt for each storyboard segment.

## What the person must supply

The huobao-drama application (its backend and web app, database and worker) with its internal tools `read_storyboard_context`, `save_storyboards`, `update_storyboard`, and API keys for the image and video model providers it uses. Sable does not contain that backend and cannot call those tools. Sable can produce the extracted entities, rewritten script, storyboard segments and prompts for the person to paste into their huobao-drama project. The upstream license is **CC BY-NC-SA 4.0**: non-commercial use only, with attribution and share-alike. Check this before commercial use.

## Sable Chat note

This is an instruction skill, not a tool. Sable Chat runs in a Cloudflare Worker. It cannot call huobao-drama tools, generate images or video, or save storyboards. Follow these skills to write the prompts and structured storyboard for the person. Never claim a drama, image or video was generated when it was not.
