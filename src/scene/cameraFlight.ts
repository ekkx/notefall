// Between the free camera and the player's eyes: on the way from one keyframe to the next (midi/settingsKeyframes.ts, along the song's time), and as a hand sends the camera there
// (cameraMove.ts, along the clock). Both take the same way: around the piano, to where the head is at that moment.
import * as THREE from 'three'
import { NOTE_HIT_Y } from '../keyboard/layout'
import type { Resolved } from '../midi/settingsKeyframes'
import type { Settings } from '../store'
import type { HeadPose } from './headTrack'
import { between, cameraOf, orbitOf, type Orbit, type Vec3 } from './orbit'
import { playerCamera } from './playerView'

/** What a hand moves of the free camera: the orbit, and what of the lens goes with it. */
export type Placed = { orbit: Orbit; fov: number; framing: number; moved: readonly [number, number] }
export const placedOf = (s: Settings): Placed => ({ orbit: orbitOf(s), fov: s.cameraFov, framing: s.cameraFraming, moved: [s.cameraShiftX, s.cameraShiftY] })
export const asSettings = (p: Placed): Partial<Settings> => ({ ...cameraOf(p.orbit), cameraFov: p.fov, cameraFraming: p.framing, cameraShiftX: p.moved[0], cameraShiftY: p.moved[1] })

/** The player's eyes as a camera that turns about what it looks at: the first thing it meets, the keys or the notes behind them. */
export function eyesPlaced({ eye, forward, up }: HeadPose, fov: number): Placed {
  const toKeys = forward[2] < -1e-3 ? -eye[2] / forward[2] : Infinity
  const toNotes = forward[1] > 1e-3 && eye[1] < NOTE_HIT_Y ? (NOTE_HIT_Y - eye[1]) / forward[1] : Infinity
  const reach = THREE.MathUtils.clamp(Math.min(toKeys, toNotes), 1.5, 8)
  return { orbit: orbitOf({ cameraPos: eye, cameraLookAt: eye.map((v, i) => v + forward[i] * reach) as Vec3, cameraUp: up }), fov, framing: 0, moved: [0, 0] }
}

/** The way from `a` to `b`. */
export function onTheWay(a: Placed, b: Placed, u: number): Placed {
  const mix = (x: number, y: number) => x + (y - x) * u
  return { orbit: between(a.orbit, b.orbit, u), fov: mix(a.fov, b.fov), framing: mix(a.framing, b.framing), moved: [mix(a.moved[0], b.moved[0]), mix(a.moved[1], b.moved[1])] }
}

/** `onHead`: how far the camera is on its way to the player's eyes, 0 to 1. */
export type Shown = Settings & { onHead?: number }
/** What the picture is taken with at song time `t`: on a flight between two keyframes a free camera where it is then. With a hand video on there are no other eyes to go to. */
export function flown(s: Resolved, t: number, filmed: boolean): Shown {
  if (!s.flight || filmed) return s
  const { flight: { free, eyes, part }, ...rest } = s
  const { playerFov, playerYaw, playerPitch } = eyes
  return { ...rest, ...asSettings(onTheWay(placedOf(free), eyesPlaced(playerCamera(eyes, t), playerFov), part)), keyboardScreenY: free.keyboardScreenY, playerFov, playerYaw, playerPitch, onHead: part }
}
