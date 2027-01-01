import * as THREE from 'three'
import { KEYBOARD_Y } from '../keyboard/layout'
import { aboveU } from '../scene/noteSheet'
import type { Hand, HandPose, HandPoses } from './types'

/**
 * A forearm ends before its elbow: past its middle it loses its opacity until it is gone, and what stands behind shows through, whatever that is. By the place on the arm alone, so it is the same from every
 * side, at every brightness, live and in an export. Only in the picture from straight above it goes sooner, on its way from the keys toward the player (`ABOVE`). The skin that is not whole any more is drawn by the see-through meshes (meshHand.ts), as one solid thing: its depth first, then its nearest surface.
 */

/**
 * from, to: where on the forearm it begins to fade and where it is gone (wu from the wrist; the elbow is at `DRAWN_HAND.forearm`).
 * handFrom, handTo: the same for a hand as a whole, its arm with it, by how far its nearest fingertip is from the keys (`thereByPlace`), in the picture from straight above. While a hand plays
 * or waits, that tip is more than .1 over them; where it rests before it comes and after it has left, it is farther than `handTo`: nobody sees a hand
 * standing there.
 */
export const HAND_FADE = { from: 0.6, to: 2, handFrom: -0.1, handTo: 0.75 }
/** Seen from straight above (`uAbove`): so far toward the player from the keys' front edge it is gone (wu). `end`: where on the arm (wu from the wrist) it goes besides, however it lies: up to where the model ends. */
const ABOVE = { to: 1.45, end: [1.552, 3.068] }
/** The hand's own end inside its wrist (wristEnd.ts), wu up the arm: where its rim lies on the skin and how far its top stands out over that, well under whole skin. `whole`: up to there the skin is whole
 *  from everywhere (with a bent wrist one side of the rim lies farther up). */
export const INNER_END = { at: 0.1, high: 0.3, whole: 0.3 }
/** So much earlier than its middle the outline of an arm fades (times how far the skin lies back from there): as late, it stays seen longer on a light background, and the end looks hollow. */
const ROUND = 0.5
/** From this opacity on skin counts as whole, and under the other one as gone. */
const WHOLE = 0.999
const GONE = 0.004
/** Under this opacity an arm is left out of what is worked out ahead for one surface a pixel (occlusion): that is then worked out for what stands behind it. */
const OPEN = 0.9
/** .. and under this one it casts no shadow on other things. */
export const HALF = 0.5

/** The values in use (the dev panel moves them). */
export const handFade = { ...HAND_FADE }

const arms = { L: [new THREE.Vector4(0, 0, 0, 1), new THREE.Vector4(0, -1, 0, 0)], R: [new THREE.Vector4(0, 0, 0, 1), new THREE.Vector4(0, -1, 0, 0)] }
/** uHandFade = (from, to); uArms = `armU` of the left hand, then of the right one, for what both leave a trace on; uHandDim = how much light is left where none of the keyboard's gets to (`setShade`) */
export const handFadeU = { ...aboveU, uHandFade: { value: new THREE.Vector2(HAND_FADE.from, HAND_FADE.to) }, uArms: { value: [...arms.L, ...arms.R] }, uHandDim: { value: 0 } }
/** One hand's: its wrist and how far it is there at all (`HandPose.there`); the way to its elbow (length 1) and how far off the keyboard it is still lit (`litTo`) */
export const armU = (hand: Hand) => ({ uArm: { value: arms[hand] } })
/** uHandsX = from where to where the hands reach sideways (left, right; world) */
export const handsThereU = { uHandsX: { value: new THREE.Vector4() } }

export function applyHandFade(): void {
  handFadeU.uHandFade.value.set(handFade.from, Math.max(handFade.to, handFade.from + 1e-3))
}

const elbow = new THREE.Vector3()
/** Takes over where the arms that are drawn next are, and how far they are there. */
export function setArms({ L, R }: HandPoses): void {
  // (of a hand that is not drawn nothing is left to fade: the other one counts everywhere)
  for (const [p, [at, way]] of [[L ?? R, arms.L], [R ?? L, arms.R]] as const) {
    if (!p) continue
    at.set(...p.wrist, p.there ?? 1)
    elbow.set(...p.elbow).sub(at as unknown as THREE.Vector3).normalize()
    way.set(elbow.x, elbow.y, elbow.z, litTo(p))
  }
  const reach = (p: HandPose | null): [number, number] => {
    const x = p ? [p.wrist, ...p.fingers.flat()].map((v) => v[0]) : [0]
    return [Math.min(...x), Math.max(...x)]
  }
  handsThereU.uHandsX.value.set(...reach(L), ...reach(R))
}

