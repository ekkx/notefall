import { useContext, useEffect, useLayoutEffect, useMemo } from 'react'
import { DEFAULT_MSAA, getPreviewQuality, isExporting, subscribePreviewQuality } from './previewQuality'
import { GLOW_ALPHA_GLSL } from './glowAlpha'
import { REFERENCE_PICTURE_HEIGHT, referenceSize, type PictureTarget } from './referenceSize'
import * as THREE from 'three'
import { BlendFunction, BloomEffect, MipmapBlurPass, Pass, type EffectComposer } from 'postprocessing'
import { EffectComposerContext, wrapEffect } from '@react-three/postprocessing'
import { perf } from './perfFlags'
import { room } from './roomLight'

/**
 * Keeps the hand video out of the Bloom.
 *
 * Bloom normally thresholds the frame the scene pass drew, so the bright footage (white keys, skin) and the virtual
 * keys behind it glowed. While the hand video shows, `BloomSourcePass` draws the scene a second time into a small
 * target of its own with the video as plain black (its own alpha: the keys behind it are covered too) and the
 * notes / hit line / particles / flashes over it as usual; `MaskedBloomEffect` thresholds and blurs THAT picture and
 * adds the result to the normal frame. So the footage never blooms, everything drawn over it still does, and the glow
 * spills over the video like anywhere else. With no video the pass does nothing and Bloom reads the frame as before.
 *
 * It lives inside the composer, so the offline exporter (`advance()`) runs it exactly like the live view; both
 * draw into plain linear half-float targets, so `uLinearTarget` / `isLinearTarget` behave as for the composer's own.
 *
 * Size: the pre-filter and the mip pyramid are measured in pixels, so they always run at the reference size
 * (`referenceSize`), whatever the window, pixel ratio, preview step or export resolution. The preview resamples the frame
 * to it in the pre-filter (area average down, Catmull-Rom up, a plain read when the sizes agree). An export draws the scene
 * once more at the reference size for the glow to read: a thin bright line (the hit line) feeds the threshold differently
 * on each pixel grid, and this is the grid of the reference preview.
 */
export const bloomSource = {
  /** Set each frame by `HandVideoLayer`: the footage is visible and would bloom. */
  active: false,
  /** The video layer's material (its `uBloomMask` uniform turns the footage black). */
  material: null as THREE.ShaderMaterial | null,
  /** Same for a looping video stage background (`StageBackgroundLayer`; the still image keeps blooming as it always did). */
  backgroundActive: false,
  backgroundMaterial: null as THREE.ShaderMaterial | null,
  /** The picture Bloom reads this frame (null = the composer's own frame). */
  target: null as THREE.WebGLRenderTarget | null,
  /** The mounted composer (null = Bloom off). */
  composer: null as EffectComposer | null,
}

/** The composer's setter disposes both buffers even when the value is the same: assign only on a change. */
export function setMsaa(composer: { multisampling: number } | null | undefined, v: number): void {
  if (composer && composer.multisampling !== v) composer.multisampling = v
}

/**
 * Offline export with Bloom on. `<EffectComposer>` sizes its buffers from R3F's `size`, which the exporter's direct
 * `gl.setSize` never changes, so without this the scene is drawn at the preview's size and stretched into the video.
 * Call after the renderer has been given the export size (pixel ratio 1).
 */
export function enterBloomExport(width: number, height: number) {
  const resize = (w: number, h: number) => bloomSource.composer?.setSize(w, h, false)
  setMsaa(bloomSource.composer, DEFAULT_MSAA) // the MSAA preview option never reaches an export
  resize(width, height)
  return {
    /** Put the export size back if something else resized the composer meanwhile (a window resize). */
    ensure() {
      const buffer = bloomSource.composer?.inputBuffer
      if (buffer && (buffer.width !== width || buffer.height !== height)) resize(width, height)
    },
    /** `cssWidth` / `cssHeight` = the preview's size; call after the renderer has its preview size and ratio back. */
    restore(cssWidth: number, cssHeight: number) {
      setMsaa(bloomSource.composer, getPreviewQuality().msaa)
      resize(cssWidth, cssHeight)
    },
  }
}

/** While footage is masked, the source is drawn at this share of the reference size: Bloom itself starts from half the frame. */
const SCALE = 0.5
/** Only the glow is made of the source, and it is blurred: the 8 samples of the frame would change nothing that is seen. */
const SAMPLES = 4

