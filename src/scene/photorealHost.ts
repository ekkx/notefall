import type * as THREE from 'three'
import type * as KeyAreaLight from '../keyboard/keyAreaLight'
import type * as KeyVisBake from '../keyboard/keyVisBake'
import type * as SkinReal from '../hands/skinReal'
import { FLASHSRC_FIT } from './contactShading'
import { film } from './filmState'
import type { PhotoSettings } from './photoLook'

/**
 * The main bundle's side of the photoreal chunk (`photorealChunk.ts`: the photoreal look's shader sources, passes, camera finish and quality
 * measurement, about a fifth of the app's code, fetched only when the look is asked for).
 *
 *  - `loadPhotoreal()` fetches the chunk once (a failed fetch can be tried again). `keyboardLook.ts` turns the look on only after it resolved, so
 *    `REAL` (and everything derived from it) is never true while the chunk is missing, and the code behind those flags can read it freely.
 *  - The `let` exports below are live bindings of what the standard code paths (the white-key shader, the hands' material, the keyboard) put into a
 *    shader or a uniform set only where a photoreal flag is on. They hold nothing until the chunk is in (reading one in the standard look is a bug).
 *  - The functions are what runs every frame in both looks and does nothing in the standard one.
 */
export type PhotorealChunk = typeof import('./photorealChunk')

let chunk: PhotorealChunk | null = null
let loading: Promise<PhotorealChunk> | null = null
const loadListeners = new Set<() => void>()

/** The chunk if it is loaded, else null (never fetches). */
export const photorealLoaded = (): PhotorealChunk | null => chunk

/** Fetches the chunk (once). */
export function loadPhotoreal(): Promise<PhotorealChunk> {
  loading ??= import('./photorealChunk').then(
    (m) => {
      bind(m)
      chunk = m
      loadListeners.forEach((f) => f())
      return m
    },
    (e) => {
      loading = null
      throw e
    },
  )
  return loading
}
/** Called once the chunk is in (the dev panel). Returns the unsubscribe. */
export const onPhotorealLoaded = (f: () => void): (() => void) => {
  loadListeners.add(f)
  return () => void loadListeners.delete(f)
}

// keyboard/keyAreaLight
export let AREA_LIGHT_GLSL: typeof KeyAreaLight.AREA_LIGHT_GLSL = ''
export let FIT_LIGHT_GLSL: typeof KeyAreaLight.FIT_LIGHT_GLSL = ''
export let fitUniforms = undefined as unknown as typeof KeyAreaLight.fitUniforms
export let kdbg = undefined as unknown as typeof KeyAreaLight.kdbg
// keyboard/keyVisBake
export let KEYVIS_GLSL: typeof KeyVisBake.KEYVIS_GLSL = ''
export let keyVisUniforms = undefined as unknown as typeof KeyVisBake.keyVisUniforms
// hands/skinReal
export let REAL_COMMON: typeof SkinReal.REAL_COMMON = ''
export let realSkinBlock = undefined as unknown as typeof SkinReal.realSkinBlock
export let skinTune = undefined as unknown as typeof SkinReal.skinTune

function bind(m: PhotorealChunk): void {
  AREA_LIGHT_GLSL = m.keyAreaLight.AREA_LIGHT_GLSL
  FIT_LIGHT_GLSL = m.keyAreaLight.FIT_LIGHT_GLSL
  fitUniforms = m.keyAreaLight.fitUniforms
  kdbg = m.keyAreaLight.kdbg
  KEYVIS_GLSL = m.keyVisBake.KEYVIS_GLSL
  keyVisUniforms = m.keyVisBake.keyVisUniforms
  REAL_COMMON = m.skinReal.REAL_COMMON
  realSkinBlock = m.skinReal.realSkinBlock
  skinTune = m.skinReal.skinTune
}

/** The black-key visibility table, kept current while the fitted light is on (every frame of the keyboard; nothing in the standard look). */
export function ensureKeyVis(gl: THREE.WebGLRenderer, frameloop: string, blackBounds: Float32Array): void {
  if (FLASHSRC_FIT) chunk?.keyVisBake.ensureKeyVis(gl, frameloop, blackBounds)
}

/** Film grain / camera tone on a surface's material (photoreal only). */
export function patchFilmGrain(material: THREE.Material): void {
  chunk?.cameraLook.patchFilmGrain(material)
}
/** What the camera's exposure adds to the renderer's before the tone curve (photoreal). */
export const filmExposure = (): number => chunk?.cameraLook.filmCurve.uFcP.value.y ?? 1
/** Once per frame before the scene is drawn (photoreal only). */
export function updateFilmGrain(gl: THREE.WebGLRenderer): void {
  chunk?.cameraLook.updateFilmGrain(gl)
}
/** The camera finish is drawn (photoreal and not switched off in dev). */
export const camAvailable = (): boolean => chunk?.cameraLook.camAvailable() ?? false
/** The rows of the photoreal look into the shared uniforms, once per frame (resets them when the look is left; nothing before the chunk is loaded). */
export function applyPhotoLook(s: PhotoSettings): void {
  chunk?.photoLook.applyPhotoLook(s)
}
/** Last thing of a frame: the filmed roots are visible again. */
export function filmedEnd(): void {
  if (chunk) chunk.filmedLayer.filmedEnd()
  else film.drawn = false
}
/** Frees the camera pass's silhouette mask. */
export function disposeFilmedMask(): void {
  chunk?.filmedMask.disposeFilmedMask()
}

// scene/previewQualityDevice (the device's preview quality: its measurement lives in the chunk)
type PQD = typeof import('./previewQualityDevice')
export type DetectProgress = import('./previewQualityDevice').DetectProgress
/** True when this machine has a stored quality (or none can be asked for: the standard look has no use for one). */
export const hasDeviceQuality = (): boolean => chunk?.previewQualityDevice.hasDeviceQuality() ?? true
/** Measures this machine on the running photoreal scene (loads the chunk first if need be). */
export async function detectTier(opts: Parameters<PQD['detectTier']>[0] = {}): ReturnType<PQD['detectTier']> {
  return (await loadPhotoreal()).previewQualityDevice.detectTier(opts)
}
export function setAutoTier(tier: Parameters<PQD['setAutoTier']>[0]): void {
  chunk?.previewQualityDevice.setAutoTier(tier)
}
