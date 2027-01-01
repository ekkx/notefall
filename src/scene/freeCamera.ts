// What the picture shows and how it lies on the screen when the camera does not look straight down as it always did (scene/orbit.ts).
import * as THREE from 'three'
import { NOTE_HIT_Y } from '../keyboard/layout'
import { LINE_Z } from './footLine'
import { aimSight, fadeNear, seenOnSheet, sheetCamera, sheetLies, stand } from './noteSheet'
import { isClassicUp, orbitOf } from './orbit'
import { MAX_LIVE_VISIBLE_ABOVE_HIT } from './visibleTop'
import { wallIn } from './wallMade'
import type { Settings } from '../store'

let placed: THREE.PerspectiveCamera | null = null
let height: number | null = null
let heading = 0
let distance = 0
/** How far it is on the player's head: 1, or on its way there or back. */
let worn = 0
let back = false
let turnedOver = false
/**
 * Set once per frame, when the camera stands (`CameraSync`): `place` = one that goes around the piano, 'head' = the player's eyes (playerView.ts), null = one that was set before
 * there was a way around the piano, or the default: its picture stays as it always was. `onHead`: how far a camera is on its way to the eyes (0..1), so that nothing jumps when it gets there.
 */
export function placeCamera(camera: THREE.PerspectiveCamera, place: Pick<Settings, 'cameraPos' | 'cameraLookAt' | 'cameraUp'> | 'head' | null, onHead = 0): void {
  placed = camera
  worn = place === 'head' ? 1 : onHead
  const o = place && place !== 'head' && orbitOf(place)
  height = o ? o.height : null
  heading = o ? o.heading : 0
  distance = o ? o.distance : 0
  back = turnedOver = false
  if (!sheetLies() || o) camera.updateMatrixWorld()
  fadeNear(camera)
  aimSight(camera)
  if (place === 'head' || (!o && sheetLies())) return
  const seen = sheetCamera(camera).matrixWorld.elements
  back = seen[14] < NOTE_HEIGHT
  turnedOver = seen[5] < 0
}
/** Sheet z the notes lie at (`NOTE_PLANE_Z`), near enough. */
const NOTE_HEIGHT = 0.1
export const cameraIsClassic = (): boolean => height === null && !worn
/** How much the camera looks straight down (1) and not across (0). */
export const fromAbove = (): number => (1 - worn) * (height === null ? 1 : THREE.MathUtils.smoothstep(height, 60, 90))
/** How much the camera looks along the fall (1) and not across it or against it (0): what is made for the picture, and not for the room, goes by it. */
export const alongTheFall = (): number => THREE.MathUtils.smoothstep(Math.cos((heading * Math.PI) / 180), 0.8, 0.97)
/** Does the camera look through the raised notes at the arms? */
export const armsBehindNotes = (): boolean => back
/** How far a background picture stands on the sheet (1) and not on the screen (0): behind raised notes it is their wall, and one on the screen would go along with the head. */
export const pictureOnSheet = (): number => THREE.MathUtils.lerp(back ? 0 : (1 - fromAbove()) * alongTheFall() * stand.risen, 1, worn)

/**
 * Height of the picture over the hit line (wu) for what is measured in it (stars, floating lights). Across the keys they are things in the room, of one size: the real height
 * changes with every move of the head and of the hand. Straight down it is the picture's, as from above.
 */
export const NOTE_AREA_ACROSS = 4.6
/** As much of half a picture's height as is over the hit line in the default one. */
const OVER_HIT_LINE = 1.14
export const noteArea = (): number => THREE.MathUtils.lerp(NOTE_AREA_ACROSS, placed ? (OVER_HIT_LINE * distance) / placed.projectionMatrix.elements[5] : NOTE_AREA_ACROSS, fromAbove())

/** Between these angles over the keys (deg) the board goes out of a camera's sight. */
const LOOKED_DOWN: [number, number] = [68, 76]
/**
 * How far the board behind the keys (fallboard.ts) is there for a camera at `eye`, 0..1: it stands with the raised sheet.
 * It is for whoever looks at the keys from before them. Looked down on, it would be a dark band over the picture behind the notes, and the mirrored keys a second row, nearly as
 * bright as the keys. A head hardly comes that high, and if it does, nothing may come and go with its moves. Nothing of it is there before it is made (`wallIn`).
 */
