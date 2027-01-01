import * as THREE from 'three'
import { KEYGLASS_LIT, NF_VIS_DECL, onRealLookChange } from '../scene/contactShading'
import { KEY_COUNT, WHITE_KEY_LENGTH, WHITE_KEY_WIDTH } from './layout'
import { MODEL_BLACK_FRONT_Y, MODEL_BLACK_WIDTH, MODEL_HINGE_Y } from './modelLayout'

/**
 * Key glow: a pressed key reads as tinted glass lit from inside instead of a surface that gives off light.
 * The key's top takes the glow colour at full saturation (the colour normalised to its brightest channel), brightest
 * toward the hit line where it goes white, darker toward the front; inside it a soft smoky texture keeps changing
 * shape and drifts slowly toward the hit line; the rounded edges catch a brighter rim and a black key's front slope
 * stays darker. It is composed after tone mapping (display-linear, the same in the canvas and the Bloom composer), so
 * the colour is the colour on screen and is never washed out by the tone curve.
 */

/** Shared by every key: the texture's time phase (integrated in Keyboard's useFrame) and its strength. */
export const keyGlassShared = {
  uGlassTime: { value: 0 },
  uGlassTexture: { value: 1 },
  uGlassEdge: { value: 1 },
  uGlassEdgeFrom: { value: 0.45 },
}

/** Every key's glow as it is drawn now, for what mirrors it (scene/KeysEnd.tsx): four to a key, its color (linear, as on the screen) and how far the glow covers the key's own. Written by Keyboard. */
export const keyGlowNow = new Float32Array(4 * KEY_COUNT)
/** Every key's note as it sounds now, for what it lights besides the key (notes/HitBar.tsx): four to a key, its color (linear) and how strongly, 0..1, at once and going as the light on the key does. Written by Keyboard. */
export const keyNoteNow = new Float32Array(4 * KEY_COUNT)

/** Takes over what a key's material was given. */
export function noteKeyGlow(i: number, black: boolean, { uGlass, uGlassColor: { value: c }, uGlassGain, uGlassBright }: KeyGlassUniforms): void {
  const k = (uGlassGain.value * uGlassBright.value * (black ? BLACK_DIM : 1)) / Math.max(c.r, c.g, c.b, 1e-3)
  keyGlowNow[4 * i] = c.r * k
  keyGlowNow[4 * i + 1] = c.g * k
  keyGlowNow[4 * i + 2] = c.b * k
  keyGlowNow[4 * i + 3] = uGlass.value
}

/** Half width of a black key's flat top as a share of its base width (the sides slope in toward the top). */
const BLACK_TOP_HALF = 0.4
/** A white key's half width (its top), which the edge band is measured in on every key. */
const WHITE_HALF_W = WHITE_KEY_WIDTH * 0.5 - 0.004

/** Where across a white key's half width the edges' soft brightening starts, from its softness (0 = a thin band at the very edge,
 *  1 = from near the middle). */
export function edgeFromSoftness(softness: number): number {
  const s = Math.min(1, Math.max(0, softness))
  return 0.92 + (0.05 - 0.92) * s
}

export type KeyGlassUniforms = {
  uGlass: { value: number }
  uGlassColor: { value: THREE.Color }
  uGlassGain: { value: number }
  uGlassBright: { value: number }
}

