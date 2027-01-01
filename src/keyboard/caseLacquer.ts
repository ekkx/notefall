// The case around the keys (the blocks beside them, the slip before them, the sides) is black lacquer. From above it is the plain dark frame of the picture. Seen across the keys it would be a hole
// around them: there one sees what lacquer mirrors, the room's lamp as a fine gleam along its rounded edges, a little of the dim room where it is seen flat, and the white keys it stands beside, lit
// ones too. It takes its light from the keys' own (`uRoomKey`), so it is as bright beside them as they are set. What raised notes add is a draw of its own (scene/keysLight.ts).
import * as THREE from 'three'
import { REAL } from '../scene/contactShading'
import { film } from '../scene/filmState'
import { LIT_GLSL, WALL_W, keysU } from '../scene/keysLight'
import { filmExposure, patchFilmGrain } from '../scene/photorealHost'
import { room } from '../scene/roomLight'
import { KEYBOARD_LAYOUT, KEYBOARD_Y, NOTE_HIT_Y } from './layout'
import { ACROSS_GLSL } from './seenAcross'

/** `rough`: how far its polish spreads a mirrored ray (piano lacquer has 90 gloss units and more, that is a degree at most); `lamp`: how much of the lamp it gives back, against a perfect one: a
 *  trifle, or it is a bright line under the keys. */
const LACQUER = { color: '#0a0a0a', rough: 0.01, lamp: 0.04 }
/** On its dark stage the standard look draws the keys at half their light: the room is that much brighter against them, and a little more to be seen at all. (In a lit room both looks have the same light.) */
const ROOM_STANDARD_MORE = 2.2
/** A white key's front end against its top, and how far down it goes: so far one sees it in the slip before the keys. */
const KEY_FRONT = 0.35, FRONT_LOW = -0.2
/** Where the lamp is that the lacquer mirrors: before the player's side of the keys. */
const LAMP = { y: KEYBOARD_Y - 3.5, z: 7 }

const lacquerU = {
  uPlane: keysU.uPlane, uPlaneThere: keysU.uPlaneThere, uRoomKey: keysU.uRoomKey, uLit: keysU.uLit, uLitN: keysU.uLitN, uSheetOf: keysU.uSheetOf, uToLight: keysU.uToLight,
  /** how much brighter the room is against the white keys than they are drawn, and the exposure of the tone curve that the case still goes through */
  uRoomMore: { value: 1 }, uSeenK: { value: 1 },
}
/** Once a frame, with the renderer's exposure. */
export function lightCase(exposure: number): void {
  lacquerU.uRoomMore.value = REAL ? 1 : ROOM_STANDARD_MORE + (1 - ROOM_STANDARD_MORE) * room.share
  lacquerU.uSeenK.value = ((film.active ? filmExposure() : 1) * exposure) / 0.6
}

