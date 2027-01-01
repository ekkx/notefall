import * as THREE from 'three'
import { LINE_Z } from '../scene/footLine'
import { fingerRadius } from './handDims'
import type { HandPoses } from './types'

/**
 * The fingers as the low board behind the keys mirrors them (scene/KeysEnd.tsx). Nobody looks up into it, so nothing that lies higher than it reaches ever shows there: of a hand that is what stands on the
 * keys, the last two bones of each finger, and as rods they are the fingers that are drawn.
 */
const MOST = 20
export const tipsU = {
  /** two to a bone: its ends, w = how thick it is there */
  uTips: { value: Array.from({ length: 2 * MOST }, () => new THREE.Vector4()) },
  uTipsN: { value: 0 },
}
export const TIPS_MOST = MOST

/** Takes over the hands that are drawn next. */
export function setTips(poses: HandPoses): void {
  let n = 0
  for (const p of [poses.L, poses.R]) {
    if (!p || (p.there ?? 1) < 0.5) continue
    p.fingers.forEach((joints, f) => {
      for (let k = 1; k < 3; k++) {
        const ends = [joints[k], joints[k + 1]], thick = [k / 3, (k + 1) / 3].map((u) => fingerRadius(f, u))
        if (Math.min(ends[0][2] - thick[0], ends[1][2] - thick[1]) > LINE_Z) continue
        ends.forEach(([x, y, z], i) => tipsU.uTips.value[2 * n + i].set(x, y, z, thick[i]))
        n++
      }
    })
  }
  tipsU.uTipsN.value = n
}
