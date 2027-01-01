// The hit line as a plain bar: the lit edge of a real thing, as a rail of brushed metal. It lies on the notes' sheet right under where the notes end, which is a little behind the keys (`notesEndAt`), and
// from its foot a dark ledge comes forward, level, to the face of the board that the keys end at. It gives no light, but the notes that sound color it: the light of each runs along it to both sides.
import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { keyNoteNow } from '../keyboard/keyGlass'
import { KEYBOARD_LAYOUT, KEY_COUNT, NOTE_HIT_Y } from '../keyboard/layout'
import { getResolvedSettings } from '../scene/automatedSettings'
import { BEHIND_HANDS_GLSL, behindHandsU, lightBehindHands } from '../scene/behindHands'
import { BOARD_Y, LINE_Z } from '../scene/footLine'
import { isLinearTarget } from '../scene/linearTarget'
import { standU } from '../scene/noteSheet'
import { setHex } from '../scene/setHex'
import { useSettingsSlice } from '../store'
import { LINE_COLOR_GLSL } from './HitLine'
import { createGradientUniforms, hitBarColoring, writeGradientUniforms } from './noteColor'
import { parallaxX } from './positions'

const WIDE = KEYBOARD_LAYOUT.totalWidth
/** The ledge goes on so far past the keys' end to the board's face (wu). */
const LIP = NOTE_HIT_Y - BOARD_Y
/** The quad goes on so far past all this (wu), for edges that are softer than a pixel is high; over the bar also for its glow. */
const PAD = 0.05
/** At the distance that `hitBarReach` stands for, its light always has this share of the middle's. */
const AT_REACH = 0.1
/**
 * Its light along the keyboard, as of a lamp over the middle: (1 + (near * x)^bend)^-long, x = the distance from there in tenths of the keyboard's width. `hitBarReach` says how far it gets, `hitBarFalloff`
 * in which way: it is how much sooner than that half of the light is gone, with a flat top and a late drop where that is late, and a long dim end where it is soon.
 */
export function fallOf(reach: number, falloff: number): { near: number; bend: number; long: number } {
  const far = reach < 1 ? 1 + (5.68 * Math.max(reach, 0)) / (1 - reach) : Infinity
  const half = 0.84 - 0.72 * falloff, bend = 2 + 6 * (1 - falloff) ** 2.9
  // u = near^bend with the reach as the unit: the one with which both shares are right
  let [low, high] = [-30, 30]
  for (let i = 0; i < 40; i++) {
    const u = Math.exp((low + high) / 2)
    if (Math.log1p(half ** bend * u) / Math.log1p(u) < Math.log(0.5) / Math.log(AT_REACH)) low = Math.log(u)
    else high = Math.log(u)
  }
  const u = Math.exp(low)
  return { near: u ** (1 / bend) / far, bend, long: -Math.log(AT_REACH) / Math.log1p(u) }
}
/** Brightness at x (wu from the middle) against the middle, as the picture has it. */
export function lightAlong(x: number, reach: number, falloff: number): number {
  const { near, bend, long } = fallOf(reach, falloff)
  return (1 + (near * ((10 * Math.abs(x)) / WIDE)) ** bend) ** -long
}

/** A note's light on the bar: how far its color reaches to each side, and its white middle (wu: a white key is 0.235 wide, past 2.5 times this there is next to nothing). */
const NOTE = { color: 0.36, white: 0.1 }
/** Places along the bar at which that is worked out. */
const PLACES = 512
/** What the notes that sound (`keys`, as `keyNoteNow`) give to each place: row 0 = color times share, share; row 1 = the white middle. `at` = where on the bar the key at x is. */
export function lightOfNotes(keys: Float32Array, at: (x: number) => number, out: Float32Array): void {
  out.fill(0)
  const step = WIDE / (PLACES - 1)
  for (let i = 0; i < KEY_COUNT; i++) {
    const [r, g, b, much] = keys.subarray(4 * i, 4 * i + 4)
    if (much <= 0) continue
    const x = (at(KEYBOARD_LAYOUT.keys[i].x) + WIDE / 2) / step, far = (3 * NOTE.color) / step
    for (let p = Math.max(0, Math.ceil(x - far)); p <= Math.min(PLACES - 1, x + far); p++) {
      const d = (p - x) * step, share = much * Math.exp((-0.5 * d * d) / NOTE.color ** 2)
      out[4 * p] += r * share
      out[4 * p + 1] += g * share
      out[4 * p + 2] += b * share
      out[4 * p + 3] += share
      out[4 * (PLACES + p)] += much * Math.exp((-0.5 * d * d) / NOTE.white ** 2)
    }
  }
}

