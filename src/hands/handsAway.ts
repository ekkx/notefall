// The hands going away when the ones in memory are for another song than the one there now stands (another speed, another pitch), and coming
// back with the new ones. This is the one thing about a pose that follows the wall clock: there are no notes these hands could leave by.
import { KEYBOARD_Y } from '../keyboard/layout'
import type { HandPose, Vec3 } from './types'

/** The way out, and the way back in (s). */
export const GOING = 0.8

export class Away {
  /** 0 = where the pose says, 1 = gone */
  far = 0
  private at = 0
  private epoch = -1

  /** `time` and `epoch` from audio/clock.ts; `there` = there are hands to draw; `lost` = there are none because the ones in memory do not fit.
   *  A way once begun is finished. Another clock (an export) starts where it would end. */
  step(time: number, epoch: number, there: boolean, lost: boolean): number {
    const going = !there && (lost || this.far > 0)
    if (epoch !== this.epoch) this.far = going ? 1 : 0
    else {
      // (a way that begins after a quiet time begins with one frame's step, not with the time that passed)
      const most = this.far > 0 && this.far < 1 ? 0.1 : 1 / 60
      const by = Math.min(Math.max(time - this.at, 0), most) / GOING
      this.far = there ? Math.max(0, this.far - by) : going ? Math.min(1, this.far + by) : 0
    }
    this.epoch = epoch
    this.at = time
    return this.far
  }

  reset(): void {
    this.far = 0
  }

  /** still on its way */
  moving(there: boolean): boolean {
    return there ? this.far > 0 : this.far > 0 && this.far < 1
  }
}

/** Skin beyond the fingertips' joints, with some room (wu). */
const BEYOND_TIPS = 0.15
/** So far before the keys are the foremost tips at its end (wu; `HAND_FADE.handTo`: gone long before that). */
const PAST = 1.45
/** The way goes at least this far toward the player, this far up before it goes down, and this far down (wu). */
const BACK = 2
const OVER = 0.12
const DOWN = 1.02

const smooth = (u: number) => { const c = Math.min(1, Math.max(0, u)); return c * c * (3 - 2 * c) }

/** `p` moved `far` of the way toward the player and down, to where nothing is seen of it any more (`handFade.ts`). */
export function goneBy(p: HandPose, far: number): HandPose {
  if (far <= 0) return p
  const front = [p.wrist, p.elbow, ...p.bases, ...p.fingers.flat()].reduce((m, v) => Math.max(m, v[1]), -Infinity)
  const all = Math.max(BACK, front + BEYOND_TIPS - KEYBOARD_Y + PAST)
  const u = smooth(far)
  const dy = all * u
  // lifted off the keys first, down only once in front of them
  const dz = OVER * Math.min(1, 3 * u) - DOWN * Math.min(u, smooth((0.23 - (front - dy - KEYBOARD_Y)) / 1))
  const at = (v: Vec3): Vec3 => [v[0], v[1] - dy, v[2] + dz]
  return { ...p, elbow: at(p.elbow), wrist: at(p.wrist), bases: p.bases.map(at), fingers: p.fingers.map((f) => f.map(at)) }
}
