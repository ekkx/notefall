/**
 * The picture behind the export's progress dialog. The WebGL canvas is hidden for the whole render (compositing every exported frame cost GPU time for
 * nothing, see `sceneExportMode.ts`), which left the page black and the export looking frozen. This lays a small 2D canvas over the same rect, under the
 * dialog's scrim, and draws a downscaled copy of the frame being exported into it about every `PREVIEW_INTERVAL_MS` of wall time (the first frame at once).
 * The copy happens in the same task as the render (the drawing buffer is only valid then) and only reads it, so the encoded frames are unchanged.
 */
const PREVIEW_INTERVAL_MS = 3000

export type ExportPreview = {
  /** Call right after the frame was rendered, in the same task. */
  frame: () => void
  remove: () => void
}

export function createExportPreview(src: HTMLCanvasElement): ExportPreview | null {
  if (typeof document === 'undefined') return null
  // dev builds: `window.__nfExportNoPreview = true` turns it off (A/B timing aid); `window.__nfPreviewStats` = copies + ms spent in drawImage
  if (import.meta.env.DEV && (window as unknown as Record<string, unknown>).__nfExportNoPreview) return null
  try {
    const r = src.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return null
    const dpr = window.devicePixelRatio || 1
    const wrap = document.createElement('div')
    wrap.setAttribute('aria-hidden', 'true')
    wrap.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;z-index:5;pointer-events:none;overflow:hidden`
    const cv = document.createElement('canvas')
    // the frame's aspect, fitted inside the rect at device pixels: the copy never needs more than what the screen can show
    const fit = Math.min((r.width * dpr) / src.width, (r.height * dpr) / src.height, 1)
    cv.width = Math.max(1, Math.round(src.width * fit))
    cv.height = Math.max(1, Math.round(src.height * fit))
    cv.style.cssText = 'width:100%;height:100%;display:block;object-fit:contain'
    const ctx = cv.getContext('2d', { alpha: false })
    if (!ctx) return null
    wrap.appendChild(cv)
    document.body.appendChild(wrap)
    let last = -Infinity
    return {
      frame: () => {
        const now = performance.now()
        if (now - last < PREVIEW_INTERVAL_MS) return
        last = now
        try {
          ctx.drawImage(src, 0, 0, cv.width, cv.height)
          if (import.meta.env.DEV) {
            const st = ((window as unknown as Record<string, { n: number; ms: number }>).__nfPreviewStats ??= { n: 0, ms: 0 })
            st.n++
            st.ms += performance.now() - now
          }
        } catch {
          /* a failed copy only leaves the previous picture */
        }
      },
      remove: () => wrap.remove(),
    }
  } catch {
    return null
  }
}
