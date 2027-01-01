import { Vector3 } from 'three'

/**
 * How the virtual hands look in both keyboard looks: fair skin that stands in nearly the keys' own light, with more contrast in its dark half than the keys have. One person: every number here is taken
 * against an unlit white key of the same look, seen from above.
 */

/** Contrast of the hands below the brightness of an unlit white key: 1.4 stops darker for each stop less light. Nothing brighter than that key changes. Fixed; `photoContrast` works on keys and hands together. */
export const HAND_CONTRAST = 1.4

const lin = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
/** The darkest unlit white key from above (linear): the pivot of the contrast, each channel with its own, so that skin in the keys' bluish light keeps its hue. */
export const KEY_AT: Record<Look, readonly number[]> = { photoreal: [82, 94, 124].map(lin), standard: [60, 60, 60].map(lin) }
type Look = 'photoreal' | 'standard'

/** The tone curve on one channel (the fit without the matrices), the light that it turns into y, and how steep it is there in stops against stops. */
export const toneCurve = (v: number): number => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081)
export const toneUncurve = (y: number): number => {
  const a = 1 - 0.983729 * y, b = 0.0245786 - 0.432951 * y, c = -(0.000090537 + 0.238081 * y)
  return (Math.sqrt(b * b - 4 * a * c) - b) / (2 * a)
}
const steepness = (v: number) => (Math.log(toneCurve(v * 1.01)) - Math.log(toneCurve(v / 1.01))) / (2 * Math.log(1.01))
/** How soft the bend at the pivot is (natural stops). */
const SOFT = 0.15

/** What the hands show of light v (times the exposure) on one channel, below the pivot; the shader's own words in numbers, for the tests. */
export function handShown(v: number, key: number): number {
  const at = toneUncurve(key), x = Math.min(Math.log(Math.max(v, 1e-6) / at), 0)
  return v >= at ? toneCurve(v) : key * Math.exp(HAND_CONTRAST * x + (HAND_CONTRAST - steepness(at)) * SOFT * (1 - Math.exp(x / SOFT)))
}

/** The room's light on the hands: three quarters of what a white key in the middle of the keyboard gets, as it shows through the contrast (the pivot is the key at the ends, which has .745 of that one's). */
const OF_KEYS_LIGHT = 0.75 * 0.745 ** ((HAND_CONTRAST - 1) / HAND_CONTRAST)
/** .. on the scene's own light on each look's skin. */
export const SKIN_ROOM: Record<Look, number> = { photoreal: 2.78 * OF_KEYS_LIGHT, standard: 0.66 * OF_KEYS_LIGHT }
/** Fair skin against the model's own mean color. Photoreal: times the albedo of its brightness (`skinAlbedoOf`); standard: the finished color. */
export const SKIN_FAIR: Record<Look, readonly number[]> = { photoreal: [0.989, 1.473, 2.07], standard: [0.6, 0.6, 0.584] }

/**
 * The skin in a lit room (`scene/roomLight.ts`). Its deep tone was chosen for the dark stage; the camera shows skin in a bright room nearly as it is. So the more of the light is the room's, the more it
 * shows its own fair color (`own`, against the color above), and as the camera closes it is set back to its place beside the white keys (`beside`). Only in the room's light: that of the lit keys and of a
 * flash falls on the skin as on the dark stage.
 */
const SKIN_IN_ROOM: Record<Look, { own: readonly number[]; beside: number }> = { photoreal: { own: [2.37, 3.03, 4.41], beside: 0.35 }, standard: { own: [4.2, 5.2, 7.4], beside: 0.28 } }
export const skinInRoomU = { uSkinInRoom: { value: new Vector3(1, 1, 1) } }
/** Once a frame. On the dark stage and below it is 1. `shift`: what the row for the hands' brightness has done to the hue already; in the lit room it is brightness alone, or a light hand turns gray. */
export function skinInRoom(look: Look, room: { share: number; on: number }, shift: readonly number[] = [1, 1, 1]): void {
  const { own, beside } = SKIN_IN_ROOM[look]
  skinInRoomU.uSkinInRoom.value.fromArray(own.map((v, i) => (v / shift[i]) ** room.share * beside ** room.on))
}

const vec3 = (a: readonly number[]) => `vec3(${a.map((x) => x.toFixed(6)).join(', ')})`
/** The model's own mean color in its picture (linear). */
export const MAP = new Vector3(0.573, 0.295, 0.187)
/**
 * `nfSkinMap`: the model's picture. It holds brown and gray patches, which the contrast turns into stains: of what is wider than strokes and pores only as much is kept as the contrast brings back, and little
 * of the change in hue.
 */
export const SKIN_MAP_GLSL = /* glsl */ `
vec3 nfSkinMap(sampler2D map, vec2 uv, float bias) {
  const vec3 LUM = vec3(0.2126, 0.7152, 0.0722), MEAN = ${vec3(MAP.toArray())};
  vec3 own = texture(map, uv, bias).rgb, wide = textureLod(map, uv, 5.0).rgb;
  float all = dot(MEAN, LUM), even = pow(all / max(dot(wide, LUM), 0.02), 0.5);
  return mix(own, MEAN * (dot(own, LUM) / all), 0.25) * even;
}`

/** `nfHandShown(v)`: v = light times exposure, below the pivot; `nfToneUncurve(y)`: the light that the tone curve turns into y. */
export const handContrastGlsl = (look: Look): string => {
  const at = KEY_AT[look].map(toneUncurve)
  return /* glsl */ `
const vec3 HAND_KEY = ${vec3(KEY_AT[look])}, HAND_AT = ${vec3(at)}, HAND_BEND = ${vec3(at.map((v) => (HAND_CONTRAST - steepness(v)) * SOFT))};
vec3 nfToneUncurve(vec3 y) {
  y = clamp(y, 0.0, 0.95);
  vec3 a = 1.0 - 0.983729 * y, b = 0.0245786 - 0.4329510 * y, c = -(0.000090537 + 0.238081 * y);
  return (sqrt(b * b - 4.0 * a * c) - b) / (2.0 * a);
}
vec3 nfHandShown(vec3 v) {
  vec3 x = min(log(max(v, 1e-6) / HAND_AT), 0.0);
  return HAND_KEY * exp(${HAND_CONTRAST.toFixed(2)} * x + HAND_BEND * (1.0 - exp(x / ${SOFT.toFixed(2)})));
}`
}

/**
 * In place of three's tone mapping on the skin. `filmed`: the camera's curve comes later (`cameraLook.ts`), so what is written is the light which that one turns into the color to show; else the color itself.
 */
export const handToneGlsl = (filmed: boolean): string => /* glsl */ `
#if defined( TONE_MAPPING ) && !defined( NF_SSS_PRE ) && !defined( NF_SSS_RING ) && !defined( WRIST_DEPTH )
{
  vec3 c = gl_FragColor.rgb;
  ${filmed
    ? `float k = uFcP.y * toneMappingExposure / 0.6;
  gl_FragColor.rgb = mix(nfToneUncurve(nfHandShown(c * k)) / k, c, step(HAND_AT, c * k));`
    : `vec3 v = c * toneMappingExposure / 0.6;
  gl_FragColor.rgb = mix(nfHandShown(v), toneMapping(c), smoothstep(0.9 * HAND_AT, 1.2 * HAND_AT, v));`}
}
#endif
${filmed ? '#include <tonemapping_fragment>' : ''}`