/**
 * What the bloom's pre-filter does. A module object so a measurement script can compare the old and new behaviour on the
 * same frame; the app never changes it.
 *  - `softKnee`: the threshold is a soft knee on the pixel's key (nothing below `threshold`, a quadratic ramp over
 *    `smoothing`, then linear), and what is passed on is the share of the colour that is above the knee, so a brighter
 *    pixel glows in proportion to how far it is over the line. false = the library's `smoothstep` mask times the colour.
 *  - `key`: 1 = the pixel's brightest channel (the app's), 0 = its luminance (the library's). Luminance weighs blue at 7 %, so a deep
 *    blue or red note that is fully lit never reaches a threshold a white one passes.
 *  - `toneFix`: false = leave the renderer's tone mapping off while the composer is mounted (the old behaviour).
 *  - `karis`: the first downsample weights each of its five 2x2 groups by 1 / (1 + luma), so one hot pixel (a thin note,
 *    a spark) cannot flicker the whole glow as it crosses pixel boundaries.
 */
export const bloomTuning = { softKnee: true, key: 1, karis: true, toneFix: true }

const PREFILTER_FRAG = /* glsl */ `
#include <common>
#ifdef FRAMEBUFFER_PRECISION_HIGH
uniform mediump sampler2D inputBuffer;
#else
uniform lowp sampler2D inputBuffer;
#endif
uniform float threshold;
uniform float smoothing;
uniform float uSoft;
uniform float uKey;
/** How much the picture's alpha counts, where surfaces are marked: what is only bright there needs that much more light before it glows. */
uniform float uMarks;
${GLOW_ALPHA_GLSL}
uniform vec2 uSrcSize;
uniform vec2 uDstSize;
/** 0 = one read (the sizes agree, or the source is the reference's half), 1 = resample to the reference size. */
uniform float uResample;
varying vec2 vUv;
// The source at this pixel of the reference picture. A larger source is area averaged (a thin line keeps its light instead of
// falling between samples), a smaller one read with Catmull-Rom (keeps a thin line's peak steadier than bilinear as it moves).
vec4 fetchSource() {
  vec2 f = uSrcSize / uDstSize;
  if (uResample < 0.5 || all(lessThan(abs(f - 1.0), vec2(0.005)))) return texture2D(inputBuffer, vUv);
  if (f.x > 1.0) {
    vec2 n = min(ceil(f - 0.005), vec2(4.0));
    vec4 sum = vec4(0.0);
    for (float y = 0.0; y < n.y; y++)
      for (float x = 0.0; x < n.x; x++)
        sum += texture2D(inputBuffer, vUv + ((vec2(x, y) + 0.5) / n - 0.5) / uDstSize);
    return sum / (n.x * n.y);
  }
  // Catmull-Rom over 4 x 4 texels in 9 bilinear reads
  vec2 p = vUv * uSrcSize - 0.5;
  vec2 i = floor(p);
  vec2 t = p - i;
  vec2 w0 = t * (-0.5 + t * (1.0 - 0.5 * t));
  vec2 w1 = 1.0 + t * t * (-2.5 + 1.5 * t);
  vec2 w2 = t * (0.5 + t * (2.0 - 1.5 * t));
  vec2 w3 = t * t * (-0.5 + 0.5 * t);
  vec2 w12 = w1 + w2;
  vec2 a = (i - 0.5) / uSrcSize;
  vec2 b = (i + 0.5 + w2 / w12) / uSrcSize;
  vec2 c = (i + 2.5) / uSrcSize;
  vec4 r = texture2D(inputBuffer, vec2(a.x, a.y)) * (w0.x * w0.y) + texture2D(inputBuffer, vec2(b.x, a.y)) * (w12.x * w0.y) + texture2D(inputBuffer, vec2(c.x, a.y)) * (w3.x * w0.y)
    + texture2D(inputBuffer, vec2(a.x, b.y)) * (w0.x * w12.y) + texture2D(inputBuffer, vec2(b.x, b.y)) * (w12.x * w12.y) + texture2D(inputBuffer, vec2(c.x, b.y)) * (w3.x * w12.y)
    + texture2D(inputBuffer, vec2(a.x, c.y)) * (w0.x * w3.y) + texture2D(inputBuffer, vec2(b.x, c.y)) * (w12.x * w3.y) + texture2D(inputBuffer, vec2(c.x, c.y)) * (w3.x * w3.y);
  return max(r, 0.0);
}
void main() {
  vec4 texel = fetchSource();
  float lum = dot(texel.rgb, vec3(0.2126, 0.7152, 0.0722));
  float key = mix(lum, max(texel.r, max(texel.g, texel.b)), uKey);
  float w;
  if (uSoft > 0.5) {
    float sm = max(smoothing, 1e-4);
    float d = key - (threshold + uMarks * nfAskedMore(texel.a));
    float over = d <= 0.0 ? 0.0 : (d < sm ? d * d / (2.0 * sm) : d - 0.5 * sm);
    w = over / max(key, 1e-4);
  } else {
    w = smoothstep(threshold, threshold + smoothing, key);
  }
  gl_FragColor = vec4(texel.rgb * (w * nfMayGlow(texel.a)), texel.a);
}`

