/**
 * Photoreal skin lighting (the photoreal look, `keyboardLook: 'photoreal'`; dev `?skin=real` forces it alone).
 *
 * The key light is a pair of near-field area emitters per lit key (the key's lit top and a strip at the hit line)
 * instead of Gaussian blobs. Diffuse is the exact polygon form factor (Lambert's edge integral), summed to a VECTOR
 * (`S`, independent of the normal), so any number of normals (the per-channel scattering normals) cost one dot each.
 * Specular is a representative point on the emitter's rectangle with a GGX lobe widened by the emitter's size.
 *
 * The pieces live in `skin/`: `consts.ts` (shared numbers), `tune.ts` (the uniform objects: `skinTune`), `bounce.ts` (the key tops' bounce weights, a CPU mirror
 * of the shader's form factor), `common.ts` (the GLSL declarations and helpers: `REAL_COMMON`), `block.ts` (the lighting block that replaces the legacy
 * one: `realSkinBlock`). This file is the one import point.
 */
/** the photoreal skin shading is on (live binding, `scene/contactShading.ts`) */
export { SKIN_REAL } from '../scene/contactShading'
export { SKIN_DETAIL_DEFAULT, skinTune } from './skin/tune'
export { bounceStripWeights } from './skin/bounce'
export { REAL_COMMON } from './skin/common'
export { realSkinBlock } from './skin/block'
