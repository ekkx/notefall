import { REAL, onRealLookChange } from '../scene/contactShading'
import { WHITE_KEY_LENGTH } from './layout'

/**
 * The lit keys' emitter data for the shaders (white keys, black keys, hands).
 *
 * Normal app: six slots in separate uniform arrays, the six strongest keys by glow (what it always was).
 * Photoreal: one slot per possible lit key (88), packed in two vec4 arrays and a count, so every lit key emits and the shaders loop over the
 * lit ones only (a loop to a uniform bound; an unlit key costs nothing). `uLightA[i]` = (x, intensity on the keys, pitch class, intensity on
 * the hands), `uLightB[i]` = (r, g, b) in linear light. The hands read the same arrays (`flashLights`).
 */
export const KEY_SLOTS = 88
/** Live bindings (they follow the look, see `scene/contactShading.ts`): read them when a shader is built, never at module load. */
export let PACKED_SLOTS = REAL
export let MAX_LIGHTS = REAL ? KEY_SLOTS : 6

/** The arrays the shaders read, one set for everything (the keys' and the hands' programs both point at these). */
export const slotU = {
  uLightA: { value: new Float32Array(KEY_SLOTS * 4) },
  uLightB: { value: new Float32Array(KEY_SLOTS * 4) },
  /** the hands' shadow clusters: per slot (centre x of its cluster, half extent of the cluster beyond one key's sheet, cluster id, unused) */
  uLightC: { value: new Float32Array(KEY_SLOTS * 4) },
  uLightN: { value: 0 },
}

/**
 * GLSL for the keys' programs: declarations plus accessors, so a loop body reads the same in both layouts.
 * NF_LN = slots to visit, NF_LI = intensity on the keys, NF_LXY = position (keyboard-local, y = the key length), NF_LC = colour, NF_LPC = pitch class.
 */
const slotGlslKeys = () => PACKED_SLOTS
  ? /* glsl */ `
#define MAX_LIGHTS ${MAX_LIGHTS}
uniform vec4 uLightA[MAX_LIGHTS];
uniform vec4 uLightB[MAX_LIGHTS];
uniform int uLightN;
#define NF_LN uLightN
#define NF_LI(i) uLightA[i].y
#define NF_LXY(i) vec2(uLightA[i].x, ${WHITE_KEY_LENGTH.toFixed(5)})
#define NF_LC(i) uLightB[i].rgb
#define NF_LPC(i) uLightA[i].z
`
  : /* glsl */ `
#define MAX_LIGHTS ${MAX_LIGHTS}
uniform vec2 uLightXYs[MAX_LIGHTS];
uniform float uLightIntensities[MAX_LIGHTS];
uniform vec3 uLightColors[MAX_LIGHTS];
uniform float uLightPc[MAX_LIGHTS];
#define NF_LN MAX_LIGHTS
#define NF_LI(i) uLightIntensities[i]
#define NF_LXY(i) uLightXYs[i]
#define NF_LC(i) uLightColors[i]
#define NF_LPC(i) uLightPc[i]
`

/** The hands' program: the same slots, the hands' own intensity (`NF_LH`). Not packed = the old separate arrays (declared by meshHand.ts). */
const slotGlslSkin = () => PACKED_SLOTS
  ? /* glsl */ `
#define FLASH_N ${MAX_LIGHTS}
uniform vec4 uLightA[FLASH_N];
uniform vec4 uLightB[FLASH_N];
uniform vec4 uLightC[FLASH_N];
uniform int uLightN;
#define NF_LN uLightN
#define NF_LH(i) uLightA[i].w
#define NF_LXY(i) vec2(uLightA[i].x, ${WHITE_KEY_LENGTH.toFixed(5)})
#define NF_LC(i) uLightB[i].rgb
#define NF_LCL(i) uLightC[i]
`
  : /* glsl */ `
#define FLASH_N ${MAX_LIGHTS}
uniform vec2 uFlashXY[FLASH_N];
uniform float uFlashI[FLASH_N];
uniform vec3 uFlashC[FLASH_N];
#define NF_LN FLASH_N
#define NF_LH(i) uFlashI[i]
#define NF_LXY(i) uFlashXY[i]
#define NF_LC(i) uFlashC[i]
#define NF_LCL(i) vec4(uFlashXY[i].x, 0.0, float(i), 0.0)
`

export let SLOT_GLSL_KEYS = slotGlslKeys()
export let SLOT_GLSL_SKIN = slotGlslSkin()
onRealLookChange(() => {
  PACKED_SLOTS = REAL
  MAX_LIGHTS = REAL ? KEY_SLOTS : 6
  SLOT_GLSL_KEYS = slotGlslKeys()
  SLOT_GLSL_SKIN = slotGlslSkin()
})
