import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { now } from '../audio/clock'
import { KEYBOARD_Y } from '../keyboard/layout'
import { useStore } from '../store'
import { REAL } from './contactShading'
import { GRADE_GLSL, camAvailable, cameraTuning, filmCurve, filmGrade, filmGrain } from './cameraLook'
import { getEffectiveRatio, getPreviewQuality, isExporting, previewSoftness, subscribePreviewQuality } from './previewQuality'
import { RENDERER_TONE_MAPPING, bloomSource } from './bloomSource'
import { getResolvedSettings } from './automatedSettings'
import { isLinearTarget } from './linearTarget'
import { mark } from './perfFlags'
import { film } from './filmState'

export { film, filmedSize } from './filmState'

/**
 * The FILMED layer (photoreal look): the keys, the case around them and the hands are what a camera filmed, so they are drawn into a render
 * target of their own at the preview's (adaptive) ratio, then upsampled into the full-resolution frame with the camera's softness
 * (lens blur growing toward the corners, colour fringing, vignette, sensor grain). Everything else (falling notes, hit line, particles,
 * flashes, labels, the floor reflection of the notes, rays, floating lights) is electronic information: it is drawn at the full ratio on
 * top, untouched by the camera look.
 *
 * Per frame:
 *  1. `FilmedBegin` (mounted first) decides whether the layer is on and how large its target is (`film`); the prepasses that feed the
 *     keys and hands (contact maps, skin lighting) read that size through `filmedSize`, so they shrink with it.
 *  2. `FilmedLayer` (mounted after the hands' prepasses) draws the registered roots (layer `FILM_LAYER`, every scene light is on it too)
 *     into the target: MSAA, half float, holding LINEAR colour premultiplied by coverage (the composer's own convention: the samples resolve in
 *     linear light and the materials tone-map as in the composer), plus a depth texture.
 *  3. The roots are hidden and a screen quad `backdrop` (opaque list, renderOrder -999, over the stage background) is drawn by the
 *     scene's own render (the composer's scene pass, or the canvas): it filters the target (3x3 tent, channel shifts, vignette), adds
 *     the grain, decodes to the destination's colour space (`isLinearTarget`), blends over what is behind it and writes the target's
 *     depth as `gl_FragDepth`, so the layers that test depth against the keys and hands (the floor reflection, key labels) still do.
 *  4. `filmedEnd` (last thing of the frame, in `OutputBlackFloor`) shows the roots again: picking raycasts them and the next frame
 *     starts from a normal scene.
 * Off (`film.drawn` false) the roots are drawn in the scene itself and the camera pass runs over the whole frame, as before.
 * An export draws the target at the export's full size (no shrink).
 */
export const FILM_LAYER = 11

const roots = new Set<THREE.Object3D>()
/** Marks an object (and everything under it) as filmed. Returns the undo for an effect cleanup. */
export function registerFilmed(o: THREE.Object3D | null | undefined): () => void {
  if (!o) return () => undefined
  roots.add(o)
  return () => void roots.delete(o)
}

/** The registered roots (read by the silhouette mask of the legacy camera pass). */
export function filmedRoots(): ReadonlySet<THREE.Object3D> { return roots }

const hidden: [THREE.Object3D, boolean][] = []
let backdropMesh: THREE.Mesh | null = null
/** Last thing of a frame: the roots are visible again (picking, the next frame's prepasses). */
export function filmedEnd(): void {
  for (const [o, v] of hidden) o.visible = v
  hidden.length = 0
  if (backdropMesh) backdropMesh.visible = false
  film.drawn = false
}

const sizeTmp = new THREE.Vector2()

/** Mount right after the settings driver: sizes the target before anything that reads `filmedSize`. */
export function FilmedBegin() {
  const invalidate = useThree((s) => s.invalidate)
  // a ratio change (play / pause, the dev panel) is a new picture even when nothing else asks for a frame
  useEffect(() => subscribePreviewQuality(() => invalidate()), [invalidate])
  useFrame(({ gl, frameloop }) => {
    filmedEnd() // safety: a frame that threw before its end
    const st = useStore.getState().settings
    const on = REAL && getPreviewQuality().filmed && !(st.handsEnabled && st.handsMotionBlur)
    film.active = on
    if (!on) return
    gl.getDrawingBufferSize(sizeTmp)
    const canvasRatio = gl.getPixelRatio()
    const full = frameloop === 'never' || isExporting()
    const s = full ? 1 : Math.min(1, getEffectiveRatio() / canvasRatio)
    film.w = Math.max(2, Math.round(sizeTmp.x * s))
    film.h = Math.max(2, Math.round(sizeTmp.y * s))
    film.ratio = (canvasRatio * film.w) / Math.max(1, sizeTmp.x)
  })
  return null
}

