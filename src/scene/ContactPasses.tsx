import { useEffect, useMemo, useRef } from 'react'
import { useFrame, type RootState } from '@react-three/fiber'
import * as THREE from 'three'
import { KEYBOARD_Y } from '../keyboard/layout'
import { KEYS_CUT_PLANES } from '../keyboard/Keyboard'
import { audioEngine } from '../audio/engine'
import { cutArmEnd, HALF } from '../hands/handFade'
import { skinTune, bounceStripWeights } from '../hands/skinReal'
import { flag } from './contactShading'
import { aoBlur, pictureScale } from './referenceSize'
import { perf, mark } from './perfFlags'
import { knobs, knobState, KNOB_EXPORT } from './perfKnobs'
import { getResolvedSettings } from './automatedSettings'
import { defaultSettings } from '../store'
import { fitUniforms } from '../keyboard/keyAreaLight'
import { filmedSize } from './filmState'
import { registerWarm } from './warmRegistry'
import { blurBridge, type PxRect } from '../hands/motionBlur'
import { contextEpoch, contextLost } from './glEpoch'
import { AO_LAYER, AO_ON, LIGHT_DIR, REAL, SHADOW_LAYER, SHADOW_ON, contactUniforms } from './contactShading'

/**
 * Per-frame passes of the photoreal look (dev flags `?shadow=1` / `?ao=ss` also turn them on; see contactShading.ts). A priority-0 useFrame mounted last: after
 * every earlier consumer (the keys' press and the hands' poses are final) and before the composer / plain render
 * (priority 1+), which then read the two textures inside the key and skin materials. Everything is sized from the
 * drawing buffer, so the export's resized frame works with no special case.
 */
// Priority 0, NOT a fractional one: R3F counts every subscriber with priority > 0 as "takes over rendering", and
// OutputBlackFloor renders the scene itself only when it is the single such subscriber (internal.priority === 1).
// Mounted after the keys and the hands, so same-priority mount order puts it after their useFrames.

// --- shadow ---------------------------------------------------------------------------------------------------------
const HAND_AO_LAYER = 7
/** Keys and the case: casters of the keys-only shadow map (static unless a key moves). */
const KEY_SHADOW_LAYER = 8
/** SSAO resolution as a share of the drawing buffer (the G-buffer stays full size, so the depth tests are exact; the blur is
 *  depth-aware, the lookup bilinear). `?aoscale=1` = full size. */
const AO_SCALE = flag('aoscale', '1') ? 1 : 0.5
/** An export solves the occlusion at full size: at a 720p / 1080p frame a half-size map's two-pixel texels show as a staircase along the
 *  hands' silhouettes (the depth / class gate of the lookup is binary there). The preview keeps the half size (its pixels are smaller and its time budget is not). */
/** Rays across the sheet's width in the hands' self-shadow march: an export uses more than the preview's 3, so a shadow edge has more than four levels. */
const SKIN_RAYS_EXPORT = 9
const AO_SCALE_EXPORT = 1 // (the blur reaches the same part of the picture as in the preview, `aoBlur`; only its edges are finer)
const SHADOW_W = 3072
const SHADOW_H = 1024
/** The world box the hands can be in (x across the keyboard, y from below the keys' front edge up past the hit line, z above the keys): SHADOW_W x SHADOW_H
 *  texels. The map goes on in the same texels over the box down to ARMS_Y, where the forearms are, so the keys' share of it does not depend on them. */
const BOX_MIN = new THREE.Vector3(-6.3, KEYBOARD_Y - 1.9, -0.3)
const ARMS_Y = KEYBOARD_Y - 3.8
const BOX_MAX = new THREE.Vector3(6.3, KEYBOARD_Y + 1.6, 2.4)
const SHADOW_STRENGTH = 0.85
const LIGHT_SIZE = 0.8
const BROAD_STRENGTH = 0.75
const KEY_SHADOW_STRENGTH = 1.0
/** The room's light as an area source for the keys' own shadow (tan of its angular radius, about 30 degrees: a ceiling-wide light, not a lamp): the key shadow is an area source's */
const KEY_SOURCE_TAN = 0.55

// --- ambient occlusion ----------------------------------------------------------------------------------------------
const AO_RADIUS = 0.4 // wu (a finger is ~0.17 wide)
const AO_INTENSITY = 2.4
const AO_SAMPLES_MAX = 32

const FS_VERT = 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }'

