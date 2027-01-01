// The player's view: the camera sits where the player's eyes are and moves with the head. How the notes' sheet stands (noteSheet.ts) is a setting of its own (`notesAngle`).
// Everything about it is a pure function of the song's time and the settings.
import * as THREE from 'three'
import { audioEngine } from '../audio/engine'
import type { SongHands } from '../hands/songHands'
import { NOTE_HIT_Y } from '../keyboard/layout'
import { keyframeAt } from '../midi/settingsKeyframes'
import { defaultSettings, useStore, type Settings } from '../store'
import { useHandVideo } from '../video/handVideo'
import { handsWay } from './handsWay'
import { lookedAside, sightOf, type Gaze, type Sight } from './headSight'
import { LINE_Z, seenAt } from './footLine'
import { isClassicUp } from './orbit'
import { headAt, headNow, setHeadTrack, type HeadPose, type HeadTrack } from './headTrack'
import { WALL, type Wall } from './wallMade'

/** Is the picture taken from the player's eyes? Not with a hand video on: that was filmed from above. */
export function playerViewOn(s: Pick<Settings, 'cameraView' | 'handVideoEnabled'>): boolean {
  return s.cameraView === 'player' && !filmed(s)
}
/** Of what is edited: the selected keyframe, else the base. */
export function usePlayerView(): boolean {
  const chosen = useStore(({ settings: s, editingKeyframeTime: at }) => (keyframeAt(s.settingsKeyframes, at)?.settings.cameraView ?? s.cameraView) === 'player')
  return !useFilmed() && chosen
}
/** Is there a hand video in the picture? */
export const filmed = (s: Pick<Settings, 'handVideoEnabled'>): boolean => s.handVideoEnabled && useHandVideo.getState().element !== null
function useFilmed(): boolean {
  const there = useHandVideo((st) => st.element !== null)
  return useStore((st) => st.settings.handVideoEnabled) && there
}

/**
 * How much of what stands behind the keys can be seen anywhere in the song (wallMade.ts)? The board with the felt by a camera that looks at the keys from before them, or that may come by there on its way,
 * and with the hit line off by every one, for then nothing else ends the keys; the rest with raised notes. With a hand video there is none, and no player's view.
 */
export function wallOf(s: Settings): Wall {
  const all: Partial<Settings>[] = [s, ...s.settingsKeyframes.map((k) => k.settings)]
  if (all.some((k) => (k.notesAngle ?? 0) > 0)) return all.some((k) => (k.keysMirror ?? 0) > 0) ? WALL.mirror : WALL.raised
  const before = ({ cameraView, cameraUp, cameraPos }: Partial<Settings>) => cameraView === 'player' || !isClassicUp(cameraUp) || (!!cameraPos && seenAt(cameraPos[1], cameraPos[2]) < 86)
  return !filmed(s) && (!s.hitLineEnabled || all.some(before)) ? WALL.edge : WALL.none
}
export function useWall(): Wall {
  useFilmed()
  return useStore((st) => wallOf(st.settings))
}

/**
 * How the camera is worn. It sits a little under and before the eyes and looks down so far that the keys' back edge lies near the middle of the picture; the head turns
 * by this part of the hands' way to them. How far the lens opens (`playerFov`) is the user's: a zoom in this view opens and closes it, and the camera stays on the head.
 */
export const PLAYER_SIGHT: Sight = { place: [0, 70, -171], tilt: 5.1, look: 0.4 }
/** The ends of `playerFov` (deg). */
export const PLAYER_FOV = { min: 40, max: 90 }
const WIDE = 16 / 9
/** Upright pictures open further, by half of what they lose in width (in the exponent): hands far apart stay in, faces of the keys do not stretch. */
export const lensFov = (aspect: number, fov: number): number =>
  (Math.atan(Math.tan((fov * Math.PI) / 360) * Math.sqrt(Math.max(1, WIDE / aspect))) * 360) / Math.PI

/** Takes the head's movement for the song loaded as `load`, with the hands it turns to (null = none): the picture is taken as `PLAYER_SIGHT` says. */
export function wearHead(load: number, head: HeadTrack | null, hands: SongHands | null, sight: Sight = PLAYER_SIGHT): void {
  const way = head && hands && handsWay(hands, { start: head.start, fps: head.fps, n: head.eye.length })
  setHeadTrack(load, head && sightOf(head, sight, way))
}

