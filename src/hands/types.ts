// The pose that is drawn (handPose.ts makes it): meshHand, motionBlur, pushedKeys and handFade take it.
//
// World frame = notefall's (see ../keyboard/layout):
//   x  lateral; key centre = keyForMidi(m).x (88 keys span x ∈ [-6.11, 6.11])
//   y  along the keys: front (player) edge at KEYBOARD_Y = -2.0, back edge at NOTE_HIT_Y = -0.525.
//   z  up, toward the camera. White key top z = 0, black key top z = MODEL_BLACK_TOP_Z (about 0.12, ../keyboard/modelLayout).
//   Units: 1 mm = 0.01 world units (white key 23.5 mm wide).
// The player sits at -y: fingertips point toward +y, wrists / forearms extend to y < KEYBOARD_Y.
//
// HandPose: `elbow` (forearm start, y < wrist.y), `wrist`, `bases` (metacarpal bases, thumb first), `fingers[f]` (0 = thumb …
// 4 = little; thumb [CMC, MCP, IP, tip], others [MCP, PIP, DIP, tip]), `thumbRef` (the direction each of the thumb's three bones has
// up), `hinge` (fingers 2-5: the unit normal of each finger's bend plane).
import type { Hand } from '../midi/types'

export type { Hand }
export type Vec3 = [number, number, number]
export type HandPose = {
  hand: Hand
  elbow: Vec3
  wrist: Vec3
  bases: Vec3[]
  fingers: Vec3[][]
  thumbRef: Vec3[]
  hinge: Vec3[]
  /** how far the hand and its arm are there at all, 0 to 1 (1 when it is not said): on top of the fade toward the player (handFade.ts) */
  there?: number
}
export type HandPoses = { L: HandPose | null; R: HandPose | null }
