import * as THREE from 'three'
import { KEYBOARD_Y } from '../keyboard/layout'

/**
 * A hand falls into shadow as it leaves the lit keyboard: per fragment, from its world position alone (so the fingers still over the keys stay lit
 * while the wrist side that has gone down is dark, and live and export draw the same). Two distances, each a smoothstep from "no effect" to "full":
 * how far the point is below the key-top plane (z < 0), and how far it is back from the keys' front edge toward the player (y < KEYBOARD_Y).
 * The product multiplies the light the skin receives (everything but the albedo), down to `floor`. White-key widths are 0.235 wu.
 */
export interface DepthLightTuning {
  /** 0 = off, 1 = the full drop to `floor` */
  strength: number
  /** below the key-top plane (wu): the darkening starts / is complete */
  dropStart: number
  dropFull: number
  /** back from the keys' front edge toward the player (wu) */
  backStart: number
  backFull: number
  /** the share of the light left at full depth */
  floor: number
}

// The back ramp starts at the keys' front edge and is complete 1.5 wu toward the player, so the side of a hand nearest the player is a little darker
// also while it plays (a wrist sits up to about 1.05 wu back) and a hand leaving through the picture's bottom edge has gone most of the way to dark;
// the drop below the key tops starts 0.2 wu down, clear of anything a hand does while playing.
export const DEFAULT_DEPTH_LIGHT: DepthLightTuning = { strength: 1, dropStart: 0.2, dropFull: 1.2, backStart: 0, backFull: 1.5, floor: 0.04 }

export const depthLightTuning: DepthLightTuning = { ...DEFAULT_DEPTH_LIGHT }

/** uDepthA = (dropStart, dropFull, backStart, backFull), uDepthB = (strength, floor) */
export const depthLightU = { uDepthA: { value: new THREE.Vector4() }, uDepthB: { value: new THREE.Vector4() } }

export function applyDepthLight(t: DepthLightTuning = depthLightTuning): void {
  depthLightU.uDepthA.value.set(t.dropStart, Math.max(t.dropFull, t.dropStart + 1e-4), t.backStart, Math.max(t.backFull, t.backStart + 1e-4))
  depthLightU.uDepthB.value.set(t.strength, t.floor, 0, 0)
}
applyDepthLight()

export const DEPTH_LIGHT_GLSL = `
uniform vec4 uDepthA;
uniform vec4 uDepthB;
float nfDepthK(vec3 wp) {
  float kBelow = smoothstep(uDepthA.x, uDepthA.y, -wp.z);
  float kBack = smoothstep(uDepthA.z, uDepthA.w, ${KEYBOARD_Y.toFixed(3)} - wp.y);
  float kAway = 1.0 - (1.0 - kBelow) * (1.0 - kBack);
  return 1.0 - uDepthB.x * (1.0 - uDepthB.y) * kAway;
}`

if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__nfDepthLight = { tuning: depthLightTuning, apply: applyDepthLight, uniforms: depthLightU }