export function boardIsThere(eye: THREE.Vector3): number {
  const down = THREE.MathUtils.smoothstep((Math.atan2(eye.z - LINE_Z, NOTE_HIT_Y - eye.y) * 180) / Math.PI, ...LOOKED_DOWN)
  return stand.risen * wallIn('raised') * (1 - (1 - worn) * down)
}

/** What a text on the sheet, or on the keys, is multiplied with in width and height so that it can be read from here. */
export function readable(onKeys = false): { x: 1 | -1; y: 1 | -1 } {
  const y = (onKeys ? height !== null && placed!.matrixWorld.elements[5] < 0 : turnedOver) ? -1 : 1
  return { x: !onKeys && back ? (-y as 1 | -1) : y, y }
}

let flipped = false
const watched = new WeakSet<object>()
/**
 * A flat layer on the sheet has a front only, and is left out where one sees its back. A material for both sides would be another program, made in the middle of a turn;
 * three takes the side from the sign of the matrix, so that sign goes with the camera of the draw. Call it every frame: React may have set `onBeforeRender` anew.
 */
export function fromBothSides(...meshes: (THREE.Object3D | null)[]): void {
  for (const m of meshes) {
    if (!(m as THREE.Mesh | null)?.isMesh) continue
    const own = m!.onBeforeRender
    if (watched.has(own)) continue
    const watch: typeof own = function (this: THREE.Object3D, ...a) {
      flipped = back && a[2] === placed
      own.apply(this, a)
    }
    watched.add(watch)
    m!.onBeforeRender = watch
    m!.matrixWorld.determinant = function () {
      return THREE.Matrix4.prototype.determinant.call(this) * (flipped ? -1 : 1)
    }
  }
}
/** The `raycast` of such a layer finds it from its back too. */
export function raycastBothSides<T extends THREE.Mesh>(own: (this: T, r: THREE.Raycaster, hits: THREE.Intersection[]) => void) {
  return function (this: T, r: THREE.Raycaster, hits: THREE.Intersection[]): void {
    const material = this.material as THREE.Material
    const { side } = material
    if (back) material.side = THREE.DoubleSide
    own.call(this, r, hits)
    material.side = side
  }
}

/** Sheet y of the farthest point of the plane at sheet z `noteZ` in the picture: it may be at any edge. */
export const sheetTop = (noteZ: number): number =>
  NOTE_HIT_Y + (placed ? seenOnSheet(placed, noteZ, MAX_LIVE_VISIBLE_ABOVE_HIT) : MAX_LIVE_VISIBLE_ABOVE_HIT)

/** Which way the keyboard and the fall run on the screen: -1 = the other way than from the player's side. */
export function onScreen(s: Pick<Settings, 'cameraView' | 'cameraPos' | 'cameraLookAt' | 'cameraUp'>): { keys: 1 | -1; fall: 1 | -1 } {
  if (s.cameraView === 'player' || isClassicUp(s.cameraUp)) return { keys: 1, fall: 1 }
  const back = Math.abs(orbitOf(s).heading) > 90
  // (what is later is farther up on the sheet)
  return { keys: back ? -1 : 1, fall: s.cameraUp[1] * stand.cos + s.cameraUp[2] * stand.sin < 0 ? -1 : 1 }
}

/**
 * Is the camera so far behind the hit line that it sees the keys' back ends? From there the keyboard is closed by a piece of its own (KeysBack.tsx). Not yet a few degrees from straight above, where the piece would be thinner than a line, and never for a camera from before.
 */
const BACK_FROM = Math.tan((5 * Math.PI) / 180)
export const seesKeysBack = (camera: THREE.Vector3): boolean => !cameraIsClassic() && camera.y - NOTE_HIT_Y > BACK_FROM * Math.max(0, camera.z)
