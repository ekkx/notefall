import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import { getResolvedSettings } from '../scene/automatedSettings'
import { film } from '../scene/filmState'
import { ADDED_LIGHT } from '../scene/glowAlpha'
import { isLinearTarget } from '../scene/linearTarget'
import { onExportEnd } from '../scene/exportBridge'
import { alongTheFall, fromAbove } from '../scene/freeCamera'
import { KEYBOARD_Y, NOTE_HIT_Y, WHITE_KEY_WIDTH } from '../keyboard/layout'
import { stand } from '../scene/noteSheet'
import { fallDistance, NOTE_PLANE_Z, visibleTopY } from './positions'
import { FLOOR_REFLECTION_LAYER } from './floorReflectionLayer'

/**
 * The reflection below the keys: a glossy floor under the keyboard that mirrors the falling notes only (not the
 * keyboard, the hit line, the landing flashes or the particles).
 *
 * Each frame, before the main render (and only while the area below the keyboard is in the picture):
 *  1. CAPTURE: the meshes on `FLOOR_REFLECTION_LAYER` are drawn alone by an orthographic camera over the picture's
 *     width and the band above the hit line that the length needs (no higher than the picture's top: no notes exist
 *     above it) into a half-float target. This makes the capture independent of framing. Its texel density follows the
 *     on-screen pixels per world unit at the note plane, a bit lower since the result is blurred.
 *  2. WARP: a pass resamples the capture into the receiver's own space (x as is, e = distance below the keyboard's
 *     edge, evenly spaced), averaging the source span each texel covers along the curve, so everything after it is
 *     isotropic and the squeezed far notes are filtered, not aliased.
 *  3. PYRAMID: five more targets, each half the size of the last, filled by a 13-tap downsample (a smooth, Gaussian-like
 *     filter), so every level is a progressively softer copy.
 *  4. RECEIVER: a plane in the scene below the keyboard's edge (renderOrder 1.2, additive, depth-tested so the opaque
 *     keys and rim cover it) picks a CONTINUOUS level from e (blur grows with depth) and blends the two neighbouring
 *     levels, each read with a small tent filter. No noise or jitter, so nothing shimmers as notes move.
 * The foreshortening is e = s·d / (1 + s·d/H): d = the source's distance above the hit line, e = its reflection's
 * distance below the edge (both white-key widths), s ≈ 1 (almost unsquashed right at the edge), H = the horizon the
 * reflection saturates toward (fitted to measured pairs: rms residual 0.1 key over 0..25 keys of source distance).
 * `floorReflectionLength` = where the fade reaches zero, `floorReflectionSquash` (0..1) sets length / horizon (0.4..0.9).
 * It lives in the scene, so it is the same with Bloom on and off and in the offline export (`advance()` runs the same
 * useFrame; the targets follow the drawing buffer). Mounted only while `floorReflectionEnabled`; nothing is allocated
 * per frame (targets resize only when their size changes).
 */

/** Slope of the curve at the edge (1 = the notes are not squeezed right at the edge). */
const NEAR_SCALE = 1.05
/** The capture / e-space texel density is this share of the on-screen pixel density. */
const DENSITY = 0.55
const MAX_CAPTURE_W = 1536
const MAX_CAPTURE_H = 2048
const LEVELS = 5
/** Width reach of the capture beyond what the picture shows, world units. */
const MARGIN_X = 0.3
/** The keyboard never extends beyond this (the notes' x never does either). */
const X_LIMIT = 6.7
/** World y of the keyboard's front edge, where the reflection starts (a key's width under it: the rim covers the first part). */
const EDGE_Y = KEYBOARD_Y - 0.22
/** Warp taps along each texel's source span. */
const WARP_TAPS = 12
/** The source fades out over the last 45% of the way to the picture's top. */
const TOP_FADE_FROM = 0.55
/** Level k of the pyramid has a blur sigma of about SIGMA0 · (2^k - 1) texels. */
const SIGMA0 = 0.7
/** `floorReflectionSquash` 0..1 maps linearly to length / horizon in this range (0.8 -> 0.8). */
const SQUASH_MIN = 0.4
const SQUASH_MAX = 0.9
/** Full blur sigma (white-key widths) per unit of `floorReflectionBlur` and per white key of length. */
const BLUR_SIGMA_PER_LENGTH = 0.047

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

