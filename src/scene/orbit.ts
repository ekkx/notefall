// Where the camera stands around the piano, as one turns it by hand: a heading (0 = from the player's side, 180 = from behind the black keys), a height over the plane
// of the keys (90 = straight above) and a distance from the point it looks at. The settings hold the camera itself (`cameraPos`, `cameraLookAt`, `cameraUp`), so that a
// project from before there was a heading opens as it did. The world's up is z here: over the keys.
import { KEYBOARD_LAYOUT, KEYBOARD_Y, NOTE_HIT_Y } from '../keyboard/layout'
import { CAMERA_LIMITS, clamp } from './cameraLimits'

export type Vec3 = [number, number, number]
type V = readonly [number, number, number]
export type CameraPlace = { cameraPos: Vec3; cameraLookAt: Vec3; cameraUp: Vec3 }
/** Degrees. `roll` is how far the picture leans (0 = the piano stands upright in it); only cameras from before, and the player's head, have any. */
export type Orbit = { target: Vec3; distance: number; heading: number; height: number; roll: number }

/** The up of every camera that was set before one could go all the way around: the way the notes come from. */
export const CLASSIC_UP: V = [0, 1, 0]
export const isClassicUp = (u: V | undefined): boolean => !u || (u[0] === 0 && u[1] === 1 && u[2] === 0)

const DEG = Math.PI / 180
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: V, b: V): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const along = (a: V, b: V, k: number): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
const unit = (a: V): Vec3 => {
  const l = Math.hypot(...a) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}
/** An angle in (-180, 180]. */
export const turned = (deg: number): number => {
  const a = ((deg % 360) + 360) % 360
  return a > 180 ? a - 360 : a
}

/** From the target to the camera (length 1). */
export function sideOf(heading: number, height: number): Vec3 {
  const h = heading * DEG
  const e = height * DEG
  // (straight above is exactly that: the picture from there must not change by one bit)
  const flat = height === 90 ? 0 : Math.cos(e)
  return [flat * Math.sin(h) + 0, -flat * Math.cos(h) + 0, height === 90 ? 1 : Math.sin(e)]
}
const rightOf = (heading: number): Vec3 => [Math.cos(heading * DEG), Math.sin(heading * DEG), 0]

export function cameraOf(o: Orbit): CameraPlace {
  const side = sideOf(o.heading, o.height)
  const right = rightOf(o.heading)
  const upright = cross(side, right)
  const r = o.roll * DEG
  const up = o.roll ? along([upright[0] * Math.cos(r), upright[1] * Math.cos(r), upright[2] * Math.cos(r)], right, Math.sin(r)) : upright
  return {
    cameraPos: along(o.target, side, o.distance),
    cameraLookAt: [...o.target],
    // (no -0, and no dust where it is one of the axes)
    cameraUp: up.map((v) => (Math.abs(v) < 1e-12 ? 0 : v)) as Vec3,
  }
}

export function orbitOf(c: { cameraPos: V; cameraLookAt: V; cameraUp?: V }): Orbit {
  const { cameraPos: p, cameraLookAt: t } = c
  const given = c.cameraUp ?? CLASSIC_UP
  const off: Vec3 = [p[0] - t[0], p[1] - t[1], p[2] - t[2]]
  const distance = Math.hypot(...off)
  const side: Vec3 = distance > 1e-9 ? unit(off) : [0, 0, 1]
  const flat = Math.hypot(side[0], side[1])
  // the up as the picture has it
  let up = along(given, side, -dot(given, side))
  up = Math.hypot(...up) > 1e-6 ? unit(up) : unit(along([0, 0, 1], side, -side[2]))
  const height = Math.atan2(side[2], flat) / DEG
  // (straight above, only the up tells which way the picture is turned)
  const heading = flat > 1e-5 ? Math.atan2(side[0], -side[1]) / DEG : Math.atan2(-up[0], up[1]) / DEG
  const right = rightOf(heading)
  const roll = flat > 1e-5 ? Math.atan2(dot(up, right), dot(up, cross(side, right))) / DEG : 0
  return { target: [...t] as Vec3, distance, heading: turned(heading) + 0, height, roll: Math.abs(roll) < 1e-6 ? 0 : roll }
}

