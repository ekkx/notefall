import { describe, expect, it, vi } from 'vitest'
import { audioEngine } from './engine'
import { pianoSampleNames } from './pianoDescriptor'

// Patches Web Audio's AudioParam when it is loaded.
vi.mock('./smoothRelease', () => ({ holdRelease: () => null }))

const v127 = (v: number) => Math.max(1, Math.min(127, Math.round(v * 127)))

/** A piano with the interface's units: velocity 0..1. */
function fakePiano() {
  const played: string[] = []
  const prefetched: string[][] = []
  return {
    played,
    prefetched,
    namesFor: (midi: number, velocity: number) => pianoSampleNames(midi, v127(velocity)),
    start: (midi: number, velocity: number) => {
      played.push(pianoSampleNames(midi, v127(velocity))[0])
      return () => {}
    },
    prefetch: (names: string[]) => void prefetched.push(names),
    store: { isKeepAll: () => true, estimateBytes: () => 1, pin: () => () => {} },
  }
}

describe('the samples decoded for the selection card', () => {
  it('start with the one the preview of the note plays, at any velocity', () => {
    vi.useFakeTimers()
    const piano = fakePiano()
    ;(audioEngine as unknown as { piano: unknown }).piano = piano
    for (const velocity of [0.05, 0.2, 0.4, 0.6, 0.8, 1]) {
      audioEngine.triggerPreview(60, velocity)
      audioEngine.setEditorFocus([{ midi: 60, velocity }])
    }
    expect(new Set(piano.played).size).toBeGreaterThan(3)
    expect(piano.prefetched.map((names) => names[0])).toEqual(piano.played)
    expect(new Set(piano.prefetched[0]).size).toBe(16)
    vi.useRealTimers()
  })
})
