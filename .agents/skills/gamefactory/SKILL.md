---
name: gamefactory
description: GameFactory 3A game-generation guide. Use when the person wants to plan, design or build a game or game assets (3D objects, scenes, characters, motion, audio, CG video, gameplay, UI) for UE5, Blender, Unity, Godot 4 or three.js. Guidance only: a Cloudflare Worker cannot run game engines, Blender, Python asset pipelines, local models or media generation APIs. The agent gives the plan, prompts and engine steps; the person must supply the engine, GPU, asset tools and provider API keys on a local computer.
---

# GameFactory 3A (game generation)

Upstream: https://github.com/OpenDCAI/GameFactory-3A (Apache-2.0, license in `.agents/licenses/GameFactory-3A-LICENSE`).

Start with [`agent_skills/setting_overview.md`](agent_skills/setting_overview.md). It routes every game job to the minimum task-specific skill and engine API context. The full upstream `agent_skills/` folder is copied beside this file.

## When to use

- Plan a game from a brief: genre, player loop, chapters, assets, UI and tasks.
- Choose or generate assets: image/T-pose, 3D object, 3D scene, motion, VFX, audio, CG video.
- Write gameplay mechanic or game UI generation prompts and engine-specific code.
- Target UE5, Blender, Unity, Godot 4 or three.js.

## Layout

- `agent_skills/setting_overview.md` — entry point and workflow order.
- `agent_skills/game_design/SKILL.md` — story, systems, characters, levels, decomposition.
- `agent_skills/asset_qa/` — `3d_object`, `3d_scene`, `image`, `motion`, `audio`, `vfx`, `cg_video` skills, prompts and QA rules.
- `agent_skills/game-feel/SKILL.md` — camera and game feel.
- `agent_skills/code_gen/` — gameplay mechanic and UI generation prompts.
- `agent_skills/engine_context/` — engine overview and UE5, Blender, Unity, Godot, three.js API notes, browser serving, playtest.
- `agent_skills/extensions/` — `exe2code`, `real2sim`.
- `agent_skills/develop_harness/` — operator, pipeline and model requirements.

## What the person must supply

The upstream pipeline (`engine_adapters/`, `pipeline/`, `operators/`) is **not** in Sable and cannot run in a Cloudflare Worker. To produce a real game or asset the person needs a local computer with the target engine (UE5, Blender, Unity, Godot 4 or three.js/Node.js), Python tooling from the upstream repo, a GPU where needed, and any image, video, audio or 3D model provider keys for generated assets. Ask for the target engine and style if the brief does not say. Give the person the plan, asset prompts, engine steps and file layout. Say clearly that Sable did not build, render or run the game.

## Sable Chat note

This is an instruction skill, not a tool. Sable Chat runs in a Cloudflare Worker. It cannot run FFmpeg, Python, Node.js scripts, Blender, Unity, UE5 or Godot, download models or call video/image/audio APIs. It can give the guidance, structured plan, prompts, command lines and code for the person to run elsewhere. Never claim a game, scene, asset or video was generated, rendered or tested when it was not.
