import * as THREE from 'three'

/**
 * Contact shading of the photoreal look (on with it; dev URL flags turn them on in the standard look too, and with none of them the standard shaders are untouched).
 *  ?shadow=1  a soft shadow of the hands on the keys and on themselves, from one overhead light (ContactShading.tsx
 *             renders the hands' depth from the light once per frame; the materials below sample it with PCSS).
 *  ?ao=ss     screen-space ambient occlusion of the opaque keys + hands (also ContactShading.tsx), sampled by the
 *             materials by their own clip-space position, so only the lit surfaces are darkened, never the additive
 *             overlays (notes, hit line, particles, flashes), with Bloom on or off.
 * Both are plain texture reads inside the materials, so the composer, the plain render, the hands' motion blur and the
 * export see them the same way.
 */
export function flag(name: string, on: string): boolean {
  if (!import.meta.env.DEV || typeof location === 'undefined') return false
  const q = new URLSearchParams(location.search).get(name)
  if (q !== null) {
    try { localStorage.setItem(`nf:dev:${name}`, q) } catch { /* private mode */ }
    return q === on
  }
  try { return localStorage.getItem(`nf:dev:${name}`) === on } catch { return false }
}

/**
 * The photoreal look is a runtime state (`keyboardLook` setting, see `scene/keyboardLook.ts`): `REAL` and every constant derived from it are
 * LIVE bindings, rewritten by `setRealLook` (the only writer), so every importer reads the current look when it builds a material or
 * a shader. Code that reads them at module load would freeze the look at import: don't. Materials built under one look are rebuilt on a switch
 * (the keyboard and the hands remount, `Scene.tsx`).
 */
/** photoreal on (the keys' prototype terms below on, the keys' older painted light / shade terms off: Keyboard.tsx, whiteKeyShader.ts, modelKeys.ts) */
export let REAL = false
/** The lighting shaders are compiled without their dev switches (debug views, term ablations, the older march variants) unless `?skindbg=1`: dead uniform branches still cost registers and code size, and fold away as constants. */
export const LEAN = !flag('skindbg', '1')
export let SHADOW_ON = false
export let AO_ON = false
export let CONTACT_ON = false
/** `&shadowgrain=old`: the earlier per-pixel white-noise dithering of the hand shadow (for comparing against the smoothed one). */
const OLD_GRAIN = flag('shadowgrain', 'old')
/** Dev prototypes for the keys (src/keyboard): `?keylight=area` physically shaped hit lights, `?keyglass=lit` lit glass keeps
 *  its shading, `?keysheen=1` a faint sheen on white keys. All off = the shaders are byte-identical to before. */
export let KEYLIGHT_AREA = false
export let KEYGLASS_LIT = false
/** Baked key AO lights only the ambient (indirect) part: on whenever the realistic shading (photoreal, dev `?ao=ss` / `?shadow=1`) is on, or alone with dev `?bakedao=indirect`. */
export let BAKEDAO_INDIRECT = false
export let KEYSHEEN_ON = false
/** The lit-key light sheet's fitted shading (photoreal; dev `?flashsrc=off` turns it off under it). */
export let FLASHSRC_FIT = false
/** The photoreal skin shading (photoreal, or dev `?skin=real`). */
export let SKIN_REAL = false
const SKIN_DEV = flag('skin', 'real')
let initialised = false
const lookListeners = new Set<() => void>()
/** Called after `setRealLook` changed the derived constants (before anything is rebuilt); used by modules that keep their own derived state. */
export const onRealLookChange = (fn: () => void): (() => void) => { lookListeners.add(fn); return () => lookListeners.delete(fn) }
/** The one writer of `REAL` and of the constants derived from it. Returns whether the look changed. */
export function setRealLook(on: boolean): boolean {
  if (on === REAL && initialised) return false
  initialised = true
  REAL = on
  SHADOW_ON = on || flag('shadow', '1')
  AO_ON = on || flag('ao', 'ss')
  CONTACT_ON = SHADOW_ON || AO_ON
  KEYLIGHT_AREA = on || flag('keylight', 'area')
  KEYGLASS_LIT = on || flag('keyglass', 'lit')
  BAKEDAO_INDIRECT = flag('bakedao', 'indirect') || SHADOW_ON || AO_ON
  KEYSHEEN_ON = on || flag('keysheen', '1')
  FLASHSRC_FIT = on && !flag('flashsrc', 'off')
  SKIN_REAL = on || SKIN_DEV
  SKIN_CONTACT = skinContact()
  applyLightDir()
  lookListeners.forEach((l) => l())
  return true
}
/** How much of the scene's ambient / directional light the keys keep under photoreal (the front-to-back gradient and the
 *  hit light come from the emitters instead). Tunable from the console in dev: `__nfKeyK.value.set(ambient, direct)`. */
