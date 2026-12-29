// From the numbers of a hand (songHands.ts) to the pose the mesh, the keys and the motion blur take: joints in world space, and for every finger bone the
// way it is turned.
import { KEYBOARD_Y } from '../keyboard/layout'
import { ELBOW } from './songHands'
import type { Hand, HandPose, Vec3 } from './types'

/** The drawn hand: its length from the wrist to the middle fingertip (wu), the forearm's from the wrist to the elbow (wu), and where the joints sit that are
 *  not where the model file has them (mm for a hand of 178 mm, from the file's wrist: x index to little knuckle, y along the hand, z out of its back). */
export const DRAWN_HAND: { length: number; forearm: number; joints: Record<string, Vec3> } = {
  length: 1.78,
  forearm: 2.418,
  joints: {
    Wrist: [-5.7, 16, -1.9],
    Thumb_Proximal: [-60.04, 46, -20.15],
    Index_Proximal: [-48.17, 85.98, 0.25],
    Middle_Proximal: [-28.57, 92.06, 4.53],
    Ring_Proximal: [-9.73, 89.63, 4.63],
    Little_Proximal: [10.12, 86.83, 1.16],
  },
}

/** Joints fixed in the palm, mm from the wrist joint (right hand, same axes): the roots of the index and middle finger, and the inner ends of the four palm
 *  bones, which the numbers leave out. */
const INDEX_ROOT: Vec3 = [-31.48, 75.56, 2.15]
const MIDDLE_ROOT: Vec3 = [-11.19, 78.63, 6.43]
const PALM_ENDS: Vec3[] = [[-13.52, 3.93, -0.02], [-4.29, 6.58, 1.1], [6.07, 7.16, 2.45], [15.68, 7.11, 3.96]]
/** The thumb's joints, unit vectors in the axes of its second bone (along the bone; the axis of its end joint square to that; the rest): the axis of its middle
 *  joint, its first bone when that joint is straight, and the direction its skin counts as up. The end joint's axis leans END_LEAN along the bone. */
const MIDDLE_AXIS: Vec3 = [-0.18511, 0.97761, -0.10008]
const FIRST_BONE: Vec3 = [0.99935, -0.03515, -0.00828]
const THUMB_UP: Vec3 = [-0.32449, 0.90988, -0.25852]
const END_LEAN = 0.0923

const RAD = Math.PI / 180
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const unit = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / l, v[1] / l, v[2] / l]
}
/** `v` without its part along the unit vector `a`, length 1 */
const square = (v: Vec3, a: Vec3): Vec3 => {
  const d = dot(v, a)
  return unit([v[0] - a[0] * d, v[1] - a[1] * d, v[2] - a[2] * d])
}
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const times = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k]
/** `v` turned about the unit vector `a` (radians) */
const about = (v: Vec3, a: Vec3, turn: number): Vec3 => {
  const c = Math.cos(turn)
  return add(add(times(v, c), times(cross(a, v), Math.sin(turn))), times(a, dot(a, v) * (1 - c)))
}
/** Axes of three points: along the first from the second, and the rest square to it */
const axesOf = (a: Vec3, b: Vec3): [Vec3, Vec3, Vec3] => {
  const y = unit(b)
  const z = unit(cross(a, b))
  return [cross(y, z), y, z]
}

/** The palm ends in the axes of `axesOf(index root, middle root)`: those three points never move against each other, whatever the fingers do. */
const PALM_ENDS_IN = (() => {
  const ax = axesOf(INDEX_ROOT, MIDDLE_ROOT)
  return PALM_ENDS.map((p): Vec3 => [dot(p, ax[0]), dot(p, ax[1]), dot(p, ax[2])])
})()

/** The up of the thumb's three bones out of its points and the direction `side`, square to the line from its root to its tip, in which its end joint's axis lies. */
function thumbUps(p: Vec3[], line: Vec3, side: Vec3): Vec3[] {
  const [first, second, third] = [0, 1, 2].map((k) => unit(sub(p[k + 2], p[k + 1])))
  // the axis itself: in the plane of `line` and `side`, leaning END_LEAN along the second bone
  const u = dot(line, second), v = dot(side, second)
  const x = Math.asin(Math.min(1, END_LEAN / Math.hypot(u, v))) - Math.atan2(v, u)
  const end = add(times(line, Math.sin(x)), times(side, Math.cos(x)))
  const s = square(end, second)
  const n = cross(second, s)
  const out = (c: Vec3): Vec3 => add(add(times(second, c[0]), times(s, c[1])), times(n, c[2]))
  const up = out(THUMB_UP)
  // back over the middle joint by the angle its first bone stands at, on over the end joint
  const axis = out(MIDDLE_AXIS)
  const straight = square(out(FIRST_BONE), axis), now = square(first, axis)
  const bend = Math.atan2(dot(cross(straight, now), axis), dot(straight, now))
  const a = square(second, end), b = square(third, end)
  return [about(up, axis, bend), up, about(up, end, Math.atan2(dot(cross(a, b), end), dot(a, b)))]
}

/** The pose of one hand from its numbers (mm and degrees, `numbersAt`). */
export function poseOf(q: ArrayLike<number>, hand: Hand): HandPose {
  // everything is worked out for a right hand; the left one is its mirror picture
  const m = hand === 'R' ? 1 : -1
  /** the points, mm, counted from the wrist */
  const p = Array.from({ length: 21 }, (_, k): Vec3 => (k ? [m * q[3 * k], q[3 * k + 1], q[3 * k + 2]] : [0, 0, 0]))
  const world = (v: Vec3): Vec3 => [(q[0] + m * v[0]) / 100, KEYBOARD_Y + (q[1] + v[1]) / 100, (q[2] + v[2]) / 100]
  const way = (v: Vec3): Vec3 => [m * v[0], v[1], v[2]]
  const wrist = world([0, 0, 0])
  const fingers = [0, 1, 2, 3, 4].map((f) => [1, 2, 3, 4].map((j) => world(p[4 * f + j])))

  const ax = axesOf(p[5], p[9])
  const ends = PALM_ENDS_IN.map((e) => world(add(add(times(ax[0], e[0]), times(ax[1], e[1])), times(ax[2], e[2]))))

  // each finger's turn is counted about the line from its root to its tip: the thumb's from the way out of the back of the hand, the others' from the way across the palm
  const across = sub(p[17], p[5])
  const back = cross(across, times(add(p[17], p[5]), 0.5))
  const lines = [0, 1, 2, 3, 4].map((f) => unit(sub(p[4 * f + 4], p[4 * f + 1])))
  const side = lines.map((l, f) => about(square(f ? across : back, l), l, m * q[63 + f] * RAD))

  const elbow = world([m * q[ELBOW], q[ELBOW + 1], q[ELBOW + 2]])
  return { hand, elbow, wrist, bases: [fingers[0][0], ...ends], fingers, thumbRef: thumbUps(p, lines[0], side[0]).map(way), hinge: side.slice(1).map(way) }
}