// Size of the smoke's blobs across / along the key, and how fast it drifts toward the hit line (mm, mm/s).
const BLOB_X_MM = 16
const BLOB_Y_MM = 32
const DRIFT_MM_S = 6
// How fast the smoke changes shape (noise cells per second along its time axis).
const MORPH = 0.5
// Brightness swing of the smoke at texture 1 (share of the colour, ±).
const SMOKE_AMP = 0.45
// White key: share of the brightness at the front edge; black keys are flatter.
const WHITE_FRONT_LEVEL = 0.62
const BLACK_FRONT_LEVEL = 0.85
// Where toward the hit line the colour goes white, and how far (0..1 of the key's length; strength).
export const WHITE_TIP_FROM = 0.8
export const WHITE_TIP = 0.85
export const BLACK_TIP = 0.5
// The edges: a soft, wide brightening toward the key's outline (share at edge 1; where it starts is `uGlassEdgeFrom`)
// and a faint line on the rounded edges. The edge keeps the key's own colour, only brighter: the body times
// EDGE_LIFT plus a trace of white (measured on the reference: a lit key's edge is its inside colour about 20-30 %
// brighter, the same hue, e.g. cyan 44,166,200 -> 70,182,210).
const EDGE_GLOW = 0.9
const EDGE_LINE = 0.5
const EDGE_LIFT = 1.35
const EDGE_WHITE = 0.04
// A lit black key is this much darker than a white one (it stays a black key).
const BLACK_DIM = 0.72
// Black keys are narrow and darker-looking: their smoke is stronger so it reads as much as on the white keys.
const BLACK_SMOKE = 1.9

// `?keyglass=lit`: how much of the key's own occlusion (baked AO, slot depth, the hands' shadow / AO) still shows on the lit glass.
const LIT_VIS = 0.9;
const buildGlslCommon = () => /* glsl */ `
${KEYGLASS_LIT ? NF_VIS_DECL : ''}
uniform float uGlass;
uniform vec3 uGlassColor;
uniform float uGlassGain;
uniform float uGlassBright;
uniform float uGlassTime;
uniform float uGlassTexture;
uniform float uGlassEdge;
uniform float uGlassEdgeFrom;
varying vec2 vGlassXY;
varying vec3 vGlassN;
varying float vGlassLX;
float nfgHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float nfgNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(nfgHash(i), nfgHash(i + vec3(1, 0, 0)), f.x), mix(nfgHash(i + vec3(0, 1, 0)), nfgHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(nfgHash(i + vec3(0, 0, 1)), nfgHash(i + vec3(1, 0, 1)), f.x), mix(nfgHash(i + vec3(0, 1, 1)), nfgHash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}
float nfgSmoke(vec2 mm, float t) {
  vec3 p = vec3(mm.x / ${BLOB_X_MM.toFixed(1)}, (mm.y - t * ${DRIFT_MM_S.toFixed(1)}) / ${BLOB_Y_MM.toFixed(1)}, t * ${MORPH.toFixed(2)});
  float n = 0.68 * nfgNoise(p) + 0.32 * nfgNoise(p * 2.03 + 7.1);
  return (n - 0.5) * 2.0;
}
`
let GLSL_COMMON = buildGlslCommon();
onRealLookChange(() => { GLSL_COMMON = buildGlslCommon(); });

