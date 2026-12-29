// How far the drawn fingers push each key down: plain geometry of a pose against the keyboard, so keys and fingers never come apart.
import { KEYBOARD_LAYOUT, KEYBOARD_Y, MIDI_MIN, WHITE_KEY_LENGTH, WHITE_KEY_WIDTH } from '../keyboard/layout'
import { MODEL_BLACK_TOP_Z, MODEL_HINGE_Y } from '../keyboard/modelLayout'
import { modelPressAngle } from '../keyboard/modelKeys'
import { FINGER_R, TIP_TAPER } from './handDims'
import type { HandPoses } from './types'

/** A note as a finger holds it: key 0 to 87, seconds on the timeline clock. */
export type HeldNote = { key: number; on: number; off: number }
/** Per hand (left, right) and finger (thumb first) its notes, by time. */
export type FingerNotes = HeldNote[][][]

export function fingerNotes(notes: readonly { midi: number; on: number; off: number }[], hand: ArrayLike<number>, finger: ArrayLike<number>): FingerNotes {
  const out: FingerNotes = [0, 1].map(() => Array.from({ length: 5 }, () => []))
  notes.forEach((n, i) => {
    if (hand[i] >= 0 && finger[i] >= 1) out[hand[i]][finger[i] - 1].push({ key: n.midi - MIDI_MIN, on: n.on, off: n.off })
  })
  for (const f of out.flat()) f.sort((a, b) => a.on - b.on)
  return out
}

/** Depth into a key that does not move it yet (wu): a finger resting on it. */
const REST = 0.015
/** How far beside its key a finger still counts as on it (wu). */
const BESIDE = 0.03
/** A finger this far off the key of its note no longer holds it down (wu); between touching and this it does so in part. */
const REACH = 0.03
/** A held key is all the way down this long after its note began, and let go of within the same time after its end (s). */
const FULL_AFTER = 0.04

const KEYS = KEYBOARD_LAYOUT.keys
const BLACKS = KEYS.filter((k) => k.isBlack)
const WHITES = KEYS.filter((k) => !k.isBlack)
const LEFT = WHITES[0].x - WHITE_KEY_WIDTH / 2

/** Is (x, y) over key `k`, or no further than `room` beside it? y from the front edge. */
function over(k: (typeof KEYS)[number], x: number, y: number, room: number): boolean {
  return Math.abs(x - k.x) <= k.width / 2 + room && Math.abs(y - k.yLocal) <= k.length / 2 + room
}
function keyUnder(x: number, y: number): (typeof KEYS)[number] | null {
  if (y < 0 || y > WHITE_KEY_LENGTH) return null
  let lo = 0, hi = BLACKS.length
  while (lo < hi) { const m = (lo + hi) >> 1; if (BLACKS[m].x < x) lo = m + 1; else hi = m }
  for (const k of [BLACKS[lo - 1], BLACKS[lo]]) if (k && over(k, x, y, 0)) return k
  return WHITES[Math.floor((x - LEFT) / WHITE_KEY_WIDTH)] ?? null
}

/** The note finger `list` holds or has just let go of at `t` (the last begun, when two overlap). */
function heldAt(list: HeldNote[], t: number): HeldNote | null {
  let lo = 0, hi = list.length
  while (lo < hi) { const m = (lo + hi) >> 1; if (list[m].on <= t) lo = m + 1; else hi = m }
  let left: HeldNote | null = null
  for (let i = lo - 1; i >= Math.max(0, lo - 4); i--) {
    if (t < list[i].off) return list[i]
    if (!left && t < list[i].off + FULL_AFTER) left = list[i]
  }
  return left
}

/** Fills `out` (88) with 0 (up) to 1 (down) for the poses drawn at `t`. */
export function pushedKeys(poses: HandPoses, notes: FingerNotes, t: number, out: Float32Array): Float32Array {
  out.fill(0)
  for (const h of [0, 1] as const) {
    const pose = h ? poses.R : poses.L
    if (!pose) continue
    for (let f = 0; f < 5; f++) {
      const joints = pose.fingers[f]
      const held = heldAt(notes[h][f], t)
      const own = held && KEYS[held.key]
      let onOwn = 0
      for (let b = f ? 0 : 1; b < 3; b++) {
        const [p, q] = [joints[b], joints[b + 1]]
        const length = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2])
        const r = FINGER_R[f] * (1 - ((1 - TIP_TAPER) * (b + 0.5)) / 3)
        for (let i = 0; i <= 5; i++) {
          const u = i / 5
          const x = p[0] + (q[0] - p[0]) * u, y = p[1] + (q[1] - p[1]) * u - KEYBOARD_Y, z = p[2] + (q[2] - p[2]) * u
          const end = (1 - u) * length // the last bone ends round
          const below = b === 2 && end < r ? Math.sqrt(Math.max(0, 2 * r * end - end * end)) : r
          const k = own && over(own, x, y, BESIDE) ? own : keyUnder(x, y)
          if (!k) continue
          const deep = (k.isBlack ? MODEL_BLACK_TOP_Z : 0) - (z - below) - REST
          if (k === own) onOwn = Math.max(onOwn, Math.min(1, 1 + deep / REACH))
          if (deep <= 0) continue
          const travel = modelPressAngle(k.isBlack) * Math.max(0, MODEL_HINGE_Y - y)
          const push = deep < REST ? (deep * deep) / (2 * REST) : deep - 0.5 * REST // (starts softly)
          const down = Math.min(1, push / Math.max(1e-6, travel - 1.5 * REST))
          const at = k.midi - MIDI_MIN
          if (down > out[at]) out[at] = down
        }
      }
      if (held && onOwn > 0) {
        const hold = Math.min(1, (t - held.on) / FULL_AFTER, 1 - (t - held.off) / FULL_AFTER)
        out[held.key] = Math.max(out[held.key], hold * onOwn * onOwn * (3 - 2 * onOwn))
      }
    }
  }
  return out
}
