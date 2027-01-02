---
name: boardui
description: React design system for dashboards and agents. Use when the person needs dashboard components, charts, tables or agentic UI (composer, thinking states, task lists). Guidance only: Sable cannot install components.
---

# BoardUI: React design system for dashboards and agents

Upstream: https://www.boardui.com (Freemium).

## What makes it unique
- 105 components including 19 data charts + 22 Pro templates + 400+ design tokens
- Source you own: copied into project, not a runtime dependency
- Built on React Aria (accessibility) + Tailwind CSS v4
- Designed in Figma first, code matches pixel-for-pixel
- Dark mode via semantic tokens (no dark: overrides)
- Agentic components: composer, thinking indicator, task list, research trail, usage meter, multi-agent chat
- MCP server for AI agents (Claude Code, Cursor, Codex)
- Agent skill with AGENTS.md rules
- RTL support

## Free vs paid
- Free: 90 base components (MIT)
- Pro: charts, agent components, templates ($179 one-time)

## What the person must supply
- React project with Tailwind CSS v4
- npx boardui add <component>
- Sable cannot install or run packages
