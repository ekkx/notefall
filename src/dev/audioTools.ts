// Dev-only audio checks (loaded by dev/boot.ts, never part of a production bundle).
import type { AudioEngine } from '../audio/engine'
import { DecodePriority } from '../audio/sampleStore'
import { NOTE_SAMPLE_NAMES } from '../audio/pianoDescriptor'

/**
 * For every key and velocity, the sample `pianoSampleNames` predicts is the one smplr actually asks the store for.
 * Needs the piano loaded; plays 88 x 127 stopped-at-once voices, so mute first. Returns the number of mismatches
 * (0 = the mapping is exact).
 */
export async function verifySampleMapping(engine: AudioEngine): Promise<{ checked: number; mismatches: number }> {
  const piano = (engine as unknown as { piano: import('../audio/sampler').PianoInstrument | null }).piano
  if (!piano) throw new Error('piano not loaded')
  const store = piano.store
  const prevGet = store.get.bind(store)
  let asked = ''
  store.get = (name: string) => {
    asked = name
    return prevGet(name)
  }
  let mismatches = 0
  let checked = 0
  try {
    store.setKeepAll(true)
    await store.ensure(NOTE_SAMPLE_NAMES, DecodePriority.Background)
    for (let m = 21; m <= 108; m++) {
      for (let v = 1; v <= 127; v++) {
        asked = ''
        const stop = piano.start(m, v / 127, undefined, `verify${m}-${v}`, undefined, 'other')
        stop(0)
        checked++
        if (asked !== piano.namesFor(m, v / 127)[0]) mismatches++
      }
    }
  } finally {
    store.get = prevGet
    piano.stopAll()
    store.setKeepAll(engine.isMidiConnected())
  }
  return { checked, mismatches }
}
