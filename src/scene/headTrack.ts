// Where the player's head is while the song plays, for the camera of the player's view (playerView.ts). A pure function of the song's time: nothing is
// kept from frame to frame, so a seek and an export draw the same. The one exception is the second in which another head arrives (`headNow`).
import { clockEpoch, now } from '../audio/clock'
import { KEYBOARD_Y } from '../keyboard/layout'
import { keepAnimating, requestFrames } from './frameDemand'

type Vec3 = [number, number, number]
/**
 * `eye` in mm, `forward` and `up` as unit vectors, `fps` of them a second from `start` on (seconds, the clock of the hands: from the start of the MIDI clip).
 * x from the keyboard's middle to the treble, y from the keys' front edge away from the player, z up from the white keys' tops.
 */
export type HeadTrack = { fps: number; start: number; eye: Vec3[]; forward: Vec3[]; up: Vec3[] }
/** Eye in the world's units, directions of length 1. */
export type HeadPose = { eye: Vec3; forward: Vec3; up: Vec3 }

const EVEN = 1e-6
/** After its last frame a head comes to rest within this time (s), from where it is and as quick as it is there. */
const RUN_OUT = 1
/** From one head to another, or from the still camera to a head and back (s). */
const CHANGE = 1

/** Catmull-Rom through the frames around `x`: smooth at any frame rate of the picture. Before the track its beginning holds; after it the movement runs out over
 *  `rest` frames, its speed falling to nothing. */
function through(a: readonly Vec3[], x: number, rest: number, out: Vec3): Vec3 {
  const last = a.length - 1
  if (x > last) {
    const left = Math.max(0, 1 - (x - last) / rest)
    const way = (rest / 3) * (1 - left * left * left)
    for (let d = 0; d < 3; d++) out[d] = a[last][d] + way * (a[last][d] - a[Math.max(0, last - 1)][d])
    return out
  }
  const at = Math.min(last, Math.max(0, x))
  const i = Math.min(Math.floor(at), Math.max(0, last - 1)), f = at - i
  const p0 = a[Math.max(0, i - 1)], p1 = a[i], p2 = a[Math.min(last, i + 1)], p3 = a[i + 2]
  for (let d = 0; d < 3; d++) {
    const next = p3 ? p3[d] : 2 * p2[d] - p1[d] // (past the end as quick as before it)
    out[d] = p1[d] + 0.5 * f * (p2[d] - p0[d] + f * (2 * p0[d] - 5 * p1[d] + 4 * p2[d] - next + f * (3 * (p1[d] - p2[d]) + next - p0[d])))
  }
  return out
}

function unit(v: Vec3): Vec3 {
  const l = Math.hypot(...v)
  if (l > EVEN) for (let d = 0; d < 3; d++) v[d] /= l
  return v
}

/** The head at `t` seconds from the start of the MIDI clip, into `out`. */
export function headAt(h: HeadTrack, t: number, out: HeadPose): HeadPose {
  const x = (t - h.start) * h.fps, rest = RUN_OUT * h.fps
  const [ex, ey, ez] = through(h.eye, x, rest, out.eye)
  out.eye[0] = ex / 100
  out.eye[1] = KEYBOARD_Y + ey / 100
  out.eye[2] = ez / 100
  unit(through(h.forward, x, rest, out.forward))
  unit(through(h.up, x, rest, out.up))
  return out
}

/** Is `v` such a track? (It comes from outside.) */
export function isHeadTrack(v: unknown): v is HeadTrack {
  const h = v as HeadTrack | null
  const row = (a: unknown, n: number) => Array.isArray(a) && a.length === n && a.every((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))
  if (!h || !(h.fps > 0) || !Number.isFinite(h.start) || !Array.isArray(h.eye) || h.eye.length < 1) return false
  return row(h.eye, h.eye.length) && row(h.forward, h.eye.length) && row(h.up, h.eye.length)
}

/** A head (null = the still camera), and the one it takes over from while it does: since `at`, on the clock of `epoch`. */
type Worn = { track: HeadTrack | null; before: Worn | null; at: number; epoch: number }
let known: (Worn & { load: number }) | null = null
/** The head for the song loaded as `load` (`songLoadId`); null = there is none. */
export function setHeadTrack(load: number, track: HeadTrack | null): void {
  const before = known?.load === load ? known : null
  if (before?.track === track) return
  if (before && partOf(before) >= 1) before.before = null
  known = { load, track, before: before ?? { track: null, before: null, at: 0, epoch: -1 }, at: now(), epoch: clockEpoch() }
  requestFrames()
}
export const headTrackOf = (load: number): HeadTrack | null => (known?.load === load ? known.track : null)

/** The camera at `t` seconds from the start of the MIDI clip, `still` where there is no head. When a head arrives or changes while somebody looks on, the camera goes
 *  over to it by the wall clock. An export has its head from the first frame on: on another clock the way is at its end at once. */
export function headNow(load: number, t: number, still: HeadPose, out: HeadPose): HeadPose {
  return known?.load === load ? wornAt(known, t, still, out) : still
}

/** How far a head has taken over: 0 to 1. */
const partOf = (w: Worn): number => {
  const u = w.epoch === clockEpoch() ? Math.min(1, Math.max(0, (now() - w.at) / CHANGE)) : 1
  return u * u * (3 - 2 * u)
}

function wornAt(w: Worn, t: number, still: HeadPose, out: HeadPose): HeadPose {
  if (w.track) headAt(w.track, t, out)
  else for (const k of ['eye', 'forward', 'up'] as const) for (let d = 0; d < 3; d++) out[k][d] = still[k][d]
  const part = partOf(w)
  if (!w.before || part >= 1) {
    w.before = null
    return out
  }
  // (on its way it moves, also while the song is paused)
  keepAnimating()
  const from = wornAt(w.before, t, still, { eye: [0, 0, 0], forward: [0, 0, 0], up: [0, 0, 0] })
  for (const k of ['eye', 'forward', 'up'] as const) for (let d = 0; d < 3; d++) out[k][d] = from[k][d] + (out[k][d] - from[k][d]) * part
  unit(out.forward)
  unit(out.up)
  return out
}
