// The audio-to-MIDI conversion that is running, if any: what the loading island shows. One at a time, and not while an
// export runs (which has the renderer and the GPU to itself).
import { create } from 'zustand'

export const useConversionJob = create<{
  /** 0..1 while converting, null otherwise. */
  progress: number | null
  cancel: () => void
  /** An export is being set up or rendered (`ui/Toolbar.tsx`). */
  exporting: boolean
  /** Saves under way: the converted song does not land during one. */
  saving: number
}>(() => ({ progress: null, cancel: () => {}, exporting: false, saving: 0 }))

export async function whileSaving<T>(save: () => Promise<T>): Promise<T> {
  useConversionJob.setState((s) => ({ saving: s.saving + 1 }))
  try {
    return await save()
  } finally {
    useConversionJob.setState((s) => ({ saving: s.saving - 1 }))
  }
}

export const isConverting = () => useConversionJob.getState().progress !== null

/** For disabling the entries that would start a conversion. */
export const useConversionBlocked = () => useConversionJob((s) => s.progress !== null || s.exporting)

/** The least the bar may run ahead of the last report toward the next one. */
const MIN_AHEAD = 0.04
const CREEP_TAU_SECONDS = 5
const TICK_MS = 100

/**
 * The bar says nothing in words, so it must not stand still while a step has nothing to report (opening the networks, a
 * first segment on the GPU): between reports it moves toward, never to, where the next one is expected (as much again
 * as the last step), and never back.
 */
export function createSteadyProgress(show: (shown: number) => void) {
  let real = 0
  let shown = 0
  let ahead = MIN_AHEAD
  const timer = setInterval(() => {
    const ceiling = Math.min(0.99, real + ahead)
    if (ceiling <= shown) return
    shown += (ceiling - shown) * (1 - Math.exp(-TICK_MS / 1000 / CREEP_TAU_SECONDS))
    show(shown)
  }, TICK_MS)
  return {
    report(value: number): void {
      if (value > real) {
        ahead = Math.max(MIN_AHEAD, value - real)
        real = value
      }
      shown = Math.max(shown, real)
      show(shown)
    },
    stop: () => clearInterval(timer),
  }
}
