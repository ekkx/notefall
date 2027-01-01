// The line, its glow and the flash of a struck note are light laid over the picture of the piano. Keys never hide it; a hand or a finger before it does, and only the glow that Bloom lays round
// what is still seen spills over its edge. So where it lies over the keys its depth is not its own but theirs: whatever is nearer is a hand.
import * as THREE from 'three'
import { KEYBOARD_LAYOUT, KEYBOARD_Y, NOTE_HIT_Y, WHITE_KEY_WIDTH, isBlackKey, MIDI_MIN } from '../keyboard/layout'
import { MODEL_BLACK_FRONT_Y, MODEL_BLACK_OFFSETS_MM, MODEL_BLACK_TOP_Z, MODEL_BLACK_WIDTH } from '../keyboard/modelLayout'
import { HANDS_OVER_GLSL, HAND_FADE_GLSL, handFadeU, handsThereU } from '../hands/handFade'
import { film } from './filmState'
import { BOARD_Y, LINE_Z } from './footLine'
import { seesKeysBack } from './freeCamera'

/** Beside each border between two white keys (7 in a row from the lowest one on) how far off it the black key stands (wu); 9 = there is none. */
export const BLACKS = (() => {
  const whites = KEYBOARD_LAYOUT.keys.filter((k) => !k.isBlack).slice(0, 7)
  return whites.map(({ midi }) => (isBlackKey(midi + 1) ? MODEL_BLACK_OFFSETS_MM[(midi + 1) % 12] * 0.01 : 9))
})()
if (isBlackKey(MIDI_MIN)) throw new Error('the lowest key is white')

export const behindHandsU = {
  ...handFadeU,
  ...handsThereU,
  /** 1 = seen from behind the line: there the hands stand behind all of this */
  uFromBehind: { value: 0 },
  /** photoreal: the depth of the filmed keys and hands, which this frame's picture has at its pixels only: read here, so that the edge is as soft as theirs */
  uFilmDepth: { value: null as THREE.Texture | null },
  /** 1 / the picture's size, px; how soft the edge is (px), at least one; 1 = there is such a depth */
  uFilmPx: { value: new THREE.Vector4() },
}
const size = new THREE.Vector2(), eye = new THREE.Vector3()
/** For the `onBeforeRender` of what uses this. */
export function lightBehindHands(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
  behindHandsU.uFromBehind.value = seesKeysBack(eye.setFromMatrixPosition(camera.matrixWorld)) ? 1 : 0
  const on = film.drawn && film.depth !== null, target = renderer.getRenderTarget()
  behindHandsU.uFilmDepth.value = on ? film.depth : null
  if (target) size.set(target.width, target.height)
  else renderer.getDrawingBufferSize(size)
  // (as wide as the lens blurs the filmed edge, and never less than one of its pixels)
  behindHandsU.uFilmPx.value.set(1 / size.x, 1 / size.y, Math.max((1.6 * size.y) / 1080, on ? size.y / film.h : 1), on ? 1 : 0)
}

const f = (v: number) => v.toFixed(5)
const LEFT = -KEYBOARD_LAYOUT.totalWidth / 2
/** `nfBesideBlack(x)` = how far x lies beside the next black key (under 0: on it); past the last keys, where the case is, as on one. */
export const BESIDE_BLACK_GLSL = /* glsl */ `
float nfBesideBlack(float x) {
  const float OFF[7] = float[7](${BLACKS.map(f).join(', ')});
  float border = floor((x - ${f(LEFT)}) / ${f(WHITE_KEY_WIDTH)} + 0.5);
  if (border < 0.5 || border > ${f(KEYBOARD_LAYOUT.whiteCount - 0.5)}) return -1.0;
  return abs(x - ${f(LEFT)} - border * ${f(WHITE_KEY_WIDTH)} - OFF[int(mod(border - 1.0, 7.0))]) - ${f(MODEL_BLACK_WIDTH / 2)};
}`
/**
 * For fragment shaders with `depthTest`, for light at P (world). After `behindIt(P)`, `shownBefore()` sets the fragment's depth and gives the share of the light that no hand hides (the depth test does the
 * rest). Call it once, after what is too faint to see was discarded, and multiply the light with it.
 */
export const BEHIND_HANDS_GLSL = /* glsl */ `${HAND_FADE_GLSL}${HANDS_OVER_GLSL}${BESIDE_BLACK_GLSL}
uniform mat4 projectionMatrix;
uniform float uFromBehind;
uniform highp sampler2D uFilmDepth;
uniform vec4 uFilmPx;
const float LINE = ${f(NOTE_HIT_Y)};
bool nfOnBlack(float x) { return nfBesideBlack(x) < 0.01; }
/** What one sees behind P. */
vec3 nfBehind;
void behindIt(vec3 P) {
  vec3 C = cameraPosition, D = P - C;
  float far = length(D);
  if (uFromBehind > 0.5) { nfBehind = C + D * (1.0 - 0.6 / max(far, 0.61)); return; }
  if (P.y < LINE && D.z < -1e-3 && C.z > 0.3) {
    // where the ray passes the height of the black keys' tops, and where it meets the white ones
    vec3 A = C + D * ((${f(MODEL_BLACK_TOP_Z)} - C.z) / D.z), B = C + D * (-C.z / D.z);
    bool black = A.y > ${f(KEYBOARD_Y + MODEL_BLACK_FRONT_Y - 0.02)} && (nfOnBlack(A.x) || nfOnBlack(B.x) || nfOnBlack(0.5 * (A.x + B.x)));
    nfBehind = C + D * (((black ? ${f(MODEL_BLACK_TOP_Z + 0.012)} : 0.02) - C.z) / D.z);
    if (nfBehind.y < ${f(BOARD_Y)}) return;
  }
  // over the line, and right at it, it is the light's own place, and never lower than the line (in the picture from above it is); so far before that that a soft look into the filmed depth, which reaches some
  // pixels down to the board and the keys, is clear of them
  if (D.z < -1e-3 && P.z < ${f(LINE_Z)}) P = C + D * ((${f(LINE_Z)} - C.z) / D.z);
  nfBehind = P - (0.006 + 5.0 * uFilmPx.z * uFilmPx.y / projectionMatrix[1][1] * far) / far * D;
}
float shownBefore() {
  vec4 c = projectionMatrix * viewMatrix * vec4(nfBehind, 1.0);
  float depth = clamp(0.5 * c.z / c.w + 0.5, 0.0, 1.0);
  if (uFilmPx.w < 0.5) { gl_FragDepth = depth; return 1.0; }
  gl_FragDepth = 0.0;
  float shown = 0.0;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 2.3999632, r = sqrt((float(i) + 0.5) / 8.0) * uFilmPx.z;
    shown += step(depth, textureLod(uFilmDepth, (gl_FragCoord.xy + r * vec2(cos(a), sin(a))) * uFilmPx.xy, 0.0).r);
  }
  // (seen from straight above their depth is there as soon as a hand is there in part; from anywhere else it is that of solid skin alone, and what is clear is laid over the light: filmedLayer.tsx)
  return mix(1.0, shown / 8.0, uAbove < 1.0 ? 1.0 : nfHandOver(nfBehind.xy));
}
`
