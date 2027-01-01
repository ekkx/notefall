import * as THREE from 'three'
import { now } from '../audio/clock'
import { KEYBOARD_Y } from '../keyboard/layout'
import { perf } from './perfFlags'
import { previewGrainBoost } from './previewQuality'
import { film } from './filmState'
import { REAL } from './contactShading'

/**
 * "Filmed by a camera" response of the photoreal look (`camAvailable()`: on exactly while photoreal is; dev builds can turn it off with
 * `?cam=0`, persisted in localStorage `nf:dev:cam`, `?cam=1` back on). One full-screen pass over the finished canvas (after tone mapping and Bloom, drawn by
 * `OutputBlackFloor` just before its floor): lens softness that grows toward the corners, a hint of lateral colour
 * fringing and vignette, then sensor grain. The standard look never sees it.
 *
 * Knobs (URL `?camGrain=0.02&camGrainSize=1.25&camBlur=0.7&camCA=0.6&camVig=0.2`, or the dev panel's "Camera look"):
 * grain amplitude (share of full scale), grain cell in px at 900 px picture height, blur radius in px at 1080 px height,
 * fringing in px at the corner, vignette strength.
 * Everything is measured against the picture height, so a 4K export looks like the 1600x900 preview.
 */
export interface CameraTuning {
  grain: number
  grainSize: number
  blur: number
  ca: number
  vig: number
  /** how far the colour channels' responses overlap (1 = as described in the shader, 0 = one monochromatic shift each) */
  overlap: number
}
export const DEFAULT_CAMERA_TUNING: CameraTuning = { grain: 0.02, grainSize: 1.25, blur: 0.9, ca: 0.6, vig: 0.2, overlap: 1 }
export const cameraTuning: CameraTuning = { ...DEFAULT_CAMERA_TUNING }
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfCam = cameraTuning

const cutPoint = new THREE.Vector3()
/** The grained region below the keyboard starts this far under the keys' front edge (wu): the case's lower edge. */
const CUT_BELOW = 0.24

const KEY = 'nf:dev:cam'
/** dev: `?cam=0` (persisted) switches the camera look off under photoreal; also reads the tuning from the URL. Production: never off. */
const DEV_CAM_OFF = import.meta.env.DEV ? readCamOff() : false
function readCamOff(): boolean {
  if (typeof location === 'undefined') return false
  const p = new URLSearchParams(location.search)
  let off = false
  try {
    off = localStorage.getItem(KEY) === '0'
    const q = p.get('cam')
    if (q === '1' || q === '0') {
      off = q === '0'
      localStorage.setItem(KEY, off ? '0' : '1')
    }
  } catch {
    /* ignore */
  }
  for (const k of Object.keys(cameraTuning) as (keyof CameraTuning)[]) {
    const v = p.get('cam' + k[0].toUpperCase() + k.slice(1))
    if (v !== null && Number.isFinite(Number(v))) cameraTuning[k] = Number(v)
  }
  return off
}
/** The tuned numbers the rows' multiples are taken of (the defaults, or the dev URL's). */
export const BASE_CAMERA_TUNING: CameraTuning = { ...cameraTuning }
/** The camera look is on: exactly while the photoreal look is (live: `REAL` follows the setting). */
export const camAvailable = (): boolean => REAL && !DEV_CAM_OFF

