// Instruction skills: written guidance copied from upstream repositories into
// .agents/skills/. They do not add tools or network calls. When a person turns
// one on for a conversation, Sable adds its description, requirements and guide
// text to the system prompt so the model can plan the work and tell the person
// what they must run or supply themselves.
import { INSTRUCTION_SKILL_GUIDES } from './instruction-skill-content.js'

export const INSTRUCTION_SKILLS = [
  {
    id: 'gamefactory',
    name: 'GameFactory: game generation guide',
    provider: 'instruction',
    providerName: 'Instruction skills',
    providerIcon: 'book',
    action: 'instructions',
    description: 'Plan and build games and game assets: 3D objects, scenes, characters, motion, audio, CG video, gameplay and UI for UE5, Blender, Unity, Godot 4 or three.js. Use when the person asks to design or build a game, a game scene or game assets. Guidance only: a Cloudflare Worker cannot run game engines, Blender, Python asset pipelines, local models or media APIs. The agent gives the plan, prompts and engine steps; the person needs the engine, GPU, asset tools and provider API keys on a local computer.',
    requires: 'Needs a local computer with the target engine (UE5, Blender, Unity, Godot 4 or three.js), Python tooling from the OpenDCAI/GameFactory-3A repo, a GPU where needed, and any image, video, audio or 3D provider API keys. Sable cannot run the pipeline.',
    folder: '.agents/skills/gamefactory',
    source: 'https://github.com/OpenDCAI/GameFactory-3A',
    license: 'Apache-2.0',
  },
  {
    id: 'stickman-video-director',
    name: 'Stickman video director',
    provider: 'instruction',
    providerName: 'Instruction skills',
    providerIcon: 'book',
    action: 'instructions',
    description: 'Direct 2D stickman and whiteboard animated videos: 25 styles, storyboards, model prompts, voice-over, captions, sound and review gates for explainers, faceless YouTube, Shorts and TikTok. Use when the person wants a stickman, whiteboard, animated or faceless explainer video. Guidance only: rendering needs FFmpeg, Python, Node.js and optional image/video/TTS provider keys on a local computer; Sable cannot render the MP4.',
    requires: 'Needs a local computer with FFmpeg, Python 3 and Node.js plus optional image, video and text-to-speech provider API keys. Sable cannot render or edit the video.',
    folder: '.agents/skills/stickman-video-director',
    source: 'https://github.com/doorlessai/stickman-video-director',
    license: 'MIT',
  },
  {
    id: 'contentskills',
    name: 'ContentSkills: content and video playbooks',
    provider: 'instruction',
    providerName: 'Instruction skills',
    providerIcon: 'book',
    action: 'instructions',
    description: 'Write scripts, hooks and short-form social copy; plan and edit short vertical videos with graphics, themes, captions and sound; check quality and repurpose content. Use when the person asks for short-form content, a video edit plan, storyboard, captions or social posts. Guidance only: the hosted ContentSkills tools (contentskills_*), local FFmpeg/Node/Python pipeline and social publishing accounts are not in Sable; the agent cannot render or post.',
    requires: 'Needs the hosted ContentSkills service with its contentskills_* MCP tools, or a local computer with Node.js, Python and FFmpeg, plus image/video/voice provider keys and the person\'s own social accounts to publish.',
    folder: '.agents/skills/contentskills',
    source: 'https://github.com/blotato/contentskills',
    license: 'MIT',
  },
  {
    id: 'filament',
    name: 'Google Filament engineering skills',
    provider: 'instruction',
    providerName: 'Instruction skills',
    providerIcon: 'book',
    action: 'instructions',
    description: 'Work on the Google Filament real-time rendering engine: C++ code review, header inclusion and self-containment, static thread safety, preprocessor guards, Java/JS binding sync, Android and desktop build and test protocols. Use when the person works on Filament source code, reviews Filament C++ or builds and tests it. Guidance only: needs the Filament source checkout, C++ toolchain, Android NDK/device and desktop GPU on a local computer; Sable cannot build or test Filament.',
    requires: 'Needs a Filament source checkout, a C++ toolchain (CMake, Ninja/Make, compiler), a desktop GPU for tests, and Android NDK plus a device or emulator for Android work. Sable cannot compile or run tests.',
    folder: '.agents/skills/filament',
    source: 'https://github.com/google/filament',
    license: 'Apache-2.0',
  },
  {
    id: 'huobao-drama',
    name: 'Huobao Drama short-drama skills',
    provider: 'instruction',
    providerName: 'Instruction skills',
    providerIcon: 'book',
    action: 'instructions',
    description: 'Plan a Chinese short drama (短剧): extract characters, scenes and props from a script, rewrite the script, break it into 8–15 second shot segments and write character, prop, scene and video prompts. Use when the person plans a short drama or needs script-to-storyboard prompts. Guidance only: the huobao-drama backend tools (read_storyboard_context, save_storyboards) and image/video model keys are not in Sable; the person must run the huobao-drama app and supply model keys. Upstream is CC BY-NC-SA 4.0 (non-commercial).',
    requires: 'Needs the huobao-drama app and its internal storyboard tools, plus image and video model provider API keys. Upstream license is CC BY-NC-SA 4.0: non-commercial use with attribution and share-alike.',
    folder: '.agents/skills/huobao-drama',
    source: 'https://github.com/chatfire-AI/huobao-drama',
    license: 'CC BY-NC-SA 4.0',
  },
  {
    id: 'cinematic-scroll',
    name: 'Cinematic scroll websites',
    provider: 'instruction',
    providerName: 'Instruction skills',
    providerIcon: 'book',
    action: 'instructions',
    description: 'Build cinematic scroll websites (scrollytelling landing pages) from ten finished MotionSites designs and their full build prompts, with a scroll engine and craft notes. Use when the person asks for a scroll-driven, cinematic or animated landing page. Guidance only: the agent can write the HTML, CSS and JavaScript, but making the pictures or film needs the person\'s image/video tools or API keys; Sable cannot generate media.',
    requires: 'Needs a way to make the pictures or film for the page: image/video model API keys or the person\'s own media files. No local render is required for the page code itself, but Sable cannot generate the media.',
    folder: '.agents/skills/cinematic-scroll',
    source: 'https://github.com/Motionsites-AI/cinematic-scroll',
    license: 'MIT',
  },
]

