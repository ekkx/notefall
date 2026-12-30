import { useSyncExternalStore } from 'react'
import { trackOnce } from '../usage'
import { REAL } from './contactShading'
import { photorealInterrupted } from './keyboardLook'
import { isExporting, onExportingChange } from './previewQuality'

/**
 * The canvas can stop drawing at any time: the browser takes its WebGL context away (the graphics card's process ended, or stood still for too long), or
 * something in the scene throws. The rest of the app goes on, with everything that is not saved, and a new canvas is made. The photoreal look asks the most
 * of a card, so the new one draws the standard look until the user chooses photoreal again. When new canvases do not help either, the picture stays away and says so (`ui/PictureGuard.tsx`) until
 * the user asks for it again.
 */
type Life = { /** a new number = a new canvas */ canvas: number; gone: boolean }
let life: Life = { canvas: 0, gone: false }
const listeners = new Set<() => void>()
const set = (next: Life): void => {
  life = next
  listeners.forEach((f) => f())
}
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
export const useCanvasLife = (): Life => useSyncExternalStore(subscribe, () => life)

/** This many new canvases are made on the app's own account within `WITHIN` ms. */
const TRIES = 2
const WITHIN = 120_000
let failures: number[] = []
let stops = 0
/** How often the picture has stopped so far: an export that is being prepared looks whether it did meanwhile. */
export const pictureStops = (): number => stops

/** The canvas cannot draw any more. */
export function pictureFailed(): void {
  trackOnce('error_surfaced', { context: 'picture' })
  stops++
  if (isExporting()) {
    // (an export fails by itself when it finds the context gone, and gives the canvas back)
    const stop = onExportingChange((on) => {
      if (on) return
      stop()
      replaceCanvas()
    })
    return
  }
  replaceCanvas()
}

function replaceCanvas(): void {
  const now = performance.now()
  failures = [...failures.filter((t) => now - t < WITHIN), now]
  if (REAL) photorealInterrupted()
  set({ canvas: life.canvas + 1, gone: failures.length > TRIES })
}

/** The user asks for the picture again. */
export function showPictureAgain(): void {
  failures = []
  set({ canvas: life.canvas + 1, gone: false })
}