const f = (v: number) => v.toFixed(5)
const VERTEX = /* glsl */ `
uniform vec2 uStand;
uniform float uHigh, uLedge, uPad;
varying vec2 vAt; // x, and how far over the notes' end (wu)
varying vec3 vP;
void main() {
  // (however the sheet stands, the ledge is level)
  float y = position.y > 0.5 ? uPad : position.y > -0.5 ? -uHigh : -uHigh - uLedge - ${f(PAD)}, level = min(y + uHigh, 0.0);
  vAt = vec2(position.x, y);
  vec4 P = modelMatrix * vec4(position.x, level < 0.0 ? vec2(level * uStand.x - uHigh, -level * uStand.y) : vec2(y, 0.0), 1.0);
  vP = P.xyz;
  gl_Position = projectionMatrix * viewMatrix * P;
}`
const FRAGMENT = /* glsl */ `
precision highp float;
varying vec2 vAt;
varying vec3 vP;
${BEHIND_HANDS_GLSL}
uniform vec3 uColor;
${LINE_COLOR_GLSL}
uniform float uHigh, uLedge, uPad, uBright, uBlur, uBleed, uLinearTarget;
uniform vec3 uFall; // near, bend, long
uniform highp sampler2D uNotes;
const int POINTS = 24;
/** How it is at this height, lit in full, as the picture has it: a dark lip, a thin cooler light over it, and even from there on. */
vec3 across(vec3 own, float y) {
  float lip = min(0.01, 0.14 * uHigh), shine = min(0.02, 0.27 * uHigh);
  float lit = smoothstep(lip, lip + 0.35 * shine, y) * (1.0 - smoothstep(lip + 0.65 * shine, lip + 1.1 * shine, y));
  return mix(own * mix(0.3, 1.0, smoothstep(0.6 * lip, 1.1 * lip, y)), vec3(0.94, 0.97, 1.0), 0.85 * lit);
}
vec4 notesAt(float x, int row) {
  float p = clamp((x / ${f(WIDE)} + 0.5) * ${f(PLACES - 1)}, 0.0, ${f(PLACES - 1.001)});
  int i = int(p);
  return mix(texelFetch(uNotes, ivec2(i, row), 0), texelFetch(uNotes, ivec2(i + 1, row), 0), fract(p));
}
void main() {
  float px = fwidth(vAt.y), side = clamp((${f(WIDE / 2)} - abs(vAt.x)) / max(fwidth(vAt.x), 1e-5) + 0.5, 0.0, 1.0);
  float along = uBright * pow(1.0 + pow(uFall.x * 10.0 / ${f(WIDE)} * abs(vAt.x), uFall.y), -uFall.z);
  vec3 own = pow(lineColor(vAt.x), vec3(1.0 / 2.2));
  // the notes' light: it takes the place of the bar's own, and several add up
  vec4 notes = notesAt(vAt.x, 0);
  vec3 note = pow(notes.rgb / max(notes.a, 1e-5), vec3(1.0 / 2.2));
  note = mix(note / max(max(note.r, max(note.g, note.b)), 1e-3), vec3(1.0), 0.2);
  float takes = 1.0 - exp(-2.2 * uBleed * notes.a), white = 1.0 - exp(-2.5 * uBleed * notesAt(vAt.x, 1).r);
  // over the height of a pixel and as far as it is blurred, in linear light: seen flat all of it is no higher than a pixel
  float wide = max(sqrt(uBlur * uBlur + 0.083 * px * px), 1e-5), gap = 4.4 * wide / float(POINTS);
  vec3 light = vec3(0.0);
  float cover = 0.0, all = 0.0;
  for (int i = 0; i < POINTS; i++) {
    float o = (float(i) + 0.5) * gap - 2.2 * wide, y = vAt.y + o, w = exp(-0.5 * o * o / (wide * wide));
    all += w;
    w *= clamp(0.5 - y / gap, 0.0, 1.0);
    cover += w;
    w *= clamp(0.5 + (y + uHigh) / gap, 0.0, 1.0);
    if (w <= 0.0) continue;
    float up = clamp(y + uHigh, 0.0, uHigh);
    vec3 c = mix(mix(across(own, up) * along, across(vec3(1.0), up) * note, takes), vec3(1.0), white);
    light += w * pow(min(c, 1.0), vec3(2.2));
  }
  light /= all;
  cover /= all;
  // a faint glow close round it
  if (uBlur > 0.0) {
    float off = max(max(vAt.y, -uHigh - vAt.y), 0.0) / (2.0 * uBlur);
    vec3 c = mix(mix(own * along, note, takes), vec3(1.0), white);
    light += pow(min(c, 1.0), vec3(2.2)) * (0.07 * min(uBlur / 0.01, 1.0) * exp(-off) * (1.0 - smoothstep(0.6, 1.0, vAt.y / uPad)));
  }
  // (the ledge ends at the board's face: nothing of all this goes on over the keys)
  float there = side * clamp((vAt.y + uHigh + uLedge) / max(px, 1e-5) + 0.5, 0.0, 1.0);
  light *= there;
  cover *= there;
  // (in sRGB even a thousandth of light is seen: what is left out is far under that)
  if (max(cover, max(light.r, max(light.g, light.b))) < 1e-6) discard;
  behindIt(vP);
  float shown = shownBefore();
  // (the canvas blends in sRGB: with this, soft edges are there as they are in the linear picture)
  if (uLinearTarget < 0.5) {
    light = pow(light, vec3(1.0 / 2.2));
    cover = pow(cover, 1.0 / 2.2);
  }
  gl_FragColor = vec4(light, cover) * shown;
}`

