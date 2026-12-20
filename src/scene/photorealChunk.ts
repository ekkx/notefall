/**
 * The entry of the photoreal chunk: everything only the photoreal look needs (its shader sources, passes, the camera finish, the look's numbers, the
 * preview-quality measurement) is reachable from here and from nowhere else in the main bundle, so Vite emits it as one lazily loaded chunk.
 * `photorealHost.ts` is the main bundle's side: it loads this module and hands what the standard code paths need back to them.
 * Add a module here when the photoreal look starts using it; never import one of these files from code that runs in the standard look.
 */
export * as contactGlsl from './contactGlsl'
export * as keyAreaLight from '../keyboard/keyAreaLight'
export * as keyVisBake from '../keyboard/keyVisBake'
export * as skinReal from '../hands/skinReal'
export * as cameraLook from './cameraLook'
export * as filmedLayer from './filmedLayer'
export * as filmedMask from './filmedMask'
export * as photoLook from './photoLook'
export * as previewQualityDevice from './previewQualityDevice'
export { ContactPasses } from './ContactPasses'
export { SkinSss } from './SkinSss'
export { PhotoWarmup, holdFirstFrames } from './PhotoWarmup'
export { PreviewRatioController } from './PreviewRatioController'
export { LightSourceOverlay } from './LightSourceOverlay'
