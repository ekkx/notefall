import { beforeEach, expect, it, vi } from 'vitest'

const looks = vi.hoisted(() => ({ REAL: false, failed: vi.fn() }))
vi.mock('./contactShading', () => ({ get REAL() { return looks.REAL } }))
vi.mock('./previewQuality', () => {
  const heard = new Set<(on: boolean) => void>()
  let on = false
  return {
    isExporting: () => on,
    setExporting: (v: boolean) => { on = v; heard.forEach((f) => f(v)) },
    onExportingChange: (f: (on: boolean) => void) => { heard.add(f); return () => heard.delete(f) },
  }
})
vi.mock('./keyboardLook', () => ({ photorealInterrupted: looks.failed }))
vi.mock('react', () => ({ useSyncExternalStore: (_: unknown, get: () => unknown) => get() }))
import { pictureFailed, pictureStops, showPictureAgain, useCanvasLife } from './canvasLife'
import { setExporting } from './previewQuality'

beforeEach(() => {
  looks.REAL = false
  looks.failed.mockClear()
  showPictureAgain()
})

it('a canvas that cannot draw is replaced, and after two that did not help the picture stays away until it is asked for', () => {
  const first = useCanvasLife().canvas
  pictureFailed()
  pictureFailed()
  expect(useCanvasLife()).toEqual({ canvas: first + 2, gone: false })
  pictureFailed()
  expect(useCanvasLife().gone).toBe(true)
  showPictureAgain()
  expect(useCanvasLife()).toEqual({ canvas: first + 4, gone: false })
})

it('the photoreal look is given up, the standard one is not', () => {
  pictureFailed()
  expect(looks.failed).not.toHaveBeenCalled()
  looks.REAL = true
  pictureFailed()
  expect(looks.failed).toHaveBeenCalledOnce()
})

it('an export keeps its canvas until it has ended', () => {
  const before = useCanvasLife().canvas, stops = pictureStops()
  setExporting(true)
  pictureFailed()
  expect(useCanvasLife().canvas).toBe(before)
  setExporting(false)
  expect([useCanvasLife().canvas, pictureStops()]).toEqual([before + 1, stops + 1])
})
