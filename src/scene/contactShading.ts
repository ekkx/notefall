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


/**
 * The contact shading's shader source (`contactGlsl.ts`) lives in the photoreal chunk and registers itself here when that is loaded. The photoreal look (and with
 * it every term below) only turns on after the chunk is in, so nothing of it is read before.
 */
type ContactGlsl = { common: string; patchKey: (material: THREE.MeshStandardMaterial) => void }
let glsl: ContactGlsl | null = null
export function setContactGlsl(g: ContactGlsl): void {
  glsl = g
  SKIN_CONTACT = skinContact()
}

/**
 * Key materials: multiplies the finished light (before tone mapping, so the lit glass's own glow, added after it, stays).
 * Wrap order matters: call after the other patches but before the glass patch.
 */
export function patchKeyContact(material: THREE.MeshStandardMaterial) {
  if (!CONTACT_ON) return
  glsl?.patchKey(material)
}

/** Skin: the GLSL chunk (uniforms, functions, the clip varying) and the vertex lines the hand material's own patch includes. */
export let SKIN_CONTACT = skinContact()
function skinContact() {
  return CONTACT_ON && glsl
  ? {
      common: glsl.common,
      vertex: 'vNfClip = projectionMatrix * mvPosition;',
      // multiplies the whole of the skin's light, after every term has been added
      apply: `{
          vec3 nfN = normalize(inverseTransformDirection(normal, viewMatrix));
          outgoingLight *= nfContact(vSkinW, nfN, 0.0);
        }`,
    }
  : { common: '', vertex: '', apply: '' }
}

setRealLook(false)
