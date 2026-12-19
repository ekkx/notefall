import { REAL, flag, keyGrade, onRealLookChange } from './contactShading'
import { fitUniforms } from '../keyboard/keyAreaLight'
import { NOTE_HIT_Y } from '../keyboard/layout'

/**
 * The photoreal look's numbers: one parameter set, every field a physical quantity of the scene (the shipped look A; dev `?look=` picks one of the two
 * variants kept for comparison, the dev panel "Real light" edits every number and resets to the preset).
 *
 *  keyExposure / keyTint*   the room's light level and colour on the keys (and the black keys' plastic)
 *  roomLamp / roomH / roomY the room line lamp over the keys' front (radiance, height, offset in front of the front edge)
 *  wall*                    the lit key's light sheet: offset behind the hit line, bottom edge height (wallZ0), height, half width, radiance
 *  wallW              also the source half width the black keys' shadows see (one source, one size); wallDir = its sideways emission directionality (radiant intensity ~ cos^n)
 *  blackRoom                the dim room environment the black plastic reflects
 */
export type LookParams = {
  keyExposure: number; keyTintR: number; keyTintG: number; keyTintB: number
  roomLamp: number; roomH: number; roomY: number
  wallDy: number; wallZ0: number; wallH: number; wallW: number; wallLe: number
  wallDir: number
  /** 1 = the sideways lobe is measured from the NEAREST point of the sheet (straight-edged strip of the sheet's width), 0 / unset = from its middle (a fan) */
  wallLobeNear?: number
  /** the sheet's vertical emission lobe: cos^m about an axis tilted down by wallTilt degrees (0 / 0 = Lambertian) */
  wallDirV: number; wallTilt: number
  /** the case's fallboard over the gap between the sheet and the keys: on (1) / off (0), its height (wu), how far its front edge overhangs the keys' back edge (wu, toward the player) */
  caseOn: number; caseH: number; caseEdge: number
  fadeAttack: number; fadeRelease: number
  emitterDx: number; blackRough: number
  blackRoom: number
}

/** Look A, the shipped one (owner, 2026-12-19): the sheet 0.4 wu behind the keys, its bottom lifted to 0.25 wu and 0.19 wu high, half width 0.14, cos^20 sideways, radiance 10570: the black keys' shadow wedges (about 23 deg) reach the white keys' front edge and the lit key keeps its level. */
export const LOOK_A: LookParams = {
  keyExposure: 2, keyTintR: 0.4, keyTintG: 0.55, keyTintB: 0.97,
  roomLamp: 0.15, roomH: 0.9, roomY: 0.3,
  wallDy: 0.4, wallZ0: 0.25, wallH: 0.19, wallW: 0.14, wallLe: 10570,
  wallDir: 20,
  wallDirV: 0, wallTilt: 0,
  caseOn: 1, caseH: 0.44, caseEdge: 0,
  fadeAttack: 0.05, fadeRelease: 0.04,
  emitterDx: 0, blackRough: 0.25,
  blackRoom: 0.6,
}
/** dev: `a-prev3`, the sheet one key wide (0.1175 half width) 0.22 wu behind the keys, the sideways lobe taken from the nearest point of the sheet: a straight strip with straight edges. */
const LOOK_A_PREV3: LookParams = { ...LOOK_A, wallDy: 0.22, wallW: 0.1175, wallLe: 12590, wallDir: 50, wallLobeNear: 1 }
/** dev: `a-straight`, `a-prev3` with the sheet 0.35 wu behind the keys (smaller black-key side shadows beside the lit key; radiance refitted with `keepBrightnessLe`). */
const LOOK_A_STRAIGHT: LookParams = { ...LOOK_A_PREV3, wallDy: 0.35, wallLe: 15490 }

export type LookId = 'a' | 'a-straight' | 'a-prev3'
export const LOOK_IDS: LookId[] = ['a', 'a-straight', 'a-prev3']
const LOOKS: Record<LookId, LookParams> = { a: LOOK_A, 'a-straight': LOOK_A_STRAIGHT, 'a-prev3': LOOK_A_PREV3 }
/** dev `?look=` picks the look-A variant the photoreal look starts with (production: look A) */
const urlLook = (): LookId => (LOOK_IDS.find((id) => flag('look', id) && id !== 'a') ?? 'a')

/** The preset a parameter's reset button returns to. */
export const lookPresetValues = (id: LookId): LookParams => LOOKS[id]
export const LOOK_START: LookId = urlLook()
/** A lit key's emitter radiance while its key is held (what `keyGlowDecay` reached before), and its ramp times in seconds (time constants). */
export const EMITTER_ON = 0.6
export const emitterFade = { attack: 0.05, release: 0.04 }
/** Dev panel switch "Show light sources" (an overlay, see LightSourceOverlay). */
export const lightViz = { on: false }
export const look: LookParams = { wallLobeNear: 0, ...LOOKS[LOOK_START] }

export function applyLook(p: LookParams = look) {
  keyGrade.value.x = p.keyExposure
  fitUniforms.uFit4.value.set(p.keyTintR, p.keyTintG, p.keyTintB, 0)
  fitUniforms.uRoom.value.set(p.roomY, p.roomH, p.roomLamp, p.blackRoom)
  fitUniforms.uWall.value.set(p.wallDy, p.wallH, p.wallW, p.wallLe)
  fitUniforms.uWallB.value = p.wallZ0
  fitUniforms.uCase.value.set(p.caseOn, p.caseH, NOTE_HIT_Y - p.caseEdge, 0)
  fitUniforms.uWallV.value.set(p.wallDirV, (p.wallTilt * Math.PI) / 180, 0, 0)
  emitterFade.attack = p.fadeAttack; emitterFade.release = p.fadeRelease
  fitUniforms.uShadow.value.set(p.wallW, p.blackRough, p.wallDir, p.emitterDx)
  fitUniforms.uCull.value.w = p.wallLobeNear ?? 0
}

/** Load a preset into the live parameters (panel / console). */
export function setLookPreset(id: LookId) {
  Object.assign(look, { wallLobeNear: 0 }, LOOKS[id])
  applyLook()
}

// the look's numbers go into the shared uniforms whenever the photoreal look is switched on (they are unused, and cost nothing, in the standard look)
applyLook()
onRealLookChange(() => { if (REAL) applyLook() })
if (import.meta.env.DEV && typeof window !== 'undefined') Object.assign(window as unknown as Record<string, unknown>, { __nfLook: look, __nfLookApply: applyLook, __nfLookPreset: setLookPreset, __nfLightViz: lightViz })
