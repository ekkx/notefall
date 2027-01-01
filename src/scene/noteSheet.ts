// The sheet: the flat coordinate system everything that belongs to the falling notes is laid out in (x along the keyboard, y from the hit line
// up, z = nearness), and how it stands in the world: turned up about the hit line by `notesAngle`. At 0 it lies in the plane of the keys, and seen from above the two are the same;
// at 90 it stands upright behind the keys: sheet y is then the height over them, sheet z the nearness to the player. With the hit line as a bar it stands farther back (`notesEndAt`). How the parts on it lie goes by where the camera is (footLine.ts).
import * as THREE from 'three'
import { KEYBOARD_LAYOUT, NOTE_HIT_Y } from '../keyboard/layout'
import type { Settings } from '../store'
import { endAt, layerFor, layerZ, LINE_Z, sightOver } from './footLine'

/** The camera layer of what gives light on the sheet (WallLight.tsx draws it alone). */
export const WALL_LAYER = 13
/** From this angle on (deg) all that a raised sheet brings with it is there in full: its light on keys and hands, the board at its foot. Below, it comes in from nothing. */
const RISEN_DEG = 25

/** How the sheet stands: angle (deg), its cosine and sine, how far what a raised sheet brings is there (0..1), and how far the camera looks at it (1) and not along it (0, `fadeNear`). `deep`: `layerFor`
 *  in footLine.ts. `back`, `high`: `notesEndAt`. */
export const stand = { deg: 0, cos: 1, sin: 0, risen: 0, faced: 1, deep: 1, back: 0, high: 0 }
type End = readonly [back: number, high: number]
const AT_THE_KEYS: End = [0, 0]
/** Where the notes end (wu): so far behind the keys' end, level, and then so high on the sheet. At the upper edge of the bar, which has its distance from the keys; else at the keys' end itself. All that
 *  belongs to the notes goes along, for it is the sheet that is moved: on it they always end at `NOTE_HIT_Y`. */
export const notesEndAt = (s: Pick<Settings, 'hitLineEnabled' | 'hitLineStyle' | 'hitBarDistance' | 'hitBarHeight'>): End =>
  s.hitLineEnabled && s.hitLineStyle === 'bar' ? [s.hitBarDistance, s.hitBarHeight] : AT_THE_KEYS
/** How far this is the picture from straight above (`layerFor`): what has to stay in it as it was released, and is something else from anywhere else, goes by this alone. */
export const aboveU = { uAbove: { value: 1 } }
/** How far the glow of line and landings lies over what is under the line, as something added to the picture: from straight above, and over the footage of a hand video. From anywhere else they are real
 *  light there, by the materials of the keys. */
export const glowU = { uGlowOver: { value: 1 }, /** and so far under the notes' end (wu) there is still something that it touches: the bar */ uGlowDown: { value: 0 } }
/** Are the sheet's coordinates the world's? */
export const sheetLies = (): boolean => stand.deg === 0 && stand.back === 0 && stand.high === 0
/** Sheet z of what lies at `z` in the picture from above. */
export const onSheetZ = (z: number): number => layerZ(z, stand.deep)

/** For the shaders that place a point of the sheet themselves: `projectionMatrix * viewMatrix * uSheet * point` (after `SHEET_GLSL`). */
export const sheetU = { uSheet: { value: new THREE.Matrix4() }, uNear: { value: new THREE.Vector4(0, 0, 0, -1) }, uNearTo: { value: 0 }, uSight: { value: new THREE.Vector3(0, 0, 1) } }
export const SHEET_GLSL = 'uniform mat4 uSheet;'
/** `nearThere(q)` = how far a point of the sheet is there for its distance to the camera (`fadeNear`): for all that comes down over the whole height of the sheet. */
export const NEAR_GLSL = `
uniform vec4 uNear;
uniform float uNearTo;
float nearThere(vec3 q) { return smoothstep(uNear.w, uNearTo, distance(q, uNear.xyz)); }`
/** For the shaders that ask where the sheet is (keysLight.ts): `stand` as (cos, sin). */
export const standU = { uStand: { value: new THREE.Vector2(1, 0) } }

/** Sheet to world: the matrix of a group for layers that are drawn with an ordinary model matrix (SheetGroup.tsx). */
export const sheetMatrix: THREE.Matrix4 = sheetU.uSheet.value
const inverse = new THREE.Matrix4()

const round = (v: number, to: number) => Math.round(v * to) / to
/**
 * Raises the sheet to this angle (deg, 0 to 90) for a camera at `eye` (none = from above), `footage`: over a hand video. Set once per frame, before anything that asks for it (`CameraSync`): with the
 * camera of the same frame, or it would lag behind at a cut. `end`: `notesEndAt`.
 */
export function standSheet(angle: number, eye?: readonly [number, number, number], footage = false, [back, high]: End = AT_THE_KEYS): void {
  const asked = THREE.MathUtils.clamp(angle || 0, 0, 90)
  const { deg, above, deep } = eye ? layerFor(eye, asked) : { deg: asked, above: 1, deep: asked === 0 ? 1 : 0 }
  aboveU.uAbove.value = above
  glowU.uGlowOver.value = footage ? 1 : above
  glowU.uGlowDown.value = high
  if (deg === stand.deg && deep === stand.deep && back === stand.back && high === stand.high) return
  const cos = round(Math.cos((deg * Math.PI) / 180), 1e9), sin = Math.sin((deg * Math.PI) / 180)
  Object.assign(stand, { deg, cos, sin, deep, back, high, risen: THREE.MathUtils.smoothstep(deg, 0, RISEN_DEG) })
  standU.uStand.value.set(cos, sin)
  if (sheetLies()) sheetMatrix.identity()
  // (about the hit line: sheet y = NOTE_HIT_Y, z = LINE_Z; and then moved to where the notes end)
  else sheetMatrix.set(
    1, 0, 0, 0,
    0, cos, -sin, NOTE_HIT_Y - cos * NOTE_HIT_Y + sin * LINE_Z + back + high * cos,
    0, sin, cos, LINE_Z - sin * NOTE_HIT_Y - cos * LINE_Z + high * sin,
    0, 0, 0, 1,
  )
  inverse.copy(sheetMatrix).invert()
}