/** How far a hand's nearest fingertip is past the keys' front edge, in front of it and down (wu; under 0: over the keys). */
function pastKeys(p: HandPose): number {
  let past = Infinity
  for (const f of p.fingers) {
    const [, y, z] = f[3], ahead = KEYBOARD_Y - y
    // (what is under the keys' tops counts only as the tip leaves them: a pressing finger is a little under as well)
    past = Math.min(past, ahead <= 0 ? ahead : Math.hypot(ahead, Math.min(Math.max(0, -z), 2 * ahead)))
  }
  return past
}
const soft = (v: number, from: number, to: number): number => {
  const u = Math.min(1, Math.max(0, (v - from) / (to - from)))
  return u * u * (3 - 2 * u)
}

/** How far a hand is there for its place, 0 to 1: it goes the further its nearest fingertip is past the keys' front edge. A function of
 *  the pose alone, so a way in is a way out backward, and playing, paused, scrubbed and exported pictures agree. */
export const thereByPlace = (p: HandPose): number => 1 - soft(pastKeys(p), handFade.handFrom, Math.max(handFade.handTo, handFade.handFrom + 1e-3))

/** From this much of a way of its own on (handsAway.ts) a hand that is still to be seen goes, all but at its end. */
const LAST_OF_WAY = 0.75
/** How far a hand is there beside what its time says (`HandPose.there`). From straight above it goes by its place: there it would stand still in the picture. From anywhere else it is whole all the way: the
 *  light goes out on it (`nfHandLight`), and it is taken away where it lies, by time. `far` = how far it is on a way of its own: that one does not end at rest. */
export function thereFor(p: HandPose, far = 0): number {
  const place = thereByPlace(p)
  return place + (1 - aboveU.uAbove.value) * (1 - soft(far, LAST_OF_WAY, 1) - place)
}

/**
 * The light is on the keyboard. A hand that leaves it goes out of the light: first the arm, from behind, then the hand, and it sinks into the dark before the keys with its outline whole. By where it is alone.
 * lit: the light is full from so far before the keys' front edge on and so far under their tops (wu); soft: over so much more it goes out.
 * arm: a hand over the keys is lit so much further, with all of its arm; that shrinks to nothing until its nearest fingertip is `gone` past the edge.
 */
export const HAND_LIGHT = { lit: [0.6, 0.1], soft: 1.4, arm: 3.2, gone: 1.6 } as const
const litTo = (p: HandPose): number => HAND_LIGHT.arm * (1 - soft(pastKeys(p), 0, HAND_LIGHT.gone))
/** As dim as the shade under a keyboard: what is left of the light there in a lit room, or before a light background, where no dark hides a hand. */
const SHADE = 0.35
/** Once a frame: `room` = the share of the room's light in all there is (`room.share`), `behind` = how bright the background is (sRGB, 0..1). */
export function setShade(room: number, behind: number): void {
  handFadeU.uHandDim.value = SHADE * Math.max(room, soft(behind, 0.02, 0.2))
}

/** `nfFadeAt(along, y)` = the opacity at a place on a forearm (wu from the wrist; its world y): where the camera leaves the picture from straight above, the one end moves along the arm to the other.
 *  `nfArmThere` = that of a point P of its skin: the same for all that one sees side by side across the arm, by the place where the middle of the arm, which faces the eye, meets that line (`q` = P from
 *  the arm's axis, `h` = how far it lies toward the eye from there); by its own place the outline would go on toward the elbow after the middle is gone, seen from over the shoulder. */