const FRAG = /* glsl */ `
precision highp float;
precision highp int;
uniform sampler2D uTex;
uniform vec2 uRes;
uniform float uSeed;
uniform float uGrain;
uniform float uCell;
uniform float uCutY;
uniform float uBlur;
uniform float uCA;
uniform float uVig;
uniform float uOverlap;
uniform float uTaps27;
uniform sampler2D uMask;
uniform float uUseMask;
uniform float uFloorFill;
out vec4 outColor;

vec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3(v) * (1.0 / 4294967296.0);
}

void main() {
  vec2 px = gl_FragCoord.xy;
  vec2 uv = px / uRes;
  vec2 c = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  float d2 = dot(c, c) / 0.8; // 0 centre .. ~1 corner (half-diagonal^2 = 0.8 at 16:9... close enough)
  float k = uRes.y / 1080.0;
  float r = uBlur * k * (0.75 + 1.1 * d2);
  vec2 step = r / uRes;
  vec2 dir = normalize(c + 1e-5) * uCA * k * d2 / uRes;
  vec3 acc = vec3(0.0);
  float wsum = 0.0;
  // channel responses over the shifts (+dir, 0, -dir): uOverlap 1 = the overlap described below, 0 = one monochromatic shift per channel
  vec3 wR = mix(vec3(1.0, 0.0, 0.0), vec3(0.574, 0.349, 0.077), uOverlap);
  vec3 wG = mix(vec3(0.0, 1.0, 0.0), vec3(0.274, 0.452, 0.274), uOverlap);
  vec3 wB = mix(vec3(0.0, 0.0, 1.0), vec3(0.077, 0.349, 0.574), uOverlap);
  if (uTaps27 > 0.5) {
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        float w = (i == 0 ? 2.0 : 1.0) * (j == 0 ? 2.0 : 1.0);
        vec2 o = vec2(float(i), float(j)) * step;
        // Lateral colour fringing, with the channels' own spectral overlap: a sensor's red / green / blue responses are broad and overlap, so each
        // channel is a mix of the image shifted by the dispersion of the wavelengths it collects, not one monochromatic shift. Responses of width
        // 1 (the red-blue spacing is 2) put the mean shift of red / blue at half of the extremes: red (+dir, 0, -dir) .57 / .35 / .08, green .27 / .45 / .27,
        // blue the mirror. With the full shift a hard edge (a finger's shadow against its lit side, a crease) got a 20-35 level red / cyan line.
        vec3 sa = textureLod(uTex, uv + o + dir, 0.0).rgb;
        vec3 sb = textureLod(uTex, uv + o, 0.0).rgb;
        vec3 sc = textureLod(uTex, uv + o - dir, 0.0).rgb;
        acc += w * vec3(
          dot(wR, vec3(sa.r, sb.r, sc.r)),
          dot(wG, vec3(sa.g, sb.g, sc.g)),
          dot(wB, vec3(sa.b, sb.b, sc.b)));
        wsum += w;
      }
    }
  } else {
    // The same 3x3 tent (1 2 1 / 2 4 2 / 1 2 1) as four bilinear fetches at the half-steps: each fetch is the mean of a 2x2 block, so the four
    // together weigh the taps 1 2 1 per axis. Three channel shifts x 4 = 12 fetches instead of 27.
    for (int q = 0; q < 4; q++) {
      vec2 o = vec2((q & 1) == 0 ? -0.5 : 0.5, (q & 2) == 0 ? -0.5 : 0.5) * step;
      vec3 sa = textureLod(uTex, uv + o + dir, 0.0).rgb;
      vec3 sb = textureLod(uTex, uv + o, 0.0).rgb;
      vec3 sc = textureLod(uTex, uv + o - dir, 0.0).rgb;
      acc += vec3(
        dot(wR, vec3(sa.r, sb.r, sc.r)),
        dot(wG, vec3(sa.g, sb.g, sc.g)),
        dot(wB, vec3(sa.b, sb.b, sc.b)));
    }
    wsum = 4.0;
  }
  vec3 col = acc / wsum;
  col *= 1.0 - uVig * d2;

  // Sensor grain: seeded by the frame's clock time and the grain cell, so it changes every frame and an export of the same time repeats it.
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  uvec3 cell = uvec3(ivec3(floor(px / uCell), 0)) ;
  uint s = uint(mod(uSeed, 65536.0));
  vec3 h1 = pcg3d(uvec3(cell.xy, s));
  vec3 h2 = pcg3d(uvec3(cell.xy + uvec2(7919u, 104729u), s + 977u));
  float ln = h1.x + h1.y - 1.0;
  vec3 cn = vec3(h1.z + h2.x - 1.0, h2.y + h2.z - 1.0, h1.x + h2.z - 1.0);
  // grain only in the region below the keyboard (the dark picture under the keys, the hands' wrists); the keys, the case and the hands carry
  // their own (patchFilmGrain), so what is added over them (haze, flashes, particles) and everything above the keys stays clean
  float amp = uGrain * (1.0 - 0.7 * smoothstep(0.2, 0.95, luma)) * (1.0 - smoothstep(uCutY - 1.0, uCutY, px.y));
  col += amp * (ln + 0.45 * cn);
  if (uUseMask > 0.5) {
    // only what the camera filmed (keys, case, hands, and the dark floor under the case) gets the look; the rest of the frame stays as drawn
    float m = max(textureLod(uMask, uv, 0.0).r, uFloorFill * (1.0 - smoothstep(uCutY - 1.0, uCutY, px.y)));
    col = mix(textureLod(uTex, uv, 0.0).rgb, col, m);
  }
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`