const KARIS_DOWNSAMPLE_FRAG = /* glsl */ `
#ifdef FRAMEBUFFER_PRECISION_HIGH
uniform mediump sampler2D inputBuffer;
#else
uniform lowp sampler2D inputBuffer;
#endif
varying vec2 vUv;
varying vec2 vUv00; varying vec2 vUv01; varying vec2 vUv02; varying vec2 vUv03;
varying vec2 vUv04; varying vec2 vUv05; varying vec2 vUv06; varying vec2 vUv07;
varying vec2 vUv08; varying vec2 vUv09; varying vec2 vUv10; varying vec2 vUv11;
float kLuma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec4 kBox(vec4 a, vec4 b, vec4 c, vec4 d, float weight, inout float wSum) {
  vec4 avg = (a + b + c + d) * 0.25;
  float k = weight / (1.0 + kLuma(avg.rgb));
  wSum += k;
  return avg * k;
}
void main() {
  vec4 t00 = texture2D(inputBuffer, vUv00), t01 = texture2D(inputBuffer, vUv01), t02 = texture2D(inputBuffer, vUv02), t03 = texture2D(inputBuffer, vUv03);
  vec4 t04 = texture2D(inputBuffer, vUv04), t05 = texture2D(inputBuffer, vUv05), t06 = texture2D(inputBuffer, vUv06);
  vec4 t07 = texture2D(inputBuffer, vUv07), tc = texture2D(inputBuffer, vUv), t08 = texture2D(inputBuffer, vUv08);
  vec4 t09 = texture2D(inputBuffer, vUv09), t10 = texture2D(inputBuffer, vUv10), t11 = texture2D(inputBuffer, vUv11);
  float wSum = 0.0;
  vec4 c = kBox(t00, t01, t02, t03, 0.5, wSum);
  c += kBox(t04, t05, t07, tc, 0.125, wSum);
  c += kBox(t05, t06, tc, t08, 0.125, wSum);
  c += kBox(t07, tc, t09, t10, 0.125, wSum);
  c += kBox(tc, t08, t10, t11, 0.125, wSum);
  gl_FragColor = c / wSum;
}`

/** The bloom's controls as the effect takes them (all from the resolved settings, every frame). */
export interface BloomParams {
  glowStrength: number
  glowSize: number
  hazeAmount: number
  hazeSize: number
  start: number
  startSoftness: number
  saturation: number
}

const LEVELS = 8
/**
 * Where each band sits in the mip pyramid. Level i is the picture blurred to about 2^(i+1) px (at 1600 px wide); a band is a
 * normalised bell over the levels, so its energy is its own and moving one band never touches the other:
 * glow size 0..1 = levels 0.3..4 (a few px .. ~1.5 white keys), haze size 0..1 = levels 3.5..7 (a wide, faint wash).
 */
const GLOW_LEVEL = (size: number) => 0.3 + size * 3.7
const HAZE_LEVEL = (size: number) => 3.5 + size * 3.5
const GLOW_SIGMA = 0.7
const HAZE_SIGMA = 1.0
/**
 * A wider glow spreads the same light thinner, so its edge would dim as the size grows: the glow gets a mild gain per level to keep its
 * edge brightness readable (1 = strictly the same total light at every size). The haze has none: its amount is its light.
 */
const GLOW_SPREAD_GAIN = 1.2
/** The haze is far fainter than a halo at the same amount: a unit amount of a wide band would swamp the picture. */
const HAZE_GAIN = 0.3

