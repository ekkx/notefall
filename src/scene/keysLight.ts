// What the raised sheet of notes (noteSheet.ts) brings to the keys. It is a wall of light behind them, leaning back or upright: it falls on them, and they mirror it. Everything else
// (the room's light, the lit keys', all colours) is in the keys' own materials and the same for every camera: nothing here may change it.
// Lengths in world units, light linear, 1 = a surface that shows as white on the sheet.
import * as THREE from 'three'
import { flashLights } from '../keyboard/flashLights'
import { KEYBOARD_LAYOUT, KEYBOARD_Y, NOTE_HIT_Y } from '../keyboard/layout'
import { MODEL_BLACK_FRONT_Y, MODEL_BLACK_TOP_Z, MODEL_HINGE_Y, MODEL_HINGE_Z } from '../keyboard/modelLayout'
import { HANDS_OVER_GLSL, HAND_FADE_GLSL, handFadeU, handsThereU } from '../hands/handFade'
import { CONTACT_ON, REAL, contactUniforms } from './contactShading'
import { film } from './filmState'
import { fitUniforms } from './photorealHost'
import { room } from './roomLight'
import { defaultSettings, type Settings } from '../store'
import { LINE_Z } from './footLine'
import { standU } from './noteSheet'

/** The part of the sheet that gives light, from the hit line up, and its small picture. */
export const WALL_W = 13.4, WALL_H = 6.2
export const WALL_PX = 768
/** World y of the sheet's foot. The sheet is the plane through the hit line: `uStand` says how it stands there. */
export const WALL_Y = NOTE_HIT_Y
const KEYS = KEYBOARD_LAYOUT.keys.length
const f = (v: number) => v.toFixed(5)

/**
 * Set by eye. In the filmed layer light goes through the camera's curve later (`filmed`); without it the surfaces have theirs already.
 * gain: how bright the sheet's lights are as lamps; black, white: how far these keys spread a mirrored ray (wu across per wu of way); board: lacquer gives back
 * 4 to 12 % by the angle, but the curve takes most of what is so dark; with this a mirrored white key is about a third as bright to the eye as the key. felt: the same for the felt.
 */
type Tune = { gain: number; black: number; white: number; caseGain: number; board: number; felt: number }
export const TUNE: Record<'filmed' | 'plain', Tune> = {
  filmed: { gain: 4, black: 0.45, white: 0.16, caseGain: 1, board: 3.2, felt: 2.5 },
  plain: { gain: 2, black: 0.45, white: 0.16, caseGain: 0.2, board: 2.4, felt: 2.4 },
}

const MOST_LIT = 24
/** What every shader here shares. */
export const keysU = {
  uWall: { value: null as THREE.Texture | null },
  uPlane: { value: null as THREE.Texture | null },
  /** how far `uPlane` is worked out in this frame (KeysPlane.tsx) */
  uPlaneThere: { value: 0 },
  uGaps: { value: null as THREE.Texture | null },
  uLinearTarget: { value: 0 },
  /** what the camera of the filmed layer will still let through of what is written here (`room.exposure`); 1 = nothing comes after */
  uExposure: { value: 1 },
  /** how bright the sheet's lights are; how far black keys and white keys spread a mirrored ray (wu across per wu of way) */
  uGloss: { value: new THREE.Vector4() },
  /** a white key's own brightness in all light but the lit keys'; w = the case's scattered light */
  uRoomKey: { value: new THREE.Vector4() },
  /** `uRoomKey` and all that is measured with it, times this = the light that the scene's lights give (for the materials that go through the renderer's tone curve) */
  uToLight: { value: 1 },
  /** place and light of each lit key, how many, and how far behind the keys their sheets of light stand and how narrow they shine (`gatherLit`) */
  uLit: { value: new Float32Array(MOST_LIT * 4) },
  uLitN: { value: 0 },
  uSheetOf: { value: new THREE.Vector2() },
  /** as `uBoard`, for the felt (KeysEnd.tsx) */
  uFelt: { value: 1 },
  /** what the board (KeysEnd.tsx, fallboard.ts) gives back, beside lacquer's own share */
  uBoard: { value: 1 },
  /** 1 = it is dark behind the notes: the mirrored hands may be seen above the board as well */
  uDark: { value: 1 },
  /** how strongly the board mirrors: 1 = as lacquer does */
  uMirror: { value: 1 },
  /** world y where the keyboard ends for this camera: at the line, or seen from behind at the back of what closes it there (KeysBack.tsx) */
  uEndY: { value: WALL_Y },
  ...standU,
  /** how far what ends the keys at the back is there: the board on the raised sheet (`boardIsThere`), what stands under the line (KeysEnd.tsx) */
  uCover: { value: new THREE.Vector2() },
}