export const HAND_FADE_GLSL = `
uniform vec2 uHandFade;
uniform float uAbove;
float nfFadeAt(float along, float y) {
  float u = clamp(mix((along - uHandFade.x) / (uHandFade.y - uHandFade.x), (${KEYBOARD_Y.toFixed(3)} - y) / ${ABOVE.to.toFixed(3)}, uAbove), 0.0, 1.0);
  u *= sqrt(u); // (later rather than sooner: the arm's direction is seen before it goes)
  float end = uAbove * clamp((along - ${ABOVE.end[0].toFixed(3)}) / ${(ABOVE.end[1] - ABOVE.end[0]).toFixed(3)}, 0.0, 1.0);
  return (1.0 - u * u * u * (u * (u * 6.0 - 15.0) + 10.0)) * pow(1.0 - smoothstep(0.0, 1.0, pow(end, 1.4)), 1.5);
}
/** On the arm (wu from the wrist) nothing of it is there from here on. */
float nfArmTo() { return mix(uHandFade.y, ${ABOVE.end[1].toFixed(3)}, uAbove); }
float nfArmThere(vec3 P, vec4 wrist, vec4 way, vec3 eye) {
  vec3 q = P - wrist.xyz, D = normalize(P - eye);
  float along = dot(q, way.xyz);
  float ca = dot(D, way.xyz), sa = sqrt(max(1.0 - ca * ca, 1e-3));
  q -= along * way.xyz;
  float h = dot(q, way.xyz * ca - D) / sa;
  return nfFadeAt(along + (1.0 - uAbove) * smoothstep(${INNER_END.whole.toFixed(2)}, 0.6, along) * (max(-ca / sa, 0.0) + ${ROUND.toFixed(2)}) * (length(q) - h), P.y);
}
/** That of the hand's end inside the wrist: the skin's round it (from straight above that can be clear already, and is all there is to be seen). */
float nfEndThere(vec3 P, vec4 wrist, vec4 way) { return nfFadeAt(min(dot(P - wrist.xyz, way.xyz), uHandFade.x), P.y); }`
/** `nfHandLight(P, way)` = how much of all light on the skin is left at a point of it (`HAND_LIGHT`); from straight above all of it. Exactly 1 on a hand that plays. */
export const HAND_LIGHT_GLSL = `
uniform float uHandDim;
float nfHandLight(vec3 P, vec4 way) {
  vec2 off = max(vec2(${(KEYBOARD_Y - HAND_LIGHT.lit[0]).toFixed(3)}, ${(-HAND_LIGHT.lit[1]).toFixed(3)}) - P.yz, 0.0);
  return mix(1.0, uHandDim, smoothstep(0.0, ${HAND_LIGHT.soft.toFixed(2)}, length(off) - way.w) * (1.0 - uAbove));
}`
/** For what the hands leave a trace on: `nfHandOver` = the opacity of the hand over a place, between the two hands more that of the nearer one. */
export const HANDS_OVER_GLSL = `
uniform vec4 uArms[4], uHandsX;
float nfHandOver(vec2 p) {
  vec2 d = 0.05 + max(max(uHandsX.xz - p.x, p.x - uHandsX.yw), 0.0), l = uArms[1].xy, r = uArms[3].xy;
  return mix(uArms[0].w * nfFadeAt(dot(p - uArms[0].xy, l) / max(dot(l, l), 0.1), p.y), uArms[2].w * nfFadeAt(dot(p - uArms[2].xy, r) / max(dot(r, r), 0.1), p.y), d.x / (d.x + d.y));
}`

/** What the see-through meshes discard, and the opaque ones. */
export const SEE_THROUGH_GLSL = `if (nfThere > ${WHOLE.toFixed(4)} || nfThere < ${GONE.toFixed(4)}) discard;`
export const OPAQUE_GLSL = `if (nfThere <= ${WHOLE.toFixed(4)}) discard;`
/** How far skin counts as left out of the occlusion map. */
export const OPEN_GLSL = `(1.0 - smoothstep(${OPEN.toFixed(2)}, ${WHOLE.toFixed(4)}, nfArm))`

/** Gives a material of three's that the hands are drawn with beside other things `nfSkinHere()` = (the opacity of the arm there, how far the hand is there at all); (1, 1) for anything else. `seen` = as the
 *  camera sees it. */
export function knowSkin(sh: THREE.WebGLProgramParametersWithUniforms, seen = true): void {
  Object.assign(sh.uniforms, handFadeU)
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec4 vSkin;\n#ifdef USE_SKINNING\nattribute vec2 aWrist;\n#endif')
    .replace('#include <project_vertex>', '#include <project_vertex>\n#ifdef USE_SKINNING\nvSkin = vec4((modelMatrix * vec4(transformed, 1.0)).xyz, aWrist.y);\n#else\nvSkin = vec4(-1.0);\n#endif')
  sh.fragmentShader = `varying vec4 vSkin;\nuniform vec4 uArms[4];\n${HAND_FADE_GLSL}
vec2 nfSkinHere() {
  if (vSkin.w < -0.5) return vec2(1.0);
  bool end = vSkin.w > 1.5, right = mod(vSkin.w, 2.0) > 0.5;
  vec4 wrist = right ? uArms[2] : uArms[0], way = right ? uArms[3] : uArms[1];
  if (end) return vec2(${seen ? 'nfEndThere(vSkin.xyz, wrist, way)' : '-1.0'}, wrist.w); // (the hand's end inside the wrist, wristEnd.ts: no light gets there to be cast a shadow of)
  return vec2(${seen ? 'nfArmThere(vSkin.xyz, wrist, way, cameraPosition)' : 'nfFadeAt(dot(vSkin.xyz - wrist.xyz, way.xyz), vSkin.y)'}, wrist.w);
}\n${sh.fragmentShader}`
}
/** For an override material that the hands are drawn with: it leaves out the arm's clear end, as the camera sees it, or for a light's map from the opacity `from` down (0 = none of it, but the hand's end inside the wrist). */
export function cutArmEnd<M extends THREE.Material>(material: M, from?: { value: number }): M {
  const seen = !from
  material.onBeforeCompile = (sh) => {
    knowSkin(sh, seen)
    sh.uniforms.uCutFrom = from ?? { value: OPEN }
    sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'uniform float uCutFrom;\nvoid main() {\nif (nfSkinHere().x < uCutFrom) discard;')
  }
  material.customProgramCacheKey = () => `cutArmEnd ${seen}`
  return material
}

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
 * sRGB brightness behind the arm: exact for a plain color, a middle one for a picture; for the filmed layer (`HAND_BLEND_FILM_GLSL`): a white key's light, 0 = the skin is laid
 * over the picture as in all others; how far half clear skin is as faint as there).
 */
