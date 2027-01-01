// What stands right behind the keys, as on a real piano, still in space and there at every angle of the notes (the section: footLine.ts): an upright board of black lacquer up to the hit line, in which one
// sees the keys and the fingers on them once more, as they are in this frame, and at its foot a strip of red felt. The black keys stand before both: nothing here is cut or drawn for a view. Over the line the board on the raised sheet goes on (fallboard.ts).
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import type { RenderCallback } from '@react-three/fiber'
import { tipsU, TIPS_MOST } from '../hands/fingertips'
import { MAP as SKIN, skinInRoomU } from '../hands/skinLook'
import { BLACK_TIP, keyGlowNow, WHITE_TIP, WHITE_TIP_FROM } from '../keyboard/keyGlass'
import { KEYBOARD_LAYOUT, KEYBOARD_Y, WHITE_KEY_LENGTH, WHITE_KEY_WIDTH } from '../keyboard/layout'
import { MODEL_BLACK_TOP_Z, MODEL_CASE_HALF, MODEL_HINGE_Y } from '../keyboard/modelLayout'
import { getResolvedSettings } from './automatedSettings'
import { BESIDE_BLACK_GLSL } from './behindHands'
import { BLEND, SHOWN_GLSL } from './fallboard'
import { film, registerFilmed } from './filmState'
import { BOARD_Y, FELT_BACK_Y, LINE_Z } from './footLine'
import { keepAnimating } from './frameDemand'
import { boardIsThere, seesKeysBack } from './freeCamera'
import { keysBack } from './KeysBack'
import { LIT_GLSL, TARGET_GLSL, TUNE, WALL_Y, gatherLit, keysU, roomOnKeys, turnU } from './keysLight'
import { isLinearTarget } from './linearTarget'
import { filmed } from './playerView'
import { skinAlbedoU } from './skinAlbedo'
import { InTurn } from './WallAhead'
import { needsMaking, wallIn } from './wallMade'

/** So far down the board goes behind the keys: a pressed one leaves a gap under the felt. */
const LOW = -0.5
/** The felt: its height over the white keys, how far it stands out from the board, how far down it hangs (wu), and the color of dyed wool (linear). */
export const FELT = { high: 0.024, out: 0.012, low: -0.003, color: [0.28, 0.019, 0.034] }
const HALF = KEYBOARD_LAYOUT.totalWidth / 2

const KEYS = KEYBOARD_LAYOUT.keys
/** Each key as it is in this frame: how far it is turned (sine) and how far its glow covers it; below, the color of the glow. */
const now = new THREE.DataTexture(new Float32Array(8 * KEYS.length), KEYS.length, 2, THREE.RGBAFormat, THREE.FloatType)
const endU = { ...keysU, ...tipsU, ...skinInRoomU, uTone: skinAlbedoU, uKeys: { value: now } }
function noteKeys(turned: THREE.Object3D[] | undefined): void {
  const data = now.image.data as unknown as Float32Array
  let same = true
  const put = (at: number, v: number) => {
    if (Math.abs(data[at] - v) < 1e-5) return
    data[at] = v
    same = false
  }
  for (let i = 0; i < KEYS.length; i++) {
    put(4 * i, Math.sin(turned?.[i]?.rotation.x ?? 0))
    put(4 * i + 1, keyGlowNow[4 * i + 3])
    for (let c = 0; c < 3; c++) put(4 * (KEYS.length + i) + c, keyGlowNow[4 * i + c])
  }
  if (!same) now.needsUpdate = true
}