/** Where the sheet is (`stand` in noteSheet.ts). */
export const STAND_GLSL = /* glsl */ `
uniform vec2 uStand;
#define UP uStand.y
#define BACK uStand.x
const float WALL_Y = ${f(WALL_Y)}, FOOT = ${f(LINE_Z)};
/** How far P lies before the sheet (under 0: behind it). */
float before(vec3 P) { return (WALL_Y - P.y) * UP + (P.z - FOOT) * BACK; }
/** How fast a ray along R comes nearer to the sheet. */
float toward(vec3 R) { return R.y * UP - R.z * BACK; }
/** Where a point of the sheet is on it: x, how far up from its foot. */
vec2 onSheet(vec3 Q) { return vec2(Q.x, (Q.y - WALL_Y) * BACK + (Q.z - FOOT) * UP); }
`
const LOOKUP_GLSL = /* glsl */ `${STAND_GLSL}
uniform sampler2D uWall, uPlane, uGaps;
uniform vec4 uGloss, uRoomKey;
const vec2 WALL = vec2(${f(WALL_W)}, ${f(WALL_H)});
const float PER_WU = ${f(WALL_PX / WALL_W)};
const float KEYS_Y = ${f(KEYBOARD_Y)}, KEYS_LONG = ${f(NOTE_HIT_Y - KEYBOARD_Y)};
const float BLACK_Y = ${f(KEYBOARD_Y + MODEL_BLACK_FRONT_Y)}, BLACK_TOP = ${f(MODEL_BLACK_TOP_Z)};
/** The sheet's light round a point of it (x, how far up), over a spot \`wide\` across. */
vec3 wallAt(vec2 q, float wide) {
  float lod = max(0.0, log2(max(wide, 1e-4) * PER_WU));
  vec2 uv = vec2(q.x / WALL.x + 0.5, q.y / WALL.y);
  // four looks round the place: a small level of a mip pyramid alone shows its squares
  vec2 o = 0.35 * exp2(lod) / (PER_WU * WALL);
  vec3 c = textureLod(uWall, uv + o * vec2(1.0, 0.45), lod).rgb + textureLod(uWall, uv + o * vec2(-0.45, 1.0), lod).rgb
         + textureLod(uWall, uv - o * vec2(1.0, 0.45), lod).rgb + textureLod(uWall, uv + o * vec2(0.45, -1.0), lod).rgb;
  // (below its foot there is no sheet)
  float half_ = 0.5 * wide + 0.02;
  return 0.25 * c * smoothstep(-half_, half_, q.y) * (1.0 - smoothstep(0.85, 1.0, uv.y));
}
/** What the row of black keys leaves of light that comes to P (over the white tops) along L from the sheet (L.y = the whole way there), \`soft\` = its spread at its source, \`end\` = the share of the way that lies over the keys. */
float pastBlack(vec3 P, vec3 L, float soft, float end) {
  float t = clamp((BLACK_Y - P.y) / L.y, 0.0, end);
  vec2 gap = textureLod(uGaps, vec2((P.x + L.x * t) / WALL.x + 0.5, 0.5), 0.0).rg; // the free way to the next black key on the left and on the right; under 0 in one
  float side = L.x < 0.0 ? gap.x : gap.y;
  t = clamp(max(t, t + max(side, 0.0) / max(abs(L.x), 1e-4)), 0.0, end);
  float s = 0.5 * soft * t + 0.004;
  return t >= end ? 1.0 : smoothstep(-s, s, P.z + L.z * t - BLACK_TOP);
}
/** The white keys' tops from above. Lower half: the sheet's light on them, a = 1. Upper half: how bright they are with all light, a = 1. */
vec4 planeAt(vec2 p, float upper) {
  float y = clamp((p.y - KEYS_Y) / KEYS_LONG, 0.02, 0.98);
  return textureLod(uPlane, vec2(p.x / WALL.x + 0.5, 0.5 * (y + upper)), 0.0);
}
`

