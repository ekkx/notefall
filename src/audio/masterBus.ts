// The master output of an audio context: everything that sounds in the song goes into `input`
// (the piano after its own chain, the accompaniment after its volume), live and in an export:
//   input (master gain) -> limiter -> trim -> destination, with the level tap at the end.
// One bus per context, made on first use and kept as long as the context. It does not need a piano.
// UI sounds (count-in, export chime) go straight to the destination.

import { clampMasterGainDb, dbToGain } from './masterGain'
import { openLevelTap, type LevelTap } from './levelTap'

export type MasterBus = {
  readonly input: AudioNode
  /** The master gain in dB (`masterGain.ts`). */
  setGain(db: number): void
  /** Start reading the output level (after the limiter); close it when done. Realtime only. */
  openLevelTap(): LevelTap
}

/** Limiter threshold (dBFS). */
const LIMITER_THRESHOLD_DB = -3
/** Make-up gain the DynamicsCompressorNode adds by itself at this setting (measured). */
const LIMITER_MAKEUP_DB = 1.71

const buses = new WeakMap<BaseAudioContext, MasterBus>()

export function masterBus(context: BaseAudioContext): MasterBus {
  let bus = buses.get(context)
  if (!bus) buses.set(context, (bus = createMasterBus(context)))
  return bus
}

function createMasterBus(context: BaseAudioContext): MasterBus {
  const gain = context.createGain()
  // Safety limiter at the very end (realtime and offline alike): a loud chord
  // plus the reverb must not clip. Fast attack, high ratio, hard knee; the
  // node's built-in ~6 ms look-ahead catches the first transient. The spec's
  // automatic make-up gain lifts everything by `LIMITER_MAKEUP_DB`, which
  // `trim` takes back so the limiter is invisible below threshold.
  const limiter = context.createDynamicsCompressor()
  limiter.threshold.value = LIMITER_THRESHOLD_DB
  limiter.knee.value = 0
  limiter.ratio.value = 20
  limiter.attack.value = 0.003
  limiter.release.value = 0.12
  const trim = context.createGain()
  trim.gain.value = Math.pow(10, -LIMITER_MAKEUP_DB / 20)
  gain.connect(limiter)
  limiter.connect(trim)
  trim.connect(context.destination)

  const offline = typeof OfflineAudioContext !== 'undefined' && context instanceof OfflineAudioContext
  let gainSet = false
  return {
    input: gain,
    setGain(db) {
      const target = dbToGain(clampMasterGainDb(db))
      // Outright the first time and offline (a ramp from unity would be heard at the start); smoothed while playing.
      if (offline || !gainSet) {
        gainSet = true
        gain.gain.cancelScheduledValues(0)
        gain.gain.value = target
        return
      }
      const now = context.currentTime
      gain.gain.cancelScheduledValues(now)
      gain.gain.setTargetAtTime(target, now, 0.02)
    },
    openLevelTap() {
      return openLevelTap(context, trim, limiter)
    },
  }
}
