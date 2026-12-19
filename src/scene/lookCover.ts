import { getR3FState } from './exportBridge'

/**
 * The still shown while the canvas is remade for another keyboard look: the last frame, copied into a 2D canvas laid over the drawing buffer in the
 * same task as a render (so the copy is valid), until the new canvas has drawn a few frames; then it fades out. `keyboardLook.ts` calls `coverLookChange`
 * before every change of what is drawn, whichever route led there (the chips, Reset, undo / redo, opening a project, a shader failure), so no black frame is shown.
 */
let cover: HTMLDivElement | null = null

export function removeLookCover(fade: boolean): void {
  const c = cover
  cover = null
  if (!c) return
  if (!fade) return void c.remove()
  c.style.transition = 'opacity 180ms ease-out'
  c.style.opacity = '0'
  window.setTimeout(() => c.remove(), 220)
}

/** Draws one frame and copies it into a 2D canvas laid over the canvas element. Null when there is no scene (nothing to cover). */
function makeCover(): HTMLDivElement | null {
  if (typeof document === 'undefined') return null
  const st = getR3FState()
  const src = st?.gl.domElement
  if (!st || !src || src.width === 0) return null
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
    div.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;z-index:5;pointer-events:none`
    div.appendChild(copy)
    document.body.appendChild(div)
    return div
  } catch {
    return null
  }
}

/** Resolves once a renderer other than `oldGl` has drawn `frames` frames (or after `timeoutMs`). */
export function newCanvasDrawn(oldGl: unknown, frames: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const t0 = performance.now()
    const tick = () => {
      const st = getR3FState()
      if (st && st.gl !== oldGl && st.gl.info.render.frame >= frames) return resolve(true)
      if (performance.now() - t0 > timeoutMs) return resolve(false)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

/** Covers the canvas that is about to be replaced; removes the cover (fading) once the new one has drawn. Safe with no scene. */
export function coverLookChange(): void {
  removeLookCover(false)
  const oldGl = getR3FState()?.gl
  const mine = makeCover()
  if (!mine) return
  cover = mine
  void newCanvasDrawn(oldGl, 2, 3000).then(() => { if (cover === mine) removeLookCover(true) })
}