/** `litAt(P, d)`: the light that the lit keys throw on a white key at P, d before the hit line: from each a low, one key wide sheet of light a little behind it. `black` = what the black keys leave of it. */
export const LIT_GLSL = (black = '1.0') => /* glsl */ `
uniform vec4 uLit[${MOST_LIT}];
uniform int uLitN;
uniform vec2 uSheetOf;
vec3 litAt(vec3 P, float d) {
  vec3 lit = vec3(0.0);
  for (int i = 0; i < ${MOST_LIT}; i++) {
    if (i >= uLitN) break;
    vec3 D = vec3(uLit[i].x - P.x, d + uSheetOf.x, 0.345);
    float r2 = dot(D, D), side = D.y * D.y / (D.x * D.x + D.y * D.y);
    lit += uLit[i].yzw * (D.y * D.z / (r2 * r2) * pow(side, uSheetOf.y) * ${black});
  }
  return lit;
}`
/** Sets the lit keys' light for this frame (as bright as the keys' own material draws it: measured for photoreal, by eye for the standard look). */
export function gatherLit(): void {
  const wall = REAL ? fitUniforms.uWall.value : null
  const strength = (wall ? 0.39 * wall.w * wall.y * wall.z : 6) * (film.active ? 1 : room.exposure)
  keysU.uSheetOf.value.set(wall?.x ?? 0.4, wall ? fitUniforms.uShadow.value.z / 2 : 10)
  const u = keysU.uLit.value
  let n = 0
  for (let i = 0; i < flashLights.intensities.length && n < MOST_LIT; i++) {
    const k = flashLights.intensities[i] * flashLights.strength * strength
    if (k <= 1e-4) continue
    u.set([flashLights.xy[2 * i], flashLights.colors[3 * i] * k, flashLights.colors[3 * i + 1] * k, flashLights.colors[3 * i + 2] * k], 4 * n++)
  }
  keysU.uLitN.value = n
}

const PLANE_W = 1024, PLANE_H = 128