const AO_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tNormal;
uniform sampler2D tDepth;
uniform mat4 uInvProj;
uniform vec2 uRes;
uniform float uRadius;
uniform float uIntensity;
uniform float uSamples;
uniform float uProjY; // projection[1][1] * res.y / 2: pixels per (unit at distance 1)
vec3 viewPosAt(vec2 uv, float d) {
  vec4 v = uInvProj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return v.xyz / v.w;
}
void main() {
  float d = textureLod(tDepth, vUv, 0.0).x;
  if (d >= 1.0) { gl_FragColor = vec4(1.0, 0.0, 1000.0, 1.0); return; }
  vec3 P = viewPosAt(vUv, d);
  vec4 nrm = textureLod(tNormal, vUv, 0.0);
  vec3 N = normalize(nrm.xyz * 2.0 - 1.0);
  // alpha 0.5 marks a hand pixel. A key's occlusion comes from the hands only (its own grooves are the baked AO's);
  // the hands are occluded by everything.
  bool recvHand = nrm.a < 0.75;
  float rPx = uRadius * uProjY / -P.z;
  float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float occ = 0.0;
  for (int i = 0; i < ${AO_SAMPLES_MAX}; i++) {
    if (float(i) >= uSamples) break;
    float fi = float(i);
    float r = (fi + 0.5) / max(uSamples, 1.0);
    float a = fi * 2.3999632 + noise * 6.2831853;
    vec2 off = vec2(cos(a), sin(a)) * (r * r * 0.8 + 0.2 * r) * rPx / uRes;
    vec2 suv = vUv + off;
    float sd = textureLod(tDepth, suv, 0.0).x;
    if (sd >= 1.0) continue;
    if (!recvHand && textureLod(tNormal, suv, 0.0).a > 0.75) continue;
    vec3 v = viewPosAt(suv, sd) - P;
    float vv = dot(v, v);
    float len = sqrt(vv);
    float cosA = dot(v, N) / max(len, 1e-4);
    float range = 1.0 - clamp(vv / (uRadius * uRadius * 1.6), 0.0, 1.0);
    occ += max(cosA - 0.12, 0.0) * range;
  }
  float ao = 1.0 - clamp(occ / max(uSamples, 1.0) * uIntensity * 2.2, 0.0, 0.95);
  // g = 1 for a hand pixel, b = view depth: the blur and the materials' lookup keep the two surfaces apart
  gl_FragColor = vec4(ao, recvHand ? 1.0 : 0.0, -P.z, 1.0);
}
`

// Broad occlusion under the hands: for each texel of a small map (the shadow map's frame) the hands' footprint is
// gathered over ~2 keys (Gaussian, a coarse jittered grid on the hands' depth map) and weighted by how low the hand is
// above the key plane, so keys dim under a palm and lighten at the fingertips' raised side.
const BROAD_W = 192 // for the SHADOW_W x SHADOW_H of the hands' box
const BROAD_H = 64
const BROAD_SIGMA = 0.5 // wu
const BROAD_HEIGHT = 0.7 // wu: a hand this high over the keys counts at 1/e
const BROAD_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tShadow;
uniform vec3 uPlane;   // window depth of the key plane (z = 0) at (u, v): a + b u + c v
uniform float uRange;  // light depth range (wu)
uniform vec2 uExtent;  // light-space size of the map (wu)
void main() {
  float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float step_ = ${(BROAD_SIGMA * 0.26).toFixed(4)};
  float sum = 0.0; float wsum = 0.0;
  for (int iy = -10; iy <= 10; iy++) {
    for (int ix = -10; ix <= 10; ix++) {
      vec2 g = (vec2(float(ix), float(iy)) + (vec2(ign, fract(ign * 7.13)) - 0.5)) * step_;
      float w = exp(-dot(g, g) / (2.0 * ${(BROAD_SIGMA * BROAD_SIGMA).toFixed(4)}));
      vec2 uv = vUv + g / uExtent;
      float r = textureLod(tShadow, uv, 0.0).r;
      float zb = 1.0 - r;
      float zp = uPlane.x + uPlane.y * uv.x + uPlane.z * uv.y;
      float h = (zp - zb) * uRange;
      float cover = (r > 0.0 && h > 0.03) ? exp(-h / ${BROAD_HEIGHT.toFixed(2)}) : 0.0;
      sum += w * cover; wsum += w;
    }
  }
  gl_FragColor = vec4(vec3(sum / wsum), 1.0);
}
`

