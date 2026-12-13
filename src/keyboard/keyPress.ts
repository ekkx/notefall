// How far each key is down, as a pure function of the timeline clock `t` (no per-frame easing state), so the live view and the
// offline export draw the same keys.
//
// Two sources:
//  - the virtual hands, when they are shown: a key goes down as far as a finger pushes it (`handKeyPress`, filled by Hands.tsx);
//  - the song's notes, when they are not (`NoteKeyTracks`): a key starts down a little BEFORE its note sounds, as on a real piano
//    (the key travels before the hammer reaches the string), faster for louder notes, and is down at the note-on. The release
//    at the note-off is the key's usual quick rise.
// Live input has no future and presses at the event (Keyboard.tsx).
import { KEY_COUNT, MIDI_MAX, MIDI_MIN } from './layout'

/**
 * Lead: how long before its note-on a key starts going down. A grand action takes about 20-30 ms from the start of the key's
 * travel to the hammer reaching the string for very loud notes and 100-200 ms for very soft ones; the key's speed is roughly
 * proportional to the hammer's, so the time goes with 1 / velocity: LEAD_LOUD at the top velocity, doubling as the velocity
 * halves (mezzo-forte 64 = 50 ms, 40 = 80 ms), and capped at LEAD_MAX so the softest notes do not drift visibly early.
 */
export const LEAD_LOUD = 0.025
export const LEAD_MAX = 0.11
export function keyLeadSeconds(velocity127: number): number {
  const v = Math.min(127, Math.max(1, velocity127))
  return Math.min(LEAD_MAX, (LEAD_LOUD * 127) / v)
}

/** The key's quick rise at a note-off (the eased release it has always had): time constant, s. */
const RELEASE_TC = 0.022
/** A repeated key lets go for at least this long before it starts down again (the visible re-press), s. */
const LIFT = 0.04
/** A note's key stays down at least this long before it may be lifted for the next press, s. */
const HOLD_MIN = 0.02
/** Shortest travel, s (notes struck right after a release can only start down this close to their note-on). */
const RISE_MIN = 0.01

export type KeyNote = { midi: number; on: number; off: number; velocity: number }

/** Per key, per note in time order: where the key starts down, where it is down, where it lets go. */
type KeyTrack = { start: Float64Array; on: Float64Array; up: Float64Array }

export class NoteKeyTracks {
  private readonly keys: (KeyTrack | null)[] = new Array(KEY_COUNT).fill(null)

  /** `notes` on the timeline clock (the same ones the hands get: offset, speed map, trim and transpose applied), velocity 1..127. */
  constructor(notes: readonly KeyNote[]) {
    const per: KeyNote[][] = Array.from({ length: KEY_COUNT }, () => [])
    for (const n of notes) if (n.midi >= MIDI_MIN && n.midi <= MIDI_MAX) per[n.midi - MIDI_MIN].push(n)
    per.forEach((list, k) => {
      if (!list.length) return
      list.sort((a, b) => a.on - b.on)
      const m = list.length
      const start = new Float64Array(m), on = new Float64Array(m), up = new Float64Array(m)
      for (let i = 0; i < m; i++) {
        const n = list[i]
        on[i] = n.on
        up[i] = Math.max(n.on, n.off)
        let s = n.on - keyLeadSeconds(n.velocity)
        if (i > 0) {
          // The previous press lets go before this one starts, for at least LIFT: it is cut short when the notes are tight (but never
          // before it has been down for HOLD_MIN), and when even that leaves no room the new press starts later and travels faster.
          const cut = Math.max(on[i - 1] + HOLD_MIN, Math.min(up[i - 1], s - LIFT))
          up[i - 1] = Math.min(up[i - 1], cut)
          s = Math.max(s, up[i - 1] + LIFT)
        }
        start[i] = Math.min(s, n.on - RISE_MIN)
      }
      this.keys[k] = { start, on, up }
    })
  }

  get empty(): boolean {
    return this.keys.every((k) => !k)
  }

  /** Fills `out` (88, A0 = 0) with each key's press 0..1 at `t`. */
  fill(t: number, out: Float32Array): void {
    for (let k = 0; k < KEY_COUNT; k++) {
      const tr = this.keys[k]
      if (!tr) { out[k] = 0; continue }
      // the last note whose key has started down by t
      const s = tr.start
      let lo = 0, hi = s.length
      while (lo < hi) { const mid = (lo + hi) >> 1; if (s[mid] <= t) lo = mid + 1; else hi = mid }
      const i = lo - 1
      let p = 0
      if (i >= 0) p = level(tr, i, t)
      if (i >= 1) p = Math.max(p, level(tr, i - 1, t))
      out[k] = p
    }
  }
}

function level(tr: KeyTrack, i: number, t: number): number {
  const on = tr.on[i]
  if (t < on) {
    const u = Math.min(1, Math.max(0, (t - tr.start[i]) / Math.max(RISE_MIN, on - tr.start[i])))
    return u * u * (3 - 2 * u)
  }
  const up = tr.up[i]
  if (t <= up) return 1
  return Math.exp(-(t - up) / RELEASE_TC)
}

/**
 * The hands' side of it. `fill` is set by Hands.tsx while hands are shown (motion ready, meshes loaded, no hand video) and writes how far the fingers
 * press each key at `t` into `out`; it returns false when the hands are not shown, and the song's notes press the keys instead.
 */
export const handKeyPress: { fill: ((t: number, out: Float32Array) => boolean) | null } = { fill: null }
