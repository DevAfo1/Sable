---
name: high-craft-transitions
description: High-craft UI transitions. Use when the person wants polished micro-interactions: edge glow, arc paths, squash and stretch, text morph, stagger, genie effect, icon swap, odometer, icon to search bar, ring to checkbox. Guidance only: Sable cannot install packages.
---

# High craft UI transitions

## Transitions included

### Edge glow
Animated conic-gradient border glow that travels around an element's edge. Uses @property for the angle, mask for band width, blur for soft spill. Pure CSS, no JS.

### Arc paths
Curved motion trajectories for elements moving across screen. Quadratic bezier paths with spring physics. Use for spatially meaningful movement.

### Squash and stretch
Elastic scale transform on press/hover (scaleX 1.05, scaleY 0.95) with spring physics. Conveys weight and flexibility. Use for buttons, toggles.

### Text morph
Shared-letter blur crossfade for label changes ("Copy" to "Copied"). Shared prefix/suffix stay; differing middle cross-blurs while width eases. JS-driven with CSS transitions.

### Stagger
Sequential entrance animation with per-item delay. Use for lists, grids, cards. Each item enters with increasing delay for a cascading effect.

### Genie effect
Spring-driven shape morph from a trigger (button) to a menu. Two springs move front/back edges, creating a tongue-shaped blob that widens. macOS Dock minimize style.

### Icon swap
Animated replacement of one icon with another. Cross-fade or morph between icon states. Use for toggle states, loading indicators.

### Odometer
Digit column roll for number changes. Each digit is a 0-9 column offset by shortest wrap-around. Transform with spring, opacity fade, edge masks.

### Icon to search bar
An icon that expands into a full search input on click. The icon morphs into the input field with width animation and focus.

### Ring to checkbox
Circular progress indicator that completes and becomes a checkmark. The ring fills, then the checkmark draws in with a stroke animation.

## Sources
- Edge glow: CSS conic-gradient + @property + mask
- Arc paths: Motion layout animations or CSS offset-path
- Squash and stretch: Framer Motion whileTap or CSS transform
- Text morph: Torph library or custom JS
- Stagger: Motion staggerChildren or CSS animation-delay
- Genie effect: custom spring + SVG path morph
- Icon swap: Framer Motion AnimatePresence
- Odometer: NumberFlow library
- Icon to search bar: Framer Motion layout animation
- Ring to checkbox: SVG stroke-dasharray animation

## What the person must supply
- Web project with CSS and optionally a motion library
- Transitions can be pure CSS or JS-driven
- Sable cannot install or run packages
