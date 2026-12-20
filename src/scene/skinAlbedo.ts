import { Vector3 } from 'three'

/** 1 / linear(0xf0 / 255): the grey multiplier the skin material in meshHand.ts puts on the skin map, taken back by the photoreal look (its diffuse albedo is the baked skin map as it is: median luminance 0.34, the NIST human-skin set's median 0.375) */
export const SKIN_GREY_LINEAR = Math.pow((0xf0 / 255 + 0.055) / 1.055, 2.4)

/** The skin tone setting's default (`photoSkinTone`, shown as "Hand brightness"; an albedo multiplier of the skin map, 1 = the map as baked). */
export const DEFAULT_SKIN_TONE = 0.9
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
/** Highest tone that can be asked for (the slider's end). */
export const SKIN_TONE_MAX = 1.9
export const SKIN_TONE_MIN = 0.3
/** The last tone the NIST set measured (its lightest subject, Y 0.461). */
export const SKIN_DATA_MAX_TONE = 0.461 / SKIN_MAP_Y
/** The first tone the NIST set measured (its darkest subject, Y 0.133). */
export const SKIN_DATA_MIN_TONE = 0.133 / SKIN_MAP_Y

/** The albedo multiplier (linear, per channel) for a tone: the grey taken back, times the tone, times the chroma shift (luminance-neutral, within the measured span). */
export function skinAlbedoOf(tone: number): [number, number, number] {
  const m = Math.min(SKIN_TONE_MAX, Math.max(SKIN_TONE_MIN, tone))
  const mc = Math.min(SKIN_DATA_MAX_TONE, Math.max(SKIN_DATA_MIN_TONE, m)) // the chroma shift only inside the measured span
  const f = NIST_SKIN_CHROMA_SLOPE.map((b) => Math.pow(mc / SKIN_CHROMA_ANCHOR, b))
  let num = 0, den = 0
  for (let i = 0; i < 3; i++) { num += LUMA[i] * MAP_RGB[i] * f[i]; den += LUMA[i] * MAP_RGB[i] }
  const n = num / den
  const k = (1 / SKIN_GREY_LINEAR) * m
  return [(k * f[0]) / n, (k * f[1]) / n, (k * f[2]) / n]
}
/** The skin's albedo multiplier in the photoreal look (`uSkinAlb`, vec3): see `skinAlbedoOf`. */
export const skinAlbedoU = { value: new Vector3(...skinAlbedoOf(DEFAULT_SKIN_TONE)) }
