---
name: libraries-dev
description: High-crafted UI effects for AI agents. Use when the person needs border beams, thinking orbs, gooey shapes, voice glow, distortion waves or liquid metal effects. Guidance only: Sable cannot install npm packages.
---

# Libraries.dev: high-crafted UI effects for AI agents

Upstream: https://libraries.dev (MIT).

## What makes it unique
- 9 libraries: border-beam, thinking-orbs, liquid-gooey, voice-glow, voice-ring, distortion-waves, bot-avatars, metal-fx, img-fx
- 3 on-device models: mood recognition, voice position, magnetic UI
- Each is one React component wrapping your existing element
- GPU-accelerated, pauses when off-screen
- Placement rules: skip effects for waits <2s, thinking orbs for 2s+, border beam for 3s+, never two effects on same/neighbouring elements
- Agent skill: npx skills add Jakubantalik/Libraries.dev
- Copy prompt button gives install + usage + full prop vocabulary
- Pro: Studio deep customization, config export, Pro presets
- Used by Vercel, Google, Zendesk, Sarvam AI, Stripe, Meta

## Free vs paid
- Free: all 9 libraries (MIT, no runtime deps)
- Pro: Studio, deep customization, config export, Pro presets, future libraries

## What the person must supply
- npm install <package> in React 18+ project
- Sable cannot install or run packages