function bandWeights(out: Float32Array, centre: number, sigma: number, amount: number, spreadGain: number) {
  let sum = 0
  const tmp: number[] = []
  for (let i = 0; i < LEVELS; i++) {
    const w = Math.exp(-((i - centre) ** 2) / (2 * sigma * sigma))
    tmp.push(w)
    sum += w
  }
  const gain = (amount * spreadGain ** centre) / sum
  for (let i = 0; i < LEVELS; i++) out[i] += tmp[i] * gain
}

const UPSAMPLE_FRAG = /* glsl */ `
#ifdef FRAMEBUFFER_PRECISION_HIGH
uniform mediump sampler2D inputBuffer;
uniform mediump sampler2D supportBuffer;
#else
uniform lowp sampler2D inputBuffer;
uniform lowp sampler2D supportBuffer;
#endif
uniform float uInW;
uniform float uSupW;
varying vec2 vUv;
varying vec2 vUv0; varying vec2 vUv1; varying vec2 vUv2; varying vec2 vUv3;
varying vec2 vUv4; varying vec2 vUv5; varying vec2 vUv6; varying vec2 vUv7;
void main() {
  vec4 c = texture2D(inputBuffer, vUv0) * 0.0625;
  c += texture2D(inputBuffer, vUv1) * 0.125;
  c += texture2D(inputBuffer, vUv2) * 0.0625;
  c += texture2D(inputBuffer, vUv3) * 0.125;
  c += texture2D(inputBuffer, vUv) * 0.25;
  c += texture2D(inputBuffer, vUv4) * 0.125;
  c += texture2D(inputBuffer, vUv5) * 0.0625;
  c += texture2D(inputBuffer, vUv6) * 0.125;
  c += texture2D(inputBuffer, vUv7) * 0.0625;
  gl_FragColor = c * uInW + texture2D(supportBuffer, vUv) * uSupW;
}`

/**
 * The library's mip blur with (1) a Karis-averaged first downsample and (2) the upsample chain rebuilt so every level is
 * added with its own weight (`weights`, set by `setBands`) instead of the library's single `radius` mix. The result in
 * `texture` = sum over levels of weight_i * blur_i: the glow band and the haze band are two bell-shaped weight sets that
 * share the one pyramid.
 */
// The library's types leave out the internals this pass rebuilds.
interface BandMipmapBlurPass {
  downsamplingMaterial: THREE.ShaderMaterial
  upsamplingMaterial: THREE.ShaderMaterial
  downsamplingMipmaps: THREE.WebGLRenderTarget[]
  upsamplingMipmaps: THREE.WebGLRenderTarget[]
}
class BandMipmapBlurPass extends MipmapBlurPass {
  private karisMaterial = this.downsamplingMaterial.clone()
  private bandMaterial = this.upsamplingMaterial.clone()
  readonly weights = new Float32Array(LEVELS)
  constructor() {
    super()
    this.karisMaterial.fragmentShader = KARIS_DOWNSAMPLE_FRAG
    this.bandMaterial.fragmentShader = UPSAMPLE_FRAG
    this.bandMaterial.uniforms.uInW = new THREE.Uniform(1)
    this.bandMaterial.uniforms.uSupW = new THREE.Uniform(1)
  }
  /** The materials this pass draws with (the first level's Karis average, the others, the band upsample), for the photoreal warm-up's compile. */
  warmMaterials(): THREE.ShaderMaterial[] {
    return [this.karisMaterial, this.downsamplingMaterial, this.bandMaterial]
  }
  setBands(p: BloomParams) {
    this.weights.fill(0)
    if (p.glowStrength > 0) bandWeights(this.weights, GLOW_LEVEL(p.glowSize), GLOW_SIGMA, p.glowStrength, GLOW_SPREAD_GAIN)
    if (p.hazeAmount > 0) bandWeights(this.weights, HAZE_LEVEL(p.hazeSize), HAZE_SIGMA, p.hazeAmount * HAZE_GAIN, 1)
  }
  initialize(renderer: THREE.WebGLRenderer, alpha: boolean, frameBufferType?: number): void {
    super.initialize(renderer, alpha, frameBufferType as number)
    for (const m of [this.karisMaterial, this.bandMaterial]) {
      Object.assign(m.defines, this.downsamplingMaterial.defines)
      m.needsUpdate = true
    }
  }
  render(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget) {
    const down = this.downsamplingMipmaps as THREE.WebGLRenderTarget[]
    const up = this.upsamplingMipmaps as THREE.WebGLRenderTarget[]
    const w = this.weights
    let prev = inputBuffer
    for (let i = 0; i < down.length; i++) {
      const m = i === 0 && bloomTuning.karis ? this.karisMaterial : this.downsamplingMaterial
      this.fullscreenMaterial = m
      m.uniforms.texelSize.value.set(1 / prev.width, 1 / prev.height)
      m.uniforms.inputBuffer.value = prev.texture
      renderer.setRenderTarget(down[i])
      renderer.render(this.scene, this.camera)
      prev = down[i]
    }
    const bm = this.bandMaterial
    this.fullscreenMaterial = bm
    for (let i = up.length - 1; i >= 0; i--) {
      bm.uniforms.texelSize.value.set(1 / prev.width, 1 / prev.height)
      bm.uniforms.inputBuffer.value = prev.texture
      bm.uniforms.supportBuffer.value = down[i].texture
      bm.uniforms.uInW.value = i === up.length - 1 ? w[i + 1] : 1
      bm.uniforms.uSupW.value = w[i]
      renderer.setRenderTarget(up[i])
      renderer.render(this.scene, this.camera)
      prev = up[i]
    }
  }
}