const mix = (a: number, b: number, u: number) => a + (b - a) * u
/** The camera on its way from `a` to `b`: around the piano by angles, never straight through it. The heading takes the shorter way. */
export function between(a: Orbit, b: Orbit, u: number): Orbit {
  return {
    target: [mix(a.target[0], b.target[0], u), mix(a.target[1], b.target[1], u), mix(a.target[2], b.target[2], u)],
    distance: Math.exp(mix(Math.log(Math.max(1e-3, a.distance)), Math.log(Math.max(1e-3, b.distance)), u)),
    heading: turned(a.heading + turned(b.heading - a.heading) * u),
    height: mix(a.height, b.height, u),
    roll: turned(a.roll + turned(b.roll - a.roll) * u),
  }
}

// ---- where a hand may take it -------------------------------------------------------------------------------------

/** Lowest height over the plane of the keys (deg), and lowest place over it (wu). */
export const LOWEST = CAMERA_LIMITS.verticalDeg.min
const FLOOR = 0.3
/** Room of the keys, the hands over them and the arms until they are gone: no camera gets in. */
const ROOM = {
  min: [-KEYBOARD_LAYOUT.totalWidth / 2 - 0.3, KEYBOARD_Y - 3, -1] as V,
  max: [KEYBOARD_LAYOUT.totalWidth / 2 + 0.3, NOTE_HIT_Y + 0.3, 1.5] as V,
}

/** `distance`, or the nearest one at which the camera is outside of the keys, hands and arms. */
export function clearOf(target: V, heading: number, height: number, distance: number): number {
  const side = sideOf(heading, height)
  let enter = -Infinity
  let leave = Infinity
  for (let i = 0; i < 3; i++) {
    if (Math.abs(side[i]) < 1e-9) {
      if (target[i] < ROOM.min[i] || target[i] > ROOM.max[i]) return distance
      continue
    }
    const a = (ROOM.min[i] - target[i]) / side[i]
    const b = (ROOM.max[i] - target[i]) / side[i]
    enter = Math.max(enter, Math.min(a, b))
    leave = Math.min(leave, Math.max(a, b))
  }
  if (enter >= leave || distance >= leave || distance <= enter) return distance
  // (a point far outside of the piano has room before it; one at its edge has none)
  return enter > 2 ? enter : leave
}

/** Keeps a camera that is moved by hand over the floor and outside of the piano. `wanted` = the distance asked for: it is taken up again where there is room. */
export function kept(o: Orbit, wanted = o.distance): Orbit {
  const { min, max } = CAMERA_LIMITS.distance
  let height = clamp(o.height, LOWEST, 90)
  let distance = clearOf(o.target, o.heading, height, clamp(wanted, min, max))
  // (higher up there may be room nearer by, and nearer by the floor asks for more height again)
  for (let i = 0; i < 40; i++) {
    const up = (FLOOR - o.target[2]) / distance
    if (Math.sin(height * DEG) >= up - 1e-9) break
    height = Math.asin(Math.min(1, up)) / DEG
    distance = Math.max(distance, clearOf(o.target, o.heading, height, distance))
  }
  return { ...o, height, distance }
}

/** Turned by `dx`, `dy` (deg): the piano follows the pointer. */
export const turn = (o: Orbit, dx: number, dy: number): Orbit => ({ ...o, heading: turned(o.heading - dx), height: clamp(o.height + dy, LOWEST, 90) })

/** Moved in the plane of the picture by `dx`, `dy` (wu, right and down as the pointer goes). The point it looks at stays within the limits, or comes no farther out than it was. */
export function shift(o: Orbit, dx: number, dy: number): Orbit {
  const { cameraUp } = cameraOf(o)
  const side = sideOf(o.heading, o.height)
  const right = cross(cameraUp, side)
  const to = along(along(o.target, right, -dx), cameraUp, dy)
  const limits = [CAMERA_LIMITS.pivotX, CAMERA_LIMITS.pivotY, { min: 0, max: CAMERA_LIMITS.pivotZ.max }]
  return { ...o, target: to.map((v, i) => clamp(v, Math.min(limits[i].min, o.target[i]), Math.max(limits[i].max, o.target[i]))) as Vec3 }
}

/** Almost straight above, the picture settles straight: nobody wants the keys a few degrees off there by accident. */
const NEAR_TOP = 83
const NEAR_STRAIGHT = 14
export function settled(o: Orbit): Orbit {
  if (o.height < NEAR_TOP) return o
  const straight = Math.abs(o.heading) > 90 ? 180 : 0
  return { ...o, height: 90, heading: Math.abs(turned(o.heading - straight)) < NEAR_STRAIGHT ? straight : o.heading }
}