const seen = new THREE.PerspectiveCamera()
seen.matrixAutoUpdate = false
/** `camera` as the sheet sees it: for `project`, `unproject` and rays in sheet coordinates. Good until the next call. */
export function sheetCamera(camera: THREE.Camera): THREE.Camera {
  if (sheetLies()) return camera
  seen.projectionMatrix.copy(camera.projectionMatrix)
  seen.projectionMatrixInverse.copy(camera.projectionMatrixInverse)
  seen.matrixWorld.multiplyMatrices(inverse, camera.matrixWorld)
  seen.matrixWorldInverse.multiplyMatrices(camera.matrixWorldInverse, sheetMatrix)
  return seen
}

/** Turns a ray of the world into sheet coordinates (in place). */
export function rayOnSheet(ray: THREE.Ray): THREE.Ray {
  return sheetLies() ? ray : ray.applyMatrix4(inverse)
}

/**
 * A raised sheet can come close to the camera, and at 90 degrees one straight over the keys has passed through it: what is near would fly over the whole picture. So it fades there,
 * from `uNearTo` to `uNear.w` before the eye (`uNear.xyz`, in sheet coordinates), and the more the camera looks along the sheet the sooner: what is left then is short, and goes
 * over from one side of the hit line to the other without a jump. While the sheet lies all of it is there. Set once per frame, when the camera stands (`placeCamera`).
 */
export function fadeNear(camera: THREE.Camera): void {
  sheetU.uNear.value.set(0, 0, 0, -1)
  sheetU.uNearTo.value = 0
  stand.faced = 1
  if (stand.deg === 0) return
  const { elements: m } = sheetCamera(camera).matrixWorld, before = m[14] - LINE_Z
  const toLine = Math.hypot(Math.max(0, Math.abs(m[12]) - KEYBOARD_LAYOUT.totalWidth / 2), m[13] - NOTE_HIT_Y, before)
  const u = (stand.faced = THREE.MathUtils.smoothstep(Math.abs(before) / toLine, 0, 0.3))
  sheetU.uNear.value.set(m[12], m[13], m[14], toLine * THREE.MathUtils.lerp(0.5, 0.15, u))
  sheetU.uNearTo.value = toLine * THREE.MathUtils.lerp(1, 0.45, u)
}

const sight: [number, number, number] = [0, 0, 1]
/** Sets where the line is for this camera, on the screen, for all that ends at it (`UNDER_LINE_GLSL`). Once per frame, when the camera stands (`placeCamera`). */
export function aimSight(camera: THREE.Camera): void {
  const lies = sheetLies(), m = lies ? null : sheetCamera(camera).matrixWorld.elements
  sheetU.uSight.value.set(...sightOver(m ? m[13] : camera.position.y, m ? m[14] : camera.position.z, sight))
}
/** The lowest sheet y at sheet z `z` that is not under the line on the screen. */
export const endOnSheet = (z: number): number => endAt(z, sight)

const clip = new THREE.Matrix4(), corner = new THREE.Vector4()
/** Half of what is asked for across: the keyboard, and what glows past its last keys. */
const HALF = KEYBOARD_LAYOUT.totalWidth / 2 + 0.5
/** How far over the hit line (sheet y) notes at sheet z `noteZ` can be seen in the picture of `camera`, at most `most`: the farthest of them may be at any edge of the picture. */
export function seenOnSheet(camera: THREE.Camera, noteZ: number, most: number): number {
  clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(sheetMatrix)
  // the strip over the keyboard, cut to the picture edge by edge before it is projected (a part of it may lie behind the camera): each corner as (x, y, w) and its height
  let shape = [[-HALF, 0], [HALF, 0], [HALF, most], [-HALF, most]].map(([x, h]) => {
    corner.set(x, NOTE_HIT_Y + h, noteZ, 1).applyMatrix4(clip)
    return [corner.x, corner.y, corner.w, h]
  })
  for (const [i, sign] of [[0, 1], [0, -1], [1, 1], [1, -1]]) {
    const inside = (c: number[]) => c[2] - sign * c[i]
    shape = shape.flatMap((c, n) => {
      const next = shape[(n + 1) % shape.length], a = inside(c), b = inside(next)
      const cut = a < 0 !== b < 0 ? [c.map((v, k) => v + (next[k] - v) * (a / (a - b)))] : []
      return a < 0 ? cut : [c, ...cut]
    })
  }
  return Math.max(0, ...shape.map((c) => c[3]))
}

const kept = new THREE.Ray()
/** The `raycast` of a mesh that is laid out on the sheet and placed by its shader: hits come back in sheet coordinates (`e.point`). */
export function raycastOnSheet<T extends THREE.Object3D>(own: (this: T, r: THREE.Raycaster, hits: THREE.Intersection[]) => void) {
  return function (this: T, raycaster: THREE.Raycaster, hits: THREE.Intersection[]): void {
    if (sheetLies()) return own.call(this, raycaster, hits)
    kept.copy(raycaster.ray)
    rayOnSheet(raycaster.ray)
    own.call(this, raycaster, hits)
    raycaster.ray.copy(kept)
  }
}
