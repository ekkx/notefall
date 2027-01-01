import { fitUniforms } from '../keyboard/keyAreaLight'
import { meanKeyIrradiance } from '../keyboard/keepBrightness'
import { REAL, keySceneK, onRealLookChange } from './contactShading'
import { emitterFade, look, lookPresetValues } from './realLook'
import { SKIN_TONE, skinAlbedoOf, skinAlbedoU, skinToneOf } from './skinAlbedo'
import { BASE_CAMERA_TUNING, cameraTuning, setFilmGrade } from './cameraLook'
import { defaultSettings, type Settings } from '../store'
import { room } from './roomLight'
import { skinInRoom } from '../hands/skinLook'

/**
 * The photoreal rows of Customize -> Keyboard, turned into the look's numbers. `applyPhotoLook(rs)` runs once per frame from the settings driver
 * (resolved settings, so keyframes and the export see the same numbers) and writes the shared uniforms only when a value changed. Every
 * number is worked out from the rows on every change (the rows' defaults are the shipped picture, which is not always the tuned base numbers).
 *
 *  - stage: `photoRoomLevel` scales the stage's own light (the lamp over the keys, the black keys' room reflection, the scene's lights on keys and hands)
 *    and `photoRoomColor` replaces its tint with the colour's hue at the tint's own brightness. The lit key's light sheet is separate.
 *  - room: over 0 of `roomBrightness` its light comes on top (`roomLight.ts`): the scene's lights are as much stronger there (`Scene.tsx`), and here the tint goes over to its color.
 *  - light: the sheet's size / distance / sideways spread; radiance follows with `keepBrightnessLe` so a wider or farther sheet keeps the lit key's level.
 *  - skin: the albedo multiplier.
 *  - camera finish: multiples of the tuned grain / softness / fringing / vignette; off = none of them.
 */

export const MM = 0.01 // 1 mm = 0.01 wu

/** Sideways spread 0..1 -> the lobe's exponent (radiant intensity ~ cos^n): 0.5 = 20 (the look's own), 1 = 1, 0 = 400. */
export const lobeExponent = (spread: number): number => Math.pow(400, 1 - Math.min(1, Math.max(0, spread)))
export const spreadOfExponent = (n: number): number => 1 - Math.log(Math.max(1, n)) / Math.log(400)

const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b
/** The room tint (linear multipliers) a hex colour gives: its hue at the look's own tint luminance, no channel above 2.5. */
export function roomTintOf(hex: string, base: readonly [number, number, number]): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return [base[0], base[1], base[2]]
  const n = parseInt(m[1], 16)
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255
  const L = Math.max(lum(r, g, b), 0.05)
  const k = lum(base[0], base[1], base[2]) / L
  const mx = Math.max(r, g, b) * k
  const c = mx > 2.5 ? (2.5 / mx) * k : k
  return [r * c, g * c, b * c]
}

export type PhotoSettings = Pick<Settings, 'photoRoomLevel' | 'photoRoomColor' | 'photoHandBrightness' | 'photoLightSpread' | 'photoLightFade' | 'photoLightSizeMm' | 'photoLightDistanceMm' | 'cameraLookEnabled' | 'cameraGrain' | 'cameraGrainSize' | 'cameraBlur' | 'cameraFringe' | 'cameraVignette' | 'photoContrast' | 'photoSaturation' | 'photoShadows' | 'photoHighlights'>
export const PHOTO_KEYS: (keyof PhotoSettings)[] = ['photoRoomLevel', 'photoRoomColor', 'photoHandBrightness', 'photoLightSpread', 'photoLightFade', 'photoLightSizeMm', 'photoLightDistanceMm', 'cameraLookEnabled', 'cameraGrain', 'cameraGrainSize', 'cameraBlur', 'cameraFringe', 'cameraVignette', 'photoContrast', 'photoSaturation', 'photoShadows', 'photoHighlights']

const same = (a: number, b: number) => Math.abs(a - b) < 1e-6
export const isDefaultPhoto = (s: PhotoSettings): boolean => PHOTO_KEYS.every((k) => (typeof s[k] === 'number' ? same(s[k] as number, defaultSettings[k] as number) : s[k] === defaultSettings[k]))