const BLOOM_FRAG = /* glsl */ `
#ifdef FRAMEBUFFER_PRECISION_HIGH
uniform mediump sampler2D map;
#else
uniform lowp sampler2D map;
#endif
uniform float intensity;
uniform float uSat;
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 c = texture2D(map, uv).rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3(l), c, uSat), 0.0);
  outputColor = vec4(c * intensity, 1.0);
}`

export class MaskedBloomEffect extends BloomEffect {
  constructor() {
    super({ levels: LEVELS, mipmapBlur: true, intensity: 1 })
    // The pre-filter (soft knee on the brightest channel), the two-band mip blur and the colour step replace the library's.
    const lm = this.luminanceMaterial
    lm.fragmentShader = PREFILTER_FRAG
    lm.uniforms.uSoft = new THREE.Uniform(1)
    lm.uniforms.uKey = new THREE.Uniform(1)
    lm.uniforms.uMarks = new THREE.Uniform(0)
    lm.uniforms.uSrcSize = new THREE.Uniform(new THREE.Vector2(1, 1))
    lm.uniforms.uDstSize = new THREE.Uniform(new THREE.Vector2(1, 1))
    lm.uniforms.uResample = new THREE.Uniform(0)
    lm.needsUpdate = true
    const old = this.mipmapBlurPass
    const mb = new BandMipmapBlurPass()
    mb.enabled = true
    mb.levels = LEVELS
    old.dispose()
    ;(this as unknown as { mipmapBlurPass: unknown }).mipmapBlurPass = mb
    this.uniforms.get('map')!.value = mb.texture
    this.uniforms.set('uSat', new THREE.Uniform(1))
    ;(this as unknown as { fragmentShader: string }).fragmentShader = BLOOM_FRAG
  }
  /** The luminance pre-filter's and the mip blur's materials, with the geometry their full-screen passes draw (for the photoreal warm-up's compile). */
  warmMaterials(): [THREE.BufferGeometry, THREE.Material][] {
    const geo = (Pass as unknown as { fullscreenGeometry: THREE.BufferGeometry }).fullscreenGeometry
    const lum = (this as unknown as { luminancePass?: { fullscreenMaterial: THREE.Material | null } }).luminancePass?.fullscreenMaterial
    return [...(lum ? ([[geo, lum]] as [THREE.BufferGeometry, THREE.Material][]) : []), ...(this.mipmapBlurPass as BandMipmapBlurPass).warmMaterials().map((m): [THREE.BufferGeometry, THREE.Material] => [geo, m])]
  }
  /** Every frame, from the resolved settings (the exporter never re-renders React). */
  setParams(p: BloomParams): void {
    const u = this.luminanceMaterial.uniforms
    u.threshold.value = p.start
    u.smoothing.value = p.startSoftness
    ;(this.mipmapBlurPass as BandMipmapBlurPass).setBands(p)
    this.uniforms.get('uSat')!.value = p.saturation
  }
  update(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget, deltaTime: number): void {
    const u = this.luminanceMaterial.uniforms
    u.uSoft.value = bloomTuning.softKnee ? 1 : 0
    u.uKey.value = bloomTuning.key
    u.uMarks.value = room.noGlow
    const source = bloomSource.target ?? inputBuffer
    const out = (this as unknown as { luminancePass: { renderTarget: THREE.WebGLRenderTarget } }).luminancePass.renderTarget
    ;(u.uSrcSize.value as THREE.Vector2).set(source.width, source.height)
    ;(u.uDstSize.value as THREE.Vector2).set(out.width, out.height)
    // the scene drawn for the glow (export, masked footage) is read as it is
    u.uResample.value = bloomSource.target ? 0 : 1
    super.update(renderer, source, deltaTime)
  }
  /** The pre-filter and the pyramid are always the reference picture's, whatever the composer's size. */
  setSize(width: number, height: number): void {
    const r = referenceSize(width, height)
    super.setSize(r.width, r.height)
  }
}