export const keySceneK = { value: new THREE.Vector2(0.95, 0.8) }
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfKeyK = keySceneK
/** Photoreal grade of the white keys' own (unlit) look: x exposure, y front lift (share more at the front edge than at the back,
 *  tuned to +7..11 %), z blue tint (1 = neutral, the red channel keeps 1 - z * 0.25 ... see the shader). Console in dev: `__nfKeyGrade.value.set(...)`. */
export const keyGrade = { value: new THREE.Vector4(1.18, 0.25, 1.0, 0) }
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfKeyGrade = keyGrade

/** A global every key patch multiplies its occlusion into (baked AO, slot depth, hand shadow / AO / broad shade), so the
 *  lit glass, which replaces the colour after tone mapping, can bring the same structure back. Guarded: any patch may declare it. */
export const NF_VIS_DECL = `
#ifndef NF_VIS_DECL
#define NF_VIS_DECL
float nfVis = 1.0;
float nfBaked = 1.0;
// the light the key emitters added (their own occlusion is analytic: black keys, the hands), kept out of the contact factor
vec3 nfEmit = vec3(0.0);
#endif
`

/** Layers: opaque lit meshes (AO pre-pass) and the shadow casters. */
export const AO_LAYER = 5
export const SHADOW_LAYER = 6

/** Direction from the surface toward the light: overhead, a little toward the player's side (so shadows fall up the
 *  frame, away from the player) and a little to the right. */
export const LIGHT_DIR = new THREE.Vector3(0.12, -0.55, 1).normalize()
/** Direction toward the scene's own directional light (`<directionalLight position={[2, 6, 4]}>` in Scene.tsx): `?real=1` shadows come from it (model switch `lightDir`). */
const SCENE_LIGHT_DIR = new THREE.Vector3(2, 6, 4).normalize()
const OLD_LIGHT_DIR = LIGHT_DIR.clone()

/** Uniform objects shared (by reference) by every material that takes part. */
export const contactUniforms = {
  uNfShadowMap: { value: null as THREE.Texture | null },
  uNfShadowMat: { value: new THREE.Matrix4() },
  /** x strength 0..1, y light size (tan of its angular radius), z depth range of the map (wu), w texel size (wu) */
  uNfShadowP: { value: new THREE.Vector4(0, 0.3, 4, 0.004) },
  uNfKeyShadowMap: { value: null as THREE.Texture | null },
  /** the hands' back faces' depth from the same light camera (thickness for the skin's transmission) */
  uNfBackMap: { value: null as THREE.Texture | null },
  /** x strength of the keys' own shadow on the keys, y the source's size (tan of its angular radius: 0 = a point source, the old hard PCF; > 0 = an area source, the penumbra grows with the blocker's distance), z texel height / width of the map */
  uNfKeyShadowP: { value: new THREE.Vector4(0, 0, 1, 0) },
  uNfShadowTex: { value: new THREE.Vector2(3072, 1024) },
  uNfLightDir: { value: LIGHT_DIR.clone() },
  /** Broad, low-frequency occlusion under the hands (same light-space coordinates as the shadow map). */
  uNfBroadMap: { value: null as THREE.Texture | null },
  /** x strength of the broad occlusion under the hands (keys only) */
  uNfBroadP: { value: new THREE.Vector2(0, 0) },
  uNfAoMap: { value: null as THREE.Texture | null },
  /** x strength 0..1 (0 = off) */
  uNfAoP: { value: new THREE.Vector2(0, 0) },
  /** size of the AO map in texels */
  uNfAoTex: { value: new THREE.Vector2(2, 2) },
  /** hand shadow taps: x = blocker search, y = filter (perf knobs; 20 / 32) */
  uNfPcss: { value: new THREE.Vector2(20, 32) },
}

