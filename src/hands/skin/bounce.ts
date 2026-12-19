import type * as THREE from 'three'
import { WHITE_KEY_LENGTH, NOTE_HIT_Y } from '../../keyboard/layout'

// ---- the key-top strips' sheet weights, worked out once per frame (the shader's `nfSheetVis(kc, ...)` for a strip centre kc under the sheet: the strip sits at
// the lit key's own x, so the result does not depend on which key is lit, only on the sheet's and the fallboard's uniforms)
type V3 = [number, number, number]
const vsub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const vnorm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l] }
const vdot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const vcross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
function edgeS(u: V3, w: V3): V3 {
  const c = vcross(u, w), l = Math.hypot(c[0], c[1], c[2])
  if (!(l > 1e-6)) return [0, 0, 0]
  const a = Math.acos(Math.max(-1, Math.min(1, vdot(u, w)))) / l
  return [c[0] * a, c[1] * a, c[2] * a]
}
function rectS(p: V3, c: V3, ex: V3, ey: V3): V3 {
  const corner = (sx: number, sy: number): V3 => vnorm([c[0] + sx * ex[0] + sy * ey[0] - p[0], c[1] + sx * ex[1] + sy * ey[1] - p[1], c[2] + sx * ex[2] + sy * ey[2] - p[2]])
  const v0 = corner(-1, -1), v1 = corner(1, -1), v2 = corner(1, 1), v3 = corner(-1, 1)
  const e = [edgeS(v0, v1), edgeS(v1, v2), edgeS(v2, v3), edgeS(v3, v0)]
  let s: V3 = [0, 0, 0]
  for (const x of e) s = [s[0] + x[0], s[1] + x[1], s[2] + x[2]]
  s = [s[0] * 0.15915494, s[1] * 0.15915494, s[2] * 0.15915494]
  return vdot(s, vnorm(vsub(c, p))) < 0 ? [-s[0], -s[1], -s[2]] : s
}
/** weights (0.9 x ff) of the three key-top strips, from the sheet (uWall = offset, height, half width; uWallB = bottom) and the fallboard (uCase = on, height, edge y) */
export function bounceStripWeights(wall: THREE.Vector4, wallB: number, cs: THREE.Vector4, out: THREE.Vector3): void {
  const y0 = NOTE_HIT_Y + wall.x, hw = wall.z
  const part = (p: V3, z1: number, z2: number): number => (z2 - z1 < 1e-5 ? 0 : rectS(p, [0, y0, 0.5 * (z1 + z2)], [hw, 0, 0], [0, 0, 0.5 * (z2 - z1)])[2])
  const v = [0, 0, 0]
  for (let i = 0; i < 3; i++) {
    const p: V3 = [0, NOTE_HIT_Y - (i + 0.5) * (WHITE_KEY_LENGTH / 3), 0]
    let lo = 1, hi = -1
    if (cs.x >= 0.5 && p[1] < y0) {
      const tau = Math.max((cs.z - p[1]) / Math.max(y0 - p[1], 1e-4), 1e-4)
      const zg = p[2] + (cs.y - p[2]) / tau
      if (p[2] > cs.y) { lo = zg; hi = cs.y } else { lo = cs.y; hi = zg }
    }
    const za = wallB, zb = wallB + wall.y
    const sv = hi <= lo ? part(p, za, zb) : part(p, za, Math.min(zb, lo)) + part(p, Math.max(za, hi), zb)
    v[i] = 0.9 * Math.max(sv, 0)
  }
  out.set(v[0], v[1], v[2])
}
