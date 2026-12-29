import { useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import { perf, mark } from './perfFlags'
import * as THREE from 'three'
import { wholeSkin } from '../hands/handFade'
import { skinTune } from '../hands/skinReal'
import { blurBridge } from '../hands/motionBlur'
import { knobs } from './perfKnobs'
import { filmedSize } from './filmState'
import { registerWarm } from './warmRegistry'
import { REAL } from './contactShading'

/**
 * Subsurface light transport for the hands' skin (screen space, separable: the skin's diffusion profile as a sum of Gaussians per colour, widest
 * for red). Three steps each frame, a priority-0 useFrame mounted after the hands and the contact passes (so their poses, light slots and
 * shadow maps are final) and before the composer / plain render (priority >= 1):
 *  1. PREPASS: the hands alone, drawn from the main camera into two attachments by the skin material itself (`uSssMode` = 1): the diffuse
 *     irradiance WITHOUT the albedo (colour 0: E, albedo divided out) and everything that is not diffuse (colour 1: the glint, sheen, transmission, three's
 *     own specular; alpha = view depth). Only these meshes (layer SSS_LAYER, the skin material compiled with NF_SSS) draw here.
 *  2. BLUR: two passes (horizontal, vertical) over E. The kernel is in millimetres: each tap's pixel offset is mm * 0.01 wu * (projection scale / view
 *     depth), so it is the same physical width at any zoom, export size or dpr. A tap counts only on the same surface (view depth within a tolerance that
 *     grows with the tap's distance), so light never leaks over a silhouette onto the keys or between fingers at other depths; weights are normalised
 *     over the taps that count, which also grows the result a few pixels past the silhouette (the main pass reads it at its own pixel centres).
 *  3. The skin material in the main pass (`uSssMode` = 2) reads the blurred E and the rest at its screen position and finishes with the albedo
 *     (albedo after the blur, so the map's detail stays sharp), then the camera curve / grain / colour conversion as before. The lighting block is
 *     skipped there (a pixel the prepass did not cover falls back to lighting itself).
 * Off, or while the hands' motion blur renders the hands several times, the mode is 0 and nothing changes.
 * HALF RESOLUTION (`sssTune.half`, on by default, with or without the transport): the prepass (and the blur) run at half the drawing buffer's size and
 * the main pass takes the four nearest texels weighted bilinearly and by a match of view depth (`uSssHalf`, skinReal.ts), so the skin's per-pixel
 * lighting (the marches toward every lit key's sheet, the key tops' bounce, the transmission) is evaluated on a quarter of the pixels; a pixel with no
 * matching texel (the thin ring at a silhouette) lights itself at full resolution. Without the transport the prepass's irradiance is read as it is
 * (no blur passes). Irradiance is smooth (the maps' detail enters through the albedo, applied after the read); only the glint / sheen's finest
 * features soften by about one pixel.
 */
export const SSS_LAYER = 10
const lightSync = { frame: 0, scene: null as THREE.Scene | null }

/** Dev panel / console `__nfSss`: on, strength (1 = the full profile, 0 = no diffusion), width (profile scale). */
export const sssTune = { on: false, strength: 1, width: 1, half: true, div: 2, ring: true, ringR: 1, ringZ: 0.03, ringCheap: true }
export const SSS_DEFAULT = { on: false, strength: 1, width: 1, half: true, div: 2, ring: true, ringR: 1, ringZ: 0.03, ringCheap: true }
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfSss = sssTune

const FS_VERT = 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }'

// Marks the silhouette ring in the depth of the full-size ring target. A pixel is in the ring when the half-size texels around it (the bilinear footprint
// plus `uR` more all round) hold both covered and uncovered texels, or the nearest 2 x 2 hold a depth step. Everything NOT in the ring writes the nearest
// depth, so the hands drawn afterwards fail their depth test there before the skin's shader runs (a stencil test did not cull on this GPU; depth does).
// Every pixel of a 2 x 2 quad takes the quad's centre, so a quad is marked whole (the skin's shader takes screen-space derivatives).
const RING_FRAG = /* glsl */ `
in vec2 vUv;
uniform sampler2D tE;
uniform sampler2D tD;
uniform vec2 uSize;
uniform vec2 uFull;
uniform float uZ;
uniform float uR;
void main() {
  vec2 st = (floor(gl_FragCoord.xy * 0.5) * 2.0 + 1.0) / uFull * uSize - 0.5;
  ivec2 fb = ivec2(floor(st));
  ivec2 mx = ivec2(uSize) - 1;
  int R = min(int(uR), 2); // the repair width is 0..2 (dev panel); the loops below run over the largest window with a constant bound
  float cov = 0.0, zmn = 1e9, zmx = -1e9;
  for (int j = -2; j <= 3; j++) for (int i = -2; i <= 3; i++) {
    if (j < -R || j > R + 1 || i < -R || i > R + 1) continue;
    ivec2 q = clamp(fb + ivec2(i, j), ivec2(0), mx);
    bool c = texelFetch(tE, q, 0).a > 0.5;
    cov += c ? 1.0 : 0.0;
    if (c && i >= 0 && i <= 1 && j >= 0 && j <= 1) { float z = texelFetch(tD, q, 0).a; zmn = min(zmn, z); zmx = max(zmx, z); }
  }
  float nT = float((2 * R + 2) * (2 * R + 2));
  if ((cov > 0.5 && cov < nT - 0.5) || (zmx - zmn > uZ)) discard;
  gl_FragColor = vec4(0.0);
}
`

