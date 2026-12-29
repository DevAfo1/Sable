// Horizontal swipe gestures shared by message rows and conversation rows.
//
// Design rules:
// - Vertical scrolling always wins: rows use `touch-action: pan-y`, and a gesture
//   only locks to the horizontal axis once |dx| clearly beats |dy|. If the browser
//   starts a vertical pan it sends pointercancel and the row simply snaps back.
// - Touch and pen layers can start anywhere on the row (except interactive
//   controls). Mouse drags only start where the caller allows them, so ordinary
//   text selection on desktop keeps working.
// - Nothing here announces itself visually; callers own the DOM and styling and
//   receive live offsets through onMove.

export function prefersReducedMotion() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Short haptic tick on devices that support vibration. Never throws. */
export function haptic(pattern = 8) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(pattern)
  } catch { /* unsupported or blocked by permissions policy */ }
}

const INTERACTIVE = 'button, a, input, textarea, select, label, [contenteditable="true"], [data-no-swipe]'

/**
 * Attach a horizontal swipe controller to `el`.
 *
 * @param {HTMLElement} el                Element listening for pointer events.
 * @param {object} options
 * @param {number} [options.threshold=56] Distance in px that arms a right swipe.
 * @param {number} [options.rightMax=88]  Furthest visual travel to the right.
 * @param {number} [options.leftMax=204]  Reveal width of the left-swipe panel.
 * @param {() => number} [options.getRest] Current resting offset (0 closed, -leftMax panel open).
 * @param {() => boolean} [options.mouseAnywhere] Allow mouse drags anywhere on the row.
 * @param {string|null} [options.mouseHandle] Selector: mouse drags only start inside this handle.
 * @param {() => boolean} [options.canRight] Whether a right swipe is currently allowed (ignored for mouse).
 * @param {() => boolean} [options.canLeft]  Whether a left swipe is currently allowed (ignored for mouse).
 * @param {boolean} [options.ignoreInteractive=true] Skip touch gestures that start on buttons/links/inputs.
 * @param {boolean} [options.lockWhenOpen=false] When the panel is open, a committed swipe closes it.
 * @param {(direction: 'right'|'left', startOffset: number) => void} [options.onStart]
 * @param {(offset: number, info: { direction: string, moved: number, base: number }) => void} [options.onMove]
 * @param {(direction: 'right'|'left', offset: number) => number} [options.resolve] Return the resting offset after release.
 * @param {(offset: number) => void} [options.onRest] Called once a spring-back animation has finished.
 * @param {() => void} [options.onCancel]
 * @param {(offset: number, fromOffset: number) => void} [options.animate] Custom animation hook; defaults to CSS transition on transform.
 * @returns {{ reset: () => void, isDragging: () => boolean }}
 */
