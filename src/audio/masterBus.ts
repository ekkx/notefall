// The master output of an audio context: everything that sounds in the song goes through it, live and
// in an export. The master gain sits before each branch's limiter, so neither source pumps the other:
//   piano          -> gain -> limiter (-3 dB) -> trim ┐
//                                                     ├-> sum -> ceiling (`ceiling.ts`) -> destination
//   accompaniment  -> gain -> limiter (+1 dB) -> trim ┘
// Both limiters delay by the same ~6 ms; the ceiling adds none.
// One bus per context, made on first use and kept as long as the context. It does not need a piano.
// UI sounds (count-in, export chime) go straight to the destination.

import { CEILING_RANGE, ceilingCurve } from './ceiling'
import { clampMasterGainDb, dbToGain } from './masterGain'
import { openLevelTap, type LevelTap } from './levelTap'

export type MasterBus = {
  readonly piano: AudioNode
  readonly accompaniment: AudioNode
  /** The master gain in dB (`masterGain.ts`). */
  setGain(db: number): void
  /** Start reading the output level; close it when done. Realtime only. */
  openLevelTap(): LevelTap
}

/** The piano's limiter threshold (dBFS): a loud chord plus the reverb must not clip. */
const PIANO_THRESHOLD_DB = -3
/** Make-up gain the DynamicsCompressorNode adds by itself at that threshold (measured). */
const PIANO_MAKEUP_DB = 1.71
/**
 * The accompaniment's limiter starts this far above full scale, so a mastered file passes as it is and
 * the limiter works only on a boosted one. The node's threshold stops at 0 dB (where it adds no make-up
 * gain), so the signal is lowered by this much before it and raised again after it.
 */
const ACCOMPANIMENT_THRESHOLD_DB = 1

const buses = new WeakMap<BaseAudioContext, MasterBus>()

export function masterBus(context: BaseAudioContext): MasterBus {
  let bus = buses.get(context)
  if (!bus) buses.set(context, (bus = createMasterBus(context)))
  return bus
}

function createMasterBus(context: BaseAudioContext): MasterBus {
  // The ceiling's input is scaled down to the curve's range; this node is also where the sum is read.
  const sum = context.createGain()
  sum.gain.value = 1 / CEILING_RANGE
  const shaper = context.createWaveShaper()
  shaper.curve = ceilingCurve()
  sum.connect(shaper)
  shaper.connect(context.destination)

  /** input (gain) -> limiter -> trim -> sum. `pad` is what the input takes off and the trim gives back. */
  const branch = (thresholdDb: number, pad: number, trimGain: number) => {
    const input = context.createGain()
    input.gain.value = pad
    const limiter = context.createDynamicsCompressor()
    limiter.threshold.value = thresholdDb
    limiter.knee.value = 0
    limiter.ratio.value = 20
    limiter.attack.value = 0.003
    limiter.release.value = 0.12
    const trim = context.createGain()
    trim.gain.value = trimGain
    input.connect(limiter)
    limiter.connect(trim)
    trim.connect(sum)
    return { input, pad, limiter, output: trim }
  }
  // The trim takes back the make-up gain, so the limiter is invisible below threshold.
  const piano = branch(PIANO_THRESHOLD_DB, 1, dbToGain(-PIANO_MAKEUP_DB))
  const pad = dbToGain(-ACCOMPANIMENT_THRESHOLD_DB)
  const accompaniment = branch(0, pad, 1 / pad)

  const offline = typeof OfflineAudioContext !== 'undefined' && context instanceof OfflineAudioContext
  let gainSet = false
  return {
    piano: piano.input,
    accompaniment: accompaniment.input,
    setGain(db) {
      const gain = dbToGain(clampMasterGainDb(db))
      // Outright the first time and offline (a ramp from unity would be heard at the start); smoothed while playing.
      const outright = offline || !gainSet
      gainSet = true
      const now = context.currentTime
      for (const b of [piano, accompaniment]) {
        const param = b.input.gain
        if (outright) {
          param.cancelScheduledValues(0)
          param.value = gain * b.pad
        } else {
          param.cancelScheduledValues(now)
          param.setTargetAtTime(gain * b.pad, now, 0.02)
        }
      }
    },
    openLevelTap() {
      return openLevelTap(context, { piano, accompaniment, sum, sumScale: CEILING_RANGE })
    },
  }
}