const warmMeshes = new WeakMap<THREE.Material, THREE.Mesh>()
const warmToScreen = new WeakSet<THREE.Mesh>()
/** The pass that draws the finished frame to the canvas (its program is keyed on the canvas's colour space, the others' on the composer's linear buffers). */
export const isBloomScreenMesh = (m: THREE.Mesh): boolean => warmToScreen.has(m)
/**
 * One mesh per material of the mounted composer's full-screen passes (the Bloom chain's pre-filter, mip blur and final pass), what `gl.compileAsync` needs to build their
 * programs before the first frame draws them (the photoreal canvas's warm-up; empty with Bloom off). The meshes are never added to a scene.
 */
export function bloomWarmMeshes(): THREE.Mesh[] {
  const composer = bloomSource.composer
  if (!composer) return []
  const out: THREE.Mesh[] = []
  const add = (geo: THREE.BufferGeometry | undefined, m: THREE.Material | null | undefined) => {
    if (!geo || !m) return
    let mesh = warmMeshes.get(m)
    if (!mesh) {
      mesh = new THREE.Mesh(geo, m)
      warmMeshes.set(m, mesh)
    }
    out.push(mesh)
  }
  for (const pass of composer.passes) {
    const screen = (pass as unknown as { screen: THREE.Mesh | null }).screen
    add(screen?.geometry, pass.fullscreenMaterial)
    if (screen && pass.renderToScreen) warmToScreen.add(warmMeshes.get(pass.fullscreenMaterial as THREE.Material) ?? screen)
    for (const effect of (pass as unknown as { effects?: unknown[] }).effects ?? []) {
      if (effect instanceof MaskedBloomEffect) for (const [g, m] of effect.warmMaterials()) add(g, m)
    }
  }
  return out
}

export const MaskedBloom = wrapEffect(MaskedBloomEffect as unknown as typeof BloomEffect, { blendFunction: BlendFunction.ADD })

class BloomSourcePass extends Pass {
  private rt: THREE.WebGLRenderTarget | null = null
  private size = new THREE.Vector2()
  constructor(private bloomScene: THREE.Scene, private bloomCamera: THREE.Camera) {
    super('BloomSourcePass')
    this.needsSwap = false
  }
  render(renderer: THREE.WebGLRenderer) {
    const material = bloomSource.material
    const background = bloomSource.backgroundActive ? bloomSource.backgroundMaterial : null
    const masked = (bloomSource.active && material !== null) || background !== null
    // In an export the scene is drawn once more for the glow, at the reference size (see the top of this file).
    if (!masked && !isExporting()) {
      bloomSource.target = null
      // Bloom reads the frame itself: give the target back.
      if (this.rt) {
        this.rt.dispose()
        this.rt = null
      }
      return
    }
    renderer.getDrawingBufferSize(this.size)
    const ref = referenceSize(this.size.x, this.size.y)
    const scale = masked ? SCALE : 1
    const w = Math.max(1, Math.round(ref.width * scale))
    const h = Math.max(1, Math.round(ref.height * scale))
    if (!this.rt) {
      this.rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: SAMPLES, resolveDepthBuffer: false }) // (nobody reads its depth: see the composer's buffers below)
      poseAsToneMappedTarget(this.rt) // Bloom reads what the frame shows
      ;(this.rt as PictureTarget).nfPictureHeight = REFERENCE_PICTURE_HEIGHT // what is drawn into it is filtered as at the reference
    } else if (this.rt.width !== w || this.rt.height !== h) {
      this.rt.setSize(w, h)
    }
    const prevTarget = renderer.getRenderTarget()
    const prevAutoClear = renderer.autoClear
    if (bloomSource.active && material) material.uniforms.uBloomMask.value = 1
    if (background) background.uniforms.uBloomMask.value = 1
    renderer.autoClear = true
    renderer.setRenderTarget(this.rt)
    renderer.render(this.bloomScene, this.bloomCamera)
    renderer.autoClear = prevAutoClear
    renderer.setRenderTarget(prevTarget)
    if (material) material.uniforms.uBloomMask.value = 0
    if (background) background.uniforms.uBloomMask.value = 0
    bloomSource.target = this.rt
  }
  dispose() {
    this.rt?.dispose()
    super.dispose()
  }
}