const f = (v: number) => v.toFixed(5)
/** The numbers of the lowest seven white keys; the rest repeats them. */
const WHITES = KEYS.flatMap((k, i) => (k.isBlack ? [] : [i])).slice(0, 7)
/** Both as sections drawn along the keys: points (y, z) with the normal there; aFelt: 1 = the felt, 0 = the board. */
function shape(): THREE.BufferGeometry {
  const position: number[] = [], normal: number[] = [], aFelt: number[] = [], index: number[] = []
  const draw = (half: number, felt: number, section: number[][]) => section.forEach(([y, z, ny, nz], i) => {
    const at = position.length / 3
    if (i) index.push(at - 2, at + 1, at - 1, at - 2, at, at + 1)
    for (const x of [-half, half]) position.push(x, y, z), normal.push(0, ny, nz), aFelt.push(felt)
  })
  draw(MODEL_CASE_HALF, 0, [[BOARD_Y, LINE_Z, -1, 0], [BOARD_Y, LOW, -1, 0]])
  draw(HALF + 0.015, 1, [
    ...Array.from({ length: 6 }, (_, i) => { const a = (i / 5) * (Math.PI / 2); return [BOARD_Y - FELT.out * Math.sin(a), FELT.high - FELT.out * (1 - Math.cos(a)), -Math.sin(a), Math.cos(a)] }),
    [BOARD_Y - FELT.out, FELT.low, -1, 0],
  ])
  const underGlow = index.length
  // From straight above there is no board, and the keys go on to their cut, 1 mm behind it: under the line's glow that is nothing, without it a white edge. So there the felt lies on them to their end.
  draw(HALF + 0.015, 1, [[FELT_BACK_Y, FELT.low, 1, 0], [FELT_BACK_Y, FELT.high, 1, 0]])
  draw(HALF + 0.015, 1, [[FELT_BACK_Y, FELT.high, 0, 1], [BOARD_Y, FELT.high, 0, 1]])
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3))
  g.setAttribute('aFelt', new THREE.Float32BufferAttribute(aFelt, 1))
  g.setIndex(index)
  g.userData.underGlow = underGlow
  return g
}