const VERT = /* glsl */ `
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`
const FRAG = /* glsl */ `
precision highp float;
precision highp int;
uniform sampler2D uTex;
uniform sampler2D uDepth;
uniform vec2 uRes;      // the full drawing buffer, px
uniform float uSeed;
uniform float uGrain;
uniform float uCell;
uniform float uCutY;
uniform float uFill;
uniform vec3 uBg;
uniform float uBlur;
uniform float uCA;
uniform float uVig;
uniform float uOverlap;
uniform float uLinear;
uniform float uHdr;
uniform float uCurveK;
uniform vec4 uGr;
uniform float uGrOn;
in vec2 vUv;
out vec4 outColor;

vec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3(v) * (1.0 / 4294967296.0);
}
vec3 linearToSrgb(vec3 c) {
  c = max(c, vec3(0.0));
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
// The target holds LINEAR colour premultiplied by coverage (so its multisample resolve averages in linear light, as the composer's buffer did);
// the camera look (blur, fringes) works on the sRGB-encoded picture, as the camera pass always did, so each tap is encoded here.
vec3 nfRrtOdt(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec4 tapAt(vec2 uv) {
  vec4 t = textureLod(uTex, uv, 0.0);
  // HDR target (uHdr): linear light, premultiplied; the lens works on it as it is and the curve comes after
  if (uHdr > 0.5) return t;
  vec3 c = t.a > 1e-4 ? linearToSrgb(t.rgb / t.a) * t.a : vec3(0.0);
  return vec4(c, t.a);
}
${GRADE_GLSL}
vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((max(c, vec3(0.0)) + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}

void main() {
  vec2 px = vUv * uRes;
  vec2 c = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  float d2 = dot(c, c) / 0.8;
  float k = uRes.y / 1080.0;
  float r = uBlur * k * (0.75 + 1.1 * d2);
  vec2 step = r / uRes;
  vec2 dir = normalize(c + 1e-5) * uCA * k * d2 / uRes;
  // the region under the keyboard is part of the filmed picture too (the dark floor with its grain)
  float fill = uFill * (1.0 - smoothstep(uCutY - 1.0, uCutY, px.y));
  // channel responses over the shifts (+dir, 0, -dir), see cameraLook.ts
  vec3 wR = mix(vec3(1.0, 0.0, 0.0), vec3(0.574, 0.349, 0.077), uOverlap);
  vec3 wG = mix(vec3(0.0, 1.0, 0.0), vec3(0.274, 0.452, 0.274), uOverlap);
  vec3 wB = mix(vec3(0.0, 0.0, 1.0), vec3(0.077, 0.349, 0.574), uOverlap);
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      float w = (i == 0 ? 2.0 : 1.0) * (j == 0 ? 2.0 : 1.0);
      vec2 o = vec2(float(i), float(j)) * step;
      vec4 sa = tapAt(vUv + o + dir);
      vec4 sb = tapAt(vUv + o);
      vec4 sc = tapAt(vUv + o - dir);
      acc += w * vec4(
        dot(wR, vec3(sa.r, sb.r, sc.r)),
        dot(wG, vec3(sa.g, sb.g, sc.g)),
        dot(wB, vec3(sa.b, sb.b, sc.b)),
        dot(wG, vec3(sa.a, sb.a, sc.a)));
      wsum += w;
    }
  }
  vec3 col = acc.rgb / wsum;           // premultiplied by coverage
  float a = clamp(acc.a / wsum, 0.0, 1.0);
  if (a <= 0.0 && fill <= 0.0) discard;
  if (uHdr > 0.5) {
    // vignette in linear light (a loss of light), then the camera's curve per channel, then the display encoding
    col *= 1.0 - uVig * d2;
    vec3 ul = nfGrade(col / max(a, 1e-4)); // the grade: linear exposure, before the curve
    col = linearToSrgb(clamp(nfRrtOdt(ul * uCurveK), 0.0, 1.0)) * a;
    col += (1.0 - a) * fill * uBg;
    a += (1.0 - a) * fill;
  } else {
    col += (1.0 - a) * fill * uBg;
    a += (1.0 - a) * fill;
    col *= 1.0 - uVig * d2;
  }

  // Sensor grain on what the camera saw (same noise and luma response as cameraLook.ts), added to the straight colour.
  vec3 u = col / max(a, 1e-4);
  float luma = dot(u, vec3(0.299, 0.587, 0.114));
  uvec3 cell = uvec3(ivec3(floor(px / uCell), 0));
  uint s = uint(mod(uSeed, 65536.0));
  vec3 h1 = pcg3d(uvec3(cell.xy, s));
  vec3 h2 = pcg3d(uvec3(cell.xy + uvec2(7919u, 104729u), s + 977u));
  float ln = h1.x + h1.y - 1.0;
  vec3 cn = vec3(h1.z + h2.x - 1.0, h2.y + h2.z - 1.0, h1.x + h2.z - 1.0);
  float amp = uGrain * (1.0 - 0.7 * smoothstep(0.2, 0.95, luma));
  u = max(u + amp * (ln + 0.45 * cn), vec3(0.0));
  if (uLinear > 0.5) u = srgbToLinear(u);
  outColor = vec4(u * a, a);
  gl_FragDepth = textureLod(uDepth, vUv, 0.0).r;
}
`