export function createCameraLook() {
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: {
      uTex: { value: null },
      uRes: { value: new THREE.Vector2(1, 1) },
      uSeed: { value: 0 },
      uGrain: { value: 0 },
      uCell: { value: 1 },
      uCutY: { value: 0 },
      uBlur: { value: 0 },
      uCA: { value: 0 },
      uVig: { value: 0 },
      uOverlap: { value: 1 },
      uTaps27: { value: 0 },
      uMask: { value: null },
      uUseMask: { value: 0 },
      uFloorFill: { value: 1 },
    },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: FRAG,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  })
  const geometry = new THREE.PlaneGeometry(2, 2)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.frustumCulled = false
  const scene = new THREE.Scene()
  scene.add(mesh)
  const camera = new THREE.Camera()
  const size = new THREE.Vector2()
  let tex: THREE.FramebufferTexture | null = null

  /** Reads the canvas back into a texture (sized to the drawing buffer, so an export gets its own) and draws the result over it. */
  function apply(gl: THREE.WebGLRenderer, view?: THREE.Camera, mask?: THREE.Texture | null, floorFill = 1): void {
    if (perf.noCam) return
    gl.getDrawingBufferSize(size)
    const w = Math.max(1, Math.floor(size.x))
    const h = Math.max(1, Math.floor(size.y))
    if (!tex || tex.image.width !== w || tex.image.height !== h) {
      tex?.dispose()
      tex = new THREE.FramebufferTexture(w, h)
      tex.minFilter = tex.magFilter = THREE.LinearFilter
    }
    const t = cameraTuning
    const u = material.uniforms
    u.uTex.value = tex
    u.uRes.value.set(w, h)
    u.uSeed.value = Math.floor(now() * 1000)
    u.uGrain.value = t.grain * previewGrainBoost(gl.getPixelRatio())
    u.uCell.value = Math.max(1, (t.grainSize * h) / 900)
    u.uBlur.value = t.blur
    if (view) { cutPoint.set(0, KEYBOARD_Y - CUT_BELOW, 0).project(view); u.uCutY.value = (cutPoint.y * 0.5 + 0.5) * h }
    u.uCA.value = t.ca
    u.uVig.value = t.vig
    u.uOverlap.value = t.overlap
    u.uMask.value = mask ?? null
    u.uUseMask.value = mask ? 1 : 0
    u.uFloorFill.value = floorFill
    u.uTaps27.value = perf.cam12 ? 0 : 1
    const autoClear = gl.autoClear
    gl.autoClear = false
    gl.setRenderTarget(null)
    for (let i = import.meta.env.DEV ? perf.repCam : 1; i > 0; i--) {
      gl.copyFramebufferToTexture(tex)
      gl.render(scene, camera)
    }
    gl.autoClear = autoClear
  }
  function dispose(): void {
    tex?.dispose()
    tex = null
    material.dispose()
    geometry.dispose()
  }
  return { apply, dispose }
}