function makeEnd(): THREE.Mesh {
  const m = new THREE.Mesh(shape(), new THREE.ShaderMaterial({
    ...BLEND,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    // (what lies behind it, as raised notes' lights, is not seen through it. One-sided: from straight above and from behind it is not there)
    depthWrite: true,
    glslVersion: THREE.GLSL3,
    uniforms: endU,
    vertexShader: /* glsl */ `
      in float aFelt;
      out vec3 vP; out vec3 vN; flat out float vFelt;
      void main() { vP = position; vN = normal; vFelt = aFelt; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      in vec3 vP; in vec3 vN; flat in float vFelt;
      out vec4 color;
      ${TARGET_GLSL}
      ${SHOWN_GLSL}
      ${LIT_GLSL()}
      ${BESIDE_BLACK_GLSL}
      uniform vec4 uRoomKey;
      uniform vec2 uCover;
      uniform float uFelt, uBoard;
      uniform sampler2D uKeys;
      uniform vec4 uTips[${2 * TIPS_MOST}];
      uniform int uTipsN;
      uniform vec3 uTone, uSkinInRoom;
      vec3 whiteKeyAt(vec2 q) { return uRoomKey.rgb + litAt(vec3(q.x, 0.0, 0.0), max(${f(WALL_Y)} - q.y, 0.1)); }
      float grain(ivec2 p) { uint n = uint(p.x + 32768) * 374761393u + uint(p.y + 32768) * 668265263u; n = (n ^ (n >> 13u)) * 1274126177u; return float((n ^ (n >> 16u)) & 0xffffu) / 65535.0; }
      float tangle(vec2 p) { // -1..1
        vec2 i = floor(p), u = p - i;
        u = u * u * (3.0 - 2.0 * u);
        ivec2 k = ivec2(i);
        return 2.0 * mix(mix(grain(k), grain(k + ivec2(1, 0)), u.x), mix(grain(k + ivec2(0, 1)), grain(k + ivec2(1, 1)), u.x), u.y) - 1.0;
      }
      /** Cloth in a niche: light comes to it from before and above, past the black keys on both sides, and from the white keys right before it, on which it lies in its own shade. */
      vec3 felt(vec3 P, vec3 N, float px) {
        float open = smoothstep(-0.02, 0.06, nfBesideBlack(P.x)), up = clamp(P.z / ${f(FELT.high)}, 0.0, 1.0);
        vec3 light = (0.9 * uRoomKey.rgb * (0.35 + 0.65 * N.z) + 0.5 * whiteKeyAt(vec2(P.x, ${f(WALL_Y - 0.12)})) * (1.0 - 0.5 * N.z)) * mix(0.25, 1.0, open) * mix(0.2, 1.0, up);
        // (its lumps fade before they are finer than a pixel, or they glitter with every move of the camera)
        float wool = 0.16 * tangle(P.xz * vec2(110.0, 150.0)) * (1.0 - smoothstep(0.003, 0.009, px)) + 0.08 * tangle(vec2(P.x * 14.0, 3.0)) * (1.0 - smoothstep(0.02, 0.06, px));
        light /= 1.0 + 1.5 * uExposure * max(light.r, max(light.g, light.b)); // (a key lit right before it makes it red, not a lamp)
        return vec3(${FELT.color.map(f).join(', ')}) * (1.0 + wool) * light;
      }
      /** The white key at x, from the lowest one on, and the number of a key: of a white one, or of the black one over the border before it. */
      int whiteAt(float x) { return clamp(int(floor((x + ${f(HALF)}) / ${f(WHITE_KEY_WIDTH)})), 0, ${KEYBOARD_LAYOUT.whiteCount - 1}); }
      int numberOf(int white) { const int OF[7] = int[7](${WHITES.join(', ')}); return 12 * (white / 7) + OF[white % 7]; }
      int blackAt(float x) { return numberOf(clamp(int(floor((x + ${f(HALF)}) / ${f(WHITE_KEY_WIDTH)} + 0.5)) - 1, 0, ${KEYBOARD_LAYOUT.whiteCount - 1})) + 1; }
      /** How far a key that is turned by this has gone down at y. */
      float down(float turn, float y) { return (${f(KEYBOARD_Y + MODEL_HINGE_Y)} - y) * turn; }
      /** The color c of a key under its glow (keyboard/keyGlass.ts). */
      vec3 glowing(vec3 c, int key, float y, float tip) {
        float much = texelFetch(uKeys, ivec2(key, 0), 0).y;
        if (much <= 0.0) return c;
        return mix(c, min(mix(texelFetch(uKeys, ivec2(key, 1), 0).rgb, vec3(1.0), tip * smoothstep(${f(KEYBOARD_Y + WHITE_TIP_FROM * WHITE_KEY_LENGTH)}, ${f(KEYBOARD_Y + WHITE_KEY_LENGTH)}, y)), 1.0), much);
      }
      /** The finger that the mirrored ray meets first: its color, and how far it covers what is behind it; at = how far along the ray. */
      vec4 fingerAt(vec3 P, vec3 R, float px, out float at) {
        vec4 found = vec4(0.0);
        at = 1e3;
        for (int i = 0; i < ${TIPS_MOST}; i++) {
          if (i >= uTipsN) break;
          vec4 A = uTips[2 * i], B = uTips[2 * i + 1];
          vec3 a = A.xyz - P, u = B.xyz - A.xyz;
          float ru = dot(R, u), s = clamp((ru * dot(R, a) - dot(u, a)) / max(dot(u, u) - ru * ru, 1e-6), 0.0, 1.0);
          vec3 c = a + s * u;
          float t = dot(R, c), r = mix(A.w, B.w, s);
          c -= R * t;
          float off = length(c), into = sqrt(max(r * r - off * off, 0.0)), cover = smoothstep(r + px, r - px, off);
          if (cover < 0.02 || t - into > at || t < 0.0) continue;
          at = t - into;
          vec3 N = (-c - R * into) / r, Q = P + R * at;
          // the room, and the light of the keys that sound: it stands at this board, so it falls right on what one sees of a finger here
          vec3 light = uRoomKey.rgb * uSkinInRoom * 0.8 * (1.0 + N.z) + litAt(vec3(Q.x, 0.0, 0.0), max(${f(WALL_Y)} - Q.y, 0.1)) * (0.3 + 0.7 * max(N.y, 0.0));
          found = vec4(vec3(${SKIN.toArray().map(f).join(', ')}) * uTone * light, cover);
        }
        return found;
      }
      /** What stands before the lacquer, in it: along the mirrored ray to a white key's top, or before that into a black one or a finger. */
      vec3 lacquer(vec3 P, vec3 V, float px) {
        vec3 R = vec3(-V.x, V.y, -V.z);
        if (R.z > -1e-3 || P.z < 0.0) return vec3(0.0);
        float t = P.z / -R.z, side = 1.0;
        int white = whiteAt(P.x + R.x * t);
        float turn = texelFetch(uKeys, ivec2(numberOf(white), 0), 0).x;
        if (turn > 1e-4) {
          // on to where it is now; over its border is the side of the next one
          t = (P.z + down(turn, P.y)) / max(R.y * turn - R.z, 0.02);
          int next = whiteAt(P.x + R.x * t);
          if (next != white && texelFetch(uKeys, ivec2(numberOf(next), 0), 0).x < 0.5 * turn) side = 0.2;
          white = next;
        }
        vec2 q = P.xy + R.xy * t;
        float at;
        vec4 finger = fingerAt(P, R, px, at);
        float black = 0.0, before = 0.0; // (before = how much of a finger a black key hides)
        int which = 0;
        for (int i = 0; i < 8; i++) {
          float way = t * (float(i) + 0.5) / 8.0;
          vec3 Q = P + R * way;
          int key = blackAt(Q.x);
          Q.z += down(texelFetch(uKeys, ivec2(key, 0), 0).x, Q.y);
          // (half their width: 6 mm at the foot, 4 at the top)
          float here = smoothstep(px, -px, nfBesideBlack(Q.x) + 0.0015 + 0.11 * Q.z) * step(Q.z, ${f(MODEL_BLACK_TOP_Z)});
          if (here > black) { black = here; which = key; }
          if (way < at) before = black;
        }
        float gap = abs(fract((q.x + ${f(HALF)}) / ${f(WHITE_KEY_WIDTH)} + 0.5) - 0.5) * ${f(WHITE_KEY_WIDTH)};
        vec3 light = whiteKeyAt(q) * smoothstep(0.004 - px, 0.006 + px, gap), onBlack = light * 0.03;
        if (black > 0.0) onBlack = glowing(onBlack, which, q.y, ${f(BLACK_TIP)});
        vec3 c = mix(mix(glowing(light * side, numberOf(white), q.y, ${f(WHITE_TIP)}), onBlack, black), mix(finger.rgb, onBlack, before), finger.a);
        return c * (0.045 + 0.955 * pow(1.0 - abs(V.y), 5.0));
      }
      void main() {
        vec3 V = normalize(cameraPosition - vP);
        float px = max(0.5 * fwidth(vP.x), 1e-5);
        vec2 there = vec2(1.0, uCover.y);
        color = vFelt > 0.5 ? shownOnBoard(felt(vP, normalize(vN), px), there, uFelt) : shownOnBoard(lacquer(vP, V, px), there, uBoard);
      }`,
  }))
  m.frustumCulled = false
  m.raycast = () => {}
  m.renderOrder = 0.12
  m.onBeforeRender = (gl) => { keysU.uLinearTarget.value = isLinearTarget(gl.getRenderTarget()) ? 1 : 0 }
  return m
}