function applyLightDir(): void {
  LIGHT_DIR.copy(REAL ? SCENE_LIGHT_DIR : OLD_LIGHT_DIR)
  contactUniforms.uNfLightDir.value.copy(LIGHT_DIR)
}
applyLightDir()
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfContact = contactUniforms

const COMMON = /* glsl */ `
uniform sampler2D uNfShadowMap;
uniform mat4 uNfShadowMat;
uniform vec4 uNfShadowP;
uniform vec2 uNfShadowTex;
uniform sampler2D uNfKeyShadowMap;
uniform sampler2D uNfBackMap;
uniform vec4 uNfKeyShadowP;
uniform vec3 uNfLightDir;
uniform sampler2D uNfBroadMap;
uniform vec2 uNfBroadP;
uniform sampler2D uNfAoMap;
uniform vec2 uNfAoP;
uniform vec2 uNfAoTex;
uniform vec2 uNfPcss;
varying vec4 vNfClip;

#define NF_HAND_VIS
float nfIgn(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
// Stratified per-pixel offset in [0, 1): the four pixels of a 2x2 quad take four complementary quarters (Bayer order) of a shift
// that is random per quad, so averaging the quad (nfQuadAvg) reads each sampling pattern at four interleaved offsets: the
// grain of a single dithered pixel is gone, with no extra taps.
float nfStrat() {
  ${OLD_GRAIN ? 'return nfIgn(gl_FragCoord.xy);' : ''}
  vec2 f = floor(gl_FragCoord.xy);
  vec2 q = floor(f * 0.5);
  vec2 p = f - 2.0 * q;
  float b = p.y < 0.5 ? (p.x < 0.5 ? 0.0 : 2.0) : (p.x < 0.5 ? 3.0 : 1.0);
  return fract((b + nfIgn(q)) * 0.25);
}
// average of a value over the 2x2 pixel quad (call in uniform control flow)
float nfQuadAvg(float v) {
  ${OLD_GRAIN ? 'return v;' : ''}
  vec2 p = mod(floor(gl_FragCoord.xy), 2.0);
  v += (p.x < 0.5 ? 0.5 : -0.5) * dFdx(v);
  v += (p.y < 0.5 ? 0.5 : -0.5) * dFdy(v);
  return v;
}

// PCSS on a depth map from an orthographic light: blocker search, penumbra from the receiver-to-blocker distance, then a
// rotated Vogel-disk PCF. The rotation is per screen pixel and fixed in time, so nothing shimmers while the hands move.
float nfShadow(vec3 wp, vec3 nW) {
  if (uNfShadowP.x <= 0.0) return 1.0;
  // nothing of a hand within reach of this point (the broad footprint map, blurred over ~2 keys, is empty here): no blocker for
  // the search to find, so skip the 52 taps
  if (uNfBroadP.x > 0.0) {
    vec3 b0 = (uNfShadowMat * vec4(wp, 1.0)).xyz * 0.5 + 0.5;
    if (b0.x >= 0.0 && b0.x <= 1.0 && b0.y >= 0.0 && b0.y <= 1.0 && textureLod(uNfBroadMap, b0.xy, 0.0).r < 0.0003) return 1.0;
  }
  float cosT = clamp(dot(nW, uNfLightDir), 0.05, 1.0);
  float sinT = sqrt(1.0 - cosT * cosT);
  float texel = uNfShadowP.w;
  vec3 p = wp + nW * (texel * 2.5 * sinT);
  vec3 sc = (uNfShadowMat * vec4(p, 1.0)).xyz * 0.5 + 0.5;
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
  float range = uNfShadowP.z;
  float zr = sc.z - (0.004 + 0.012 * min(sinT / cosT, 3.0)) / range;
  vec2 invTex = 1.0 / uNfShadowTex;
  float rot = nfStrat() * 6.2831853;
  float k = uNfShadowP.y;
  // blocker search over the widest penumbra
  float searchW = 0.34;
  float searchTx = searchW / texel;
  float bSum = 0.0; float bN = 0.0;
  for (int i = 0; i < 48; i++) {
    if (float(i) >= uNfPcss.x) break;
    float fi = float(i);
    float r = sqrt((fi + 0.5) / max(uNfPcss.x, 1.0));
    float a = fi * 2.3999632 + rot;
    vec2 o = vec2(cos(a), sin(a)) * r * searchTx * invTex;
    float zb = 1.0 - textureLod(uNfShadowMap, sc.xy + o, 0.0).r;
    if (zb < zr) { bSum += zb; bN += 1.0; }
  }
  if (bN < 0.5) return 1.0;
  float zAvg = bSum / bN;
  float penW = clamp(k * (zr - zAvg) * range, texel * 1.5, searchW);
  float penTx = penW / texel;
  float lit = 0.0;
  for (int i = 0; i < 64; i++) {
    if (float(i) >= uNfPcss.y) break;
    float fi = float(i);
    float r = sqrt((fi + 0.5) / max(uNfPcss.y, 1.0));
    float a = fi * 2.3999632 + rot;
    vec2 o = vec2(cos(a), sin(a)) * r * penTx * invTex;
    float zb = 1.0 - textureLod(uNfShadowMap, sc.xy + o, 0.0).r;
    lit += zb < zr ? 0.0 : 1.0;
  }
  return lit / max(uNfPcss.y, 1.0);
}

// The hands' occlusion of a point source: march the segment from the surface p to the source s through the hand depth map
// (the same overhead map as the shadow, read as a height field: a ray point deeper than the hand's top surface in light
// depth is under it). Eight dithered taps, so a finger between a key and the lit key's source shades the key on the far
// side of it (a shadow cast toward the player), with no extra pass or map.
float nfHandVis(vec3 p, vec3 n, vec3 s) {
  if (uNfShadowP.x <= 0.0) return 1.0;
  float range = uNfShadowP.z;
  // white-noise offset per pixel (grain instead of a repeating pattern); a soft depth test, so one tap is a fraction, not a step
  float j = nfStrat();
  float occ = 0.0;
  // the light's camera is orthographic, so the map coordinates of a point on the segment are the same blend of the end points'
  vec3 sc0 = (uNfShadowMat * vec4(p, 1.0)).xyz * 0.5 + 0.5;
  vec3 sc1 = (uNfShadowMat * vec4(s, 1.0)).xyz * 0.5 + 0.5;
  for (int k = 0; k < 12; k++) {
    float tk = (float(k) + 0.15 + 0.7 * j) / 12.0;
    vec3 q = mix(p, s, tk);
    vec3 sc = mix(sc0, sc1, tk);
    if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0) continue;
    float zb = 1.0 - textureLod(uNfShadowMap, sc.xy, 0.0).r;
    // The map is a height field seen from above, so a convex finger's own lower half sits inside its widest outline and would
    // shade itself. The surface the tap sees (the occluder O, found along the light axis) only counts when it lies outside p's
    // tangent plane; the finger's own body lies behind it (dot(O - p, n) < 0), another finger or the palm in front of it.
    vec3 O = q + uNfLightDir * (sc.z - zb) * range;
    float outside = smoothstep(0.004, 0.03, dot(O - p, n));
    occ += smoothstep(zb + 0.01 / range, zb + 0.07 / range, sc.z) * step(zb, 0.999) * outside;
  }
  return 1.0 - clamp(occ * 0.16, 0.0, 1.0);
}

// Wide soft darkening of the keys under a palm / the hand's span: the hands' footprint blurred over ~2 keys, weighted by
// how low the hand is over the key (ContactPasses builds the map).
float nfBroad(vec3 wp) {
  if (uNfBroadP.x <= 0.0) return 1.0;
  vec3 sc = (uNfShadowMat * vec4(wp, 1.0)).xyz * 0.5 + 0.5;
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0) return 1.0;
  return 1.0 - uNfBroadP.x * textureLod(uNfBroadMap, sc.xy, 0.0).r;
}

// The keys' own shadow on the keys (keys-only map, same light camera): a small fixed PCF, the light is a point-ish source
// as far as slots and notches go.
float nfShadowKeys(vec3 wp, vec3 nW) {
  if (uNfKeyShadowP.x <= 0.0) return 1.0;
  float cosT = clamp(dot(nW, uNfLightDir), 0.05, 1.0);
  float sinT = sqrt(1.0 - cosT * cosT);
  float texel = uNfShadowP.w;
  vec3 p = wp + nW * (texel * 1.5 * sinT);
  vec3 sc = (uNfShadowMat * vec4(p, 1.0)).xyz * 0.5 + 0.5;
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
  float zr = sc.z - (0.0012 + 0.004 * min(sinT / cosT, 3.0)) / uNfShadowP.z;
  vec2 invTex = 1.0 / uNfShadowTex;
  float rot = nfIgn(gl_FragCoord.xy) * 6.2831853;
  float lit = 0.0;
  if (uNfKeyShadowP.y > 0.0) {
    // an AREA source (the room's light is broad): the penumbra is the blocker's distance along the light times the source's size, so a black key's shadow on a white key is
    // short and soft near its sides and nothing like the hard wedge a point source throws everywhere. Blocker search, then a filter as wide as that penumbra.
    vec2 wuPerUv = vec2(texel / invTex.x, uNfKeyShadowP.z * texel / invTex.y);
    float rng = uNfShadowP.z, sd = 0.0, sn = 0.0;
    for (int i = 0; i < 8; i++) {
      float fi = float(i);
      float a = fi * 2.3999632 + rot;
      vec2 o = vec2(cos(a), sin(a)) * sqrt((fi + 0.5) / 8.0) * 0.10 / wuPerUv;
      float zb = 1.0 - textureLod(uNfKeyShadowMap, sc.xy + o, 0.0).r;
      if (zb < zr) { sd += (zr - zb) * rng; sn += 1.0; }
    }
    if (sn < 0.5) return 1.0;
    float pw = clamp(sd / sn * uNfKeyShadowP.y, 0.004, 0.12);
    for (int i = 0; i < 16; i++) {
      float fi = float(i);
      float a = fi * 2.3999632 + rot * 1.7;
      vec2 o = vec2(cos(a), sin(a)) * sqrt((fi + 0.5) / 16.0) * pw / wuPerUv;
      float zb = 1.0 - textureLod(uNfKeyShadowMap, sc.xy + o, 0.0).r;
      lit += zb < zr ? 0.0 : 1.0;
    }
    return mix(1.0, lit / 16.0, uNfKeyShadowP.x);
  }
  for (int i = 0; i < 12; i++) {
    float fi = float(i);
    float a = fi * 2.3999632 + rot;
    vec2 o = vec2(cos(a), sin(a)) * sqrt((fi + 0.5) / 12.0) * 1.6 * invTex;
    float zb = 1.0 - textureLod(uNfKeyShadowMap, sc.xy + o, 0.0).r;
    lit += zb < zr ? 0.0 : 1.0;
  }
  return mix(1.0, lit / 12.0, uNfKeyShadowP.x);
}

// The AO map is half size: a bilinear read next to a hand's silhouette mixes in the hand's own texels (unoccluded), which lightens a
// rim of the keys exactly where the occlusion should peak. So the four neighbouring texels are weighted by the bilinear weights
// times how well each one's surface matches this pixel's (same class, hand or key, and the same view depth; both are stored in
// the map's g / b), so a texel on the other side of the silhouette never contributes.
float nfAo(vec4 clip, float cls) {
  if (uNfAoP.x <= 0.0) return 1.0;
  vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
  vec2 st = uv * uNfAoTex - 0.5;
  vec2 b = floor(st);
  vec2 f = st - b;
  vec2 inv = 1.0 / uNfAoTex;
  float sum = 0.0; float wsum = 0.0;
  float sumA = 0.0; float wsumA = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 o = vec2(float(i & 1), float(i >> 1));
    vec3 t = textureLod(uNfAoMap, (b + o + 0.5) * inv, 0.0).rgb;
    float wb = (o.x < 0.5 ? 1.0 - f.x : f.x) * (o.y < 0.5 ? 1.0 - f.y : f.y) + 1e-4;
    float w = wb * (abs(t.g - cls) < 0.5 ? 1.0 : 0.0) * exp(-abs(t.b - clip.w) * 25.0);
    sum += t.r * w; wsum += w;
    sumA += t.r * wb; wsumA += wb;
  }
  return wsum > 1e-3 ? sum / wsum : sumA / wsumA;
}

// Keys: the hand's shadow, the screen-space AO and the broad under-hand dimming mostly describe the same occluder (the
// hand), so the strongest one wins (min) instead of all three multiplying; the SSAO is first relieved of what the baked
// key AO (already applied to the ambient light) holds, the usual min(material AO, SSAO) merge.
float nfContactKey(vec3 wp, vec3 nW, float baked) {
  float sh = 1.0;
  if (uNfShadowP.x > 0.0) {
    float facing = smoothstep(-0.1, 0.3, dot(nW, uNfLightDir));
    sh = mix(1.0, nfQuadAvg(nfShadow(wp, nW)), facing);
    sh = mix(1.0, sh, uNfShadowP.x);
  }
  float ao = mix(1.0, nfAo(vNfClip, 0.0), uNfAoP.x);
  ao = min(1.0, ao / max(baked, 0.05));
  return min(min(sh, ao), nfBroad(wp));
}

// One factor for everything lit on the surface (the scene light and the painted terms alike).
float nfContact(vec3 wp, vec3 nW) {
  float sh = 1.0;
  if (uNfShadowP.x > 0.0) {
    float facing = smoothstep(-0.1, 0.3, dot(nW, uNfLightDir));
    sh = mix(1.0, nfQuadAvg(nfShadow(wp, nW)), facing);
    sh = mix(1.0, sh, uNfShadowP.x);
  }
  float ao = mix(1.0, nfAo(vNfClip, 1.0), uNfAoP.x);
  return sh * ao;
}
`

