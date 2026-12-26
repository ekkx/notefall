// The audio-to-MIDI conversion that is running, if any: what the progress modal shows, and what stands aside meanwhile.
import { create } from 'zustand'
import type { ExportProgressState } from '../ui/ExportProgressModal'

export const useConversionJob = create<{
  progress: ExportProgressState
  cancel: () => void
}>(() => ({ progress: null, cancel: () => {} }))

export const isConverting = () => useConversionJob.getState().progress !== null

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
