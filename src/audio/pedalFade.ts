import type { PedalEvent } from '../midi/types'
import { dampTc, liftAt, pedalLift, SILENT_TCS } from './pedalDepth'
import type { HeldVoice } from './smoothRelease'

/**
 * A voice that has faded this many time constants (e^-2.5 = -22 dB) when the pedal comes back is not caught: it would
 * hardly be heard, and what is left of older harmonies would pile up over the pedal changes.
 */
const CATCH_TCS = 2.5
/** Seconds the level needs to settle after a catch (`HeldVoice.hold`); a half pedal's fade starts then. */
const CATCH_SETTLED_SEC = 0.02

/**
 * A voice whose key is up, as the pedal moves: held or fading at the depth's rate (`pedalDepth.ts`), fading at the
 * release's under the dampers, and caught at the level it has reached when the pedal returns before it is silent, as a
 * string damped for a moment rings on more quietly. (Real strings lose about what the default release does: 1, 4, 8 and
 * 15 dB in 10, 40, 80 and 150 ms.) The live engine and the export both drive it.
 *
 * `at` is when a move happened, `when` when the audio thread is told to follow. They differ live, where a move is seen
 * up to a tick late: how much a voice has lost is worked out from `at`, so it is the same live and exported, also for a
 * lift and a press within one tick. All times in seconds, each on one clock throughout.
 */
export class PedalFade {
  /** Damper lift the voice is fading at; 0 = under the dampers. */
  lift: number
  /** Time constants faded so far. */
  private faded = 0
  /** Under the dampers: when the release is over. */
  private endsAt = Number.POSITIVE_INFINITY

  constructor(private readonly voice: HeldVoice, private at: number, when: number, lift: number, release: number) {
    this.lift = lift
    if (lift > 0) voice.decay(when, dampTc(lift, release / 5))
    else this.release(at, when, release)
  }

  /** The pedal is at `lift` from `at` on. False = the voice needs nothing more (it is over, or left to fade out). */
  move(at: number, when: number, lift: number, release: number, struckAgain = false): boolean {
    if (at >= this.endsAt) return false
    const fading = dampTc(this.lift, release / 5)
    const silentAt = this.at + (SILENT_TCS - this.faded) * fading
    if (this.lift > 0 && at >= silentAt) {
      this.voice.end(when - (at - silentAt))
      return false
    }
    this.faded += Math.max(0, at - this.at) / fading
    this.at = at
    if (lift === this.lift) return true
    if (lift <= 0) {
      this.lift = lift
      this.release(at, when, release)
      return true
    }
    const tc = dampTc(lift, release / 5)
    if (this.lift > 0) this.voice.decay(when, tc)
    else {
      // The key's new note has taken the string over.
      if (struckAgain || this.faded >= CATCH_TCS) return false
      this.voice.hold(when, Math.exp(-this.faded))
      if (lift < 1) this.voice.decay(when + CATCH_SETTLED_SEC, tc)
      this.endsAt = Number.POSITIVE_INFINITY
    }
    this.lift = lift
    return true
  }

  private release(at: number, when: number, release: number): void {
    this.voice.decay(when, release / 5)
    this.voice.end(when + release)
    this.endsAt = at + release
  }

  /** Lets go of the voice for good, like a plain key release (stop, seek). */
  letGo(when: number, release: number): void {
    if (this.lift > 0) this.release(this.at, when, release)
  }
}

/**
 * The pedal at a key-up: its lift, the next event, and whether it comes down before a voice released there would be
 * over. Without that the voice is an ordinary release, which costs nothing to follow. `span` = seconds of sound between
 * two of the song's times.
 */
export function pedalAtKeyUp(
  pedals: PedalEvent[],
  time: number,
  release: number,
  span: (from: number, to: number) => number,
): { lift: number; next: number; returns: boolean } {
  const { lift, next } = liftAt(pedals, time)
  let i = next
  while (i < pedals.length && pedalLift(pedals[i].value) <= 0) i++
  return { lift, next, returns: i < pedals.length && span(time, pedals[i].time) < release }
}