/**
 * Tone mapping with Bloom on. three tone-maps a `toneMapped` material (the keys, the hands) only when the target is the canvas
 * or an "XR" target, and the composer draws the scene into plain float targets, so with Bloom on those materials came out
 * unmapped (a brighter, flatter frame than Bloom off, ~21 % of the pixels differing even at intensity 0). Posing the composer's
 * two buffers as XR targets makes three apply the renderer's own ACES to exactly the materials it maps on the canvas (the notes,
 * hit line, particles and flashes are `toneMapped: false` and stay raw HDR), so Bloom on / off match with no per-material
 * compensation. The target's colour space stays linear, so `uLinearTarget` / `isLinearTarget` are unaffected.
 */
export const RENDERER_TONE_MAPPING = THREE.ACESFilmicToneMapping

export function poseAsToneMappedTarget(rt: THREE.WebGLRenderTarget | null | undefined): void {
  if (!rt) return
  ;(rt as unknown as { isXRRenderTarget: boolean }).isXRRenderTarget = true
  // three reads the colour space of an XR target from its texture (the composer's buffers leave it unset).
  rt.texture.colorSpace = THREE.LinearSRGBColorSpace
}

const composerFit = new THREE.Vector2()

/** Child of `<EffectComposer>`, before the Bloom. */
export function BloomSourceComposerPass() {
  const ctx = useContext(EffectComposerContext)
  const pass = useMemo(() => (ctx ? new BloomSourcePass(ctx.scene, ctx.camera) : null), [ctx])
  // Re-posed before every composer render: the composer swaps and (on a remount / resize) re-creates its buffers, and a
  // buffer that missed the flag draws the keys / hands unmapped.
  useLayoutEffect(() => {
    const composer = ctx?.composer
    if (!composer) return
    bloomSource.composer = composer
    // Preview MSAA option (dev panel): applied to this composer now and whenever it changes (no rebuild).
    const applyMsaa = () => setMsaa(composer, isExporting() ? DEFAULT_MSAA : getPreviewQuality().msaa) // an export always keeps the default
    applyMsaa()
    const offMsaa = subscribePreviewQuality(applyMsaa)
    const render = composer.render
    composer.render = (deltaTime?: number) => {
      // `<EffectComposer>` switches the renderer's tone mapping OFF while it is mounted (its own final pass must not map
      // twice); the scene pass needs the renderer's real value for the buffers' XR pose below to mean anything.
      const gl = composer.getRenderer()
      if (gl && bloomTuning.toneFix) gl.toneMapping = RENDERER_TONE_MAPPING
      // The preview pixel-ratio cap (dev panel) changes the drawing buffer without a size change, which `<EffectComposer>` does
      // not follow: bring its buffers to the drawing buffer's size (never in an export, which sizes them itself).
      if (import.meta.env.DEV && gl && !isExporting()) {
        gl.getDrawingBufferSize(composerFit)
        if (composer.inputBuffer.width !== composerFit.x || composer.inputBuffer.height !== composerFit.y) {
          gl.getSize(composerFit)
          composer.setSize(composerFit.x, composerFit.y, false)
        }
      }
      for (const buffer of [composer.inputBuffer, composer.outputBuffer]) {
        poseAsToneMappedTarget(buffer)
        // Only their color is read. On Direct3D the browser makes a new texture for every resolved depth whose size is not the last one's, and an export
        // resolves two sizes a frame.
        buffer.resolveDepthBuffer = false
      }
      for (let i = import.meta.env.DEV ? perf.repComposer : 1; i > 0; i--) render.call(composer, deltaTime)
    }
    return () => {
      composer.render = render
      offMsaa()
      if (bloomSource.composer === composer) bloomSource.composer = null
    }
  }, [ctx])
  useEffect(
    () => () => {
      bloomSource.target = null
      pass?.dispose()
    },
    [pass],
  )
  return pass ? <primitive object={pass} /> : null
}

if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfBloomSource = bloomSource
