import * as THREE from 'three'
import type { RootState } from '@react-three/fiber'
import { enterBloomExport } from '../scene/bloomSource'
import { fullPreviewDpr, setExporting } from '../scene/previewQuality'
import { createExportPreview, type ExportPreview } from './exportPreview'
import { runExportEndHooks } from '../scene/exportBridge'

/**
 * Put the live R3F scene into offline-export mode and return `restore`
 * (best-effort, never throws, so it is safe to call from a `finally`
 * block) and `ensureSize` (call before every frame).
 *
 * - Resizes the drawing buffer to the export resolution (`false` keeps
 *   CSS unchanged so the visible canvas doesn't reflow), pins the pixel
 *   ratio to 1 and fixes the camera aspect. With Bloom on, the composer's
 *   buffers too (`enterBloomExport`). The window can still be resized
 *   during a render and R3F then resizes all of this: `ensureSize` puts
 *   the export size back. Targets that only follow the drawing buffer are
 *   handed back through `runExportEndHooks`.
 * - Switches to `frameloop="never"` so the exporter drives every frame
 *   via `advance()`.
 * - **Disarms `THREE.Clock`**: stop it + `autoStart=false` + zero
 *   `elapsedTime`/`oldTime`. Without this, R3F's `getDelta()` (called
 *   unconditionally before the `frameloop="never"` override) accumulates
 *   wall-clock seconds into `elapsedTime`. The override's
 *   `delta = timestamp - elapsedTime` then drifts with units mismatched
 *   against the virtual timeline and eventually goes negative — sending
 *   Keyboard's exp-decay glow into NaN/Infinity. With autoStart off,
 *   getDelta returns 0 and the override owns the timeline.
 * - Hides the canvas (`visibility: hidden`) while the render runs: the page would otherwise composite every exported
 *   frame behind the progress dialog for nothing (measured 3-4 ms of GPU time per 1080p frame); the drawing buffer is unaffected.
 * - Shows a small 2D copy of the frame being exported behind the dialog meanwhile (`exportPreview.ts`; `previewFrame()` after each render).
 * - Drops frames already queued by `invalidate()` (see the comment at the assignment).
 */
export function enterSceneExportMode(
  r3f: RootState,
  width: number,
  height: number,
): { restore: () => void; ensureSize: () => void; previewFrame: () => void } {
  const { gl, camera, clock } = r3f

  const prevSize = new THREE.Vector2()
  gl.getSize(prevSize)
  const prevPixelRatio = gl.getPixelRatio()
  const prevStoreSize = r3f.get().size
  let bloom: ReturnType<typeof enterBloomExport> | null = null
  const prevFrameloop = r3f.frameloop
  const perspective = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true
    ? (camera as THREE.PerspectiveCamera)
    : null
  const prevAspect = perspective?.aspect ?? 1

  const prevClockAutoStart = clock.autoStart
  const prevClockRunning = clock.running
  const prevClockElapsed = clock.elapsedTime
  const prevClockOldTime = clock.oldTime

  const prevVisibility = gl.domElement.style.visibility
  let preview: ExportPreview | null = null

  const applySize = () => {
    gl.setSize(width, height, false)
    gl.setPixelRatio(1)
    if (perspective) {
      perspective.aspect = width / height
      perspective.updateProjectionMatrix()
    }
  }

  const restore = () => {
    setExporting(false)
    preview?.remove()
    preview = null
    gl.domElement.style.visibility = prevVisibility
    try {
      // If the window was resized during the render, go back to R3F's current size, not the one from before.
      const { size, viewport } = r3f.get()
      const resized = size.width !== prevStoreSize.width || size.height !== prevStoreSize.height
      const w = resized ? size.width : prevSize.x
      const h = resized ? size.height : prevSize.y
      if (perspective) {
        perspective.aspect = resized ? w / h : prevAspect
        perspective.updateProjectionMatrix()
      }
      gl.setPixelRatio(resized ? viewport.dpr : prevPixelRatio)
      gl.setSize(w, h, false)
      bloom?.restore(w, h)
      runExportEndHooks()
      clock.elapsedTime = prevClockElapsed
      clock.oldTime = prevClockOldTime
      clock.autoStart = prevClockAutoStart
      if (prevClockRunning) {
        clock.oldTime = performance.now()
        clock.running = true
      }
      r3f.set({ frameloop: prevFrameloop })
      r3f.invalidate()
    } catch {
      /* ignore */
    }
  }

  try {
    setExporting(true)
    // dev builds: `window.__nfExportShowCanvas = true` keeps the canvas shown (A/B timing aid)
    if (!(import.meta.env.DEV && (window as unknown as Record<string, unknown>).__nfExportShowCanvas)) gl.domElement.style.visibility = 'hidden'
    clock.stop()
    clock.autoStart = false
    clock.elapsedTime = 0
    clock.oldTime = 0

    applySize()
    // (after the resize: the copy takes the export frame's aspect; the canvas's CSS rect is unchanged by it)
    if (gl.domElement.style.visibility === 'hidden') preview = createExportPreview(gl.domElement)
    bloom = enterBloomExport(
      width,
      height,
      Math.abs(prevPixelRatio - fullPreviewDpr()) > 1e-6 ? { cssWidth: prevSize.x, cssHeight: prevSize.y, fullDpr: fullPreviewDpr() } : undefined,
    )
    r3f.set({ frameloop: 'never' })
    // A frame invalidated before this point (video texture, preview ticker) is still queued, and R3F's rAF loop
    // would run it in 'never' mode with the rAF timestamp as the clock: elapsedTime jumps to ~1e4 s, the next
    // advance(t) then gets a huge negative delta, and Keyboard's exp-decay glow turns NaN (keys black for the whole
    // render). It showed up as a load-dependent flake once the hand video added invalidations. Drop the queue.
    r3f.internal.frames = 0
  } catch (e) {
    restore()
    throw e
  }

  const ensureSize = () => {
    if (gl.domElement.width !== width || gl.domElement.height !== height) applySize()
    bloom?.ensure()
  }

  return { restore, ensureSize, previewFrame: () => preview?.frame() }
}