const CUT_BELOW = 0.24
/** The under-case fill is full for a background up to this brightest sRGB channel (0..1) and gone from the second value on. */
const FILL_FADE_FROM = 0.02
const FILL_FADE_TO = 0.08
const fillRgb = { r: 0, g: 0, b: 0 }
const fillCol = new THREE.Color()
/**
 * How much of the camera's dark floor under the case is painted this frame (0..1). It is the camera's picture of black, so it stays only over a
 * black background: over a lighter one, or over a stage background (image or video), it would be a darker band with a seam against what the user
 * chose, so it fades out and that shows unchanged.
 */
export function underCaseFill(): number {
  if (film.stageShown || bloomSource.backgroundActive) return 0
  fillCol.set(getResolvedSettings().backgroundColor)
  fillCol.getRGB(fillRgb, THREE.SRGBColorSpace)
  return 1 - THREE.MathUtils.smoothstep(Math.max(fillRgb.r, fillRgb.g, fillRgb.b), FILL_FADE_FROM, FILL_FADE_TO)
}
const tmpColor = new THREE.Color()
const prevClear = new THREE.Color()
const tmpV = new THREE.Vector3()
const tmpRgb = { r: 0, g: 0, b: 0 }

/** Mount after the hands' prepasses (same key as ContactPasses / SkinSss): draws the target and prepares the backdrop. */
export function FilmedLayer() {
  const gl = useThree((s) => s.gl)
  const rt = useMemo(() => {
    const t = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: 4, depthBuffer: true })
    t.depthTexture = new THREE.DepthTexture(2, 2)
    t.depthTexture.minFilter = t.depthTexture.magFilter = THREE.NearestFilter
    t.texture.colorSpace = THREE.LinearSRGBColorSpace
    t.texture.minFilter = t.texture.magFilter = THREE.LinearFilter
    ;(t as unknown as { isXRRenderTarget: boolean; nfEncoded: boolean }).isXRRenderTarget = true
    ;(t as unknown as { nfEncoded: boolean }).nfEncoded = false
    if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__nfFilmRt = t
    return t
  }, [])
  const backdrop = useMemo(() => {
    const material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        uTex: { value: null },
        uDepth: { value: null },
        uRes: { value: new THREE.Vector2(1, 1) },
        uSeed: { value: 0 },
        uGrain: { value: 0 },
        uCell: { value: 1 },
        uCutY: { value: 0 },
        uFill: { value: 0 },
        uBg: { value: new THREE.Vector3() },
        uBlur: { value: 0 },
        uCA: { value: 0 },
        uVig: { value: 0 },
        uOverlap: { value: 1 },
        uLinear: { value: 0 },
        uHdr: { value: 0 },
        uCurveK: { value: 1 },
        uGr: filmGrade.uGr,
        uGrOn: filmGrade.uGrOn,
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      // the opaque list (so it is drawn before everything else but the stage background) writing the filmed layer's own depth
      transparent: false,
      depthTest: true,
      depthFunc: THREE.AlwaysDepth,
      depthWrite: true,
      toneMapped: false,
    })
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
    mesh.frustumCulled = false
    mesh.renderOrder = -999
    mesh.visible = false
    mesh.raycast = () => undefined
    mesh.onBeforeRender = (renderer) => {
      material.uniforms.uLinear.value = isLinearTarget(renderer.getRenderTarget()) ? 1 : 0
    }
    return mesh
  }, [])
  // layout effects: the backdrop must be in the scene (and known to `filmedEnd`) before any frame can run, else a frame between the commit and the
  // passive effects would hide the roots with nothing standing in for them
  useLayoutEffect(() => {
    backdropMesh = backdrop
    return () => {
      filmedEnd()
      backdropMesh = null
      rt.dispose()
      backdrop.geometry.dispose()
      ;(backdrop.material as THREE.Material).dispose()
    }
  }, [backdrop, rt])
  const scene = useThree((s) => s.scene)
  useLayoutEffect(() => {
    scene.add(backdrop)
    return () => void scene.remove(backdrop)
  }, [scene, backdrop])
  const lastN = useRef(0)

  useFrame(({ scene: sc, camera, frameloop }) => {
    film.drawn = false
    backdrop.visible = false
    if (!film.active || roots.size === 0 || backdrop.parent !== sc) return
    mark(gl, 'filmedPre')
    // layers: every root and everything under it, and the lights (three leaves a light out of a render whose camera does not see its layer)
    let n = 0
    for (const r of roots) r.traverse((o) => { o.layers.enable(FILM_LAYER); n++ })
    lastN.current = n
    for (const o of sc.children) if ((o as THREE.Light).isLight) o.layers.enable(FILM_LAYER)

    if (rt.width !== film.w || rt.height !== film.h) rt.setSize(film.w, film.h)
    const prevRT = gl.getRenderTarget()
    const prevAuto = gl.autoClear
    const prevBg = sc.background
    const prevMask = camera.layers.mask
    const prevTone = gl.toneMapping
    const prevAlpha = gl.getClearAlpha()
    gl.getClearColor(prevClear) // the exact colour (a hex round trip would quantise it to 8 bits)
    camera.layers.set(FILM_LAYER)
    sc.background = null
    gl.toneMapping = RENDERER_TONE_MAPPING
    gl.setClearColor(0x000000, 0)
    gl.autoClear = true
    // the materials' own grain is off here: the backdrop adds it at the full ratio
    const grainWas = filmGrain.uFgAmp.value
    filmGrain.uFgAmp.value = 0
    // the lens before the curve: the surfaces write linear light into the target (half float) and the backdrop applies the curve; only the per-channel curve (mode 1) can move
    const hdr = camAvailable() && filmCurve.uFcP.value.x === 1
    filmCurve.uFcH.value = hdr ? 1 : 0
    gl.setRenderTarget(rt)
    gl.render(sc, camera)
    filmCurve.uFcH.value = 0
    filmGrain.uFgAmp.value = grainWas
    gl.setRenderTarget(prevRT)
    gl.autoClear = prevAuto
    gl.toneMapping = prevTone
    gl.setClearColor(prevClear, prevAlpha)
    sc.background = prevBg
    camera.layers.mask = prevMask
    mark(gl, 'filmedDraw')

    // uniforms of the backdrop
    gl.getDrawingBufferSize(sizeTmp)
    const W = Math.max(1, sizeTmp.x), H = Math.max(1, sizeTmp.y)
    const u = (backdrop.material as THREE.ShaderMaterial).uniforms
    const t = camAvailable() ? cameraTuning : null
    const soft = previewSoftness(film.ratio)
    u.uTex.value = rt.texture
    u.uHdr.value = hdr ? 1 : 0
    u.uCurveK.value = (filmCurve.uFcP.value.y * gl.toneMappingExposure) / 0.6
    u.uDepth.value = rt.depthTexture
    u.uRes.value.set(W, H)
    u.uSeed.value = Math.floor(now() * 1000)
    u.uGrain.value = t ? t.grain : 0
    u.uCell.value = Math.max(1, ((t ? t.grainSize : 1.25) * H) / 900)
    u.uBlur.value = t ? t.blur * soft.blur : 0
    u.uCA.value = t ? t.ca : 0
    u.uVig.value = t ? t.vig : 0
    u.uOverlap.value = t ? t.overlap : 1
    tmpV.set(0, KEYBOARD_Y - CUT_BELOW, 0).project(camera)
    u.uCutY.value = (tmpV.y * 0.5 + 0.5) * H
    // the dark floor under the case is part of the camera's picture, unless a stage background (a picture of its own) is there
    tmpColor.set(getResolvedSettings().backgroundColor)
    tmpColor.getRGB(tmpRgb, THREE.SRGBColorSpace)
    u.uBg.value.set(tmpRgb.r, tmpRgb.g, tmpRgb.b)
    // the camera's dark floor under the case (see `underCaseFill`: only over a black background)
    u.uFill.value = t !== null ? underCaseFill() : 0

    // hide the roots; the scene's own render draws the backdrop in their place
    for (const r of roots) { hidden.push([r, r.visible]); r.visible = false }
    backdrop.visible = true
    film.drawn = true
    void frameloop
  })
  return null
}
