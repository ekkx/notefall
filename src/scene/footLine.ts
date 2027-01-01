// The back end of the keyboard, in section (y along the keys, z up): one piece of a piano that stands still, whatever the camera does. The keys end at an upright board of black lacquer, a strip of red
// felt lies at its foot behind the black keys, and right over the board, 14 mm over the white keys, runs the hit line (KeysEnd.tsx). Notes, line, flash and sparks lie over the picture of the piano like
// something added to a film, and the line is where they all end.
import * as THREE from 'three'
import { KEYBOARD_LAYOUT, NOTE_HIT_Y } from '../keyboard/layout'

/** Height of the hit line over the white keys (wu; the black ones are 0.125 high). In the picture from above it is the sheet z of all that lies there. */
export const LINE_Z = 0.14
/** The board's face: up to here the black keys have their full section, their rounded ends stand in it. */
export const BOARD_Y = NOTE_HIT_Y - 0.01
/** Where the drawn keys are cut. The board hides that; seen from straight above there is no board, and the cut leans by 0.5 mm at the black keys' tops, so that the released camera sees them end at the line too. */
export const KEYS_CUT = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(0, -12, 0.001 - NOTE_HIT_Y).normalize(), new THREE.Vector3(0, NOTE_HIT_Y - 0.001, 0))
/** So far the felt goes behind the board where no glow lies over the keys' ends (KeysEnd.tsx): to the cut, as high as the felt is. */
export const FELT_BACK_Y = NOTE_HIT_Y

const smooth = (v: number, [a, b]: readonly [number, number]): number => {
  const u = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return u * u * (3 - 2 * u)
}
const deg = (rad: number): number => (rad * 180) / Math.PI

/** How high an eye at (y, z) stands over the hit line, deg: 0 = level with it, before the keys; 90 = straight above; over that it is behind the line. */
export const seenAt = (y: number, z: number): number => deg(Math.atan2(z - LINE_Z, NOTE_HIT_Y - y))
/** The picture from straight above goes over into the others between these angles from it (deg). (The player's head comes up to 23: nothing may change with its moves.) */
const ABOVE = [8, 20] as const
/** As the sheet is raised to this angle (deg), too. */
const RAISED = [0, 10] as const
/** An upright sheet has come through an eye that is straight above: the notes would lie on the keys' side of the line. For such an eye it ends this far before (deg). */
const NOT_THROUGH = 3
/** So far from the middle of the keyboard (wu) an eye counts as over it, not beside it. */
const BESIDE_FROM = KEYBOARD_LAYOUT.totalWidth / 4

/**
 * How the layer lies for an eye there: `deg` = the angle of the notes, the one asked for but for an eye that the sheet would come through; `above` = how far this is the picture from straight above;
 * `deep` = how far the parts keep the depths they have in it (1), which put each over its key, or lie in one plane with the line (0), without which they are off it from anywhere else.
 */
export function layerFor([x, y, z]: readonly [number, number, number], notesAngle: number): { deg: number; above: number; deep: number } {
  const above = 1 - smooth(deg(Math.atan2(Math.hypot(Math.max(0, Math.abs(x) - BESIDE_FROM), y - NOTE_HIT_Y), z - LINE_Z)), ABOVE)
  const stands = notesAngle - above * Math.max(0, notesAngle - (180 - NOT_THROUGH - seenAt(y, z)))
  return { deg: stands, above, deep: above * (1 - smooth(stands, RAISED)) }
}
/** Sheet z of a part that lies at `z` in the picture from above. */
export const layerZ = (z: number, deep: number): number => (deep === 1 ? z : LINE_Z + (z - LINE_Z) * deep)

/** An eye that is closer than this to the sheet's own plane (sine of the angle) sees it from its edge: there the plane through the eye and the line tells nothing. */
const EDGE_ON = 0.02
/**
 * The plane through the eye and the line, in sheet coordinates: `out` = (y, z, offset) with y * p.y + z * p.z + offset > 0 where p is on the notes' side of the line on the screen.
 * `eyeY`, `eyeZ`: the eye in sheet coordinates (`sheetCamera`).
 */
export function sightOver(eyeY: number, eyeZ: number, out: [number, number, number]): [number, number, number] {
  const y = eyeY - NOTE_HIT_Y, z = eyeZ - LINE_Z, far = Math.hypot(y, z)
  if (Math.abs(z) < EDGE_ON * far) return Object.assign(out, [0, 0, 1])
  const s = Math.sign(z) / far
  return Object.assign(out, [z * s, -y * s, (y * LINE_Z - z * NOTE_HIT_Y) * s])
}
/**
 * `underLine(p)` (p in sheet coordinates): nothing of the notes is drawn there. On the sheet that is the cut at the line; the second part is the same on the screen, for what does not lie in the
 * sheet's own plane. `uSight` = `sightOver`.
 */
export const UNDER_LINE_GLSL = /* glsl */ `
uniform vec3 uSight;
bool underLine(vec3 p) { return p.y < ${NOTE_HIT_Y.toFixed(6)} || dot(uSight, vec3(p.yz, 1.0)) < 0.0; }
`
type Sight = readonly [number, number, number]
/** The same here. */
export const underLine = (y: number, z: number, [a, b, c]: Sight): boolean => y < NOTE_HIT_Y || a * y + b * z + c < 0
/** The lowest sheet y at sheet z `z` that is not under the line. */
export const endAt = (z: number, [a, b, c]: Sight): number => (a ? Math.max(NOTE_HIT_Y, -(b * z + c) / a) : NOTE_HIT_Y)