const WARP_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uTex;
uniform float uS;
uniform float uH;
uniform float uEMax;     // keys
uniform float uEH;       // e-texture height, texels
uniform float uKey;
uniform float uReach;    // capture height, world units
uniform float uTopFade;  // picture's top above the hit line, world units
varying vec2 vUv;
float srcOf(float e) {
  return e / (uS * max(1.0 - e / uH, 1e-3));
}
void main() {
  float he = uEMax / uEH;
  float e = vUv.y * uEMax;
  float e0 = max(e - 0.5 * he, 0.0);
  float e1 = min(e + 0.5 * he, uH * 0.97);
  float d0 = srcOf(e0);
  float d1 = srcOf(max(e1, e0));
  vec3 sum = vec3(0.0);
  for (int i = 0; i < ${WARP_TAPS}; i++) {
    float d = mix(d0, d1, (float(i) + 0.5) / float(${WARP_TAPS}));
    float dw = d * uKey;
    float w = 1.0 - smoothstep(${TOP_FADE_FROM.toFixed(2)}, 1.0, dw / max(uTopFade, 1e-3));
    if (dw < uReach) sum += textureLod(uTex, vec2(vUv.x, dw / uReach), 0.0).rgb * w;
  }
  gl_FragColor = vec4(sum / float(${WARP_TAPS}), 1.0);
}
`

// 13-tap downsample (the "call of duty" filter): a smooth, nearly Gaussian kernel without the aliasing of a box.
const DOWN_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uInv; // 1 / source size
varying vec2 vUv;
vec3 at(vec2 o) { return textureLod(uTex, vUv + o * uInv, 0.0).rgb; }
void main() {
  vec3 c = at(vec2(0.0)) * 0.125;
  c += (at(vec2(-2.0, 2.0)) + at(vec2(2.0, 2.0)) + at(vec2(-2.0, -2.0)) + at(vec2(2.0, -2.0))) * 0.03125;
  c += (at(vec2(0.0, 2.0)) + at(vec2(-2.0, 0.0)) + at(vec2(2.0, 0.0)) + at(vec2(0.0, -2.0))) * 0.0625;
  c += (at(vec2(-1.0, 1.0)) + at(vec2(1.0, 1.0)) + at(vec2(-1.0, -1.0)) + at(vec2(1.0, -1.0))) * 0.125;
  gl_FragColor = vec4(c, 1.0);
}
`

const VERT = /* glsl */ `
varying vec2 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xy;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`

const targetSize = new THREE.Vector2()

