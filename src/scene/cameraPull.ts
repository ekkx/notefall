// How a camera in the hand comes to stand straight, and how far a look turns aside. Pure.
import { PLAYER_GAZE, type Gaze } from './headSight'
import { LOWEST, turned, type Orbit } from './orbit'

/** So near to a straight position (deg) it draws the camera: one of the four sides, and straight above. */
const REACH = 8
const REACH_TOP = 9
/** Let go so near to it, the camera goes on to it. */
const STRAIGHT = 2.5
const STRAIGHT_TOP = 86.5
const side = (deg: number): number => Math.round(deg / 90) * 90

/** Within `reach` of `at` the camera lags behind the hand, right at it it nearly stands. At the edge there is no jump. */
const drawn = (x: number, at: number, reach: number): number => {
  const d = x - at
  return Math.abs(d) < reach ? at + (Math.sign(d) * d * d) / reach : x
}

/** Where the hand is in a drag (deg). `from`, `top`: the straight positions it began at. They do not hold it, and draw only once it has been out of their reach. */
export type Pull = { heading: number; height: number; from: number | null; top: boolean }
export const pullFrom = ({ heading, height }: Orbit): Pull => ({ heading, height, from: Math.abs(heading - side(heading)) < REACH ? side(heading) : null, top: height > 90 - REACH_TOP })

/** The hand goes on by `dx`, `dy` (deg): the piano follows it. */
export function pulled(was: Pull, dx: number, dy: number): { pull: Pull; heading: number; height: number } {
  const heading = was.heading - dx, height = Math.min(91, Math.max(LOWEST, was.height + dy))
  const from = was.from !== null && Math.abs(heading - was.from) < REACH ? was.from : null, top = was.top && height > 90 - REACH_TOP
  return {
    pull: { heading, height, from, top },
    heading: turned(from === side(heading) ? heading : drawn(heading, side(heading), REACH)),
    height: Math.min(90, top ? height : drawn(height, 90, REACH_TOP)),
  }
}

/** Where a camera that is let go comes to stand: almost straight becomes straight. */
export function letGo(o: Orbit): Orbit {
  const at = side(o.heading), heading = Math.abs(o.heading - at) < STRAIGHT ? turned(at) : o.heading, height = o.height > STRAIGHT_TOP ? 90 : o.height
  return heading === o.heading && height === o.height ? o : { ...o, heading, height }
}

/** The next whole `step` from `x` in the direction of `by`: so the arrow keys meet the straight positions too. */
export const nextStep = (x: number, by: number, step: number): number => (by === 0 ? x : by > 0 ? (Math.floor(x / step + 1e-6) + 1) * step : (Math.ceil(x / step - 1e-6) - 1) * step)

// ---- the look ---------------------------------------------------------------------------------------------------

/** Past its end the look follows less and less. */
const give = (x: number, max: number): number => {
  const over = Math.abs(x) - max
  return over <= 0 ? x : Math.sign(x) * (max + (over * 0.55 * max) / (max + 0.55 * over))
}
export const stretched = ([yaw, pitch]: Gaze): [number, number] => [give(yaw, PLAYER_GAZE.yaw), give(pitch, PLAYER_GAZE.pitch)]
const within = (x: number, max: number): number => Math.min(max, Math.max(-max, x))
/** Where a look that is let go comes to rest: within its ends, and straight if it nearly is. */
export function restingGaze([yaw, pitch]: Gaze, straight = 1.2): [number, number] {
  return Math.abs(yaw) < straight && Math.abs(pitch) < straight ? [0, 0] : [within(yaw, PLAYER_GAZE.yaw), within(pitch, PLAYER_GAZE.pitch)]
}