const BLUR_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tAo;
uniform vec2 uDir; // one texel step along the blur axis
uniform float uRadiusPx; // the blur's reach, texels
uniform int uTaps;       // taps on each side
void main() {
  // whole-texel steps (no bilinear mixing), weighted by the same surface (class and view depth stored with the AO), so the
  // occlusion of a key never bleeds into the hand's texels next to it and the other way round
  vec3 c = textureLod(tAo, vUv, 0.0).rgb;
  float sum = 0.0; float wsum = 0.0;
  float stepPx = uRadiusPx / float(uTaps);
  for (int i = -uTaps; i <= uTaps; i++) {
    vec3 t = textureLod(tAo, vUv + uDir * (float(i) * stepPx), 0.0).rgb;
    float w = (1.0 - abs(float(i)) / float(uTaps + 1)) * (abs(t.g - c.g) < 0.5 ? 1.0 : 0.0) * exp(-abs(t.b - c.b) * 25.0);
    sum += t.r * w;
    wsum += w;
  }
  gl_FragColor = vec4(sum / max(wsum, 1e-4), c.g, c.b, 1.0);
}
`

const isLitOpaque = (o: THREE.Object3D): o is THREE.Mesh => {
  const m = o as THREE.Mesh
  if (!m.isMesh) return false
  const mat = m.material as THREE.Material | THREE.Material[]
  if (Array.isArray(mat)) return false
  const std = mat as THREE.MeshStandardMaterial
  return std.isMeshStandardMaterial === true && !mat.transparent && mat.colorWrite !== false
}

/** Dev: console `__nfRays.n` = 1..9 forces the skin march's ray count (0 = live 3 / export 9). */
const skinRaysOverride = { n: 0 }
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfRays = skinRaysOverride
const keyAlb = new THREE.Color()
export function ContactPasses() {
  const res = useMemo(() => {
    const quadScene = new THREE.Scene()
    const quadGeo = new THREE.PlaneGeometry(2, 2)
    const quad = new THREE.Mesh(quadGeo)
    quad.frustumCulled = false
    quadScene.add(quad)
    const shadowRT = new THREE.WebGLRenderTarget(SHADOW_W, SHADOW_H, {
      type: THREE.HalfFloatType, format: THREE.RedFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true,
    })
    const shadowCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
    shadowCam.layers.set(SHADOW_LAYER)
    const keyRT = new THREE.WebGLRenderTarget(SHADOW_W, SHADOW_H, {
      type: THREE.HalfFloatType, format: THREE.RedFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true,
    })
    const cutFrom = { value: HALF }
    const depthMat = cutArmEnd(new THREE.MeshDepthMaterial({ depthPacking: THREE.BasicDepthPacking, side: THREE.DoubleSide }), cutFrom)
    // the hands' far side seen from the light (back faces only): with the near side it gives the thickness along the light axis (thin-part transmission)
    const backRT = new THREE.WebGLRenderTarget(SHADOW_W, SHADOW_H, {
      type: THREE.HalfFloatType, format: THREE.RedFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true,
    })
    if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfDepthRTs = { shadowRT, backRT }
    const backMat = cutArmEnd(new THREE.MeshDepthMaterial({ depthPacking: THREE.BasicDepthPacking, side: THREE.BackSide }), { value: 0 })
    const normalMat = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide })
    // hands write alpha 0.5 into the G-buffer (no blending, so the alpha is stored as is)
    const handNormalMat = cutArmEnd(new THREE.MeshNormalMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.5, blending: THREE.NoBlending }))
    normalMat.clippingPlanes = KEYS_CUT_PLANES
    const gbuf = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter })
    gbuf.depthTexture = new THREE.DepthTexture(4, 4)
    gbuf.depthTexture.type = THREE.UnsignedIntType
    gbuf.depthTexture.minFilter = THREE.NearestFilter
    gbuf.depthTexture.magFilter = THREE.NearestFilter
    const aoA = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false })
    const aoB = aoA.clone()
    const aoMat = new THREE.ShaderMaterial({
      vertexShader: FS_VERT, fragmentShader: AO_FRAG, depthTest: false, depthWrite: false,
      uniforms: { tNormal: { value: gbuf.texture }, tDepth: { value: gbuf.depthTexture }, uInvProj: { value: new THREE.Matrix4() }, uRes: { value: new THREE.Vector2() }, uRadius: { value: AO_RADIUS }, uIntensity: { value: AO_INTENSITY }, uSamples: { value: 14 }, uProjY: { value: 1 } },
    })
    const blurMat = new THREE.ShaderMaterial({
      vertexShader: FS_VERT, fragmentShader: BLUR_FRAG, depthTest: false, depthWrite: false,
      uniforms: { tAo: { value: aoA.texture }, uDir: { value: new THREE.Vector2() }, uRadiusPx: { value: 5 }, uTaps: { value: 5 } },
    })
    const broadRT = new THREE.WebGLRenderTarget(BROAD_W, BROAD_H, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false })
    const broadMat = new THREE.ShaderMaterial({
      vertexShader: FS_VERT, fragmentShader: BROAD_FRAG, depthTest: false, depthWrite: false,
      uniforms: { tShadow: { value: shadowRT.texture }, uPlane: { value: new THREE.Vector3() }, uRange: { value: 1 }, uExtent: { value: new THREE.Vector2(1, 1) } },
    })
    return { cutFrom, backRT, backMat, keyRT, keyMeshes: [] as THREE.Mesh[], keySig: '', frame: 0, mapW: SHADOW_W, mapH: SHADOW_H, handNormalMat, broadRT, broadMat, quadScene, quad, quadGeo, shadowRT, shadowCam, depthMat, normalMat, gbuf, aoA, aoB, aoMat, blurMat, size: new THREE.Vector2(), tmp: new THREE.Color(), hands: null as THREE.Object3D | null, sig: '', texel0: 0, owner: null as THREE.WebGLRenderer | null, epoch: -1 }
  }, [])

  // the programs of the passes' own materials are built while the photoreal canvas's first frames are held (`PhotoWarmup`), not by the first frame that
  // runs a pass: the same objects the passes put on their layers (`run` below), the same materials
  useEffect(() => {
    const underHands = (o: THREE.Object3D, scene: THREE.Scene): boolean => {
      const h = scene.getObjectByName('meshHands')
      let p: THREE.Object3D | null = o
      while (p && p !== h) p = p.parent
      return !!(p && h)
    }
    const handShadow = (o: THREE.Mesh, scene: THREE.Scene) => {
      if (!underHands(o, scene) || o.userData.nfZpre) return false
      const sk = o as THREE.SkinnedMesh
      return isLitOpaque(o) || (sk.isSkinnedMesh && !(sk.material as THREE.Material).transparent)
    }
    const keysOnly = (o: THREE.Mesh, scene: THREE.Scene) => isLitOpaque(o) && !underHands(o, scene)
    const handsOnly = (o: THREE.Mesh, scene: THREE.Scene) => isLitOpaque(o) && underHands(o, scene)
    const quad = (m: THREE.Material) => ({ kind: 'quad' as const, mesh: new THREE.Mesh(res.quadGeo, m) })
    return registerWarm(
      { kind: 'override', material: res.depthMat, draws: (o, sc) => SHADOW_ON && (handShadow(o, sc) || keysOnly(o, sc)) },
      { kind: 'override', material: res.backMat, draws: (o, sc) => SHADOW_ON && handShadow(o, sc) },
      { kind: 'override', material: res.normalMat, draws: (o, sc) => AO_ON && keysOnly(o, sc) },
      { kind: 'override', material: res.handNormalMat, draws: (o, sc) => AO_ON && handsOnly(o, sc) },
      ...(SHADOW_ON ? [quad(res.broadMat)] : []),
      ...(AO_ON ? [quad(res.aoMat), quad(res.blurMat)] : []),
    )
  }, [res])

  useEffect(() => {
    const u = contactUniforms
    return () => {
      u.uNfShadowMap.value = null; u.uNfAoMap.value = null; u.uNfBroadMap.value = null; u.uNfBroadP.value.x = 0
      u.uNfShadowP.value.x = 0; u.uNfAoP.value.x = 0
      res.shadowRT.dispose(); res.backRT.dispose(); res.backMat.dispose(); u.uNfBackMap.value = null; res.keyRT.dispose(); u.uNfKeyShadowMap.value = null; u.uNfKeyShadowP.value.x = 0; res.gbuf.dispose(); res.gbuf.depthTexture?.dispose(); res.aoA.dispose(); res.aoB.dispose()
      res.broadRT.dispose(); res.broadMat.dispose(); res.depthMat.dispose(); res.handNormalMat.dispose(); res.normalMat.dispose(); res.aoMat.dispose(); res.blurMat.dispose(); res.quadGeo.dispose()
    }
  }, [res])

  // The light camera is fixed: its frustum is the world box the hands can occupy, so the shadow map never swims.
  useEffect(() => {
    const setup = () => {
    const cam = res.shadowCam
    const c = BOX_MIN.clone().add(BOX_MAX).multiplyScalar(0.5)
    cam.position.copy(c).addScaledVector(LIGHT_DIR, 12)
    cam.up.set(0, 1, 0)
    cam.lookAt(c)
    cam.updateMatrixWorld(true)
    const inv = cam.matrixWorldInverse.copy(cam.matrixWorld).invert()
    const bounds = (min: THREE.Vector3) => {
      const b = new THREE.Box3()
      for (let i = 0; i < 8; i++) b.expandByPoint(new THREE.Vector3(i & 1 ? BOX_MAX.x : min.x, i & 2 ? BOX_MAX.y : min.y, i & 4 ? BOX_MAX.z : min.z).applyMatrix4(inv))
      return b
    }
    const hands = bounds(BOX_MIN), all = bounds(BOX_MIN.clone().setY(ARMS_Y))
    const tx = (hands.max.x - hands.min.x) / SHADOW_W, ty = (hands.max.y - hands.min.y) / SHADOW_H
    const more = (by: number, texel: number) => Math.ceil(Math.max(0, by) / texel - 1e-6)
    const [l, r] = [more(hands.min.x - all.min.x, tx), more(all.max.x - hands.max.x, tx)]
    const [b, t] = [more(hands.min.y - all.min.y, ty), more(all.max.y - hands.max.y, ty)]
    const mn = new THREE.Vector3(hands.min.x - l * tx, hands.min.y - b * ty, all.min.z), mx = new THREE.Vector3(hands.max.x + r * tx, hands.max.y + t * ty, all.max.z)
    res.mapW = SHADOW_W + l + r; res.mapH = SHADOW_H + b + t
    res.broadRT.setSize(Math.round((BROAD_W * res.mapW) / SHADOW_W), Math.round((BROAD_H * res.mapH) / SHADOW_H))
    cam.left = mn.x; cam.right = mx.x; cam.bottom = mn.y; cam.top = mx.y
    cam.near = -mx.z - 0.05; cam.far = -mn.z + 0.05
    cam.updateProjectionMatrix()
    const u = contactUniforms
    u.uNfShadowMat.value.multiplyMatrices(cam.projectionMatrix, inv)
    const range = cam.far - cam.near
    u.uNfShadowP.value.set(SHADOW_ON ? SHADOW_STRENGTH : 0, LIGHT_SIZE, range, tx)
    res.texel0 = tx
    u.uNfShadowTex.value.set(res.mapW, res.mapH)
    u.uNfShadowMap.value = res.shadowRT.texture
    u.uNfKeyShadowMap.value = res.keyRT.texture
    u.uNfBackMap.value = res.backRT.texture
    u.uNfKeyShadowP.value.set(SHADOW_ON ? KEY_SHADOW_STRENGTH : 0, REAL ? KEY_SOURCE_TAN : 0, ty / tx, 0)
    u.uNfAoMap.value = res.aoB.texture
    // broad occlusion: the key plane's depth in the map is linear in (u, v) (orthographic light); fit it from three points
    {
      const at = (x: number, y: number) => {
        const q = new THREE.Vector3(x, y, 0).applyMatrix4(u.uNfShadowMat.value)
        return { u: q.x * 0.5 + 0.5, v: q.y * 0.5 + 0.5, z: q.z * 0.5 + 0.5 }
      }
      const p0 = at(0, KEYBOARD_Y), p1 = at(1, KEYBOARD_Y), p2 = at(0, KEYBOARD_Y + 1)
      const m = new THREE.Matrix3().set(p0.u, p0.v, 1, p1.u, p1.v, 1, p2.u, p2.v, 1).invert()
      const abc = new THREE.Vector3(p0.z, p1.z, p2.z).applyMatrix3(m) // z = b u + c v + a
      res.broadMat.uniforms.uPlane.value.set(abc.z, abc.x, abc.y)
      res.broadMat.uniforms.uRange.value = range
      res.broadMat.uniforms.uExtent.value.set(mx.x - mn.x, mx.y - mn.y)
      u.uNfBroadMap.value = res.broadRT.texture
      u.uNfBroadP.value.set(SHADOW_ON ? BROAD_STRENGTH : 0, 0)
    }
    u.uNfAoP.value.set(AO_ON ? 1 : 0, 0)
    }
    setup()
  }, [res])

  // The hands' motion blur draws the keys once per group of its samples, each with the shade of the hands as posed for that group
  // (`hands/motionBlur.ts`): it asks for the maps again with the hands moved, and gets them back for the frame's own pose at the end.
  const latest = useRef<RootState | null>(null)
  useEffect(() => {
    const again = (rects: PxRect[]) => { if (latest.current) run(latest.current, true, rects) }
    blurBridge.contact = again
    return () => { if (blurBridge.contact === again) blurBridge.contact = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [res])
  useFrame((state) => {
    latest.current = state
    mark(state.gl, 'beforeContact')
    for (let i = import.meta.env.DEV ? perf.repContact : 1; i > 0; i--) run(state)
    mark(state.gl, 'contact')
  })
  const run = ({ gl, scene, camera, frameloop }: RootState, force = false, area?: PxRect[]) => {
    if (perf.noContact) return
    // The key-shadow map and the maps skipped while the signature is unchanged are EMPTY after a context restore (AO 0 = black hands while paused),
    // and a new renderer starts with none either: forget the signatures so every map is drawn again.
    if (contextLost(gl)) return
    const ep = contextEpoch(gl)
    if (res.owner !== gl || res.epoch !== ep) { res.owner = gl; res.epoch = ep; res.sig = ''; res.keySig = ''; res.frame = 0 }
    // the preview's performance knobs (dev panel, src/scene/perfKnobs.ts; defaults = the shipped values); an export keeps its own
    const ex = frameloop === 'never'
    const kn = !ex ? knobs : null
    const aoScale = Math.max(0.1, ex ? AO_SCALE_EXPORT : kn ? kn.aoScale : AO_SCALE)
    skinTune.uSkinRays.value = Math.max(1, import.meta.env.DEV && skinRaysOverride.n > 0 ? skinRaysOverride.n : ex ? SKIN_RAYS_EXPORT : kn ? kn.skinRays : 3) // every tap / ray count is >= 1: the shaders divide by it
    // the key tops' bounce visibility: 6 taps live (identical to 10 within the frame-to-frame noise, 1 ms of the prepass), 10 in an export
    skinTune.uSkinTaps.value = Math.max(1, ex || !perf.leanBounce ? KNOB_EXPORT.skinBounceTaps : kn ? (kn.bounceAnalytic ? Math.min(kn.skinBounceTaps, 4) : kn.skinBounceTaps) : 6)
    skinTune.uSkinTapsL.value = Math.max(1, kn ? kn.skinMarchTaps : KNOB_EXPORT.skinMarchTaps)
    skinTune.uSkinTapsC.value = Math.max(1, kn ? kn.skinChordTaps : KNOB_EXPORT.skinChordTaps)
    fitUniforms.uCull.value.x = kn ? kn.keyReach : KNOB_EXPORT.keyReach
    contactUniforms.uNfPcss.value.set(Math.max(1, kn ? kn.pcssSearch : KNOB_EXPORT.pcssSearch), Math.max(1, kn ? kn.pcssFilter : KNOB_EXPORT.pcssFilter))
    skinTune.uSkinApprox.value.set(kn ? (kn.earlyOut ? 1 : 0) : 1, kn ? kn.skinGate : 0.0008, kn && kn.bounceOne ? 1 : 0, kn ? (kn.bounceStrips ? 1 : 0) : 1)
    skinTune.uSkinApx.value.set(kn && kn.bounceAnalytic ? 1 : 0, kn && kn.transDepth ? 1 : 0, 0)
    {
      // the key tops' bounce: the keys' own albedo (the white key colour x keyboardBrightness, the same product the keys' material takes), where the weights below assume 0.9
      const st = getResolvedSettings()
      keyAlb.set(st.whiteKeyColor)
      skinTune.uSkinDbg2.value.x = (0.2126 * keyAlb.r + 0.7152 * keyAlb.g + 0.0722 * keyAlb.b) * (REAL ? defaultSettings.keyboardBrightness : st.keyboardBrightness) / 0.9
    }
    if (skinTune.uSkinApprox.value.w > 0.5) bounceStripWeights(fitUniforms.uWall.value, fitUniforms.uWallB.value, fitUniforms.uCase.value, skinTune.uSkinFF.value)
    perf.cam12 = !ex && knobs.camTaps === 12
    const shScale = kn ? kn.shadowScale : 1
    {
      const sw = Math.max(256, Math.round(res.mapW * shScale)), sh = Math.max(96, Math.round(res.mapH * shScale))
      if (res.shadowRT.width !== sw || res.shadowRT.height !== sh) {
        res.shadowRT.setSize(sw, sh); res.backRT.setSize(sw, sh); res.keyRT.setSize(sw, sh)
        contactUniforms.uNfShadowTex.value.set(sw, sh)
        contactUniforms.uNfShadowP.value.w = res.texel0 * res.mapW / sw
        res.keySig = ''; res.frame = 0; res.sig = ''
      }
    }
    // no hands on screen: neither pass has anything to draw (the keys take only the hands' shade), so switch them off
    if (res.hands && !res.hands.parent) res.hands = null
    if (!res.hands) res.hands = scene.getObjectByName('meshHands') ?? null
    const u = contactUniforms
    if (SHADOW_ON) {
      // keys-only shadow map: the keys and the case occlude the overhead light (slot walls, notches, key tops behind the
      // black keys). Redrawn only when a key's press changes (the light is fixed to the keyboard).
      if (res.frame++ % 240 === 0 || res.keyMeshes.length === 0) {
        res.keyMeshes = []
        scene.traverseVisible((o) => {
          if (!isLitOpaque(o)) return
          let p: THREE.Object3D | null = o
          while (p && p !== res.hands) p = p.parent
          if (!(p && res.hands)) { o.layers.enable(KEY_SHADOW_LAYER); res.keyMeshes.push(o as THREE.Mesh) }
        })
      }
      let ks = ''
      for (const m of res.keyMeshes) ks += ((m.parent?.rotation.x ?? 0) * 1e4).toFixed(0) + ','
      if (ks !== res.keySig && res.keyMeshes.length > 0) {
        res.keySig = ks
        const prevRT = gl.getRenderTarget(), prevOv = scene.overrideMaterial, prevBg = scene.background, prevAuto = gl.autoClear
        gl.getClearColor(res.tmp)
        const prevAlpha = gl.getClearAlpha()
        scene.background = null
        scene.overrideMaterial = res.depthMat
        res.shadowCam.layers.set(KEY_SHADOW_LAYER)
        gl.autoClear = true
        gl.setRenderTarget(res.keyRT)
        gl.setClearColor(0x000000, 0)
        gl.clear(true, true, false)
        gl.render(scene, res.shadowCam)
        res.shadowCam.layers.set(SHADOW_LAYER)
        scene.overrideMaterial = prevOv; scene.background = prevBg; gl.autoClear = prevAuto
        gl.setClearColor(res.tmp, prevAlpha)
        gl.setRenderTarget(prevRT)
      }
    }
    if (!res.hands || !res.hands.visible) {
      u.uNfShadowP.value.x = 0; u.uNfAoP.value.x = 0; u.uNfBroadP.value.x = 0
      res.sig = ''
      return
    }
    u.uNfShadowP.value.x = SHADOW_ON ? SHADOW_STRENGTH : 0
    u.uNfAoP.value.x = AO_ON ? 1 : 0
    u.uNfBroadP.value.x = SHADOW_ON ? BROAD_STRENGTH : 0
    // paused and nothing moved: last frame's maps are still right. The signature = song time, the camera and the hands' bones.
    {
      filmedSize(gl, res.size)
      let sg = `${knobState.version}|${ex ? 1 : 0}|${aoScale}|${shScale}|${audioEngine.currentSongTime().toFixed(4)}|${res.size.x}x${res.size.y}|`
      for (const e of camera.projectionMatrix.elements) sg += e.toFixed(4) + ','
      for (const e of camera.matrixWorld.elements) sg += e.toFixed(3) + ','
      res.hands.traverseVisible((o) => {
        const sk = (o as THREE.SkinnedMesh).skeleton
        if (sk) for (const b of sk.bones) { const m = b.matrixWorld.elements; sg += (m[12] + m[13] * 3 + m[14] * 7 + m[0] + m[5] * 2 + m[10] * 5).toFixed(4) + ';' }
      })
      if (!force && sg === res.sig && !exporting() && !(import.meta.env.DEV && (window as unknown as Record<string, unknown>).__nfForce)) return
      res.sig = sg
    }
    const prevRT = gl.getRenderTarget()
    const prevAuto = gl.autoClear
    const prevBg = scene.background
    const prevOverride = scene.overrideMaterial
    const prevMask = camera.layers.mask
    gl.getClearColor(res.tmp)
    const prevAlpha = gl.getClearAlpha()
    scene.background = null
    gl.autoClear = true

    // opaque lit meshes (keys, case, back panel, hands) get the AO / shadow layers once
    if (res.hands && !res.hands.parent) res.hands = null
    if (!res.hands) res.hands = scene.getObjectByName('meshHands') ?? null
    scene.traverseVisible((o) => {
      if (!isLitOpaque(o)) return
      let p: THREE.Object3D | null = o
      while (p && p !== res.hands) p = p.parent
      if (p && res.hands) o.layers.enable(HAND_AO_LAYER)
      else o.layers.enable(AO_LAYER)
    })
    if (SHADOW_ON && res.hands) {
      res.hands.traverse((o) => {
        if (o.userData.nfZpre) return
        if (isLitOpaque(o) || (o as THREE.SkinnedMesh).isSkinnedMesh && !((o as THREE.Mesh).material as THREE.Material).transparent) o.layers.enable(SHADOW_LAYER)
      })
    }

    if (SHADOW_ON) {
      scene.overrideMaterial = res.depthMat
      gl.setRenderTarget(res.shadowRT)
      gl.setClearColor(0x000000, 0)
      gl.clear(true, true, false)
      gl.render(scene, res.shadowCam)
      scene.overrideMaterial = res.backMat
      gl.setRenderTarget(res.backRT)
      gl.clear(true, true, false)
      gl.render(scene, res.shadowCam)
      scene.overrideMaterial = null
      gl.autoClear = false
      res.quad.material = res.broadMat
      gl.setRenderTarget(res.broadRT)
      gl.render(res.quadScene, FS_CAMERA)
      // the arms' clear ends come into the map after that: no shade on the keys, but the skin there stands in the shade that it has on a whole arm (lit otherwise, the end is pale)
      res.cutFrom.value = 0
      scene.overrideMaterial = res.depthMat
      gl.setRenderTarget(res.shadowRT)
      gl.render(scene, res.shadowCam)
      res.cutFrom.value = HALF
      scene.overrideMaterial = null
      gl.autoClear = true
    }

    if (AO_ON) {
      filmedSize(gl, res.size)
      const w = Math.max(2, res.size.x | 0), h = Math.max(2, res.size.y | 0)
      // the occlusion is solved at AO_SCALE of the picture, so its normals / depth are drawn at that size too (one scene draw at a quarter of the pixels; the solver took every other texel of a full-size one)
      const gs = import.meta.env.DEV && (window as unknown as Record<string, unknown>).__nfGbufFull ? 1 : aoScale
      const gw = Math.max(2, Math.round(w * gs)), gh = Math.max(2, Math.round(h * gs))
      if (res.gbuf.width !== gw || res.gbuf.height !== gh || res.aoA.width !== Math.max(2, Math.round(w * aoScale))) {
        res.gbuf.setSize(gw, gh); res.aoA.setSize(Math.max(2, Math.round(w * aoScale)), Math.max(2, Math.round(h * aoScale))); res.aoB.setSize(Math.max(2, Math.round(w * aoScale)), Math.max(2, Math.round(h * aoScale)))
      }
      camera.updateMatrixWorld()
      // a redraw for the motion blur only changes the hands' area: the passes are limited to it (plus the blur's reach), the rest keeps the frame's own maps
      let box: { x: number; y: number; w: number; h: number } | null = null
      if (area?.length) {
        const pad = Math.ceil(12 * Math.max(1, pictureScale(h)))
        const x0 = Math.min(...area.map((r) => r.x)) - pad, y0 = Math.min(...area.map((r) => r.y)) - pad
        const x1 = Math.max(...area.map((r) => r.x + r.w)) + pad, y1 = Math.max(...area.map((r) => r.y + r.h)) + pad
        box = { x: Math.max(0, x0), y: Math.max(0, y0), w: Math.min(w, x1) - Math.max(0, x0), h: Math.min(h, y1) - Math.max(0, y0) }
      }
      const limit = (rt: THREE.WebGLRenderTarget, k: number) => {
        if (!box) { rt.scissorTest = false; return }
        rt.scissorTest = true
        const x = Math.floor(box.x * k), y = Math.floor(box.y * k)
        rt.scissor.set(x, y, Math.min(rt.width - x, Math.ceil(box.w * k) + 2), Math.min(rt.height - y, Math.ceil(box.h * k) + 2))
      }
      limit(res.gbuf, gw / w); limit(res.aoA, aoScale); limit(res.aoB, aoScale)
      scene.overrideMaterial = res.normalMat
      camera.layers.set(AO_LAYER)
      gl.setRenderTarget(res.gbuf)
      gl.setClearColor(0x808080, 1)
      gl.clear(true, true, false)
      gl.render(scene, camera)
      if (res.hands) {
        scene.overrideMaterial = res.handNormalMat
        camera.layers.set(HAND_AO_LAYER)
        gl.autoClear = false
        gl.render(scene, camera)
        gl.autoClear = true
      }
      camera.layers.mask = prevMask
      scene.overrideMaterial = null

      const inv = (camera as THREE.PerspectiveCamera).projectionMatrixInverse
      const proj = (camera as THREE.PerspectiveCamera).projectionMatrix
      const au = res.aoMat.uniforms
      au.uInvProj.value.copy(inv); au.uRes.value.set(gw, gh); au.uProjY.value = proj.elements[5] * gh * 0.5; au.uSamples.value = Math.max(1, kn ? kn.aoSamples : KNOB_EXPORT.aoSamples)
      const run = (mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget) => {
        res.quad.material = mat
        gl.setRenderTarget(target)
        gl.render(res.quadScene, FS_CAMERA)
      }
      gl.autoClear = false
      run(res.aoMat, res.aoA)
      // the same reach on the picture whatever its size, the preview's step or the level's occlusion scale
      const blur = aoBlur(res.aoA.height)
      res.blurMat.uniforms.uRadiusPx.value = blur.radius
      res.blurMat.uniforms.uTaps.value = blur.taps
      res.blurMat.uniforms.tAo.value = res.aoA.texture
      res.blurMat.uniforms.uDir.value.set(1 / (w * aoScale), 0)
      run(res.blurMat, res.aoB)
      res.blurMat.uniforms.tAo.value = res.aoB.texture
      res.blurMat.uniforms.uDir.value.set(0, 1 / (h * aoScale))
      run(res.blurMat, res.aoA)
      contactUniforms.uNfAoTex.value.set(res.aoA.width, res.aoA.height)
      // the result lives in aoA after the second pass
      contactUniforms.uNfAoMap.value = res.aoA.texture
    }

    scene.overrideMaterial = prevOverride
    scene.background = prevBg
    camera.layers.mask = prevMask
    gl.setClearColor(res.tmp, prevAlpha)
    gl.autoClear = prevAuto
    gl.setRenderTarget(prevRT)
  }
  return null
}

const FS_CAMERA = new THREE.Camera()
/** An export advances the clock itself, so the song-time signature changes every frame; nothing to special-case, but keep the hook. */
function exporting() { return false }