/**
 * It also says, for the wall and its board too, how far they are there, how the keys are turned and where they end (`keysU`, `turnU`). `needed`: before that nothing is drawn, but its place in the order of
 * the frame is taken: `WallLight` and the photoreal look's filmed layer read all this, and mounted after them it would be a frame late, which shows at a cut.
 */
export function KeysEnd({ needed }: { needed: boolean }) {
  const end = useMemo(() => (needed ? makeEnd() : null), [needed])
  useEffect(() => {
    if (!end) return
    const off = registerFilmed(end), gone = needsMaking(end, 'edge')
    return () => {
      off()
      gone()
      end.geometry.dispose()
      ;(end.material as THREE.Material).dispose()
    }
  }, [end])
  const frame: RenderCallback = ({ scene, camera: { position: eye } }) => {
    const come = wallIn(), s = getResolvedSettings()
    if (come > 0 && come < 1) keepAnimating()
    // (a hand video has its own piano)
    if (end) {
      end.visible = come > 0 && !filmed(s)
      end.geometry.setDrawRange(0, s.hitLineEnabled ? end.geometry.userData.underGlow : Infinity)
    }
    keysU.uCover.value.set(boardIsThere(eye), come)
    const tune = TUNE[film.active ? 'filmed' : 'plain']
    keysU.uFelt.value = tune.felt
    keysU.uBoard.value = tune.board
    keysU.uEndY.value = WALL_Y + (seesKeysBack(eye) ? keysBack().deep + 1e-3 : 0)
    // the angles the drawn keys have in this frame
    const turn = turnU.uTurn.value
    const keys = scene.getObjectByName('keys')?.children
    keys?.forEach((g, i) => turn[i]?.set(Math.cos(g.rotation.x), Math.sin(g.rotation.x)))
    if (end?.visible) noteKeys(keys)
    // the light that it and the case (keyboard/caseLacquer.ts) stand in
    roomOnKeys(s, 0)
    gatherLit()
  }
  return (
    <>
      {end && <primitive object={end} dispose={null} />}
      <InTurn frame={frame} />
    </>
  )
}
