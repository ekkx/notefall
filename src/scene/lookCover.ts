import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { handsSettled } from '../hands/handsStatus'
import { getR3FState } from './exportBridge'
import { contextEpoch } from './glEpoch'
import { PROGRESS_SHOW_MS } from '../ui/kit/timing'
import { LookCoverRing } from './LookCoverRing'
import { beginSwitch, clearSwitch, finishSwitch, reportPhase, type SwitchPhase } from './lookProgress'
import { photorealLoaded } from './photorealHost'
import { BUILD_MOST_MS } from './programs'

/**
 * The still shown while the canvas is remade for another keyboard look: the last frame, copied into a 2D canvas laid over the drawing buffer in the
 * same task as a render (so the copy is valid), until the new canvas has drawn a few frames; then it fades out. `keyboardLook.ts` calls `coverLookChange`
 * before every change of what is drawn, whichever route led there (the chips, Reset, undo / redo, opening a project, a shader failure), so no black frame is shown.
 *
 * A switch that takes longer than `PROGRESS_SHOW_MS` (the slow one is standard -> photoreal: the code, the programs, the key table) also shows what is
 * happening without words: the still blurs and dims, and a ring in the middle fills with the switch's real progress (`lookProgress.ts`). A fast one shows
 * nothing more than the still.
 */
/** The longest a photoreal canvas can take to its first frames (ms): its programs' limit (`BUILD_MOST_MS`) and the rest of its warm-up. */
export const NEW_CANVAS_MOST_MS = BUILD_MOST_MS + 10_000
/** The cover stays this much longer at most (ms) for the hands. */
const HANDS_MOST_MS = 1500
let cover: HTMLDivElement | null = null
let ringRoot: Root | null = null
let showTimer = 0
let ringShown = false

const reducedMotion = (): boolean => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

export function removeLookCover(fade: boolean): void {
  const c = cover
  cover = null
  window.clearTimeout(showTimer)
  const root = ringRoot
  ringRoot = null
  ringShown = false
  // (the progress stays readable while the cover fades, so the full ring does not drop to empty; a newer cover has its own run by then)
  const drop = () => { c?.remove(); root?.unmount(); if (!cover) clearSwitch() }
  if (!c) return drop()
  if (!fade) return drop()
  c.style.transition = 'opacity 180ms ease-out'
  c.style.opacity = '0'
  window.setTimeout(drop, 220)
}

/** After the shared delay: the still blurs and dims (a fade, the scale only where motion is welcome) and the ring comes in. */
function showRing(mine: HTMLDivElement): void {
  if (cover !== mine) return
  const still = mine.firstElementChild as HTMLElement
  const still_t = reducedMotion() ? 'filter 240ms var(--ease-out)' : 'filter 240ms var(--ease-out), transform 240ms var(--ease-out)'
  still.style.transition = still_t
  // (a slight scale so the blurred edge does not show; kept in reduced motion too, it is a state and not a movement there)
  still.style.filter = 'blur(6px) brightness(0.6)'
  still.style.transform = 'scale(1.03)'
  const host = document.createElement('div')
  host.style.cssText = 'position:absolute;inset:0'
  mine.appendChild(host)
  ringRoot = createRoot(host)
  ringRoot.render(createElement(LookCoverRing))
  ringShown = true
}

/** Draws one frame and copies it into a 2D canvas laid over the canvas element. Null when there is no picture to cover: no scene, or a canvas that lost its context (given back, it is empty, and a frame would build every program again). */
function makeCover(): HTMLDivElement | null {
  if (typeof document === 'undefined') return null
  const st = getR3FState()
  const src = st?.gl.domElement
  if (!st || !src || src.width === 0 || contextEpoch(st.gl) > 0) return null
  try {
    st.advance(performance.now() / 1000, true)
    const r = src.getBoundingClientRect()
    const copy = document.createElement('canvas')
    // half size is enough under a fade, and a copy of a 3200 px buffer is not cheap
    const k = Math.min(1, 1600 / src.width)
    copy.width = Math.max(1, Math.round(src.width * k))
    copy.height = Math.max(1, Math.round(src.height * k))
    copy.getContext('2d')?.drawImage(src, 0, 0, copy.width, copy.height)
    copy.style.cssText = 'width:100%;height:100%;display:block'
    const div = document.createElement('div')
    div.setAttribute('aria-hidden', 'true')
    div.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;z-index:5;pointer-events:none;overflow:hidden`
    div.appendChild(copy)
    document.body.appendChild(div)
    return div
  } catch {
    return null
  }
}

/**
 * Resolves once a renderer other than `oldGl` has drawn `frames` frames (or after `timeoutMs`). Frames count from when the loop runs: the photoreal
 * canvas holds it while its programs are built (`PhotoWarmup`, `frameloop` 'never') and the renderer's own counter also counts the warm-up's draws, so
 * counting those would end the switch while the canvas still shows nothing. A canvas that never held (the standard look, an idle one) counts as before.
 */
export function newCanvasDrawn(oldGl: unknown, frames: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const t0 = performance.now()
    // `held`: the canvas was seen holding its loop (a photoreal canvas warming up); its frames then count from the release, else from the renderer's own count
    let held = false
    let base: number | null = null
    const tick = () => {
      const st = getR3FState()
      // (the canvas before is still the one known here until the new one has mounted)
      if (st && st.gl !== oldGl && st.gl.domElement.isConnected) {
        if (st.frameloop === 'never') held = true
        else {
          const n = st.gl.info.render.frame
          if (!held) base = 0
          base ??= n
          reportPhase('frames', (n - base) / frames)
          if (n - base >= frames) return resolve(true)
        }
      }
      if (performance.now() - t0 > timeoutMs) return resolve(false)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

/**
 * Covers the canvas that is about to be replaced; removes the cover (fading) once the new one has drawn. Safe with no scene (returns whether a cover was put up). `toReal`: the look being
 * switched to is photoreal, whose switch has the phases the ring counts (the code is one of them only while it is not loaded yet).
 */
export function coverLookChange(toReal = false): boolean {
  const before = getR3FState()
  // (a canvas that still holds its first frames is given up: it has shown nothing, and drawing with it would wait for its programs. The still over it stays for the next one)
  if (before?.frameloop === 'never') return cover !== null
  removeLookCover(false)
  const oldGl = before?.gl
  const mine = makeCover()
  if (!mine) return false
  cover = mine
  const phases: SwitchPhase[] = toReal ? ['models', 'bake', 'programs', 'frames'] : ['frames']
  if (toReal && !photorealLoaded()) phases.unshift('chunk')
  beginSwitch(phases)
  showTimer = window.setTimeout(() => showRing(mine), PROGRESS_SHOW_MS)
  void newCanvasDrawn(oldGl, 2, toReal ? NEW_CANVAS_MOST_MS : 3000).then(async () => {
    // (hands that are nearly there come with the picture; others follow when they are made)
    await Promise.race([handsSettled(), new Promise((r) => window.setTimeout(r, HANDS_MOST_MS))])
    if (cover !== mine) return
    finishSwitch()
    // (a ring that is on screen is seen full for a moment before the cover goes)
    if (ringShown) window.setTimeout(() => { if (cover === mine) removeLookCover(true) }, 140)
    else removeLookCover(true)
  })
  return true
}