export const handBlendU = { uHandBlend: { value: new THREE.Vector4(0, 0, 0, 0) } }
export const HAND_BLEND_GLSL = `
uniform vec4 uHandBlend;
float nfToLinear(float c) { return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4); }
float nfToSrgb(float c) { return c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1.0 / 2.4) - 0.055; }
float nfBlendAlpha(vec3 skin, float a) {
  if (uHandBlend.x < 0.5) return a;
  float s = clamp(dot(skin, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0), b = nfToLinear(uHandBlend.y);
  if (abs(s - b) < 0.002) return a;
  return clamp((nfToLinear(mix(uHandBlend.y, nfToSrgb(s), a)) - b) / (s - b), 0.0, 1.0);
}
// .. and the color that goes with that opacity: one opacity for three channels alone turns the skin orange before the dark, and gray before a light background
float nfBlendOne(float c, float a, float o) { return max((nfToLinear(mix(uHandBlend.y, nfToSrgb(max(c, 0.0)), a)) - nfToLinear(uHandBlend.y) * (1.0 - o)) / max(o, 1e-4), 0.0); }
vec4 nfBlendOver(vec3 skin, float a) {
  float o = nfBlendAlpha(skin, a);
  return uHandBlend.x < 0.5 ? vec4(skin, o) : vec4(nfBlendOne(skin.r, a, o), nfBlendOne(skin.g, a, o), nfBlendOne(skin.b, a, o), o);
}`
/** The curve shows nothing of less light than this. */
export const CURVE_FROM = 0.00325
/**
 * In the filmed layer the skin is laid over what is behind it before the camera's curve. So what is written is the light that the curve turns into its color, evenly less (as it is, half clear skin comes out
 * orange before the dark and ends at an edge), and the opacity that leaves of a white key as much as the canvas would show. Over what is not in the layer, `filmedLayer.tsx` takes its opacity from that again.
 * The picture from straight above keeps the released way (z = 0), which leaves less of the arm to be seen over the camera's dark floor; next to it the other way goes over to that (w).
 */
export const HAND_BLEND_FILM_GLSL = `if (uHandBlend.z <= 0.0) gl_FragColor.a = nfBlendAlpha(gl_FragColor.rgb, gl_FragColor.a);
else {
  float left = mix(gl_FragColor.a, nfBlendAlpha(gl_FragColor.rgb, gl_FragColor.a), uHandBlend.w), k = uFcP.y * toneMappingExposure / 0.6;
  vec3 shown = clamp(nfRrtOdt(gl_FragColor.rgb * k), 0.0, 1.0);
  for (int i = 0; i < 3; i++) shown[i] = nfToLinear(left * nfToSrgb(shown[i]));
  vec3 light = max(nfToneUncurve(shown) - (1.0 - left) * ${CURVE_FROM}, 0.0);
  float own = dot(light, vec3(0.2126, 0.7152, 0.0722)), key = nfToSrgb(nfRrtOdt(vec3(uHandBlend.z)).x);
  float overKey = nfToneUncurve(vec3(nfToLinear(nfToSrgb(max(nfRrtOdt(vec3(own)).x, 0.0)) + (1.0 - left) * key))).x;
  float a = clamp(1.0 - (overKey - own) / uHandBlend.z, 1e-3, 1.0);
  gl_FragColor = vec4(light / (k * a), a);
}`
