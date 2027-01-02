---
name: evilcharts
description: Animated React chart components. Use when the person needs beautiful, animated charts (area, line, bar, composed, pie, radial, radar, Sankey, heatmap) for dashboards. Guidance only: Sable cannot install chart components.
---

# EvilCharts: animated React chart components

Upstream: https://evilcharts.com (MIT).

## What makes it unique
- 8 chart families: area, line, bar, composed, pie, radial, radar, Sankey + heatmap
- Each ships on both Recharts (SVG in DOM) and Apache ECharts (Canvas/SVG)
- Same compound API and config object across both engines
- Switching engines is a rename, not a rewrite
- Install one engine per chart (never both)
- Variants: gradient, hatched, dotted, duotone, striped fills
- Curve types: step, bump, monotone
- Glowing strokes, animated dashed lines
- Loading shimmer states
- Motion (Framer Motion) entrance animations
- Config object holds label, light/dark colors, icon per series
- ~280 registry items (mostly example variants)

## Free vs paid
- Free: all charts (MIT)

## What the person must supply
- React project with shadcn/ui and Tailwind CSS
- npx shadcn add @evilcharts/<name>
- Sable cannot install or run packages
