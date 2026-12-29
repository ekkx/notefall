import * as THREE from 'three'
import { KEYBOARD_Y } from '../keyboard/layout'
import type { HandPose, HandPoses } from './types'

/**
 * On its way from the keys toward the player a forearm (and a hand that is there) loses its opacity until it is gone, and what stands behind shows
 * through, whatever that is. Per fragment, from its world position alone, so live and export agree and nothing depends on the picture's size. The skin
 * that is not whole any more is drawn by the see-through meshes (meshHand.ts), as one solid thing: its depth first, then its nearest surface.
 */

/**
 * from, to: where the arm begins to fade and where it is gone (wu toward the player from the keys' front edge).
 * handFrom, handTo: the same for a hand as a whole, its arm with it, by how far its nearest fingertip is from the keys (`thereByPlace`). While a hand plays
 * or waits, that tip is more than .1 over them; where it rests before it comes and after it has left, it is farther than `handTo`: nobody sees a hand
 * standing there.
 */
export const HAND_FADE = { from: 0, to: 1.45, handFrom: -0.1, handTo: 0.75 }
/** From this opacity on skin counts as whole, and under the other one as gone. */
const WHOLE = 0.999
const GONE = 0.004

/** The values in use (the dev panel moves them). */
export const handFade = { ...HAND_FADE }

/** uHandFade = (from, to, the opacity up to which the opaque mesh leaves the skin to the see-through ones) */
export const handFadeU = { uHandFade: { value: new THREE.Vector3(HAND_FADE.from, HAND_FADE.to, WHOLE) } }
/** How far each hand is there at all (`HandPose.there`), for its own skin */
export const thereU = { L: { value: 1 }, R: { value: 1 } }
/** .. and for what both leave a trace on: uHandsThere = (left, right), uHandsX = from where to where they reach sideways (left, right; world) */
export const handsThereU = { uHandsThere: { value: new THREE.Vector2(1, 1) }, uHandsX: { value: new THREE.Vector4() } }

export function applyHandFade(): void {
  const v = handFadeU.uHandFade.value
  v.x = handFade.from
  v.y = Math.max(handFade.to, handFade.from + 1e-3)
}

/** Takes over how far the hands that are drawn next are there. */
export function setHandsThere({ L, R }: HandPoses): void {
  thereU.L.value = L?.there ?? 1
  thereU.R.value = R?.there ?? 1
  // (of a hand that is not drawn nothing is left to fade: the other one counts everywhere)
  handsThereU.uHandsThere.value.set((L ?? R)?.there ?? 1, (R ?? L)?.there ?? 1)
  const reach = (p: HandPose | null): [number, number] => {
    const x = p ? [p.wrist, ...p.fingers.flat()].map((v) => v[0]) : [0]
    return [Math.min(...x), Math.max(...x)]
  }
  handsThereU.uHandsX.value.set(...reach(L), ...reach(R))
}

/** How far a hand is there for its place, 0 to 1: it goes the further its nearest fingertip is past the keys' front edge, in front of it and down. A function of
 *  the pose alone, so a way in is a way out backward, and playing, paused, scrubbed and exported pictures agree. */
export function thereByPlace(p: HandPose): number {
  let past = Infinity
  for (const f of p.fingers) {
    const [, y, z] = f[3], ahead = KEYBOARD_Y - y
    // (what is under the keys' tops counts only as the tip leaves them: a pressing finger is a little under as well)
    past = Math.min(past, ahead <= 0 ? ahead : Math.hypot(ahead, Math.min(Math.max(0, -z), 2 * ahead)))
  }
  const u = Math.min(1, Math.max(0, (past - handFade.handFrom) / Math.max(1e-3, handFade.handTo - handFade.handFrom)))
  return 1 - u * u * (3 - 2 * u)
}

/** The photoreal look works out the skin's light once, ahead, with the opaque meshes: they draw all the skin there is then. */
export function wholeSkin(all: boolean): void {
  handFadeU.uHandFade.value.z = all ? GONE : WHOLE
}

/** `nfFadeAt(y)` = the opacity that the way toward the player leaves at the world y of a point; `nfSkinThere` = all of it for a point of the skin: also the
 *  elbow's clear end (`end` > 0) and how far the hand is there at all. */
export const HAND_FADE_GLSL = `
uniform vec3 uHandFade;
float nfFadeAt(float y) {
  float u = clamp((${KEYBOARD_Y.toFixed(3)} - y - uHandFade.x) / (uHandFade.y - uHandFade.x), 0.0, 1.0);
  u *= sqrt(u); // (later rather than sooner: the arm's direction is seen before it goes)
  return 1.0 - u * u * u * (u * (u * 6.0 - 15.0) + 10.0);
}
float nfSkinThere(float y, float end, float there) {
  // (a late start and a long end: evenly less to the eye, not there up to a sudden edge)
  return there * nfFadeAt(y) * (end > 0.0 ? pow(1.0 - smoothstep(0.0, 1.0, pow(min(end, 1.0), 1.4)), 1.5) : 1.0);
}`
/** For what the hands leave a trace on: `nfHandOver` = the opacity of the hand over a place, between the two hands more that of the nearer one. */
export const HANDS_OVER_GLSL = `
uniform vec2 uHandsThere;
uniform vec4 uHandsX;
float nfHandOver(vec2 p) {
  vec2 d = 0.05 + max(max(uHandsX.xz - p.x, p.x - uHandsX.yw), 0.0);
  return nfFadeAt(p.y) * mix(uHandsThere.x, uHandsThere.y, d.x / (d.x + d.y));
}`

/** What the see-through meshes discard, and the opaque ones. */
export const SEE_THROUGH_GLSL = `if (nfThere > ${WHOLE.toFixed(4)} || nfThere < ${GONE.toFixed(4)}) discard;`
export const OPAQUE_GLSL = 'if (nfThere <= uHandFade.z) discard;'

/**
 * The share of the lit keys' own light left at a point (photoreal look): it has a shorter reach than the room's, and on a forearm it falls off from the wrist
 * on (`along`, wu): there it lies behind the hand, whose shadow the march toward the light only finds in part (the light passes close over the knuckles).
 * So fingers are brightest, the back of the hand less, the forearm least.
 */
export const KEYS_REACH_GLSL = `
float nfKeysK(vec3 wp, float along) {
  float kFar = 1.0 - 0.96 * smoothstep(0.0, 1.5, ${KEYBOARD_Y.toFixed(3)} - wp.y);
  return kFar * (1.0 - 0.94 * smoothstep(-0.35, 0.6, along));
}`

/**
 * Layers are blended in sRGB on the canvas and in linear light in the composer's buffer (Bloom on). Over a dark background a half clear arm would look far
 * more solid there, so its opacity is turned into the one that gives the canvas's picture. uHandBlend = (1 = the picture is blended in linear light, the
 * sRGB brightness behind the arm: exact for a plain color, a middle one for a picture).
 */
export const handBlendU = { uHandBlend: { value: new THREE.Vector2(0, 0) } }
export const HAND_BLEND_GLSL = `
uniform vec2 uHandBlend;
float nfToLinear(float c) { return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4); }
float nfToSrgb(float c) { return c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1.0 / 2.4) - 0.055; }
float nfBlendAlpha(vec3 skin, float a) {
  if (uHandBlend.x < 0.5) return a;
  float s = clamp(dot(skin, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0), b = nfToLinear(uHandBlend.y);
  if (abs(s - b) < 0.002) return a;
  return clamp((nfToLinear(mix(uHandBlend.y, nfToSrgb(s), a)) - b) / (s - b), 0.0, 1.0);
}`