const f = (v: number) => v.toFixed(5)
const LACQUER_GLSL = /* glsl */ `
varying vec3 vCaseP;
uniform sampler2D uPlane;
uniform float uPlaneThere, uRoomMore, uSeenK, uToLight;
uniform vec4 uRoomKey;
const float KEYS_Y = ${f(KEYBOARD_Y)}, KEYS_BACK = ${f(NOTE_HIT_Y)}, HALF = ${f(KEYBOARD_LAYOUT.totalWidth / 2)};
${LIT_GLSL()}
${ACROSS_GLSL}
/** The lamp at the end of the mirrored ray R. \`turn\` = how far the surface turns within a pixel (an edge): the light is the same, spread wider and weaker. */
float lampIn(vec3 P, vec3 R, float turn) {
  const vec2 SIZE = vec2(0.35, 0.12); // half of it along the keys and across them, as seen from there (rad)
  vec3 d = R - normalize(vec3(0.0, ${f(LAMP.y)}, ${f(LAMP.z)}) - P);
  vec2 s = sqrt(SIZE * SIZE + ${f(4 * LACQUER.rough ** 2)} + turn * turn), a = vec2(d.x, length(d.yz)) / s;
  return 15.0 * SIZE.x * SIZE.y / (s.x * s.y) * exp(-0.5 * dot(a, a));
}
/** The dim room round the piano; straight over it, and under it, it is dark. */
float roomIn(vec3 R) { return 0.35 * smoothstep(-0.1, 0.5, R.z) * (1.0 - 0.9 * smoothstep(0.86, 0.96, R.z)); }
/** How bright the white keys' tops are round q. */
vec3 keysAt(vec2 q) {
  float y = clamp((q.y - KEYS_Y) / (KEYS_BACK - KEYS_Y), 0.02, 0.98);
  vec3 lit = uRoomKey.rgb + litAt(vec3(clamp(q.x, -HALF, HALF), 0.0, 0.0), max(KEYS_BACK - q.y, 0.1));
  return mix(lit, textureLod(uPlane, vec2(q.x / ${f(WALL_W)} + 0.5, 0.5 * (y + 1.0)), 0.0).rgb, uPlaneThere);
}
float within(float lo, float hi, float v, float soft) { return smoothstep(lo - soft, lo + soft, v) * (1.0 - smoothstep(hi - soft, hi + soft, v)); }
/** What the lacquer mirrors at P. \`turn\`, \`px\` = how far its normal turns in a pixel, and half a pixel there. */
vec3 inLacquer(vec3 P, vec3 N, vec3 V, float turn, float px) {
  vec3 R = reflect(-V, N);
  // (the last of the way to a full mirror is for a polish that is flat over a whole pixel)
  float F = 0.045 + 0.6 * pow(1.0 - clamp(dot(N, V), 0.1, 1.0), 5.0);
  // no lamp and no room down in the gaps beside the keys and under their front ends
  float open = mix(1.0, smoothstep(-0.03, 0.03, P.z), within(-HALF - 0.06, HALF + 0.06, P.x, 0.01) * smoothstep(KEYS_Y - 0.05, KEYS_Y + 0.01, P.y));
  vec3 c = uRoomKey.rgb * uToLight * (open * uRoomMore * (${f(LACQUER.lamp)} * lampIn(P, R, turn) + roomIn(R)));
  // the white keys: their front ends in the slip, their tops in the blocks
  bool ends = R.y > 0.01 && P.y < KEYS_Y;
  if (ends || (R.z < -0.01 && P.z > 0.0)) {
    float t = ends ? (KEYS_Y - P.y) / R.y : P.z / -R.z, soft = px + (${f(LACQUER.rough)} + turn) * t;
    vec3 q = P + R * t;
    // (the first black key at either end stands well inside: only the tops before them and beside them are near enough to show)
    c += keysAt(ends ? vec2(q.x, KEYS_Y) : q.xy) * uToLight * within(-HALF, HALF, q.x, soft)
      * (ends ? ${f(KEY_FRONT)} * within(${f(FRONT_LOW)}, 0.0, q.z, soft) : within(KEYS_Y, KEYS_BACK, q.y, soft) * (1.0 - smoothstep(0.2, 0.6, t)));
  }
  return F * c / (1.0 + turn);
}
vec3 uncurve(vec3 y) {
  y = clamp(y, 0.0, 0.95);
  vec3 a = 1.0 - 0.983729 * y, b = 0.0245786 - 0.4329510 * y, c = -(0.000090537 + 0.238081 * y);
  return (sqrt(b * b - 4.0 * a * c) - b) / (2.0 * a);
}
/** The light c, to go through the tone curve and come out as dark beside a white key (\`white\` = its light) as it is: the curve takes nearly all of what is so dark, and what is left are holes. */
vec3 besideWhite(vec3 c, vec3 white) {
  const vec3 LUM = vec3(0.2126, 0.7152, 0.0722);
  float w = max(dot(white, LUM) * uSeenK, 1e-5);
  if (dot(c, LUM) * uSeenK >= w) return c;
  return uncurve(c * uSeenK * max(w * (w + 0.0245786) - 0.000090537, 0.0) / (w * (0.983729 * w + 0.4329510) + 0.238081) / w) / uSeenK;
}
`

export function caseMaterial(clippingPlanes: THREE.Plane[]): THREE.Material {
  const m = new THREE.MeshPhysicalMaterial({ color: LACQUER.color, roughness: 1, metalness: 0, specularIntensity: 0, clippingPlanes })
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, lacquerU)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCaseP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCaseP = (modelMatrix * vec4(position, 1.0)).xyz;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${LACQUER_GLSL}`)
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>
        {
          vec3 V = normalize(cameraPosition - vCaseP), N = normalize(inverseTransformDirection(normal, viewMatrix));
          float across = nfAcross(V), turn = length(fwidth(N)), px = 0.5 * length(fwidth(vCaseP));
          if (across > 0.0) gl_FragColor.rgb = mix(gl_FragColor.rgb, besideWhite(gl_FragColor.rgb + inLacquer(vCaseP, N, V, turn, px), uRoomKey.rgb * uToLight), across);
        }`)
  }
  m.customProgramCacheKey = () => 'case-lacquer'
  patchFilmGrain(m)
  return m
}