// Colour: the targets hold linear colour (the notes draw into them as into the composer's buffer); the canvas wants
// sRGB-encoded values, the composer's buffer linear ones (uLinearTarget, set per draw like NoteRays').
const FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uL0;
uniform sampler2D uL1;
uniform sampler2D uL2;
uniform sampler2D uL3;
uniform sampler2D uL4;
uniform sampler2D uL5;
uniform vec2 uInv[6];
uniform float uEdgeY;
uniform float uKey;
uniform float uL;       // visible length, keys
uniform float uEMax;
uniform float uOpacity;
uniform float uBlur;
uniform float uBlurReach; // share of the length, from its far end, that is blurred
uniform float uBlurGrad;  // share of that span over which the blur ramps in
uniform float uTexelKeys; // one level-0 texel in keys
uniform vec2 uXRange;
uniform float uLinearTarget;
uniform sampler2D uFilm; // the filmed layer's picture, drawn before this: half clear arms hide as much of the reflection as they are there
uniform vec3 uFilmOn;    // the target's size (px), 1 = there is one
varying vec2 vWorld;
vec3 toSrgb(vec3 c) {
  c = max(c, 0.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
vec3 tap(int k, vec2 uv) {
  if (k == 0) return textureLod(uL0, uv, 0.0).rgb;
  vec2 o = uInv[k] * 0.5;
  vec3 c;
  if (k == 1) c = textureLod(uL1, uv + o, 0.0).rgb + textureLod(uL1, uv - o, 0.0).rgb + textureLod(uL1, uv + vec2(o.x, -o.y), 0.0).rgb + textureLod(uL1, uv - vec2(o.x, -o.y), 0.0).rgb;
  else if (k == 2) c = textureLod(uL2, uv + o, 0.0).rgb + textureLod(uL2, uv - o, 0.0).rgb + textureLod(uL2, uv + vec2(o.x, -o.y), 0.0).rgb + textureLod(uL2, uv - vec2(o.x, -o.y), 0.0).rgb;
  else if (k == 3) c = textureLod(uL3, uv + o, 0.0).rgb + textureLod(uL3, uv - o, 0.0).rgb + textureLod(uL3, uv + vec2(o.x, -o.y), 0.0).rgb + textureLod(uL3, uv - vec2(o.x, -o.y), 0.0).rgb;
  else if (k == 4) c = textureLod(uL4, uv + o, 0.0).rgb + textureLod(uL4, uv - o, 0.0).rgb + textureLod(uL4, uv + vec2(o.x, -o.y), 0.0).rgb + textureLod(uL4, uv - vec2(o.x, -o.y), 0.0).rgb;
  else c = textureLod(uL5, uv + o, 0.0).rgb + textureLod(uL5, uv - o, 0.0).rgb + textureLod(uL5, uv + vec2(o.x, -o.y), 0.0).rgb + textureLod(uL5, uv - vec2(o.x, -o.y), 0.0).rgb;
  return c * 0.25;
}
void main() {
  float e = (uEdgeY - vWorld.y) / uKey;
  if (e < 0.0 || e >= min(uL, uEMax)) discard;
  vec2 uv = vec2((vWorld.x - uXRange.x) / (uXRange.y - uXRange.x), e / uEMax);
  if (uv.x < 0.0 || uv.x > 1.0) discard;
  // blur over the far part of the reflection: none above t0 (share of the length from the edge), ramping in over
  // uBlurGrad of the blurred span to the full amount; sigma in level-0 texels -> a continuous level
  float t = clamp(e / uL, 0.0, 1.0);
  float t0 = 1.0 - uBlurReach;
  float w = smoothstep(t0, t0 + max(uBlurGrad * uBlurReach, 1e-3), t);
  float sigma = uBlur * w * ${BLUR_SIGMA_PER_LENGTH.toFixed(4)} * uL / uTexelKeys;
  float lv = clamp(log2(1.0 + sigma / ${SIGMA0.toFixed(2)}), 0.0, float(${LEVELS}) - 0.001);
  int k = int(floor(lv));
  vec3 c = mix(tap(k, uv), tap(k + 1, uv), lv - float(k));
  float fade = pow(1.0 - e / uL, 1.6);
  c *= uOpacity * fade;
  if (uFilmOn.z > 0.5) c *= 1.0 - clamp(textureLod(uFilm, gl_FragCoord.xy / uFilmOn.xy, 0.0).a, 0.0, 1.0);
  gl_FragColor = vec4(uLinearTarget > 0.5 ? c : toSrgb(c), 1.0);
}
`

const tmpSize = new THREE.Vector2()
const tmpColor = new THREE.Color()
const tmpV = new THREE.Vector3()
const tmpDir = new THREE.Vector3()

/** The world point of the note plane that a pixel of the picture (NDC) shows. */
function planePoint(camera: THREE.Camera, ndcX: number, ndcY: number, out: THREE.Vector3): THREE.Vector3 {
  tmpV.set(ndcX, ndcY, 0.5).unproject(camera)
  tmpDir.copy(tmpV).sub(camera.position)
  const t = tmpDir.z === 0 ? 0 : (NOTE_PLANE_Z - camera.position.z) / tmpDir.z
  return out.copy(camera.position).addScaledVector(tmpDir, t)
}
const pA = new THREE.Vector3()
const pB = new THREE.Vector3()
const pC = new THREE.Vector3()
const ceil16 = (n: number) => Math.max(16, Math.ceil(n / 16) * 16)

export function FloorReflection() {
  const parts = useMemo(() => {
    const makeRt = () =>
      new THREE.WebGLRenderTarget(16, 16, {
        type: THREE.HalfFloatType,
        depthBuffer: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      })
    const cap = makeRt()
    const levels = Array.from({ length: LEVELS + 1 }, makeRt)
    const capCam = new THREE.OrthographicCamera(-1, 1, 1, 0, 0.1, 50)
    capCam.position.set(0, 0, 10)
    capCam.layers.set(FLOOR_REFLECTION_LAYER)

    const warp = new THREE.ShaderMaterial({
      uniforms: {
        uTex: { value: cap.texture },
        uS: { value: NEAR_SCALE },
        uH: { value: 10 },
        uEMax: { value: 8 },
        uEH: { value: 100 },
        uKey: { value: WHITE_KEY_WIDTH },
        uReach: { value: 1 },
        uTopFade: { value: 20 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: WARP_FRAG,
      depthTest: false,
      depthWrite: false,
    })
    const down = new THREE.ShaderMaterial({
      uniforms: { uTex: { value: null }, uInv: { value: new THREE.Vector2() } },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: DOWN_FRAG,
      depthTest: false,
      depthWrite: false,
    })
    const quadGeo = new THREE.PlaneGeometry(2, 2)
    const quad = new THREE.Mesh(quadGeo, warp)
    quad.frustumCulled = false
    const quadScene = new THREE.Scene()
    quadScene.add(quad)
    const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uL0: { value: levels[0].texture },
        uL1: { value: levels[1].texture },
        uL2: { value: levels[2].texture },
        uL3: { value: levels[3].texture },
        uL4: { value: levels[4].texture },
        uL5: { value: levels[5].texture },
        uInv: { value: Array.from({ length: 6 }, () => new THREE.Vector2(0.1, 0.1)) },
        uEdgeY: { value: EDGE_Y },
        uKey: { value: WHITE_KEY_WIDTH },
        uL: { value: 9 },
        uEMax: { value: 9 },
        uOpacity: { value: 0 },
        uBlur: { value: 0 },
        uBlurReach: { value: 1 },
        uBlurGrad: { value: 1 },
        uTexelKeys: { value: 0.05 },
        uXRange: { value: new THREE.Vector2(-1, 1) },
        uLinearTarget: { value: 0 },
        uFilm: { value: null as THREE.Texture | null },
        uFilmOn: { value: new THREE.Vector3(1, 1, 0) },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      ...ADDED_LIGHT,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    })
    const geo = new THREE.PlaneGeometry(1, 1)
    const mesh = new THREE.Mesh(geo, material)
    mesh.renderOrder = 1.2
    mesh.frustumCulled = false
    mesh.raycast = () => {}
    mesh.visible = false
    mesh.position.z = NOTE_PLANE_Z
    mesh.onBeforeRender = (renderer) => {
      const target = renderer.getRenderTarget()
      material.uniforms.uLinearTarget.value = isLinearTarget(target) ? 1 : 0
      const size = target ? targetSize.set(target.width, target.height) : renderer.getDrawingBufferSize(targetSize)
      material.uniforms.uFilm.value = film.picture
      material.uniforms.uFilmOn.value.set(size.x, size.y, film.picture ? 1 : 0)
    }
    return { cap, levels, capCam, warp, down, quadGeo, quad, quadScene, quadCam, material, geo, mesh }
  }, [])
  useEffect(
    () => () => {
      parts.cap.dispose()
      parts.levels.forEach((r) => r.dispose())
      parts.warp.dispose()
      parts.down.dispose()
      parts.quadGeo.dispose()
      parts.material.dispose()
      parts.geo.dispose()
    },
    [parts],
  )
  // The next frame sizes them for the preview again (and nothing stays allocated at export size).
  useEffect(
    () =>
      onExportEnd(() => {
        parts.cap.setSize(16, 16)
        parts.levels.forEach((r) => r.setSize(16, 16))
      }),
    [parts],
  )

  useFrame(({ gl, scene, camera }) => {
    const s = getResolvedSettings()
    const { cap, levels, capCam, warp, down, quad, quadScene, quadCam, material, mesh } = parts
    const opacity = Math.min(1, Math.max(0, s.floorReflectionOpacity)) * alongTheFall() * fromAbove()
    mesh.visible = false
    if (opacity <= 0.002) return

    // Where the picture shows the note plane (the lens window, the shape and the follow all go through the camera).
    camera.updateMatrixWorld()
    planePoint(camera, 0, -1, pA) // bottom middle
    // The keyboard's edge below the picture's bottom: nothing to show.
    const bottomY = pA.y
    if (bottomY >= EDGE_Y) return
    planePoint(camera, -1, -1, pB)
    planePoint(camera, 1, -1, pC)
    const visL = Math.min(pB.x, pC.x)
    const visR = Math.max(pB.x, pC.x)
    const xl = Math.max(visL - MARGIN_X, -X_LIMIT)
    const xr = Math.min(visR + MARGIN_X, X_LIMIT)
    if (xr - xl < 0.5) return

    const L = Math.max(0.5, s.floorReflectionLength)
    const squash = SQUASH_MIN + (SQUASH_MAX - SQUASH_MIN) * Math.min(1, Math.max(0, s.floorReflectionSquash))
    const H = L / squash
    // the part of the area that can be seen: down to the picture's bottom (a little past), at most the length
    const eMax = Math.min(L, (EDGE_Y - bottomY) / WHITE_KEY_WIDTH + 0.3)
    const srcOf = (e: number) => e / (NEAR_SCALE * Math.max(1 - e / H, 1e-3))
    // The picture's top, above the hit line: sources past it have no notes (they are not made).
    const visTop = Math.max(
      visibleTopY(s),
      NOTE_HIT_Y + fallDistance(),
    )
    const topAbove = visTop - NOTE_HIT_Y
    const reach = Math.min(srcOf(Math.min(eMax, H * 0.97)) * WHITE_KEY_WIDTH, topAbove)
    if (reach < 0.05) return

    // Sizes from what the receiver needs: the screen's pixels per world unit at the note plane, a bit less.
    gl.getDrawingBufferSize(tmpSize)
    const ppw = tmpSize.x / Math.max(0.5, visR - visL)
    const density = ppw * DENSITY
    const cw = Math.min(MAX_CAPTURE_W, ceil16((xr - xl) * density))
    const ch = Math.min(MAX_CAPTURE_H, ceil16(reach * density * NEAR_SCALE))
    const eh = Math.min(MAX_CAPTURE_H, ceil16(eMax * WHITE_KEY_WIDTH * density))
    if (cap.width !== cw || cap.height !== ch) cap.setSize(cw, ch)
    const sizeAt = (k: number): [number, number] => [Math.max(8, Math.ceil(cw / 2 ** k)), Math.max(8, Math.ceil(eh / 2 ** k))]
    for (let k = 0; k <= LEVELS; k++) {
      const [w, h] = sizeAt(k)
      if (levels[k].width !== w || levels[k].height !== h) levels[k].setSize(w, h)
    }
    if (capCam.left !== xl || capCam.right !== xr || capCam.top !== NOTE_HIT_Y + reach) {
      capCam.left = xl
      capCam.right = xr
      capCam.top = NOTE_HIT_Y + reach
      capCam.bottom = NOTE_HIT_Y
      capCam.updateProjectionMatrix()
    }

    // (the notes may end farther up, at the bar: `notesEndAt`)
    const up = stand.back + stand.high * stand.cos
    if (capCam.position.y !== up) {
      capCam.position.y = up
      capCam.updateMatrixWorld()
    }

    // 1. capture: the layer alone, on transparent black.
    const prevTarget = gl.getRenderTarget()
    const prevAutoClear = gl.autoClear
    const prevBackground = scene.background
    gl.getClearColor(tmpColor)
    const prevAlpha = gl.getClearAlpha()
    scene.background = null
    gl.setClearColor(0x000000, 0)
    gl.autoClear = true
    gl.setRenderTarget(cap)
    gl.render(scene, capCam)
    if (import.meta.env.DEV) {
      ;(window as unknown as Record<string, unknown>).__nfFloor = {
        capture: [cw, ch],
        eSpace: sizeAt(0),
        pyramid: Array.from({ length: LEVELS }, (_, i) => sizeAt(i + 1)),
        calls: gl.info.render.calls,
        triangles: gl.info.render.triangles,
        fullscreenPasses: 1 + LEVELS,
      }
    }
    scene.background = prevBackground

    // 2. warp into the receiver's space, 3. the pyramid.
    const wu = warp.uniforms
    wu.uH.value = H
    wu.uEMax.value = eMax
    wu.uEH.value = levels[0].height
    wu.uReach.value = reach
    wu.uTopFade.value = topAbove
    quad.material = warp
    gl.setRenderTarget(levels[0])
    gl.render(quadScene, quadCam)
    quad.material = down
    for (let k = 1; k <= LEVELS; k++) {
      down.uniforms.uTex.value = levels[k - 1].texture
      ;(down.uniforms.uInv.value as THREE.Vector2).set(1 / levels[k - 1].width, 1 / levels[k - 1].height)
      gl.setRenderTarget(levels[k])
      gl.render(quadScene, quadCam)
    }
    gl.setRenderTarget(prevTarget)
    gl.autoClear = prevAutoClear
    gl.setClearColor(tmpColor, prevAlpha)

    // 4. the receiver the main render draws.
    const u = material.uniforms
    u.uL.value = L
    u.uEMax.value = eMax
    u.uOpacity.value = opacity
    u.uBlur.value = Math.max(0, s.floorReflectionBlur)
    u.uBlurReach.value = Math.min(1, Math.max(0, s.floorReflectionBlurReach))
    u.uBlurGrad.value = Math.min(1, Math.max(0, s.floorReflectionBlurGradient))
    u.uTexelKeys.value = eMax / levels[0].height
    ;(u.uXRange.value as THREE.Vector2).set(xl, xr)
    for (let k = 0; k <= LEVELS; k++) (u.uInv.value as THREE.Vector2[])[k].set(1 / levels[k].width, 1 / levels[k].height)
    const height = eMax * WHITE_KEY_WIDTH
    mesh.scale.set(xr - xl, height, 1)
    mesh.position.x = (xl + xr) / 2
    mesh.position.y = EDGE_Y - height / 2
    mesh.visible = true
  })

  return <primitive object={parts.mesh} />
}
