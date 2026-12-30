import type { RootState } from '@react-three/fiber'
import { drawAhead } from '../scene/unseenFrames'
import { poseOf } from './handPose'
import type { HandPoses } from './types'

/** The stand-in hands are drawn in this frame: as any frame draws hands, or with motion blur (Hands.tsx). null = the hands there are. */
export const rehearsal: { of: 'plain' | 'blurred' | null } = { of: null }

/** Flat over the keys, clear (`there` 0). mm from the wrist, thumb to little finger, root to tip; then the fingers' turns and the elbow (songHands.ts). */
const FLAT = [
  [-17, 15, -11], [-45, 42, -16], [-62, 67, -20], [-72, 82, -23], [-31, 76, 2], [-34, 115, 0], [-35, 134, -6], [-35, 146, -12], [-11, 79, 6], [-11, 122, 4],
  [-11, 145, -3], [-11, 157, -10], [7, 73, 6], [10, 114, 4], [11, 133, -3], [12, 145, -10], [26, 68, 3], [32, 95, 0], [34, 111, -5], [35, 120, -10],
]
const standIn = (h: 0 | 1) => ({
  ...poseOf([h ? 200 : -200, -110, 40, ...FLAT.flatMap(([x, y, z]) => [h ? x : -x, y, z]), 0, 0, 0, 0, 0, h ? 90 : -90, -204, 30], h ? 'R' : 'L'),
  there: 0,
})
export const standIns: HandPoses = { L: standIn(0), R: standIn(1) }

const drawn = (of: typeof rehearsal.of) => (frame: () => void): void => {
  rehearsal.of = of
  try {
    frame()
  } finally {
    rehearsal.of = null
  }
}

/** Has everything made that drawing the hands needs, while no hands show (`scene/unseenFrames.ts`). `alive` = still wanted. Says why it could not be, or null. */
export const warmHands = (get: () => RootState, alive: () => boolean): Promise<string | null> => drawAhead(get, alive, [drawn('plain'), drawn('blurred')])
