/**
 * Paused rendering: while the transport is neither playing nor recording, the canvas renders only when something
 * asks for a frame, and everything ambient (hit-line drift, floating lights, note texture flow, key-glow haze ...)
 * stands still.
 *
 * - `FrameDriver` (Scene.tsx) owns the frame loop. `frameloop` is always 'demand'; the driver invalidates at the
 *   preview pace (30 fps, or every display frame with `previewHighFps`) while playing / recording / the hand video
 *   setup is open, or while anything still asks for frames; otherwise it stops and nothing renders.
 * - Triggers: `requestFrames(ms)` (store changes, pointer / wheel / key input, resize, loads, seeks, key events) keeps
 *   rendering for a short grace period; an effect that is still moving calls `keepAnimating()` from its useFrame
 *   (pools not empty, glow not settled, camera ease running), which keeps the next frame coming.
 * - `ambientDt(dt)`: the one place ambient integrators take their step from. 0 while paused (so each on-demand
 *   render shows the same ambient phase) and on the first frame after an idle gap (so playback resumes without a
 *   jump). Never 0 in an export (`frameloop` 'never') or while playing.
 */

/** How long frames keep coming after the last trigger, in ms. */
export const GRACE_MS = 300

let frozen = false
let woke = false
let busy = false
let graceUntil = 0
let wakeFn: (() => void) | null = null
let lastFrameAt = 0
let frozenAt = 0

/** True while ambient animation is stopped (paused; not playing, recording, setting up the hand video or exporting). */
export function ambientFrozen(): boolean {
  return frozen
}

/** An ambient integrator's step: `dt` while the scene runs, 0 while it stands still. */
export function ambientDt(dt: number): number {
  return frozen || woke ? 0 : dt
}

const freezeListeners = new Set<(frozen: boolean) => void>()
/**
 * Called when the scene enters a real pause (`true`, before that frame's effects step) and when it leaves it
 * (`false`). Effects with things in flight freeze them in place on `true` and let them go on on `false`.
 */
export function onFreezeChange(fn: (frozen: boolean) => void): () => void {
  freezeListeners.add(fn)
  return () => freezeListeners.delete(fn)
}

/** `now()` of the last frame before the current pause (what `ambientTime` returns while paused). */
export function pausedAt(): number {
  return frozenAt
}

/** `t` (seconds, `now()`) as an ambient time source sees it: held at the moment of the pause while paused. */
export function ambientTime(t: number): number {
  return frozen ? frozenAt : t
}

/** An effect that is still moving calls this each frame it has something left to animate. */
export function keepAnimating(): void {
  busy = true
}

/** Keep rendering for `ms` from now (and wake the loop when it is idle). */
export function requestFrames(ms: number = GRACE_MS): void {
  const until = performance.now() + ms
  if (until > graceUntil) graceUntil = until
  wakeFn?.()
}

/** Driver internals. */
export const frameDemandInternals = {
  setWake(fn: (() => void) | null): void {
    wakeFn = fn
  },
  /** Start of a frame: decides the ambient state for this frame. */
  beginFrame(running: boolean, exporting: boolean, nowSec: number): void {
    const was = frozen
    frozen = !running && !exporting
    if (!frozen) frozenAt = nowSec
    if (frozen !== was) for (const fn of freezeListeners) fn(frozen)
    // The first frame after an idle gap steps ambient phases by 0 instead of the clamped 0.1 s.
    woke = !exporting && nowSec - lastFrameAt > 0.12
    lastFrameAt = nowSec
  },
  /** End of a frame: was anything still moving (and clears the flag for the next one). */
  endFrame(): boolean {
    const b = busy
    busy = false
    return b
  },
  graceActive(): boolean {
    return performance.now() < graceUntil
  },
}
