/**
 * Soft pedal (una corda, CC67): an approximation, there are no una corda
 * recordings. On a grand the pedal shifts the action sideways so each hammer
 * strikes fewer of its strings: the note is quieter and duller. It acts on
 * the notes struck while it is down (a note already sounding is not changed),
 * so the depth is read once, at the note-on.
 *
 * Depth (0..1) = the pedal's CC67 value x the strength setting, so a half pedal
 * gives half the effect. At full depth the note is struck at 0.8 of its
 * velocity (a softer layer and a lower level: about -3 to -4 dB) and its highs
 * are rolled off by a low-pass (smplr's per-note `lpfCutoffHz`; the filter is
 * only created when a cutoff is given, so nothing is added with the pedal up).
 * The low-pass falls further the harder the note is struck, from 6 kHz for soft
 * notes to 1.5 kHz from about mezzo (shaped velocity 0.4) up (full depth): a harder note has more
 * highs to lose, and a flat 6 kHz left a mezzo melody sounding barely softer.
 * The same function serves live MIDI, song playback and the export.
 */
import type { ControlEvent } from '../midi/types'

export const SOFT_CC = 67
/** Velocity factor at full depth. */
const VELOCITY_AT_FULL = 0.8
/** Low-pass cutoff (Hz) at full depth for soft notes; between, it falls geometrically with the depth. */
const CUTOFF_AT_FULL = 6000
/** Tunable (measurement scripts): the full-depth cutoff for notes at `LOUD_FROM` and above. */
export const softPedalTuning = { loudCutoff: 1500, softUntil: 0.25, loudFrom: 0.4 }
const CUTOFF_OPEN = 20000
/** Below this depth the note is left alone. */
const MIN_DEPTH = 0.02

export type SoftNote = { velocityScale: number; cutoffHz?: number }

/** How a note of `velocity` (0..1, as played) struck with the soft pedal at `value` (0..1, CC67) sounds. */
export function softPedalNote(value: number, strength: number, velocity: number): SoftNote {
  const depth = Math.min(1, Math.max(0, value * strength))
  if (depth < MIN_DEPTH) return { velocityScale: 1 }
  const { softUntil, loudFrom } = softPedalTuning
  const u = Math.min(1, Math.max(0, (velocity - softUntil) / (loudFrom - softUntil)))
  const fullCutoff = CUTOFF_AT_FULL * Math.pow(softPedalTuning.loudCutoff / CUTOFF_AT_FULL, u * u * (3 - 2 * u))
  return {
    velocityScale: 1 - (1 - VELOCITY_AT_FULL) * depth,
    cutoffHz: CUTOFF_OPEN * Math.pow(fullCutoff / CUTOFF_OPEN, depth),
  }
}

const cache = new WeakMap<ControlEvent[], ControlEvent[]>()

/** The soft pedal's CC67 value (0..1) in force at `time` (MIDI-time): the last event at or before it. */
export function softValueAt(controls: ControlEvent[] | undefined, time: number): number {
  if (!controls || controls.length === 0) return 0
  let ev = cache.get(controls)
  if (!ev) {
    ev = controls.filter((c) => c.number === SOFT_CC).sort((a, b) => a.time - b.time)
    cache.set(controls, ev)
  }
  let lo = 0
  let hi = ev.length
  while (hi > lo) {
    const mid = (lo + hi) >> 1
    if (ev[mid].time <= time) lo = mid + 1
    else hi = mid
  }
  return lo > 0 ? ev[lo - 1].value : 0
}