/** Without a head track: the same camera on somebody who sits still before the middle of the keyboard and looks at the keys. */
export function stillEyes(sight: Sight): HeadPose {
  const c = Math.cos((49 * Math.PI) / 180), s = Math.sin((49 * Math.PI) / 180)
  const sits: HeadTrack = { fps: 1, start: 0, eye: [[0, -174, 511]], forward: [[0, c, -s]], up: [[0, s, c]] }
  return headAt(sightOf(sits, sight), 0, { eye: [0, 0, 0], forward: [0, 0, 0], up: [0, 0, 0] })
}
export const STILL_EYES: HeadPose = stillEyes(PLAYER_SIGHT)

const pose: HeadPose = { eye: [0, 0, 0], forward: [0, 1, 0], up: [0, 0, 1] }
const target = new THREE.Vector3()
/** Where the player's eyes are at song time `t`, now if not said, and how the head looks. */
export function playerEyes(t = audioEngine.currentSongTime()): HeadPose {
  const { settings, songLoadId } = useStore.getState()
  return headNow(songLoadId, t - settings.midiOffsetSec, STILL_EYES, pose)
}

/**
 * How far the camera looks up for its lens (deg): as the lens closes and opens, the hit line, a little off the middle, stays where it is in the picture that the usual lens
 * takes from the same head. Zoomed about the middle, keys and hands would slide away from there.
 */
function lensTilt({ eye, forward: f, up: u }: HeadPose, opening: number): number {
  if (opening === defaultSettings.playerFov) return 0
  const y = NOTE_HIT_Y - eye[1], z = LINE_Z - eye[2]
  // (the hit line in the middle column of the picture: `right` is forward x up)
  const x = -((f[2] * u[0] - f[0] * u[2]) * y + (f[0] * u[1] - f[1] * u[0]) * z) / (f[1] * u[2] - f[2] * u[1])
  const high = (u[0] * x + u[1] * y + u[2] * z) / (f[0] * x + f[1] * y + f[2] * z), tan = (fov: number) => Math.tan((fov * Math.PI) / 360)
  return ((Math.atan(high) - Math.atan((high * tan(opening)) / tan(defaultSettings.playerFov))) * 180) / Math.PI
}
const seenFrom = (head: HeadPose, opening: number, [yaw, pitch]: Gaze): HeadPose => lookedAside(head, [yaw, pitch + lensTilt(head, opening)])

/** The camera there: the head with the look that the user has turned aside. */
export const playerCamera = ({ playerYaw, playerPitch, playerFov }: Pick<Settings, 'playerYaw' | 'playerPitch' | 'playerFov'>, t?: number): HeadPose =>
  seenFrom(playerEyes(t), playerFov, [playerYaw, playerPitch])

let aside: Gaze = [0, 0]
/** The same camera on somebody who sits still. */
export const stillCamera = (): HeadPose => lookedAside(STILL_EYES, aside)

/** Half the height of the picture taken last from the player's eyes, at a distance of 1. */
let halfHeight = Math.tan((defaultSettings.playerFov * Math.PI) / 360)
export const playerHalfHeight = (): number => halfHeight

/** Puts the camera at the player's eyes for this frame, its lens open by `opening` (`playerFov`), its look turned aside by `gaze`. */
export function placePlayerCamera(camera: THREE.PerspectiveCamera, opening: number, gaze: Gaze = [0, 0]): void {
  aside = gaze
  const { eye, forward, up } = seenFrom(playerEyes(), opening, gaze)
  camera.position.set(...eye)
  camera.up.set(...up)
  camera.lookAt(target.set(eye[0] + forward[0], eye[1] + forward[1], eye[2] + forward[2]))
  const fov = lensFov(camera.aspect, opening)
  halfHeight = Math.tan((fov * Math.PI) / 360)
  if (camera.fov !== fov) {
    camera.fov = fov
    camera.updateProjectionMatrix()
  }
  camera.updateMatrixWorld()
}
