// What the picture shows of the head's movement (headTrack.ts): where the camera sits on it, how it is tilted, and how far it turns to the hands.
import type { HandsWay } from './handsWay'
import type { HeadTrack } from './headTrack'

type Vec3 = [number, number, number]
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const sum = (a: Vec3, b: Vec3, x: number, y: number): Vec3 => [a[0] * x + b[0] * y, a[1] * x + b[1] * y, a[2] * x + b[2] * y]
const unit = (a: Vec3): Vec3 => sum(a, a, 1 / (Math.hypot(...a) || 1), 0)

/** Who plays looks where the hands will be so much later (s) .. */
const AHEAD = 0.2
/** .. and takes no notice of what goes to and fro quicker than this (s, the half width of a bell). */
const EASE = 0.2
/** A hand draws the look twice as much when it goes along the keyboard this fast (mm/s). */
const DRAWS = 100

/** How the head is seen, all of it left out = the track itself. */
export type Sight = { tilt?: number; place?: Vec3; look?: number }

/**
 * The same head seen otherwise; how it moves from place to place stays as it is, so all its parallax does.
 * `place`: where the camera sits, counted from the track's eyes (mm; to the treble, away from the player, up).
 * `tilt`: degrees the camera looks further down than the track's own.
 * `look`: how far the head turns to the hands (`hands`), as a part of their way along the keyboard: 0 = as the track has it, 1 = all of it.
 */
export function sightOf(head: HeadTrack, { tilt = 0, place = [0, 0, 0], look = 0 }: Sight, hands: HandsWay | null = null): HeadTrack {
  const h = { ...head, eye: head.eye.map((e) => sum(e, place, 1, 1)) }
  const c = Math.cos((tilt * Math.PI) / 180), s = Math.sin((tilt * Math.PI) / 180)
  const forward = h.forward.map((f, i) => unit(sum(f, h.up[i], c, -s)))
  const up = h.up.map((u, i) => unit(sum(u, h.forward[i], c, s)))
  if (look > 0 && hands) {
    const at = lookedAt(hands, h.fps)
    h.eye.forEach((eye, i) => {
      const on = sum(eye, forward[i], 1, Math.min(FAR, eye[2] / Math.max(1e-3, -forward[i][2])))
      const f = unit([on[0] + look * at[i] - eye[0], on[1] - eye[1], on[2] - eye[2]])
      up[i] = turnedAlong(up[i], forward[i], f)
      forward[i] = f
    })
  }
  return { ...h, forward, up }
}

/** No key is further from the eyes than this (mm): for a head that looks up from them. */
const FAR = 900

/** How far the user may turn the look aside from where the head looks (deg, to either side). */
export const PLAYER_GAZE = { yaw: 20, pitch: 12 }
export type Gaze = readonly [yaw: number, pitch: number]
/** Head `h` with its look turned aside by `yaw`, `pitch` (deg, right and up in the picture), about the eyes and without a lean: what lies in the middle moves in the picture by just that. */
export function lookedAside<T extends { eye: Vec3; forward: Vec3; up: Vec3 }>(h: T, [yaw, pitch]: Gaze): T {
  if (!yaw && !pitch) return h
  const tan = (deg: number) => Math.tan((deg * Math.PI) / 180)
  const forward = unit(sum(sum(h.forward, cross(h.forward, h.up), 1, tan(yaw)), h.up, 1, tan(pitch)))
  return { ...h, forward, up: turnedAlong(h.up, h.forward, forward) }
}

/** `v` after the shortest turn that brings the direction `a` to `b`: a head that turns to something does not lean for it. */
function turnedAlong(v: Vec3, a: Vec3, b: Vec3): Vec3 {
  const axis = cross(a, b), c = dot(a, b), w = cross(axis, v)
  return unit([0, 1, 2].map((d) => v[d] * c + w[d] + (axis[d] * dot(axis, v)) / (1 + c)) as Vec3)
}

/** What the player looks at along the keyboard (mm from its middle): between the hands, nearer to the one that is on its way. */
function lookedAt(hands: HandsWay, fps: number): number[] {
  const sigma = EASE * fps, last = hands[0].length - 1, ahead = Math.round(AHEAD * fps)
  const draws = hands.map((x) => {
    const calm = bellMean(x.map((v): Vec3 => [v, 0, 0]), sigma)
    return calm.map((_, i) => 1 + (Math.abs(calm[Math.min(last, i + 1)][0] - calm[Math.max(0, i - 1)][0]) * fps) / 2 / DRAWS)
  })
  const both = bellMean(hands[0].map((l, i): Vec3 => [l * draws[0][i] + hands[1][i] * draws[1][i], draws[0][i] + draws[1][i], 0]), sigma)
  return both.map((_, i) => { const [way, weight] = both[Math.min(last, i + ahead)]; return way / weight })
}

/** The mean round each place, by a bell of `sigma` places: the same forward and backward, so it neither lags nor leads. */
function bellMean(a: Vec3[], sigma: number): Vec3[] {
  const w = Math.ceil(3 * sigma), bell = Array.from({ length: w + 1 }, (_, i) => Math.exp(-0.5 * (i / sigma) ** 2))
  return a.map((_, i) => {
    let m: Vec3 = [0, 0, 0], all = 0
    for (let j = Math.max(0, i - w); j <= Math.min(a.length - 1, i + w); j++) {
      const k = bell[Math.abs(i - j)]
      m = sum(m, a[j], 1, k)
      all += k
    }
    return sum(m, m, 1 / all, 0)
  })
}
