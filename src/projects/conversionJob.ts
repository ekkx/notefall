// The audio-to-MIDI conversion that is running, if any: what the progress modal shows, and what stands aside meanwhile.
import { create } from 'zustand'
import type { ExportProgressState } from '../ui/ExportProgressModal'

export const useConversionJob = create<{
  progress: ExportProgressState
  cancel: () => void
}>(() => ({ progress: null, cancel: () => {} }))

export const isConverting = () => useConversionJob.getState().progress !== null
