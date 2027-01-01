// The foot of the raised sheet is a black lacquered board, as the fallboard of a real piano stands behind the keys; it leans with the sheet and goes on from the hit line, up to which the keys have a board of
// their own (KeysEnd.tsx). It mirrors keys, hands and arms (`keysMirror`; at 0 it is a plain dark board and none of this is drawn): they are drawn a second time where
// a mirror shows them, with simple shaders, weaker by the angle and upward, where the falling notes need the dark.
import * as THREE from 'three'
import { MODEL_CASE_HALF } from '../keyboard/modelLayout'
import { KEYS_VERTEX_GLSL, STAND_GLSL, WALL_GLSL, keysU, turnU } from './keysLight'

/** full = up to where over its foot the board mirrors in full, top = where it ends (wu) */
const board = { full: 1.1, top: 2.7 }
/** Half its width, the case's: narrower, one sees past its end how the keys go on behind it. */
const HALF = MODEL_CASE_HALF

export const BLEND = { transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, toneMapped: false } as const
/** What the board shows is light on top of it. Things there cover each other: `depthFirst` draws the nearest ones' depth before their light. */
export const ON_BOARD = {
  ...BLEND,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
  depthWrite: false,
  depthTest: true,
  side: THREE.DoubleSide,
} as const
export function depthFirst(of: THREE.ShaderMaterial): THREE.ShaderMaterial {
  // (the uniforms are shared, and the pictures among them cannot be cloned)
  const { uniforms } = of
  of.uniforms = {}
  const m = of.clone()
  m.uniforms = of.uniforms = uniforms
  m.colorWrite = false
  m.depthWrite = true
  return m
}

const f = (v: number) => v.toFixed(5)
/** `inMirror(P)` = where the mirror shows P; `boardAt(M)` = (how much of the light it gives back there, how far the board is there); after WALL_GLSL. */
export const IN_MIRROR_GLSL = `${STAND_GLSL}
vec3 inMirror(vec3 P) { return P + 2.0 * before(P) * vec3(0.0, UP, -BACK); }`
/** `shownOnBoard(c, b, gain)`: the light c as it is written; b.y = how far what is drawn covers what is behind it. After TARGET_GLSL. */
export const SHOWN_GLSL = /* glsl */ `
uniform float uExposure;
vec4 shownOnBoard(vec3 c, vec2 b, float gain) {
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722)) * uExposure;
  c *= mix(gain, 1.0, y / (y + 0.04)); // (what is bright enough comes through the curve by itself)
  if (uLinearTarget < 0.5) c = vec3(toSrgb1(c.r), toSrgb1(c.g), toSrgb1(c.b));
  return vec4(c * b.y, b.y);
}`
export const BOARD_GLSL = /* glsl */ `
uniform float uBoard, uDark, uMirror;
const vec3 LACQUER = vec3(0.0005); // its own light: hardly any
uniform vec2 uCover;
${SHOWN_GLSL}
float boardThere(float h) { float u = clamp((h - ${f(board.full)}) / ${f(board.top - board.full)}, 0.0, 1.0); return (1.0 - u) * (1.0 - u); }
/** Where on the board (x, how far up from its foot) one sees M, which lies behind it. */
vec2 throughBoard(vec3 M) {
  float eye = before(cameraPosition);
  return onSheet(cameraPosition + (M - cameraPosition) * (eye / (eye - before(M))));
}
float heightOnBoard(vec3 M) { return throughBoard(M).y; }
vec2 boardAt(vec3 M) {
  if (before(M) > -1e-4 || before(cameraPosition) < 0.0) return vec2(0.0);
  vec2 H = throughBoard(M);
  if (H.y < 0.0 || abs(H.x) > ${f(HALF)}) return vec2(0.0);
  return vec2(uMirror * (0.04 + 0.96 * pow(1.0 - abs(toward(normalize(M - cameraPosition))), 5.0)), uCover.x * boardThere(H.y));
}
vec4 shownOnBoard(vec3 c, vec2 b) { return shownOnBoard(c, b, uBoard); }
`

/** The board itself. */
export function makeBoard(): THREE.Mesh {
  const g = new THREE.PlaneGeometry(2 * HALF, board.top).translate(0, board.top / 2, 0)
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
    ...BLEND,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    depthWrite: false,
    // (one-sided: from behind, as a camera straight over the keys sees an upright sheet, it is not there)
    glslVersion: THREE.GLSL3,
    uniforms: keysU,
    vertexShader: /* glsl */ `
      ${STAND_GLSL}
      out float vUp;
      void main() {
        vUp = position.y;
        gl_Position = projectionMatrix * viewMatrix * vec4(position.x, WALL_Y + vUp * BACK, FOOT + vUp * UP, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      in float vUp; out vec4 color;
      ${WALL_GLSL}
      ${BOARD_GLSL}
      void main() { color = shownOnBoard(LACQUER, vec2(1.0, uCover.x * boardThere(vUp))); }`,
  }))
  m.renderOrder = 0.1
  return m
}

/** The keys in the board (`keys` = the merged mesh's shape). */
export function makeMirroredKeys(keys: THREE.BufferGeometry): THREE.Mesh[] {
  const material = new THREE.ShaderMaterial({
    ...ON_BOARD,
    glslVersion: THREE.GLSL3,
    uniforms: { ...keysU, ...turnU },
    vertexShader: `${KEYS_VERTEX_GLSL}\n${IN_MIRROR_GLSL}\nout vec3 vM;\nvoid main() { placeKey(); vM = inMirror(vP); gl_Position = projectionMatrix * viewMatrix * vec4(vM, 1.0); }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      in vec3 vP; in vec3 vN; flat in vec2 vKey; in vec3 vM;
      out vec4 color;
      ${WALL_GLSL}
      ${BOARD_GLSL}
      void main() {
        vec2 b = boardAt(vM);
        if (b.y < 0.002) discard;
        vec3 light = planeAt(vP.xy, 1.0).rgb;
        float top = smoothstep(0.3, 0.9, normalize(vN).z) * smoothstep(-0.25, -0.02, vP.z);
        vec3 c = vKey.y > 0.5 ? LACQUER + 0.03 * light * step(vKey.y, 1.5) : light * mix(0.08, 1.0, top);
        color = shownOnBoard(c * b.x, b);
      }`,
  })
  return [depthFirst(material), material].map((mat, i) => {
    const m = new THREE.Mesh(keys, mat)
    m.renderOrder = 0.2 + 0.2 * i
    return m
  })
}