export function attachSwipe(el, options = {}) {
  const {
    threshold = 56,
    rightMax = 88,
    leftMax = 204,
    mouseAnywhere = () => false,
    mouseHandle = null,
    canRight = () => true,
    canLeft = () => true,
    ignoreInteractive = true,
    onStart = null,
    onMove = null,
    resolve = null,
    onRest = null,
    onCancel = null,
    animate = null,
  } = options

  let pointerId = null
  let startX = 0
  let startY = 0
  let startTime = 0
  let base = 0
  let offset = 0
  let axis = null // null | 'x' | 'y'
  let moved = false
  let direction = 'left'
  let pointerType = 'mouse'
  let suppressTimer = 0

  const clamp = (value) => Math.max(-leftMax - 10, Math.min(rightMax + 12, value))

  function setTransition(on) {
    el.classList.toggle('is-swiping', on)
    if (animate) return
    el.style.transition = on ? 'none' : ''
  }

  function applyOffset(next) {
    offset = next
    if (animate) animate(offset, base)
    else {
      el.style.transform = `translate3d(${offset}px, 0, 0)`
      el.style.setProperty('--swipe-x', `${offset}px`)
    }
  }

  function springTo(target, previous) {
    setTransition(false)
    applyOffset(target)
    if (animate) {
      const done = () => onRest?.(target)
      if (target === previous) { done(); return }
      const timer = setTimeout(done, prefersReducedMotion() ? 0 : 260)
      el._swipeSpringTimer && clearTimeout(el._swipeSpringTimer)
      el._swipeSpringTimer = timer
    } else if (onRest && target !== previous) {
      const handler = () => { el.removeEventListener('transitionend', handler); el._swipeRestHandler = null; onRest(target) }
      el._swipeRestHandler = handler
      el.addEventListener('transitionend', handler, { once: true })
      setTimeout(() => { if (el._swipeRestHandler === handler) { el.removeEventListener('transitionend', handler); el._swipeRestHandler = null } }, 420)
    } else if (onRest) {
      onRest(target)
    }
  }

  function suppressClick() {
    const swallow = (event) => { event.stopPropagation(); event.preventDefault() }
    window.addEventListener('click', swallow, { capture: true, once: true })
    clearTimeout(suppressTimer)
    suppressTimer = window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 380)
  }

  function finish(committed, target) {
    if (committed && moved) suppressClick()
    const previous = base
    base = target
    if (pointerId !== null && el.hasPointerCapture?.(pointerId)) {
      try { el.releasePointerCapture(pointerId) } catch { /* already released */ }
    }
    pointerId = null
    axis = null
    springTo(target, previous)
  }

  function onPointerDown(event) {
    if (pointerId !== null) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    pointerType = event.pointerType || 'mouse'
    if (pointerType === 'mouse') {
      const anywhere = mouseAnywhere()
      const handleOk = mouseHandle ? !!event.target.closest?.(mouseHandle) : false
      if (!anywhere && !handleOk) return
    } else if (ignoreInteractive && event.target.closest?.(INTERACTIVE)) {
      return
    }
    pointerId = event.pointerId
    startX = event.clientX
    startY = event.clientY
    startTime = performance.now()
    base = currentResting()
    offset = base
    axis = null
    moved = false
  }

  // The resting offset is read from the caller-owned state through `getRest`.
  function currentResting() {
    return typeof options.getRest === 'function' ? options.getRest() : base
  }

  function onPointerMove(event) {
    if (event.pointerId !== pointerId) return
    const dx = event.clientX - startX
    const dy = event.clientY - startY
    if (axis === null) {
      if (Math.abs(dx) < 9 && Math.abs(dy) < 9) return
      if (Math.abs(dy) > Math.abs(dx) * 0.9) {
        // Vertical intent: let the page scroll and forget this pointer.
        pointerId = null
        return
      }
      if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.25) return
      // Horizontal lock.
      const wantsRight = dx > 0
      if (wantsRight && pointerType !== 'mouse' && !canRight()) { pointerId = null; return }
      if (!wantsRight && pointerType !== 'mouse' && !canLeft()) { pointerId = null; return }
      axis = 'x'
      direction = wantsRight ? 'right' : 'left'
      try { el.setPointerCapture?.(pointerId) } catch { /* capture is best-effort */ }
      setTransition(true)
      onStart?.(direction, base)
      if (pointerType !== 'mouse') haptic(5)
    }
    if (axis !== 'x') return
    moved = moved || Math.abs(dx) > 6
    if (event.cancelable) event.preventDefault()
    let raw = base + dx
    // Rubber-band past the resting bounds so the row feels anchored.
    if (raw > rightMax) raw = rightMax + (raw - rightMax) * 0.18
    if (raw < -leftMax) raw = -leftMax + (raw + leftMax) * 0.18
    applyOffset(clamp(raw))
    direction = offset > 0 ? 'right' : 'left'
    onMove?.(offset, { direction, moved, base, pointerType, elapsed: performance.now() - startTime })
  }

  function onPointerUp(event) {
    if (event.pointerId !== pointerId) return
    if (axis !== 'x') { pointerId = null; return }
    const finalOffset = offset
    const resting = typeof options.resolve === 'function' ? options.resolve(finalOffset, { base, direction, threshold, leftMax, rightMax }) : 0
    finish(moved, resting)
  }

  function onPointerCancel(event) {
    if (event.pointerId !== pointerId) return
    const wasLocked = axis === 'x'
    const resting = currentResting()
    pointerId = null
    axis = null
    if (wasLocked) {
      onCancel?.()
      springTo(resting, offset)
    }
  }

  el.addEventListener('pointerdown', onPointerDown)
  el.addEventListener('pointermove', onPointerMove)
  el.addEventListener('pointerup', onPointerUp)
  el.addEventListener('pointercancel', onPointerCancel)

  return {
    reset() {
      base = 0
      offset = 0
      setTransition(false)
      applyOffset(0)
    },
    isDragging: () => axis === 'x',
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel },
    destroy() {
      el.removeEventListener('pointerdown', onPointerDown)
      el.removeEventListener('pointermove', onPointerMove)
      el.removeEventListener('pointerup', onPointerUp)
      el.removeEventListener('pointercancel', onPointerCancel)
    },
  }
}

/** True when the event should open a context menu instead of the browser's own. */
export function isEditableTarget(target) {
  return !!target?.closest?.('input, textarea, select, [contenteditable="true"]')
}