/**
 * Key materials: multiplies the finished light (before tone mapping, so the lit glass's own glow, added after it, stays).
 * Wrap order matters: call after the other patches but before the glass patch.
 */
export const SHADOW_GRAIN_KEY = OLD_GRAIN ? 'g' : ''
export function patchKeyContact(material: THREE.MeshStandardMaterial) {
  if (!CONTACT_ON) return
  const prev = material.onBeforeCompile
  const prevKey = material.customProgramCacheKey?.bind(material)
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer)
    Object.assign(shader.uniforms, contactUniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vNfW;\nvarying vec4 vNfClip;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvNfW = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvNfClip = projectionMatrix * mvPosition;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vNfW;\n${NF_VIS_DECL}${COMMON}`)
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        // the keys (and the case) occlude the scene's own directional light: slot walls, notches, tops behind the black keys
        reflectedLight.directDiffuse *= nfShadowKeys(vNfW, normalize(inverseTransformDirection(normal, viewMatrix)));`,
      )
      .replace(
        '#include <tonemapping_fragment>',
        `{
          vec3 nfN = normalize(inverseTransformDirection(normal, viewMatrix));
          float nfC = nfContactKey(vNfW, nfN, nfBaked);
          nfVis *= nfC;
          gl_FragColor.rgb = (gl_FragColor.rgb - nfEmit) * nfC + nfEmit;
        }
        #include <tonemapping_fragment>`,
      )
  }
  material.customProgramCacheKey = () => `${prevKey ? prevKey() : 'std'}-contact${SHADOW_ON ? 's' : ''}${AO_ON ? 'a' : ''}${SHADOW_GRAIN_KEY}`
}

/** Skin: the GLSL chunk (uniforms, functions, the clip varying) and the vertex lines the hand material's own patch includes. */
export let SKIN_CONTACT = skinContact()
function skinContact() {
  return CONTACT_ON
  ? {
      common: COMMON,
      vertex: 'vNfClip = projectionMatrix * mvPosition;',
      // multiplies the whole of the skin's light, after every term has been added
      apply: `{
          vec3 nfN = normalize(inverseTransformDirection(normal, viewMatrix));
          outgoingLight *= nfContact(vSkinW, nfN);
        }`,
    }
  : { common: '', vertex: '', apply: '' }
}

setRealLook(false)