let leCache: { key: string; le: number } | null = null
let e0: number | null = null
const q = (v: number, step: number) => Math.round(v / step) * step
/** Radiance that keeps the lit key's mean level with this sheet (`keepBrightnessLe`'s rule; the look's own irradiance is worked out once, the sheet's values are rounded so a keyframe animating them does one integral a frame at most). */
function sheetLe(dy: number, w: number, dir: number): number {
  const base = lookPresetValues('a')
  if (same(dy, base.wallDy) && same(w, base.wallW) && same(dir, base.wallDir)) return base.wallLe
  const dyq = q(dy, 0.0005), wq = q(w, 0.0005), dq = Number(dir.toPrecision(3))
  const key = `${dyq.toFixed(4)},${wq.toFixed(4)},${dq}`
  if (leCache?.key === key) return leCache.le
  e0 ??= meanKeyIrradiance(base.wallDy, base.wallW, base.wallH, base.wallZ0, base.wallDir)
  const e1 = meanKeyIrradiance(dyq, wq, base.wallH, base.wallZ0, dq)
  const le = e1 > 1e-12 ? (base.wallLe * e0) / e1 : base.wallLe
  leCache = { key, le }
  return le
}

let lastSig = ''
let touched = false
// a look switch rewrites the shared uniforms from the look's own numbers (`applyLook`): write the rows' numbers again
onRealLookChange(() => { lastSig = '' })
/** The room level's base: the scene lights' strength on keys and hands in the look (`keySceneK` is only ever written here). */
export const BASE_KEY_SCENE_K = { x: 0.95, y: 0.8 }

/** Once per frame (photoreal only). Cheap: returns at once while nothing changed. */
export function applyPhotoLook(s: PhotoSettings): void {
  if (!REAL) {
    // the standard look: nothing of the rows stays in the shared uniforms
    if (lastSig !== '' || touched) {
      lastSig = ''
      touched = false
      setFilmGrade(1, 1, 0, 0)
      keySceneK.value.set(BASE_KEY_SCENE_K.x, BASE_KEY_SCENE_K.y)
      skinAlbedoU.value.set(...skinAlbedoOf(SKIN_TONE))
      Object.assign(cameraTuning, BASE_CAMERA_TUNING)
    }
    return
  }
  touched = true
  const sig = `${PHOTO_KEYS.map((k) => s[k]).join('|')}|${room.stage}|${room.on}`
  if (sig === lastSig) return
  lastSig = sig
  // Every number is written from the rows each time, with no "at the defaults do nothing" shortcut: the picture is always what the rows say (the
  // defaults of the camera finish are not the tuned numbers themselves), nothing is left over from an earlier look or row value, and a first touch of
  // a slider cannot change anything else.
  // colour grading of the filmed part: independent of the rest (identity at 1 / 1 / 0 / 0)
  setFilmGrade(s.photoContrast, s.photoSaturation, s.photoShadows, s.photoHighlights, room.exposure)
  // the stage, and the room beside it
  const lvl = Math.max(0, s.photoRoomLevel) * room.stage
  const base: [number, number, number] = [look.keyTintR, look.keyTintG, look.keyTintB], own = roomTintOf(s.photoRoomColor, base)
  // (one tint for the light of both, each as far as it is there)
  const t = room.share ? own.map((v, i) => v + (lum(...base) * room.tint[i] - v) * room.share) : own
  fitUniforms.uFit4.value.set(t[0], t[1], t[2], 0)
  fitUniforms.uRoom.value.set(look.roomY, look.roomH, look.roomLamp * lvl, look.blackRoom * lvl * room.mirrored)
  // (the scene's lights are the stage's and the room's together: 1 + added)
  const k = (lvl + room.added) / (1 + room.added)
  keySceneK.value.set(BASE_KEY_SCENE_K.x * k, BASE_KEY_SCENE_K.y * k)
  // the lit key's light sheet
  const dy = (s.photoLightDistanceMm * MM)
  const halfW = (s.photoLightSizeMm * MM) / 2
  const dir = lobeExponent(s.photoLightSpread)
  fitUniforms.uWall.value.set(dy, look.wallH, halfW, sheetLe(dy, halfW, dir))
  fitUniforms.uShadow.value.set(halfW, look.blackRough, dir, look.emitterDx)
  emitterFade.release = Math.max(0, s.photoLightFade)
  // skin
  const tone = skinToneOf(s.photoHandBrightness), skin = skinAlbedoOf(tone), first = skinAlbedoOf(SKIN_TONE)
  skinAlbedoU.value.set(...skin)
  skinInRoom('photoreal', room, skin.map((v, i) => (v / first[i]) * (SKIN_TONE / tone)))
  // camera finish
  const on = s.cameraLookEnabled
  cameraTuning.grain = on ? BASE_CAMERA_TUNING.grain * s.cameraGrain : 0
  cameraTuning.grainSize = BASE_CAMERA_TUNING.grainSize * s.cameraGrainSize
  cameraTuning.blur = on ? BASE_CAMERA_TUNING.blur * s.cameraBlur : 0
  cameraTuning.ca = on ? BASE_CAMERA_TUNING.ca * s.cameraFringe : 0
  cameraTuning.vig = on ? BASE_CAMERA_TUNING.vig * s.cameraVignette : 0
}
