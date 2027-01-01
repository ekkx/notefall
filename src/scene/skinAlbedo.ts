import { Vector3 } from 'three'
import { SKIN_FAIR } from '../hands/skinLook'
import type { Settings } from '../store'

/** 1 / linear(0xf0 / 255): the grey multiplier the skin material in meshHand.ts puts on the skin map, taken back by the photoreal look (its diffuse albedo is the baked skin map as it is: median luminance 0.34, the NIST human-skin set's median 0.375) */
export const SKIN_GREY_LINEAR = Math.pow((0xf0 / 255 + 0.055) / 1.055, 2.4)

/** The tone of the hands' skin: an albedo multiplier of the skin map (1 = the map as baked), on top of what makes it fair (`SKIN_FAIR`). */
export const SKIN_TONE = 0.4
/** "Hand brightness" (`photoHandBrightness`): a multiple of it. */
export const HAND_BRIGHTNESS_MIN = 0.2
export const HAND_BRIGHTNESS_MAX = 2
const inRange = (v: number) => Math.min(HAND_BRIGHTNESS_MAX, Math.max(HAND_BRIGHTNESS_MIN, v))
export const skinToneOf = (brightness: number): number => SKIN_TONE * inRange(brightness)
/** The default of `photoSkinTone`, which the row was before the hands had their present look: a tone of a darker skin in less light. */
const OLD_SKIN_TONE = 0.9
/** The default of `handsBrightness` in those days. */
const OLD_HANDS_BRIGHTNESS = 0.7
/**
 * Settings saved before `photoHandBrightness`. Photoreal: a row that was moved stays as many times lighter or darker than the default. Standard, whose row keeps its scale: the old default becomes the new
 * one, any other value stays. Settings that have `photoHandBrightness` are left as they are, or a 0.7 that somebody chose since then would be lost.
 */
export function carryHandBrightness(saved: Partial<Settings>): Partial<Settings> {
  const one = <T extends Partial<Settings>>(s: T): T => {
    const old = (s as { photoSkinTone?: unknown }).photoSkinTone
    return typeof old === 'number' && Number.isFinite(old) ? { ...s, photoHandBrightness: inRange(Math.round((100 * old) / OLD_SKIN_TONE) / 100) } : s
  }
  if (saved.photoHandBrightness !== undefined) return saved
  const own = { ...one(saved) }
  if (own.handsBrightness === OLD_HANDS_BRIGHTNESS) delete own.handsBrightness
  return Array.isArray(own.settingsKeyframes) ? { ...own, settingsKeyframes: own.settingsKeyframes.map((k) => ({ ...k, settings: one(k.settings) })) } : own
}
/** The tone at which the chroma shift is 1 (the lightest subject of the NIST set, the look before the row had its own default). */
export const SKIN_CHROMA_ANCHOR = 1.35

/**
 * How the skin's colour changes with its lightness, from the NIST reference set of human skin reflectance (100 subjects, forearm, D65, CIE 1931 2 degrees;
 * Cooksey, Allen, Tsai 2017; luminous reflectance 0.133 .. 0.461, median 0.374). For each subject the linear-sRGB channel over luminance, ln(c / Y) = a + b ln Y
 * (r^2 0.82 / 0.79 / 0.61): the slopes b of red / green / blue are the numbers below. A lighter skin is less red and more blue relative to its luminance
 * (less saturated, a little pinker), a darker one the reverse. Y of the model's skin map is `SKIN_MAP_Y`, so a tone m has Y = SKIN_MAP_Y * m, and the colour factor of
 * channel c is (m / SKIN_CHROMA_ANCHOR)^b: 1 at the anchor, richer below it, paler above it.
 * The measured set spans Y 0.133 .. 0.461, i.e. tones of about 0.39 .. 1.365. The trend is a regression over that span, so the chroma shift stops at its ends
 * (`skinAlbedoOf` clamps the tone it takes the shift from): past them a tone only scales all three channels together, the brightness of the same skin. Carried on, the
 * trend kept lowering red and raising blue (by 8 % and 14 % at 1.9), which under the cool room (diffuse light about 0.74 : 1 : 1.64 in R : G : B) put blue above green
 * and turned the lightest tones grey-mauve instead of light skin.
 */
export const NIST_SKIN_CHROMA_SLOPE: readonly [number, number, number] = [-0.2378, 0.0905, 0.3919]
export const SKIN_MAP_Y = 0.338
/** The skin map's mean colour over its skin texels (linear), the weights that keep the luminance of the tone's colour shift equal to the tone. */
const MAP_RGB: readonly [number, number, number] = [0.573, 0.295, 0.187]
const LUMA: readonly [number, number, number] = [0.2126, 0.7152, 0.0722]
/** The last tone the NIST set measured (its lightest subject, Y 0.461). */
export const SKIN_DATA_MAX_TONE = 0.461 / SKIN_MAP_Y
/** The first tone the NIST set measured (its darkest subject, Y 0.133). */
export const SKIN_DATA_MIN_TONE = 0.133 / SKIN_MAP_Y

/** The albedo multiplier (linear, per channel) for a tone: the grey taken back, times the tone, times the chroma shift (luminance-neutral, within the measured span). */
export function skinAlbedoOf(tone: number): [number, number, number] {
  const mc = Math.min(SKIN_DATA_MAX_TONE, Math.max(SKIN_DATA_MIN_TONE, tone)) // the chroma shift only inside the measured span
  const f = NIST_SKIN_CHROMA_SLOPE.map((b) => Math.pow(mc / SKIN_CHROMA_ANCHOR, b))
  let num = 0, den = 0
  for (let i = 0; i < 3; i++) { num += LUMA[i] * MAP_RGB[i] * f[i]; den += LUMA[i] * MAP_RGB[i] }
  const n = num / den
  const k = tone / SKIN_GREY_LINEAR / n, own = SKIN_FAIR.photoreal
  return [k * f[0] * own[0], k * f[1] * own[1], k * f[2] * own[2]]
}
/** The skin's albedo multiplier in the photoreal look (`uSkinAlb`, vec3): see `skinAlbedoOf`. */
export const skinAlbedoU = { value: new Vector3(...skinAlbedoOf(SKIN_TONE)) }