// d'Eon / Luebke skin profile: six Gaussians (variance mm^2) and their weights per colour
const BLUR_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tE;
uniform sampler2D tD;
uniform vec2 uStep;
uniform float uProjY;
uniform float uWidth;
uniform float uStrength;
const float OFF[8] = float[](0.0, 0.35, 0.8, 1.4, 2.2, 3.2, 4.6, 6.4);
const float SIG[6] = float[](0.0800, 0.2200, 0.4325, 0.7530, 1.4107, 2.7221);
const vec3 WT[6] = vec3[](vec3(0.233, 0.455, 0.649), vec3(0.100, 0.336, 0.344), vec3(0.118, 0.198, 0.0), vec3(0.113, 0.007, 0.007), vec3(0.358, 0.004, 0.0), vec3(0.078, 0.0, 0.0));
vec3 kern(float x) {
  vec3 k = vec3(0.0);
  for (int i = 0; i < 6; i++) { float s = SIG[i] * uWidth; k += WT[i] * exp(-0.5 * x * x / (s * s)) / s; }
  return k;
}
void main() {
  vec4 c = textureLod(tE, vUv, 0.0);
  float z0 = textureLod(tD, vUv, 0.0).a;
  float zc = z0 > 0.0 ? z0 : 12.0;
  float pxPerMm = 0.01 * uProjY / zc;
  vec3 acc = vec3(0.0), wsum = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    float o = OFF[i];
    float dl = i == 0 ? OFF[1] : (i == 7 ? OFF[7] - OFF[6] : 0.5 * (OFF[i + 1] - OFF[i - 1]));
    vec3 w = kern(o) * dl;
    for (int sgn = 0; sgn < 2; sgn++) {
      if (i == 0 && sgn == 1) break;
      float d = (sgn == 0 ? 1.0 : -1.0) * o;
      vec2 uv = vUv + uStep * (d * pxPerMm);
      vec4 e = textureLod(tE, uv, 0.0);
      float zt = textureLod(tD, uv, 0.0).a;
      float tol = 0.012 + 1.3 * abs(d) * 0.01;
      float ok = (e.a > 0.5 && zt > 0.0 && (z0 <= 0.0 || abs(zt - z0) < tol)) ? 1.0 : 0.0;
      acc += e.rgb * w * ok;
      wsum += w * ok;
    }
  }
  if (wsum.r <= 1e-9) { gl_FragColor = vec4(c.rgb, c.a); return; }
  vec3 b = acc / max(wsum, vec3(1e-9));
  gl_FragColor = vec4(c.a > 0.5 ? mix(c.rgb, b, uStrength) : b, 1.0);
}
`

type Res = {
  pre: THREE.WebGLRenderTarget
  a: THREE.WebGLRenderTarget
  b: THREE.WebGLRenderTarget
  blur: THREE.ShaderMaterial
  ring: THREE.WebGLRenderTarget
  mark: THREE.ShaderMaterial
  quad: THREE.Mesh
  quadScene: THREE.Scene
  size: THREE.Vector2
  tmp: THREE.Color
}
const FS_CAMERA = new THREE.Camera()
const DUMMY = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1)
DUMMY.needsUpdate = true

function makeRT(w: number, h: number, count: number, linear: boolean): THREE.WebGLRenderTarget {
  const rt = new THREE.WebGLRenderTarget(w, h, { count, type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: count > 1, samples: 0, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter })
  if (linear) for (const t of rt.textures) { t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter }
  return rt
}

export function SkinSss() {
  const res = useMemo<Res>(() => {
    const blur = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: { tE: { value: null }, tD: { value: null }, uStep: { value: new THREE.Vector2() }, uProjY: { value: 1 }, uWidth: { value: 1 }, uStrength: { value: 1 } },
      vertexShader: FS_VERT.replace('varying vec2 vUv;', 'out vec2 vUv;'),
      fragmentShader: BLUR_FRAG.replace('varying vec2 vUv;', 'in vec2 vUv;\nout vec4 nfBlurOut;').replace(/gl_FragColor/g, 'nfBlurOut').replace(/texture2D/g, 'texture'),
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    })
    const mark = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: { tE: { value: null }, tD: { value: null }, uSize: { value: new THREE.Vector2(1, 1) }, uFull: { value: new THREE.Vector2(1, 1) }, uZ: { value: 0.03 }, uR: { value: 1 } },
      vertexShader: FS_VERT.replace('varying vec2 vUv;', 'out vec2 vUv;').replace('gl_Position = vec4(position.xy, 0.0, 1.0)', 'gl_Position = vec4(position.xy, -1.0, 1.0)'),
      fragmentShader: RING_FRAG.replace('in vec2 vUv;', 'in vec2 vUv;\nout vec4 nfMarkOut;').replace(/gl_FragColor/g, 'nfMarkOut'),
      depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth, colorWrite: false, blending: THREE.NoBlending,
    })
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), blur)
    quad.frustumCulled = false
    const quadScene = new THREE.Scene()
    quadScene.add(quad)
    return { pre: makeRT(2, 2, 4, false), a: makeRT(2, 2, 1, true), b: makeRT(2, 2, 1, false), blur, ring: makeRT(2, 2, 2, false), mark, quad, quadScene, size: new THREE.Vector2(), tmp: new THREE.Color() }
  }, [])

  // the quads' programs are built while the first frames are held (`PhotoWarmup`)
  useEffect(
    () => registerWarm({ kind: 'quad', mesh: new THREE.Mesh(res.quad.geometry, res.blur) }, { kind: 'quad', mesh: new THREE.Mesh(res.quad.geometry, res.mark) }),
    [res],
  )

  useEffect(() => () => {
    skinTune.uSssMode.value = 0
    skinTune.uSssSkipFull.value = 0
    skinTune.uSssE.value = null
    skinTune.uSssO.value = null
    skinTune.uSssRing.value = 0
    skinTune.uSssE2.value = null
    skinTune.uSssO2.value = null
    skinTune.uSssR1.value = null
    skinTune.uSssR2.value = null
    skinTune.uSssCheap.value = 0
    res.pre.dispose(); res.ring.dispose(); res.mark.dispose(); res.a.dispose(); res.b.dispose(); res.blur.dispose(); res.quad.geometry.dispose()
  }, [res])

  // priority 0 (see ContactPasses): mounted after it, so it runs after the contact passes
  useFrame(({ gl, scene, camera, frameloop }) => {
    const hands = scene.getObjectByName('meshHands')
    if (!(sssTune.on || sssTune.half) || !hands || !hands.visible || blurBridge.plan) {
      skinTune.uSssMode.value = 0
      skinTune.uSssSkipFull.value = 0
      skinTune.uSssRing.value = 0
      return
    }
    let any = false
    // the scene's lights are objects with layers too: the prepass camera (SSS_LAYER only) does not see them, so the hands' body got none of the room's light while the wrist end (the main pass) did
    if (REAL && (lightSync.scene !== scene || (lightSync.frame++ & 15) === 0)) {
      lightSync.scene = scene
      scene.traverse((o) => { if ((o as THREE.Light).isLight) o.layers.enable(SSS_LAYER) })
    }
    hands.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined
      if (o.userData.nfZpre) o.layers.enable(SSS_LAYER)
      else if (m && !m.transparent && (m as THREE.Material & { defines?: Record<string, unknown> }).defines && 'NF_SSS' in (m as THREE.Material & { defines: Record<string, unknown> }).defines) { o.layers.enable(SSS_LAYER); any = true }
    })
    if (!any) { skinTune.uSssMode.value = 0; skinTune.uSssSkipFull.value = 0; return }
    filmedSize(gl, res.size)
    const w = Math.max(2, res.size.x | 0), h = Math.max(2, res.size.y | 0)
    const half = sssTune.half
    // the preview's performance knobs (dev panel); an export keeps `sssTune`
    const kn = frameloop !== 'never' ? knobs : null
    const dv = Math.max(1, kn ? kn.sssDiv : sssTune.div)
    const ringOn = kn ? kn.ringOn : sssTune.ring
    const ringR = kn ? kn.ringR : sssTune.ringR
    const ringCheap = kn ? kn.ringCheap : sssTune.ringCheap
    const pw = half ? Math.max(2, Math.ceil(w / dv)) : w, ph = half ? Math.max(2, Math.ceil(h / dv)) : h
    if (res.pre.width !== pw || res.pre.height !== ph) { res.pre.setSize(pw, ph); res.a.setSize(pw, ph); res.b.setSize(pw, ph) }
    skinTune.uSssHalf.value = half ? 1 : 0
    skinTune.uSssSize.value.set(pw, ph)
    skinTune.uSssDiv.value = half ? dv : 1

    const prevRT = gl.getRenderTarget(), prevAuto = gl.autoClear, prevBg = scene.background, prevOv = scene.overrideMaterial, prevMask = camera.layers.mask
    gl.getClearColor(res.tmp)
    const prevAlpha = gl.getClearAlpha()
    camera.updateMatrixWorld()
    scene.background = null
    scene.overrideMaterial = null
    // 1. prepass (the skin's samplers must not point at the textures being written: a feedback loop)
    skinTune.uSssE.value = DUMMY
    skinTune.uSssO.value = DUMMY
    skinTune.uSssE2.value = DUMMY
    skinTune.uSssO2.value = DUMMY
    skinTune.uSssR1.value = DUMMY
    skinTune.uSssR2.value = DUMMY
    skinTune.uSssRing.value = 0
    skinTune.uSssCheap.value = 0
    skinTune.uSssMode.value = 1
    skinTune.uSssSkipFull.value = 0
    skinTune.uSssRSize.value.set(pw, ph)
    wholeSkin(true)
    skinTune.uSssRDiv.value = dv
    camera.layers.set(SSS_LAYER)
    gl.autoClear = true
    gl.setRenderTarget(res.pre)
    gl.setClearColor(0x000000, 0)
    for (let i = import.meta.env.DEV ? perf.repSss : 1; i > 0; i--) {
      gl.clear(true, true, false)
      gl.render(scene, camera)
    }
    camera.layers.mask = prevMask
    // 1b. the silhouette ring at full size: mark it in the ring target's depth from the half-size coverage, then draw the hands again at the drawing
    // buffer's size: only the ring's pixels pass the depth test, so only they run the skin's shader
    if (half && !sssTune.on && ringOn) {
      if (res.ring.width !== w || res.ring.height !== h) res.ring.setSize(w, h)
      const mu = res.mark.uniforms
      mu.tE.value = res.pre.textures[0]
      mu.tD.value = res.pre.textures[1]
      mu.uSize.value.set(pw, ph)
      mu.uFull.value.set(w, h)
      mu.uZ.value = sssTune.ringZ
      mu.uR.value = ringR
      gl.autoClear = false
      gl.setRenderTarget(res.ring)
      gl.clear(true, true, false)
      res.quad.material = res.mark
      gl.render(res.quadScene, FS_CAMERA)
      camera.layers.set(SSS_LAYER)
      // the ring's lighting is the cheap, sharp terms at full size times what the half-size prepass measured of the marches (`sssTune.ringCheap`)
      const cheap = ringCheap
      const src = res.pre
      if (cheap) {
        skinTune.uSssE.value = src.textures[0]
        skinTune.uSssO.value = src.textures[1]
        skinTune.uSssR1.value = src.textures[2]
        skinTune.uSssR2.value = src.textures[3]
        skinTune.uSssCheap.value = 1
      }
      gl.render(scene, camera)
      skinTune.uSssCheap.value = 0
      skinTune.uSssE.value = DUMMY
      skinTune.uSssO.value = DUMMY
      skinTune.uSssR1.value = DUMMY
      skinTune.uSssR2.value = DUMMY
      camera.layers.mask = prevMask
      skinTune.uSssE2.value = res.ring.textures[0]
      skinTune.uSssO2.value = res.ring.textures[1]
      skinTune.uSssRing.value = 1
    }
    wholeSkin(false)
    // 2. blur (only with the transport on)
    gl.autoClear = false
    if (sssTune.on) {
      const u = res.blur.uniforms
      u.uProjY.value = (camera as THREE.PerspectiveCamera).projectionMatrix.elements[5] * ph * 0.5
      u.uWidth.value = sssTune.width
      u.uStrength.value = sssTune.strength
      res.quad.material = res.blur
      u.tD.value = res.pre.textures[1]
      u.tE.value = res.pre.textures[0]
      u.uStep.value.set(1 / pw, 0)
      gl.setRenderTarget(res.a)
      gl.render(res.quadScene, FS_CAMERA)
      u.tE.value = res.a.texture
      u.uStep.value.set(0, 1 / ph)
      gl.setRenderTarget(res.b)
      gl.render(res.quadScene, FS_CAMERA)
    }
    // 3. the main pass reads
    skinTune.uSssE.value = sssTune.on ? res.b.texture : res.pre.textures[0]
    skinTune.uSssO.value = res.pre.textures[1]
    skinTune.uSssMode.value = 2
    skinTune.uSssSkipFull.value = half ? 1 : 0 // half resolution: the main pass never lights itself (a uniform branch; see skinReal.ts)

    scene.overrideMaterial = prevOv
    scene.background = prevBg
    gl.setClearColor(res.tmp, prevAlpha)
    gl.autoClear = prevAuto
    gl.setRenderTarget(prevRT)
    mark(gl, 'sss')
  })
  return null
}