/** Adds the glass look to one key's material (white or black); returns the per-key uniforms Keyboard fills each frame. */
export function patchModelKeyGlass(material: THREE.MeshStandardMaterial, keyX: number, black: boolean): KeyGlassUniforms {
  const prev = material.onBeforeCompile
  const prevKey = material.customProgramCacheKey?.bind(material)
  const own: KeyGlassUniforms = {
    uGlass: { value: 0 },
    uGlassColor: { value: new THREE.Color() },
    uGlassGain: { value: 1 },
    uGlassBright: { value: 1 },
  }
  const origin = { uGlassOrigin: { value: new THREE.Vector2(keyX, MODEL_HINGE_Y) } }
  const front = black ? MODEL_BLACK_FRONT_Y : 0
  const len = WHITE_KEY_LENGTH - front
  const halfW = black ? MODEL_BLACK_WIDTH * BLACK_TOP_HALF : WHITE_HALF_W
  // the key's front edge (a black key's at the foot of its front slope)
  const frontEdge = black ? MODEL_BLACK_FRONT_Y : 0.004
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer)
    Object.assign(shader.uniforms, own, origin, keyGlassShared)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec2 uGlassOrigin;\nvarying vec2 vGlassXY;\nvarying vec3 vGlassN;\nvarying float vGlassLX;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlassXY = uGlassOrigin + position.xy;\nvGlassN = normal;\nvGlassLX = position.x;')
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${GLSL_COMMON}`).replace(
      '#include <tonemapping_fragment>',
      /* glsl */ `#include <tonemapping_fragment>
      if (uGlass > 0.001) {
        vec3 n = normalize(vGlassN);
        float ky = clamp((vGlassXY.y - ${front.toFixed(5)}) / ${len.toFixed(5)}, 0.0, 1.0);
        // the top and its rounded edges; not the white key's vertical front or the walls down in the slots
        float face = smoothstep(${black ? '-0.35, -0.05' : '-0.05, 0.35'}, n.z);
        ${black ? '' : 'face *= 1.0 - smoothstep(0.6, 0.8, -n.y);'}
        float w = clamp(uGlass, 0.0, 1.0) * face;
        if (w > 0.001) {
          vec3 col = uGlassColor / max(max(uGlassColor.r, max(uGlassColor.g, uGlassColor.b)), 1e-3);
          float level = uGlassGain * mix(${(black ? BLACK_FRONT_LEVEL : WHITE_FRONT_LEVEL).toFixed(3)}, 1.0, ky);
          float smoke = 1.0 + uGlassTexture * ${(SMOKE_AMP * (black ? BLACK_SMOKE : 1)).toFixed(3)} * nfgSmoke(vGlassXY * 100.0, uGlassTime);
          vec3 body = col * level * max(smoke, 0.0);
          // toward the hit line the light goes white
          body = mix(body, vec3(1.0), smoothstep(${WHITE_TIP_FROM.toFixed(3)}, 1.0, ky) * ${(black ? BLACK_TIP : WHITE_TIP).toFixed(3)});
          // the sides and the front end: a soft wide brightening by the distance to the outline (the band is
          // (1 - uGlassEdgeFrom) of a WHITE key's half width on every key, so black keys get the same band), rounded at the front corners with the band as radius so it turns the
          // corner in an arc instead of a crease; plus a faint line on the rounded edges
          float band = max((1.0 - uGlassEdgeFrom) * ${WHITE_HALF_W.toFixed(5)}, 1e-4);
          float dSide = ${halfW.toFixed(5)} - abs(vGlassLX);
          float dFront = vGlassXY.y - ${frontEdge.toFixed(5)};
          vec2 q = max(vec2(band) - vec2(dSide, dFront), 0.0);
          float d = max(band - length(q), 0.0) + max(min(dSide, dFront) - band, 0.0);
          // a black key's sloping sides are its outline: all edge
          ${black ? 'd *= 1.0 - smoothstep(0.3, 0.6, abs(n.x));' : ''}
          float soft = smoothstep(0.0, 1.0, 1.0 - clamp(d / band, 0.0, 1.0));
          float line = smoothstep(0.08, 0.5, length(n.xy)) * step(0.0, n.z);
          float edge = clamp((soft * ${EDGE_GLOW.toFixed(2)} + line * ${EDGE_LINE.toFixed(2)}) * uGlassEdge, 0.0, 1.0);
          body = mix(body, min(body * ${EDGE_LIFT.toFixed(2)} + ${EDGE_WHITE.toFixed(3)}, vec3(1.0)), edge);
          // a black key's front slope stays darker
          ${black ? 'body *= mix(1.0, 0.8, smoothstep(0.3, 0.7, -n.y));' : ''}
          // the glow's own brightness: darker keeps the colour and darkens it, white tip and edges included; a black key
          // glows a little darker than a white one
          body = min(body * uGlassBright * ${(black ? BLACK_DIM : 1).toFixed(2)}, vec3(1.0));
          ${KEYGLASS_LIT ? `body *= mix(1.0, nfVis, ${LIT_VIS.toFixed(2)});` : ''}
          gl_FragColor.rgb = mix(gl_FragColor.rgb, body, w);
        }
      }`,
    )
  }
  material.customProgramCacheKey = () => `${prevKey ? prevKey() : 'std'}-glass-${black ? 'b' : 'w'}${KEYGLASS_LIT ? 'L' : ''}`
  return own
}
