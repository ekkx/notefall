import * as THREE from 'three'

/**
 * What the alpha of the composer's picture says: how far a place takes part in the glow (`bloomSource.tsx`). Nothing else reads it, and nothing else may be put into it.
 *
 *   1             light, as everything is drawn: it glows by its brightness.
 *   1 - m         a surface in a lit room (`GlowMarks.tsx`): it has to be brighter by m before it glows, because it is only bright.
 *   1 + OWN_GLOW  light that brings its glow itself (the hit line, but from straight above): none is made of it. What glows round about it goes over everything, and the line's would lie over the keys.
 *
 * How much the lower part of the scale counts is the room's to say (`room.noGlow`): on the dark stage it does not.
 *
 * What a layer has to do: one that covers what is behind it brings its own 1 (normal blending does), one that only adds light leaves the alpha as it finds it (`ADDED_LIGHT`), and
 * whatever copies the picture on its way to the glow keeps it (`hands/motionBlur.ts`).
 */
export const OWN_GLOW = 8

/** So much more brightness is asked of a place before it glows, at most: more than anything has that is no light. */
const MOST_ASKED = 2

/** For the glow's pre-filter: how much more brightness a place has to have. */
export const askedMore = (alpha: number): number => Math.min(Math.max(1 - alpha, 0), MOST_ASKED)
/** And the share of its light that glows. (It is still all of it where a surface in a lit room is under light that is only half there.) */
export const mayGlow = (alpha: number): number => 1 - Math.min(Math.max((alpha - 1) / (OWN_GLOW / 2), 0), 1)
export const GLOW_ALPHA_GLSL = /* glsl */ `
float nfAskedMore(float alpha) { return clamp(1.0 - alpha, 0.0, ${MOST_ASKED.toFixed(1)}); }
float nfMayGlow(float alpha) { return 1.0 - clamp((alpha - 1.0) / ${(OWN_GLOW / 2).toFixed(1)}, 0.0, 1.0); }
`

/** Blending for a layer that adds light. (three's own `AdditiveBlending` adds to the alpha too.) */
export const ADDED_LIGHT = {
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
} as const