/**
 * Grain on the filmed surfaces themselves (keys, case, hands): the same sensor noise as the full-frame pass (seeded by clock time and the
 * pixel cell, grain cell scaled by the picture height, weaker in bright parts), added to the opaque surface's colour before anything
 * additive is drawn over it, so a hit-line haze, flash or particle over the keys stays clean and the notes' area never gets any. Added in
 * display (gamma) space on the linear colour, just before the colour-space conversion, so the canvas and the Bloom composer agree.
 */
export const filmGrain = { uFgAmp: { value: 0 }, uFgCell: { value: 1 }, uFgSeed: { value: 0 } }
const FILM_DECL = /* glsl */ `
uniform float uFgAmp;
uniform float uFgCell;
uniform float uFgSeed;
vec3 nfPcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3(v) * (1.0 / 4294967296.0);
}
vec3 nfFilm(vec3 lin) {
  vec3 col = pow(max(lin, vec3(0.0)), vec3(1.0 / 2.2));
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  uvec3 cell = uvec3(ivec3(floor(gl_FragCoord.xy / uFgCell), 0));
  uint s = uint(mod(uFgSeed, 65536.0));
  vec3 h1 = nfPcg3d(uvec3(cell.xy, s));
  vec3 h2 = nfPcg3d(uvec3(cell.xy + uvec2(7919u, 104729u), s + 977u));
  float ln = h1.x + h1.y - 1.0;
  vec3 cn = vec3(h1.z + h2.x - 1.0, h2.y + h2.z - 1.0, h1.x + h2.z - 1.0);
  float amp = uFgAmp * (1.0 - 0.7 * smoothstep(0.2, 0.95, luma));
  col += amp * (ln + 0.45 * cn);
  return pow(max(col, vec3(0.0)), vec3(2.2));
}
`
/**
 * Camera tone response of the filmed surfaces (keys, case, hands), dev switch "Camera tone curve": 0 = the renderer's own ACES (what the
 * notes etc. keep), 1 = the same ACES RRT+ODT fit applied to each channel on its own, without the gamut matrices that mix the channels
 * (a camera clips and rolls off per channel, so a red-dominant surface under blue light keeps its hue once blue clips; the matrices drive
 * highlights toward white). x = mode, y = exposure multiplier, z = how much of the channel-mixing matrices stays (0 = none, 1 = ACES as is).
 */
export const filmCurve = { uFcP: { value: new THREE.Vector3(1, 1.25, 0) }, /** 1 while the filmed layer draws its HDR target: the surfaces write linear light and the backdrop pass applies the curve after the lens */ uFcH: { value: 0 } }
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfCurve = filmCurve
/**
 * Colour grading of the filmed part (`photoContrast` / `photoSaturation` / `photoShadows` / `photoHighlights`), a colourist's step on the camera's picture: it works on
 * LINEAR scene exposure before the tone curve (in the filmed layer's backdrop pass while the layer holds linear light, in the surfaces' own `nfCamTone` otherwise: a
 * hands-motion-blur frame, the dev curve modes), so it behaves like grading a camera's picture and the curve's roll-off, the 7/255 output floor and the overlay are untouched.
 * uGr = (contrast, saturation, shadows, highlights); uGrOn = the camera's exposure, which comes after it and which it has to know, or mid-grey would lie elsewhere in a lit
 * room (`roomLight.ts`); 0 at the identity (the grade is then skipped altogether, the frame is bit-for-bit the ungraded one).
 *  - contrast: a power around mid-grey (0.18) = a straight line in log exposure (film's gamma), the same stops either side;
 *  - shadows / highlights: gain in stops (1.5 at +-1) with a smooth weight of the luminance's stops around one stop above mid-grey (shadows below, highlights above);
 *  - saturation: a mix with the Rec.709 luminance in linear light (0 = monochrome).
 */
