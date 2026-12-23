import * as THREE from 'three'

/**
 * The one reference every pixel-measured effect is stated at, so that a picture looks the same, only scaled, in any window, at any
 * pixel ratio and in an export: a picture 1626 px high (a 2890 x 1626 drawing buffer at 16:9; other shapes use the same height).
 * Effects that are measured in world units need nothing here.
 */
export const REFERENCE_PICTURE_HEIGHT = 1626

/** The reference picture of the given picture's shape, px. */
export function referenceSize(width: number, height: number): { width: number; height: number } {
  const aspect = width > 0 && height > 0 ? width / height : 16 / 9
  return { width: Math.max(1, Math.round(REFERENCE_PICTURE_HEIGHT * aspect)), height: REFERENCE_PICTURE_HEIGHT }
}

/** How many pixels of a picture `height` px high make one reference pixel (1 at the reference). */
export const pictureScale = (height: number): number => Math.max(1, height) / REFERENCE_PICTURE_HEIGHT

/**
 * What a mip LOD bias has to be raised by (negative = lowered) in a picture `height` px high to read the same mip level as at the
 * reference: add it to a bias used as a blur control and floor the sum at 0, so a small picture never goes below its own mip level.
 */
export const lodShift = (height: number): number => Math.log2(pictureScale(height))

/** A render target that stands for a picture of its own height (not the drawing buffer's), for `pictureHeight`. */
export type PictureTarget = { nfPictureHeight?: number }

const size = new THREE.Vector2()

/**
 * The height in px of the picture being drawn now: a target's own `nfPictureHeight` when it is a picture of its own (the Bloom's
 * source, the filmed layer), else the drawing buffer's (auxiliary targets such as rays or the floor reflection follow it).
 */
export function pictureHeight(renderer: Pick<THREE.WebGLRenderer, 'getRenderTarget' | 'getDrawingBufferSize'>): number {
  const target = renderer.getRenderTarget() as PictureTarget | null
  return target?.nfPictureHeight ?? renderer.getDrawingBufferSize(size).y
}

/**
 * The occlusion blur's reach in texels of its target `rows` high, and its taps on each side: 5 texels at the reference picture
 * with the occlusion at half size (`referenceSize.ts`), so the same part of the picture at any size. The taps are bounded.
 */
export function aoBlur(rows: number): { radius: number; taps: number } {
  const radius = 5 * pictureScale(rows * 2)
  return { radius, taps: Math.min(16, Math.max(2, Math.round(radius))) }
}
