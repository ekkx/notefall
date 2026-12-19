// A plain band, procedural geometry: a flat inner face against the skin, a rounded outer profile, built in the first phalanx bone's own
// rest frame from the section of the skin there (rig.ts), so it sits just outside the skin at every angle and the posed bone matrix
// carries it (position, orientation and the same cross-section scale the skin takes).
import * as THREE from 'three'
import { measureSection, type HandRig } from './rig'
import type { RingConfig } from './state'

const FINGER_NAMES = ['Thumb', 'Index', 'Middle', 'Ring', 'Little']
/** Gap between the skin's outermost vertex and the band's inner face, mm (the skin is faceted: the band must not cut into a facet). */
const CLEARANCE_MM = 0.05
/** Round shoulders of the outer profile: the band's edge stays this thick (mm) before it turns to the flat inner face. */
const EDGE_MM = 0.3
const SEGMENTS = 96
const PROFILE = 16

export type RingBuild = { geometry: THREE.BufferGeometry; bone: THREE.Bone; skinned: THREE.SkinnedMesh; radiusMm: number }

export function buildRing(rig: HandRig, cfg: RingConfig): RingBuild | null {
  const name = (seg: string) => `${FINGER_NAMES[cfg.finger - 1]}_${seg}_${rig.hand}`
  const bone = rig.boneIndex(name('Proximal'))
  const next = rig.boneIndex(name(cfg.finger === 1 ? 'Distal' : 'Intermediate'))
  if (bone < 0 || next < 0) return null
  const sec = measureSection(rig.mesh, bone, next, cfg.along)
  if (!sec) return null
  const mm = 0.01 / rig.scale // model units per mm (1 mm = 0.01 wu)
  const w = cfg.widthMm * mm, t = cfg.thicknessMm * mm, e = EDGE_MM * mm, clear = CLEARANCE_MM * mm
  // profile (axial, radial) around the closed loop: inner face first, then up the one shoulder, over the top, down the other
  const prof: [number, number][] = []
  prof.push([-w / 2, 0], [-w / 2, e])
  const K = PROFILE
  for (let k = 1; k < K; k++) {
    const u = -1 + (2 * k) / K // -1..1 across the width
    prof.push([(u * w) / 2, e + (t - e) * Math.pow(1 - Math.pow(Math.abs(u), 4), 0.25)])
  }
  prof.push([w / 2, e], [w / 2, 0])
  const P = prof.length
  const pos = new Float32Array(SEGMENTS * P * 3)
  const o = new THREE.Vector3()
  const c = new THREE.Vector3().addScaledVector(sec.axis, sec.at).addScaledVector(sec.e1, sec.centre.x).addScaledVector(sec.e2, sec.centre.y)
  for (let j = 0; j < SEGMENTS; j++) {
    const phi = (j / SEGMENTS) * Math.PI * 2
    const f = (phi / (Math.PI * 2)) * sec.radius.length
    const b0 = Math.floor(f) % sec.radius.length, b1 = (b0 + 1) % sec.radius.length, u = f - Math.floor(f)
    const rho = sec.radius[b0] * (1 - u) + sec.radius[b1] * u + clear
    const cp = Math.cos(phi), sp = Math.sin(phi)
    for (let i = 0; i < P; i++) {
      const [a, r] = prof[i]
      o.copy(c).addScaledVector(sec.axis, a).addScaledVector(sec.e1, cp * (rho + r)).addScaledVector(sec.e2, sp * (rho + r))
      pos.set([o.x, o.y, o.z], (j * P + i) * 3)
    }
  }
  const idx: number[] = []
  for (let j = 0; j < SEGMENTS; j++) {
    const j2 = (j + 1) % SEGMENTS
    for (let i = 0; i < P; i++) {
      const i2 = (i + 1) % P
      const a = j * P + i, b = j2 * P + i, d = j * P + i2, f2 = j2 * P + i2
      idx.push(a, b, d, b, f2, d)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  // outward = away from the bone's axis on the top of the profile; flip the winding when the frame came out mirrored
  const nrm = g.getAttribute('normal') as THREE.BufferAttribute
  const top = Math.floor(P / 2), pi = top
  const p0 = new THREE.Vector3().fromArray(pos, pi * 3)
  const n0 = new THREE.Vector3().fromBufferAttribute(nrm, pi)
  if (n0.dot(p0.clone().sub(c)) < 0) {
    for (let k = 0; k < idx.length; k += 3) { const x = idx[k + 1]; idx[k + 1] = idx[k + 2]; idx[k + 2] = x }
    g.setIndex(idx)
    g.computeVertexNormals()
  }
  g.computeBoundingSphere()
  const mean = sec.radius.reduce((s, x) => s + x, 0) / sec.radius.length
  return { geometry: g, bone: rig.mesh.skeleton.bones[bone], skinned: rig.mesh, radiusMm: mean / mm }
}