/** Draws the white keys' light (`uPlane`), once a frame. */
export function makePlane() {
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: keysU,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    vertexShader: 'out vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */ `
      precision highp float;
      in vec2 vUv; out vec4 color;
      ${LOOKUP_GLSL}
      ${LIT_GLSL('pastBlack(P, D, 0.25, d / D.y)')}
      void main() {
        float upper = step(0.5, vUv.y);
        vec3 P = vec3((vUv.x - 0.5) * WALL.x, KEYS_Y + (2.0 * vUv.y - upper) * KEYS_LONG, 0.002);
        float d = max(WALL_Y - P.y, 0.1);
        // the sheet as rows of patches, larger the further up, each with the solid angle it takes from here
        float off = max(d * UP + (P.z - FOOT) * BACK, 0.0); // (how far before the sheet: the same for all of it)
        // (the hit line's glow, the lowest strip, colours only the keys' back end)
        vec3 light = vec3(0.0);
        float low = 0.4 * smoothstep(0.08, 0.45, d);
        if (uGloss.x > 0.0) for (int r = 0; r < 4; r++) {
          float tall = d * 0.4 * exp2(float(r)), h = low + 0.5 * tall, wide = 0.75 * d;
          low += tall;
          for (int c = -3; c <= 3; c++) {
            vec3 L = vec3(float(c) * wide, d + h * BACK, FOOT + h * UP - P.z);
            float r2 = dot(L, L);
            light += wallAt(vec2(P.x + L.x, h), min(0.5 * (tall + wide), 1.4 * tall)) * (pastBlack(P, L, 0.7 * tall, BACK > 0.0 ? min(d / L.y, 1.0) : 1.0) * L.z * off * tall * wide / (3.14159 * r2 * r2));
          }
        }
        light *= uGloss.x;
        light /= 1.0 + 0.4 * max(light.r, max(light.g, light.b)); // (a landing right behind a key leaves its back end a key)
        color = vec4(light, 1.0);
        if (upper > 0.5) {
          color = vec4(light + uRoomKey.rgb + litAt(P, d), 1.0);
        }
      }`,
  })
  const target = new THREE.WebGLRenderTarget(PLANE_W, PLANE_H, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter })
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  mesh.frustumCulled = false
  const scene = new THREE.Scene(), camera = new THREE.Camera()
  scene.add(mesh)
  keysU.uPlane.value = target.texture
  keysU.uGaps.value = gapsTexture()
  return {
    /** Draws into its own target; the caller puts the old one back. */
    draw(gl: THREE.WebGLRenderer) {
      gatherLit()
      gl.setRenderTarget(target)
      gl.render(scene, camera)
    },
    dispose() {
      target.dispose()
      material.dispose()
      mesh.geometry.dispose()
      keysU.uGaps.value?.dispose()
    },
  }
}

/** For every place along the keyboard: how far the next black key is to the left and to the right (under 0 inside of one). */
function gapsTexture(): THREE.DataTexture {
  const n = 4096, data = new Uint16Array(4 * n), black = KEYBOARD_LAYOUT.keys.filter((k) => k.isBlack), half = black[0].width / 2
  for (let i = 0; i < n; i++) {
    const x = ((i + 0.5) / n - 0.5) * WALL_W
    let left = 9, right = 9
    for (const k of black) {
      const o = x - k.x
      if (Math.abs(o) < half) { left = right = Math.abs(o) - half; break }
      if (o > 0) left = Math.min(left, o - half)
      else right = Math.min(right, -o - half)
    }
    data.set([left, right, 0, 1].map((v) => THREE.DataUtils.toHalfFloat(v)), 4 * i)
  }
  const t = new THREE.DataTexture(data, n, 1, THREE.RGBAFormat, THREE.HalfFloatType)
  t.minFilter = t.magFilter = THREE.LinearFilter
  t.needsUpdate = true
  return t
}

export const TARGET_GLSL = /* glsl */ `
uniform float uLinearTarget;
float toSrgb1(float c) { return c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1.0 / 2.4) - 0.055; }
/** Light added to a surface that shows \`under\` (linear) already: as it is into a linear picture, by its step in the encoded one on the canvas. */
vec3 added(vec3 c, float under) {
  if (uLinearTarget > 0.5) return c;
  float u = toSrgb1(under);
  return vec3(toSrgb1(under + c.r) - u, toSrgb1(under + c.g) - u, toSrgb1(under + c.b) - u);
}
`
export const WALL_GLSL = LOOKUP_GLSL + TARGET_GLSL

/** The keys' angles, and where a vertex of the merged mesh is. */
export const turnU = { uTurn: { value: Array.from({ length: KEYS }, () => new THREE.Vector2(1, 0)) } }
export const KEYS_VERTEX_GLSL = /* glsl */ `
in vec3 aKey; // place of the hinge along the keyboard, the key's number, 0 white / 1 black / 2 the case around them
uniform vec2 uTurn[${KEYS}]; // cos, sin of each key's angle
out vec3 vP; out vec3 vN; flat out vec2 vKey;
void placeKey() {
  vec2 a = uTurn[int(aKey.y + 0.5)];
  mat3 turn = mat3(1.0, 0.0, 0.0,  0.0, a.x, a.y,  0.0, -a.y, a.x);
  vP = turn * position + vec3(aKey.x, ${f(KEYBOARD_Y + MODEL_HINGE_Y)}, ${f(MODEL_HINGE_Z)});
  vN = turn * normal;
  if (aKey.z > 1.5) { vP = position + vec3(0.0, ${f(KEYBOARD_Y)}, 0.0); vN = normal; }
  vKey = aKey.yz;
}`

/**
 * One draw over the finished keys: it adds light, and takes away what goes missing (its alpha is what is left of them). No two keys of a real row lie quite alike: each is tilted by a trifle, which only what is
 * mirrored in it shows.
 */
export function keysMaterial(): THREE.ShaderMaterial {
  const hands = CONTACT_ON
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    // (no share by slope: the white tops would lie over the feet of the black keys' steep sides, as dots)
    polygonOffsetFactor: 0,
    polygonOffsetUnits: -8,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.SrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    toneMapped: false,
    glslVersion: THREE.GLSL3,
    uniforms: { ...keysU, ...turnU, ...(hands ? { uNfBroadMap: contactUniforms.uNfBroadMap, uNfShadowMat: contactUniforms.uNfShadowMat, ...handFadeU, ...handsThereU } : {}) },
    vertexShader: `${KEYS_VERTEX_GLSL}\nvoid main() { placeKey(); gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0); }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      in vec3 vP; in vec3 vN; flat in vec2 vKey;
      out vec4 color;
      ${WALL_GLSL}
      uniform float uEndY;
      uniform vec2 uCover;
      ${hands ? `uniform sampler2D uNfBroadMap; uniform mat4 uNfShadowMat;${HAND_FADE_GLSL}${HANDS_OVER_GLSL}` : ''}
      /** What the hands leave of light from the sheet that comes in low over P. */
      float pastHands(vec3 P) {
        ${hands ? `vec2 a = (uNfShadowMat * vec4(P + vec3(0.0, 0.12, 0.0), 1.0)).xy * 0.5 + 0.5, b = (uNfShadowMat * vec4(P + vec3(0.0, 0.35, 0.0), 1.0)).xy * 0.5 + 0.5;
        float over = 0.5 * (textureLod(uNfBroadMap, a, 0.0).r + textureLod(uNfBroadMap, b, 0.0).r);
        return 1.0 - 0.85 * smoothstep(0.0, 0.5, over) * nfHandOver(P.xy);` : 'return 1.0;'}
      }
      void main() {
        float white = 1.0 - step(0.5, vKey.y);
        if (vP.y > uEndY) discard;
        float black = step(0.5, vKey.y) - step(1.5, vKey.y), around = step(1.5, vKey.y);
        vec3 V = normalize(cameraPosition - vP), N = normalize(vN);
        // a rounding that turns within a pixel or two mirrors all that way at once
        float turn = length(fwidth(N));
        vec3 lot = fract(vKey.x * vec3(0.6180, 0.7549, 0.5698)) - 0.5; // (the same for each key every time)
        N = normalize(N + (1.0 - around) * vec3(0.012 * lot.x, 0.012 * lot.y, 0.0));
        float nv = clamp(dot(N, V), 0.0, 1.0);
        // (satin never comes to a full mirror, however flat it is seen: with that the black keys' far sides are rows of white dots)
        float F = 0.045 + mix(0.6, 0.3, black) * pow(1.0 - max(nv, 0.12), 5.0);
        vec3 R = reflect(-V, N);
        float rough = mix(uGloss.z, uGloss.y, black) * (1.0 - 0.5 * around) + turn;
        float hand = pastHands(vP), top = smoothstep(0.3, 0.9, N.z), off = before(vP), near = toward(R);
        // (the rail behind the keys, KeysBack.tsx, has the sheet before it from the other side, and no black keys in between)
        bool beyond = off < 0.0 && around > 0.5;
        if (beyond) { off = -off; near = -near; }
        vec3 c = vec3(0.0);
        // mirrored: the sheet
        if (near > 0.03 && off > 0.0) {
          vec3 way = R * (off / near);
          float wide = 0.02 + rough * length(way);
          float free = black > 0.5 || beyond ? 1.0 : pastBlack(vP + vec3(0.0, 0.0, 0.002), way, wide, BACK > 0.0 ? clamp((WALL_Y - vP.y) / max(way.y, 1e-3), 0.0, 1.0) : 1.0);
          c += wallAt(onSheet(vP + way), wide) * (F * uGloss.x * smoothstep(0.03, 0.12, near) * free * hand / (1.0 + 6.0 * turn * turn));
        }
        // the sheet's light on the white tops
        c += white * planeAt(vP.xy, 0.0).rgb * (0.9 * top * hand);
        if (around > 0.5) {
          // the black case: what little light its polish scatters, from the foot of the sheet beside it
          vec3 L = vec3(0.0, WALL_Y + 0.15 - vP.y, FOOT + 0.45 - vP.z);
          c = min(c * (1.0 - smoothstep(0.1, 0.5, turn)), vec3(0.2)); // (its corners are rounder than a pixel is wide: no sparks there)
          c += wallAt(vec2(vP.x, 0.6), 1.6) * (uRoomKey.w * max(dot(N, normalize(L)), 0.0) / (1.0 + 1.4 * dot(L, L)));
        }
        // what a white key mirrors does not go into it: the flatter it is seen, the less of its own white is left (seen from straight above nothing is missing)
        float left = 1.0 - 0.7 * white * uCover.x * pow(1.0 - max(nv, 0.12), 5.0);
        color = vec4(added(c, white * max(0.1, uRoomKey.g) + 0.004) * left, uLinearTarget > 0.5 ? left : pow(left, 1.0 / 2.2));
      }`,
  })
}

/** A white key's top in the room's light in the standard look, at its own brightness (linear). */
const ROOM_STANDARD = 0.07
/**
 * How bright a white key is without the light of the lit ones (photoreal: from the look's numbers; the standard look: how bright its keys are set against the default), for what mirrors it or is lit by it.
 * In the filmed layer all this is light, as the scene's own, and the camera comes after it. Without it these surfaces write what is seen, so there the white key counts as the camera shows it.
 */
export function roomOnKeys(s: Pick<Settings, 'keyboardBrightness'>, caseGain: number): void {
  const own = REAL ? 0.29 : (ROOM_STANDARD * s.keyboardBrightness) / defaultSettings.keyboardBrightness, key = keysU.uRoomKey.value
  if (REAL) key.copy(fitUniforms.uFit4.value)
  else key.setScalar(1)
  const lum = Math.max(0.2126 * key.x + 0.7152 * key.y + 0.0722 * key.z, 1e-3), light = own * room.onKeys
  const shown = film.active ? light : own * (room.onKeys - room.lit) + (room.white * room.share) / lum
  key.multiplyScalar(shown)
  key.w = caseGain
  keysU.uToLight.value = shown > 0 ? light / shown : 1
  keysU.uExposure.value = film.active ? room.exposure : 1
}
