// Finds the skinned hands under a root and answers what an accessory needs to sit on one of their bones: the bone, the frame it
// is skinned in, the model's scale, and the cross-section of the skin around a bone (worked out from the mesh).
import * as THREE from 'three'
import type { Hand } from '../types'

/** The runtime's default hand scale (meshHand.ts `HAND_LEN`): wu from wrist to middle fingertip. */
const HAND_LEN = 1.78 * 0.92

export type HandRig = {
  hand: Hand
  mesh: THREE.SkinnedMesh
  /** where accessories go (the hand's own group: it follows the hand's visibility and the root's transform) */
  parent: THREE.Object3D
  /** wu per model unit at a bone scale of 1 (the posed bones are `scale` x their own thickness factor) */
  scale: number
  boneIndex: (name: string) => number
}

/** The hands whose model has finished loading (the geometry was reshaped; `aWrist` is the last thing that load adds to it). */
export function findHandRigs(root: THREE.Object3D): HandRig[] {
  const out: HandRig[] = []
  const seen = new Set<THREE.Skeleton>()
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh
    if (!m.isSkinnedMesh || !m.skeleton || seen.has(m.skeleton) || !m.geometry.getAttribute('aWrist')) return
    seen.add(m.skeleton)
    const names = m.skeleton.bones.map((b) => b.name)
    const hand: Hand | null = names.some((n) => n.endsWith('_R')) ? 'R' : names.some((n) => n.endsWith('_L')) ? 'L' : null
    if (!hand || !m.parent) return
    const idx = (n: string) => names.indexOf(n)
    const rest = (i: number) => new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().copy(m.skeleton.boneInverses[i]).invert())
    const iw = idx('Wrist_' + hand), it = idx('Middle_Tip_' + hand)
    if (iw < 0 || it < 0) return
    out.push({ hand, mesh: m, parent: m.parent, scale: HAND_LEN / rest(it).distanceTo(rest(iw)), boneIndex: idx })
  })
  return out
}

/** The skin's cross-section around a bone, in the bone's own rest frame (bind pose, model units). */
export type Section = {
  /** unit axis of the bone (toward its next joint) in the bone's frame, and two unit vectors across it */
  axis: THREE.Vector3
  e1: THREE.Vector3
  e2: THREE.Vector3
  /** where along the axis (model units from the bone's joint) the section is taken */
  at: number
  boneLength: number
  /** centre of the section across the axis, in (e1, e2) */
  centre: THREE.Vector2
  /** the outermost skin radius around the centre per angle bin (N bins, angle 0 = e1, toward e2), model units */
  radius: Float32Array
  samples: number
}

const BINS = 96
/** A vertex counts as the bone's own skin when at least this much of its weight is on the bone (web / knuckle blends belong to the neighbours). */
const OWN_WEIGHT = 0.6

/**
 * Measures the skin around the bone `bone` (index) whose next joint is `next`, `along` (0..1) of the way to it, in the bone's own rest
 * frame (so the posed skin is the same section scaled by the bone's matrix, and a ring built on it follows every pose and every thickness
 * the skin takes). The section is the EXACT cut of the bind-pose surface by the plane perpendicular to the bone there: every triangle whose
 * three vertices are mostly this bone's own skin is intersected with the plane (no slab, so the finger's taper adds nothing), and the
 * snug radius per angle is the convex hull of those cut points seen from its centroid (a ring cannot dip into a concave bit and never
 * bridges more than the hull does).
 */
export function measureSection(mesh: THREE.SkinnedMesh, bone: number, next: number, along: number): Section | null {
  const sk = mesh.skeleton
  const inv = sk.boneInverses[bone]
  const nextBind = new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().copy(sk.boneInverses[next]).invert())
  const nextLocal = nextBind.applyMatrix4(inv)
  const len = nextLocal.length()
  if (len < 1e-6) return null
  const axis = nextLocal.clone().multiplyScalar(1 / len)
  const helper = Math.abs(axis.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)
  const e1 = helper.clone().addScaledVector(axis, -helper.dot(axis)).normalize()
  const e2 = new THREE.Vector3().crossVectors(axis, e1)
  const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute
  const si = mesh.geometry.getAttribute('skinIndex') as THREE.BufferAttribute
  const sw = mesh.geometry.getAttribute('skinWeight') as THREE.BufferAttribute
  const index = mesh.geometry.getIndex()
  if (!index) return null
  const at = along * len
  const n = pos.count
  // per vertex: own-skin flag and (axial, e1, e2) in the bone's frame
  const own = new Uint8Array(n)
  const q = new Float32Array(n * 3)
  const v = new THREE.Vector3()
  for (let i = 0; i < n; i++) {
    let w = 0
    for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === bone) w += sw.getComponent(i, k)
    if (w < OWN_WEIGHT) continue
    own[i] = 1
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.bindMatrix).applyMatrix4(inv)
    q[i * 3] = v.dot(axis) - at
    q[i * 3 + 1] = v.dot(e1)
    q[i * 3 + 2] = v.dot(e2)
  }
  const pts: [number, number][] = []
  const ia = index.array
  for (let t = 0; t < ia.length; t += 3) {
    const a = ia[t], b = ia[t + 1], c = ia[t + 2]
    if (!own[a] || !own[b] || !own[c]) continue
    const tri = [a, b, c]
    for (let k = 0; k < 3; k++) {
      const p = tri[k], r = tri[(k + 1) % 3]
      const dp = q[p * 3], dr = q[r * 3]
      if ((dp < 0) === (dr < 0)) continue
      const u = dp / (dp - dr)
      pts.push([q[p * 3 + 1] + u * (q[r * 3 + 1] - q[p * 3 + 1]), q[p * 3 + 2] + u * (q[r * 3 + 2] - q[p * 3 + 2])])
    }
  }
  if (pts.length < 12) return null
  // convex hull (monotone chain)
  pts.sort((m, o) => m[0] - o[0] || m[1] - o[1])
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower: [number, number][] = []
  for (const p of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p) }
  const upper: [number, number][] = []
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p) }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1))
  if (hull.length < 3) return null
  // area centroid
  let A = 0, cx = 0, cy = 0
  for (let i = 0; i < hull.length; i++) {
    const [x0, y0] = hull[i], [x1, y1] = hull[(i + 1) % hull.length]
    const f = x0 * y1 - x1 * y0
    A += f; cx += (x0 + x1) * f; cy += (y0 + y1) * f
  }
  if (Math.abs(A) < 1e-12) return null
  const centre = new THREE.Vector2(cx / (3 * A), cy / (3 * A))
  // ray from the centroid to the hull edge, per angle bin
  const r = new Float32Array(BINS)
  for (let b = 0; b < BINS; b++) {
    const ang = (b / BINS) * Math.PI * 2, dx = Math.cos(ang), dy = Math.sin(ang)
    let best = 0
    for (let i = 0; i < hull.length; i++) {
      const [x0, y0] = hull[i], [x1, y1] = hull[(i + 1) % hull.length]
      const ex = x1 - x0, ey = y1 - y0
      const den = dx * ey - dy * ex
      if (Math.abs(den) < 1e-12) continue
      const t = ((x0 - centre.x) * ey - (y0 - centre.y) * ex) / den
      const s = ((x0 - centre.x) * dy - (y0 - centre.y) * dx) / den
      if (t > 0 && s >= -1e-6 && s <= 1 + 1e-6) best = Math.max(best, t)
    }
    r[b] = best
  }
  if (r.some((x) => x <= 0)) return null
  return { axis, e1, e2, at, boneLength: len, centre, radius: r, samples: pts.length }
}