function make() {
  const notes = new THREE.DataTexture(new Float32Array(8 * PLACES), PLACES, 2, THREE.RGBAFormat, THREE.FloatType)
  const uniforms = {
    uColor: { value: new THREE.Color() },
    uHigh: { value: 0 },
    /** how far the ledge comes forward from the bar's foot */
    uLedge: { value: 0 },
    uPad: { value: PAD },
    uBright: { value: 1 },
    uFall: { value: new THREE.Vector3() },
    uBlur: { value: 0 },
    uBleed: { value: 1 },
    uNotes: { value: notes },
    uLinearTarget: { value: 0 },
    ...behindHandsU,
    ...standU,
    ...createGradientUniforms(NOTE_HIT_Y),
  }
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    transparent: true,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    depthWrite: false,
    // (light laid over what it covers; it covers the picture's alpha too: scene/glowAlpha.ts)
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    toneMapped: false,
  })
  /** The notes' light as it was worked out last, and for which scale of the picture from above. */
  const last = { keys: new Float32Array(keyNoteNow.length), scale: 0 }
  return { uniforms, material, notes, last, geometry: new THREE.PlaneGeometry(WIDE + 2 * PAD, 2, 1, 2) }
}

function Bar() {
  const { uniforms: u, material, notes, last, geometry } = useMemo(make, [])
  useEffect(() => () => { geometry.dispose(); material.dispose(); notes.dispose() }, [geometry, material, notes])
  useFrame(() => {
    const s = getResolvedSettings(), { gradient, hex } = hitBarColoring(s)
    writeGradientUniforms(u, gradient)
    setHex(u.uColor.value, hex)
    u.uHigh.value = s.hitBarHeight
    u.uLedge.value = s.hitBarDistance + LIP
    u.uPad.value = PAD + 12 * s.hitBarBlur
    u.uBright.value = s.hitBarBrightness
    const { near, bend, long } = fallOf(s.hitBarReach, s.hitBarFalloff)
    u.uFall.value.set(near, bend, long)
    u.uBlur.value = s.hitBarBlur
    u.uBleed.value = s.hitBarBleed
    const scale = parallaxX(1) - parallaxX(0)
    if (scale === last.scale && keyNoteNow.every((v, i) => v === last.keys[i])) return
    last.scale = scale
    last.keys.set(keyNoteNow)
    lightOfNotes(keyNoteNow, parallaxX, notes.image.data as unknown as Float32Array)
    notes.needsUpdate = true
  })
  // (over the notes, under sparks and flashes, as the line)
  return (
    <mesh
      geometry={geometry}
      material={material}
      dispose={null}
      position={[0, NOTE_HIT_Y, LINE_Z]}
      renderOrder={2.2}
      frustumCulled={false}
      raycast={() => null}
      onBeforeRender={(renderer, _, camera) => {
        lightBehindHands(renderer, camera)
        u.uLinearTarget.value = isLinearTarget(renderer.getRenderTarget()) ? 1 : 0
      }}
    />
  )
}
export function HitBar() {
  const s = useSettingsSlice(['hitLineEnabled', 'hitLineStyle'] as const)
  return s.hitLineEnabled && s.hitLineStyle === 'bar' ? <Bar /> : null
}