export const INSTRUCTION_SKILL_IDS = INSTRUCTION_SKILLS.map((skill) => skill.id)
const BY_ID = new Map(INSTRUCTION_SKILLS.map((skill) => [skill.id, skill]))

export function isInstructionSkillId(id) {
  return typeof id === 'string' && BY_ID.has(id)
}

export function instructionSkillById(id) {
  return typeof id === 'string' ? BY_ID.get(id) || null : null
}

/** Guide text for the system prompt. Unknown ids return an empty string. */
export function instructionSkillGuide(id) {
  return INSTRUCTION_SKILL_GUIDES[id] || ''
}

/** Pick the enabled instruction skills, keeping the catalog order and dropping unknown ids. */
export function instructionSkillsFor(enabledIds) {
  if (!Array.isArray(enabledIds) && !(enabledIds instanceof Set)) return []
  const set = enabledIds instanceof Set ? enabledIds : new Set(enabledIds)
  return INSTRUCTION_SKILLS.filter((skill) => set.has(skill.id))
}

/** One block of guidance for the system prompt: description, requirements and guide excerpt. */
export function instructionSkillPromptBlock(skill) {
  const guide = instructionSkillGuide(skill.id)
  return [
    `### Instruction skill: ${skill.name} (${skill.id})`,
    `When to use: ${skill.description}`,
    `What the person must supply: ${skill.requires}`,
    guide ? `Guide excerpt:\n${guide}` : '',
  ].filter(Boolean).join('\n')
}