export const filmGrade = { uGr: { value: new THREE.Vector4(1, 1, 0, 0) }, uGrOn: { value: 0 } }
export function setFilmGrade(contrast: number, saturation: number, shadows: number, highlights: number, exposure = 1): void {
  filmGrade.uGr.value.set(contrast, saturation, shadows, highlights)
  filmGrade.uGrOn.value = contrast === 1 && saturation === 1 && shadows === 0 && highlights === 0 ? 0 : exposure
}
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfGrade = filmGrade
/** GLSL of the grade, shared by the backdrop pass and the surfaces (needs `uGr` and `uGrOn` declared). */
export const GRADE_GLSL = /* glsl */ `
vec3 nfGrade(vec3 c) {
  if (uGrOn <= 0.0) return c;
  const float P = 0.18;
  const vec3 LW = vec3(0.2126, 0.7152, 0.0722);
  vec3 x = pow(max(c, vec3(0.0)) / P * uGrOn, vec3(uGr.x));
  float t = log2(max(dot(x, LW), 1e-5)) - 1.0;
  float wH = 1.0 / (1.0 + exp(-0.9 * t));
  x *= exp2(1.5 * (uGr.z * (1.0 - wH) + uGr.w * wH));
  float y = dot(x, LW);
  x = max(mix(vec3(y), x, uGr.y), vec3(0.0));
  return x * P / uGrOn;
}
`
export const DEFAULT_FILM_CURVE = { mode: 1, exposure: 1.25, mix: 0 }
const CURVE_DECL = /* glsl */ `
uniform vec3 uFcP;
uniform float uFcH;
uniform vec4 uGr;
uniform float uGrOn;
#if defined( TONE_MAPPING )
${GRADE_GLSL}
vec3 nfRrtOdt(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 nfCamTone(vec3 c) {
  if (uFcH > 0.5) return c;
  c = nfGrade(c);
  if (uFcP.x < 0.5) return toneMapping(c);
  if (uFcP.x > 1.5) return clamp(c, 0.0, 1.0); // dev: no curve at all (linear values, for measuring)
  vec3 v = c * (uFcP.y * toneMappingExposure / 0.6);
  vec3 perCh = clamp(nfRrtOdt(v), 0.0, 1.0);
  if (uFcP.z <= 0.0) return perCh;
  return mix(perCh, toneMapping(c * uFcP.y), uFcP.z);
}
#endif
`
const grained = new WeakSet<THREE.Material>()
/** Adds the grain to a standard material (call after its other patches). Does nothing unless the camera look is on. */
export function patchFilmGrain(material: THREE.Material): void {
  if (!camAvailable() || grained.has(material)) return
  grained.add(material)
  const prev = material.onBeforeCompile
  const prevKey = material.customProgramCacheKey?.bind(material)
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer)
    Object.assign(shader.uniforms, filmGrain, filmCurve, filmGrade)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FILM_DECL}\n${CURVE_DECL}`)
      .replace('#include <tonemapping_fragment>', '#if defined( TONE_MAPPING )\n#if !defined( NF_SSS_PRE ) && !defined( NF_SSS_RING )\n gl_FragColor.rgb = nfCamTone( gl_FragColor.rgb );\n#endif\n#endif')
      .replace('#include <colorspace_fragment>', '#if !defined( NF_SSS_PRE ) && !defined( NF_SSS_RING )\n gl_FragColor.rgb = nfFilm(gl_FragColor.rgb);\n#endif\n#include <colorspace_fragment>')
  }
  material.customProgramCacheKey = () => `${prevKey ? prevKey() : 'std'}-film`
}
/** Once per frame before the scene is drawn: the grain's seed (clock time), amplitude and cell for the current drawing buffer. */
export function updateFilmGrain(gl: THREE.WebGLRenderer): void {
  if (!camAvailable()) return
  gl.getDrawingBufferSize(cutPoint2)
  // with the filmed layer the grain is added to the upsampled picture instead (filmedLayer.tsx)
  filmGrain.uFgAmp.value = film.active ? 0 : cameraTuning.grain * previewGrainBoost(gl.getPixelRatio())
  filmGrain.uFgSeed.value = Math.floor(now() * 1000)
  filmGrain.uFgCell.value = Math.max(1, (cameraTuning.grainSize * Math.max(1, Math.floor(cutPoint2.y))) / 900)
}
const cutPoint2 = new THREE.Vector2()
