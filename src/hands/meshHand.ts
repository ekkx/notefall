// Skinned-mesh hands (a hand-only model, wrist to fingertips): the rig's bones are driven straight from the
// HandPose joints. Bones live OUTSIDE the scene graph and we write each bone.matrixWorld ourselves:
//   position = our joint, orientation = rest orientation swung so the bone axis points at our next joint (twist from the
//   hand's lateral axis, so fingers keep their hinge plane), scale = model scale with the bone axis stretched to OUR
//   segment length. So the pose skeleton is the truth for contact; the mesh is just skinned onto it.
// Nothing is allocated per frame. A procedural forearm tube (same skin material) hides the model's open wrist.

import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { flashLights } from '../keyboard/flashLights'
import { patchFilmGrain } from '../scene/cameraLook'
import { KEYBOARD_Y } from '../keyboard/layout'
import { perf } from '../scene/perfFlags'
import { BLACK_KEY_COUNT, BLACK_KEY_BOUNDS } from '../keyboard/whiteKeyShader'
import { SLOT_GLSL_SKIN, slotU } from '../keyboard/slotUniforms'
import { FLASHSRC_FIT, FIT_LIGHT_GLSL, fitUniforms } from '../keyboard/keyAreaLight'
import { devHandModel, devHandSkeleton } from '../dev/mode'
import { FINGER_R, TIP_TAPER, fingerRadius } from './handDims'
import { SKIN_CONTACT, REAL, contactUniforms, keySceneK, keyGrade } from '../scene/contactShading'
import { depthLightU, DEPTH_LIGHT_GLSL } from './depthLight'
import { SKIN_REAL, REAL_COMMON, realSkinBlock, skinTune } from './skinReal'
import type { Hand, HandPose, HandPoses, Vec3 } from './types'

/** The hand-only models. Content-hashed, immutable, hosted on the sample CDN
 *  under `hands/`. `VITE_HANDS_MODEL_URL` (a base URL ending in `/`) overrides; `npm run dev` goes through
 *  Vite's `/samples-cdn` proxy (see motion.ts). */
const MODEL_FILES = { L: 'hand-l.7c232731b9.glb', R: 'hand-r.eefc4945fe.glb' } as const
const MODEL_BASE =
  (import.meta.env.VITE_HANDS_MODEL_URL as string | undefined) ??
  (import.meta.env.DEV ? '/samples-cdn/hands/' : 'https://samples.notefall.app/hands/')
/** Dev only (`?dev=1&handModel=…`, constant null in production): `local` loads the local copy under `_local/hand-model/` instead of the
 *  CDN, `local-arm` the variant with the skinned forearm. */
const DEV_MODEL = import.meta.env.DEV ? devHandModel() : null
/** The variant with the skinned forearm (Elbow / Forearm0 / Forearm1 bones driven from the pose's elbow). */
const ARM = DEV_MODEL === 'local-arm'
/** Dev only: draw the pose skeleton over the mesh (`?handSkel=1`). */
const SKEL = import.meta.env.DEV && devHandSkeleton()
/** The runtime's default hand scale (0.92 x 178 mm): its skeleton has the model's own bone lengths, so no bone is stretched. */
const HAND_LEN = 1.78 * 0.92 // wu
export const FINGER_THICK = 1.12
const TH_MIN = 0.92, TH_MAX = 1.12
/** Share of linear-blend skinning's volume loss at a bend (1/cos(theta/2) - 1) that is given back as extra cross-section. */
const BEND_BULGE = 0.7
/** The hand turns clear toward the model's cut at the wrist over this much of it (model units, ~mm / 870). */
const WRIST_FADE = 0.024
/** How deep the hollow at the model's wrist end goes (model units). */
const WRIST_HOLLOW = 0.016
/** Mesh v2 wrist flare / palm remap (reshape of wrist + metacarpal verts). Off: judged odd without the forearm. */
const PALM_REMAP = false
/** Target anthropometry in mm along the hand axis Y (0 = wrist joint, + = toward the fingers). Wrist breadth 59.1 mm
 *  (Rogers 2008, via skeleton.ts); wrist depth ~38 mm and a palm ~28 mm thick at the knuckles (adult hand-surgery /
 *  ANSUR-style means, ESTIMATE). The forearm widens to ~72 x 54 mm near the elbow (ANSUR forearm breadth ~ 70 mm). */
const PALM_W_TARGET: [number, number][] = [[-6, 58], [14, 60], [40, 68], [85, 78], [100, 76]]
const PALM_D_TARGET: [number, number][] = [[-6, 38], [14, 36], [40, 31], [85, 27], [100, 26]]
const interp = (t: [number, number][], y: number) => {
  if (y <= t[0][0]) return t[0][1]
  for (let i = 1; i < t.length; i++) if (y <= t[i][0]) { const u = (y - t[i - 1][0]) / (t[i][0] - t[i - 1][0]); return t[i - 1][1] + u * (t[i][1] - t[i - 1][1]) }
  return t[t.length - 1][1]
}
const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Little']
const SEGS4 = ['Metacarpal', 'Proximal', 'Distal', 'Tip']
const SEGS5 = ['Metacarpal', 'Proximal', 'Intermediate', 'Distal', 'Tip']

type Entry = {
  bone: THREE.Bone
  kind: 'wrist' | 'palm' | 'chain'
  f: number
  /** index into pose.bases (-1 = use fingers[f][ci]) / chain index */
  base: boolean
  ci: number
  next: number // entry index of the next joint (-1 = tip)
  prev: number // previous entry in the chain (for tips)
  restPos: THREE.Vector3
  restQ: THREE.Quaternion
  restBasisT: THREE.Matrix4
  restLen: number
  axisL: THREE.Vector3 // bone axis in the bone's own rest frame
  ibm: THREE.Matrix4
  /** cross-section scale perpendicular to the bone axis (target radius / measured radius) */
  th: number
  /** th before the per-frame bend-volume compensation */
  thBase: number
  /** (distal bones only) rest distance from this joint to the mesh's pad extremity along the bone axis, model units */
  padRest: number
}
type ArmBone = { bone: THREE.Bone; role: 0 | 1 | 2; restQ: THREE.Quaternion; restBasisT: THREE.Matrix4; axisL: THREE.Vector3; restLen: number; w: number }
type TipProbe = { f: number; e: number; vertex: number; bind: THREE.Vector3; palmar: boolean }

export type TipStats = {
  enabled: boolean
  /** counts + sums over pressed fingers (press > 0.5) */
  n: number
  axisErrSum: number; axisErrMax: number // mesh extremity vs pose tip + dir * r
  palmErrSum: number; palmErrMax: number // mesh palmar-most tip vertex vs pose tip - dorsal * r
  boneErrMax: number
  /** signed: mesh extremity along the finger axis minus capsule end (+ = protrudes) */
  axisSigned: number; nAxis: number
  /** signed: lowest mesh tip vertex z minus (pose tip z - r) (+ = hovers above the contact level, - = sinks) */
  zSigned: number; zMin: number; zMax: number
}

const tmpV = new THREE.Vector3()
const tmpV2 = new THREE.Vector3()
const tmpM = new THREE.Matrix4()
const tmpM2 = new THREE.Matrix4()
const tmpQ = new THREE.Quaternion()
const tmpS = new THREE.Vector3()
const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3(), tmpC = new THREE.Vector3(), tmpD = new THREE.Vector3(), tmpE = new THREE.Vector3(), tmpF = new THREE.Vector3()

/** Right-handed (a, l', a x l') frame: l' = l with its component along a removed. */
function frameMatrix(out: THREE.Matrix4, a: THREE.Vector3, l: THREE.Vector3, alt: THREE.Vector3) {
  tmpV.copy(l).addScaledVector(a, -a.dot(l))
  if (tmpV.lengthSq() < 1e-6) tmpV.copy(alt).addScaledVector(a, -a.dot(alt))
  tmpV.normalize()
  tmpV2.crossVectors(a, tmpV)
  out.makeBasis(a, tmpV, tmpV2)
}

class MeshHand {
  hand: Hand
  sgn: number
  group = new THREE.Group()
  mesh!: THREE.SkinnedMesh
  entries: Entry[] = []
  s = 1
  // rest hand frame (ex ulnar, ey distal, ez dorsal)
  restFrameT = new THREE.Matrix4()
  restEx = new THREE.Vector3()
  restEz = new THREE.Vector3()
  wristRest = new THREE.Vector3()
  // forearm
  forearm!: THREE.Mesh
  ringOff = new THREE.Vector3() // wrist-ring centre in the rest hand frame (x ulnar, y distal, z dorsal), model units
  ringA = 0.03
  ringB = 0.02
  probes: TipProbe[] = []
  /** prototype forearm bones (Elbow, Forearm0, Forearm1), only with the arm model */
  arm: ArmBone[] = []
  ready = false
  // per-frame scratch
  P: THREE.Vector3[] = []
  A: THREE.Vector3[] = []
  K: number[] = []
  ex = new THREE.Vector3()
  ey = new THREE.Vector3()
  ez = new THREE.Vector3()
  fr = new THREE.Matrix4()
  b1 = new THREE.Matrix4()
  delta = new THREE.Matrix4()
  /** how far the distal bone is stretched so the mesh pad reaches our capsule end (wu): measured per model at load */
  /** per-finger twist reference (see step) */
  latRef = [0, 1, 2, 3, 4].map(() => new THREE.Vector3())
  thumbL = new THREE.Vector3()

  constructor(hand: Hand, mat: THREE.Material, endMats: THREE.Material[], parent: THREE.Object3D, rangeX?: THREE.Vector2, zpreMat?: THREE.Material) {
    this.hand = hand
    this.rangeX = rangeX
    this.sgn = hand === 'R' ? 1 : -1
    this.group.visible = false
    parent.add(this.group)
    this.mat = mat
    this.endMats = endMats
    this.zpreMat = zpreMat
  }
  mat: THREE.Material
  /** depth-only twin of the skin (same discards, no lighting), drawn first so the lit skin is shaded once per pixel (dev switch `__nfPerf.zpre`) */
  zpreMat?: THREE.Material
  zpre?: THREE.SkinnedMesh
  endMats: THREE.Material[]
  /** x range of this hand's bones (world, plus the finger's thickness): read by the skin shader to skip the lit keys it cannot reach (set before each draw) */
  rangeX?: THREE.Vector2
  private refreshRange = () => {
    const r = this.rangeX
    if (!r || !this.mesh) return
    let lo = Infinity, hi = -Infinity
    for (const b of this.mesh.skeleton.bones) { const x = b.matrixWorld.elements[12]; if (x < lo) lo = x; if (x > hi) hi = x }
    r.set(lo - 0.15, hi + 0.15)
  }

  async load() {
    const url = DEV_MODEL ? `/_local/hand-model/${ARM ? 'arm' : 'hand'}-${this.hand.toLowerCase()}.glb` : MODEL_BASE + MODEL_FILES[this.hand]
    const g = await new GLTFLoader().loadAsync(url)
    let mesh: THREE.SkinnedMesh | null = null
    g.scene.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh })
    if (!mesh) throw new Error('no skinned mesh')
    this.mesh = mesh
    const m = this.mesh
    // the glb carries baked base colour / roughness (G) / normal maps: put them on our skin materials
    const gm = m.material as THREE.MeshStandardMaterial
    for (const mt of [this.mat, ...this.endMats, ...(this.zpreMat ? [this.zpreMat] : [])] as THREE.MeshPhysicalMaterial[]) {
      mt.map = gm.map; mt.normalMap = gm.normalMap; mt.roughnessMap = gm.roughnessMap
      mt.roughness = 1
      mt.needsUpdate = true
    }
    m.removeFromParent()
    m.material = this.mat
    m.frustumCulled = false
    m.castShadow = true
    m.receiveShadow = true
    m.renderOrder = 5
    m.raycast = () => {}
    m.matrixAutoUpdate = false
    m.matrix.identity()
    this.group.add(m)
    m.onBeforeRender = this.refreshRange
    const bones = m.skeleton.bones
    const ibm = m.skeleton.boneInverses
    const sfx = '_' + this.hand
    const byName = new Map<string, number>()
    bones.forEach((b, i) => byName.set(b.name, i))
    const rest = ibm.map((x) => new THREE.Matrix4().copy(x).invert())
    const posOf = (i: number) => new THREE.Vector3().setFromMatrixPosition(rest[i])
    const quatOf = (i: number) => new THREE.Quaternion().setFromRotationMatrix(rest[i])

    const mk = (i: number, kind: Entry['kind'], f: number, ci: number, base: boolean): Entry => ({
      bone: bones[i], kind, f, ci, base, next: -1, prev: -1, restPos: posOf(i), restQ: quatOf(i), restBasisT: new THREE.Matrix4(),
      restLen: 0, axisL: new THREE.Vector3(0, 1, 0), ibm: ibm[i], th: FINGER_THICK, thBase: FINGER_THICK, padRest: 0,
    })
    const E = this.entries
    E.push(mk(byName.get('Wrist' + sfx)!, 'wrist', -1, 0, false))
    E.push(mk(byName.get('Palm' + sfx)!, 'palm', -1, 0, false))
    for (let f = 0; f < 5; f++) {
      const segs = f === 0 ? SEGS4 : SEGS5
      let prev = -1
      segs.forEach((sg, k) => {
        const e = mk(byName.get(`${FINGERS[f]}_${sg}${sfx}`)!, 'chain', f, k, k === 0)
        // pose joint: thumb chain [CMC, MCP, IP, tip] <-> [Metacarpal, Proximal, Distal, Tip];
        // others bases[f] <-> Metacarpal, fingers[f][0..3] <-> Proximal, Intermediate, Distal, Tip
        e.ci = f === 0 ? k : k - 1
        e.prev = prev
        if (prev >= 0) E[prev].next = E.length
        prev = E.length
        E.push(e)
      })
    }
    // rest hand frame from rest bones
    const rp = (name: string) => posOf(byName.get(name + sfx)!)
    this.wristRest.copy(rp('Wrist'))
    const idx = rp('Index_Proximal'), lit = rp('Little_Proximal')
    const mean = rp('Index_Proximal').add(rp('Middle_Proximal')).add(rp('Ring_Proximal')).add(rp('Little_Proximal')).multiplyScalar(0.25)
    this.restEx.copy(lit).sub(idx).normalize()
    this.ey.copy(mean).sub(this.wristRest)
    this.ey.addScaledVector(this.restEx, -this.ey.dot(this.restEx)).normalize()
    this.restEz.crossVectors(this.restEx, this.ey).multiplyScalar(this.sgn)
    this.restFrameT.makeBasis(this.restEx, this.ey, this.restEz).transpose()
    // per-bone rest direction, length, basis
    for (const e of E) {
      if (e.kind !== 'chain') continue
      const nx = e.next >= 0 ? E[e.next] : null
      const a = new THREE.Vector3()
      if (nx) a.copy(nx.restPos).sub(e.restPos)
      else a.copy(e.restPos).sub(E[e.prev].restPos)
      e.restLen = nx ? a.length() : E[e.prev].restLen
      a.normalize()
      e.axisL.copy(a).applyQuaternion(tmpQ.copy(e.restQ).invert())
      frameMatrix(tmpM, a, e.f === 0 ? this.restEz : this.restEx, e.f === 0 ? this.restEx : this.restEz)
      e.restBasisT.copy(tmpM).transpose()
    }
    if (ARM) {
      const names = ['Elbow', 'Forearm0', 'Forearm1']
      const heads = names.map((n) => posOf(byName.get(n + sfx)!))
      heads.push(this.wristRest.clone())
      names.forEach((n, r) => {
        const i = byName.get(n + sfx)!
        const a = heads[r + 1].clone().sub(heads[r])
        const restLen = a.length()
        a.normalize()
        const rq = quatOf(i)
        frameMatrix(tmpM, a, this.restEx, this.restEz)
        this.arm.push({ bone: bones[i], role: r as 0 | 1 | 2, restQ: rq, restBasisT: tmpM.clone().transpose(), axisL: a.clone().applyQuaternion(tmpQ.copy(rq).invert()), restLen, w: [0, 0.25, 0.75][r] })
      })
    }
    // E[tip] restLen was read before the previous entry's was set only if order differs; chains are in order so ok.
    const tipOf = E.find((e) => e.f === 2 && e.ci === 3)!
    this.s = HAND_LEN / tipOf.restPos.distanceTo(this.wristRest)
    this.P = E.map(() => new THREE.Vector3())
    this.A = E.map(() => new THREE.Vector3())
    this.K = E.map(() => 1)

    // ---- rest-geometry re-proportioning (bind space; the bones stay where they are) ----
    this.reshape(m, byName, sfx)

    // the end of the wrist, turning clear: the model stops where that starts (`aWrist` > 0), a second mesh draws the rest see-through
    // (its depth first, so only its nearest surface shows). The model's z runs straight to its wrist end, which is a hollow: its
    // inside is clear.
    const wp = m.geometry.attributes.position as THREE.BufferAttribute, wn = m.geometry.attributes.normal as THREE.BufferAttribute
    m.geometry.computeBoundingBox()
    const rim = m.geometry.boundingBox!.max.z
    m.geometry.setAttribute('aWrist', new THREE.BufferAttribute(Float32Array.from({ length: wp.count }, (_, i) => {
      if (ARM) return -2 // the forearm runs on (off the bottom of the picture): no wrist fade, the see-through end meshes draw nothing
      const inward = wp.getX(i) * wn.getX(i) + wp.getY(i) * wn.getY(i) < 0
      return rim - wp.getZ(i) < WRIST_HOLLOW && (inward || wn.getZ(i) > 0.7) ? 2 : 1 - (rim - wp.getZ(i)) / WRIST_FADE
    }), 1))
    for (const [k, mat] of this.endMats.entries()) {
      const end = new THREE.SkinnedMesh(m.geometry, mat)
      end.bind(m.skeleton, m.bindMatrix)
      end.frustumCulled = false
      end.renderOrder = 5 + 0.1 * k
      end.raycast = () => {}
      end.onBeforeRender = this.refreshRange
      end.matrixAutoUpdate = false
      this.group.add(end)
    }
    if (this.zpreMat) {
      const z = new THREE.SkinnedMesh(m.geometry, this.zpreMat)
      z.bind(m.skeleton, m.bindMatrix)
      z.frustumCulled = false
      z.renderOrder = 4.9
      z.raycast = () => {}
      z.matrixAutoUpdate = false
      z.userData.nfZpre = true
      this.group.add(z)
      this.zpre = z
    }

    // wrist opening: the proximal-most vertices (bind space)
    const pos = m.geometry.attributes.position as THREE.BufferAttribute
    const bind = m.bindMatrix
    const n = pos.count
    const bp = new Array<THREE.Vector3>(n)
    let tmin = Infinity, tmax = -Infinity
    for (let i = 0; i < n; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(bind)
      bp[i] = v
      const t = tmpV.copy(v).sub(this.wristRest).dot(this.ey)
      if (t < tmin) tmin = t
      if (t > tmax) tmax = t
    }
    const ringV: THREE.Vector3[] = []
    for (let i = 0; i < n; i++) if (tmpV.copy(bp[i]).sub(this.wristRest).dot(this.ey) < tmin + 0.01 * (tmax - tmin)) ringV.push(bp[i])
    const c = new THREE.Vector3()
    ringV.forEach((v) => c.add(v))
    c.multiplyScalar(1 / ringV.length)
    let a1 = 0, a2 = 0
    for (const v of ringV) { a1 = Math.max(a1, Math.abs(tmpV.copy(v).sub(c).dot(this.restEx))); a2 = Math.max(a2, Math.abs(tmpV.copy(v).sub(c).dot(this.restEz))) }
    this.ringA = a1; this.ringB = a2
    tmpV.copy(c).sub(this.wristRest)
    this.ringOff.set(tmpV.dot(this.restEx), tmpV.dot(this.ey), tmpV.dot(this.restEz))
    // the opening is flared to the target wrist ellipse (58 x 38 mm) centred on our wrist axis
    this.ringA = 29 / (this.s * 100)
    this.ringB = 19 / (this.s * 100)
    // (the stock wrist sits ~5 mm toward the thumb and ~4.5 mm palmar of our joint centre: measured on the skinned mesh)
    this.ringOff.x = -5 / (this.s * 100)
    this.ringOff.z = -4.5 / (this.s * 100)

    // tip probes: skinned vertices used for the tip-error measurement
    const si = m.geometry.attributes.skinIndex as THREE.BufferAttribute
    const sw = m.geometry.attributes.skinWeight as THREE.BufferAttribute
    const tipGap: number[] = []
    for (let f = 0; f < 5; f++) {
      const ei = E.findIndex((e) => e.f === f && e.next === -1 && e.kind === 'chain')
      const e = E[ei]
      const bi = byName.get(e.bone.name)!
      const bj = byName.get(E[e.prev].bone.name)!
      const a = tmpV2.copy(e.restPos).sub(E[e.prev].restPos).normalize().clone()
      let bestA = -Infinity, bestP = -Infinity, ia = -1, ip = -1
      for (let i = 0; i < n; i++) {
        let w = 0
        for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === bi || si.getComponent(i, k) === bj) w += sw.getComponent(i, k)
        if (w < 0.5) continue
        const along = tmpV.copy(bp[i]).sub(e.restPos).dot(a)
        const down = -tmpV.copy(bp[i]).sub(e.restPos).dot(this.restEz)
        if (along > bestA) { bestA = along; ia = i }
        if (down > bestP) { bestP = down; ip = i }
      }
      if (ia >= 0) { this.probes.push({ f, e: ei, vertex: ia, bind: bp[ia], palmar: false });  }
      if (ia >= 0) E[e.prev].padRest = bestA + E[e.prev].restLen
      if (ip >= 0) this.probes.push({ f, e: ei, vertex: ip, bind: bp[ip], palmar: true })
    }

    // (mesh extremity beyond the rest tip joint vs our capsule radius: the stretch that makes the pad meet the capsule end)
    void tipGap

    // forearm: unit tube y in [-1, 0.04] (0 = wrist ring, -1 = elbow), x / z unit ellipse scaled by the profile
    const N = 9, M = 20
    const verts: number[] = [], idxs: number[] = []
    for (let k = 0; k <= N; k++) {
      const t = k / N
      const y = k === 0 ? 0.1 : -t
      const u = Math.min(1, t / 0.4)
      const sm = u * u * (3 - 2 * u)
      const tuck = k === 0 ? 0.8 : 1 // the end inside the hand is smaller so no rim shows
      const rx = 0.97 * tuck * (1 + 0.1 * sm + 0.14 * t) // 58 -> ~72 mm breadth
      const rz = 0.97 * tuck * (1 + 0.22 * sm + 0.2 * t) // 38 -> ~54 mm depth
      for (let j = 0; j < M; j++) {
        const th = (j / M) * Math.PI * 2
        verts.push(Math.cos(th) * rx, y, Math.sin(th) * rz)
      }
    }
    for (let k = 0; k < N; k++) for (let j = 0; j < M; j++) {
      const a = k * M + j, b = k * M + ((j + 1) % M), c2 = (k + 1) * M + j, d = (k + 1) * M + ((j + 1) % M)
      idxs.push(a, c2, b, b, c2, d)
    }
    const cc = verts.length / 3
    verts.push(0, -1, 0)
    for (let j = 0; j < M; j++) idxs.push(N * M + j, cc, N * M + ((j + 1) % M))
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3))
    geo.setIndex(idxs)
    geo.computeVertexNormals()
    this.forearm = new THREE.Mesh(geo, this.mat)
    this.forearm.matrixAutoUpdate = false
    this.forearm.frustumCulled = false
    this.forearm.castShadow = true
    this.forearm.receiveShadow = false
    this.forearm.renderOrder = 5
    this.forearm.raycast = () => {}
    this.group.add(this.forearm)
    this.ready = true
  }


  /** per-segment measured / target finger radii (mm), for the report */
  report: { name: string; measured: number; target: number; th: number }[] = []
  palmReport = ''

  /** Edit the rest mesh: (1) wrist/palm-weighted vertices -> target breadth / depth profile centred on OUR wrist axis,
   *  flaring the open wrist to the 58 x 38 mm ellipse; (2) per-bone cross-section scale `th` so each finger segment's mean
   *  radius equals handDims' FINGER_R taper. Metacarpal bones keep th = 1 (their width comes from the pose). */
  private reshape(m: THREE.SkinnedMesh, byName: Map<string, number>, sfx: string) {
    const E = this.entries
    const pos = m.geometry.attributes.position as THREE.BufferAttribute
    const si = m.geometry.attributes.skinIndex as THREE.BufferAttribute
    const sw = m.geometry.attributes.skinWeight as THREE.BufferAttribute
    const names = m.skeleton.bones.map((b) => b.name)
    const wristish = names.map((n) => n === 'Wrist' + sfx || n === 'Palm' + sfx)
    const metac = names.map((n) => /^(Index|Middle|Ring|Little)_Metacarpal/.test(n))
    const k = this.s * 100 // model unit -> mm
    const ex = this.restEx, ey = this.ey, ez = this.restEz, w0 = this.wristRest
    const v = new THREE.Vector3()
    const n = pos.count
    // finger radii first (measured on the unedited mesh)
    const per = E.map(() => ({ sum: 0, n: 0 }))
    const boneEntry = new Map<number, number>()
    E.forEach((e, i) => boneEntry.set(byName.get(e.bone.name)!, i))
    for (let i = 0; i < n; i++) {
      let bi = -1, bw = 0
      for (let j = 0; j < 4; j++) { const wj = sw.getComponent(i, j); if (wj > bw) { bw = wj; bi = si.getComponent(i, j) } }
      if (bw < 0.5) continue
      const ei = boneEntry.get(bi)
      if (ei === undefined) continue
      const e = E[ei]
      if (e.kind !== 'chain' || e.next < 0) continue
      const a = tmpV2.copy(E[e.next].restPos).sub(e.restPos)
      const len = a.length()
      a.multiplyScalar(1 / len)
      v.fromBufferAttribute(pos, i).sub(e.restPos)
      const t = v.dot(a) / len
      if (t < 0.12 || t > 0.9) continue
      per[ei].sum += v.addScaledVector(a, -v.dot(a)).length()
      per[ei].n++
    }
    E.forEach((e, i) => {
      if (e.kind !== 'chain') return
      if (e.f >= 1 && e.base) { e.th = 1; return } // metacarpal
      if (e.f === 0 && e.base) return
      if (e.next < 0) { e.th = E[e.prev].th; return }
      if (per[i].n < 3) return
      const meas = (per[i].sum / per[i].n) * k
      const u = e.f === 0 ? (e.ci === 1 ? 0.25 : 0.8) : [0.17, 0.5, 0.83][e.ci]
      const target = FINGER_R[e.f] * 100 * (1 - (1 - TIP_TAPER) * u)
      e.th = Math.min(1.6, Math.max(0.6, target / meas))
      this.report.push({ name: e.bone.name, measured: +meas.toFixed(1), target: +target.toFixed(1), th: +e.th.toFixed(2) })
    })
    // v3: the per-bone th jumps between neighbours (index: 0.95 / 0.82 / 1.07) read as necks and a squashed middle phalanx;
    // clamp to a narrow band and smooth along each chain (the skin only blends over +-6 mm around a joint).
    for (let f = 1; f < 5; f++) {
      const ids = E.map((_, i) => i).filter((i) => E[i].f === f && E[i].kind === 'chain' && !E[i].base && E[i].next >= 0)
      const raw = ids.map((i) => Math.min(TH_MAX, Math.max(TH_MIN, E[i].th)))
      ids.forEach((i, q) => {
        const a = raw[Math.max(0, q - 1)], b = raw[q], c = raw[Math.min(raw.length - 1, q + 1)]
        E[i].th = 0.25 * a + 0.5 * b + 0.25 * c
        const t = E[i].next
        if (E[t].next < 0) E[t].th = E[i].th
      })
    }
    E.forEach((e) => { e.thBase = e.th })
    // palm / open wrist: measure the stock cross-sections (4 mm bins along the hand axis), then remap to the targets
    const BIN = 4, NB = 40, Y0 = -12
    const bx0 = new Array(NB).fill(Infinity), bx1 = new Array(NB).fill(-Infinity)
    const bz0 = new Array(NB).fill(Infinity), bz1 = new Array(NB).fill(-Infinity)
    const wpOf = (i: number) => { let wp = 0; for (let j = 0; j < 4; j++) if (wristish[si.getComponent(i, j)]) wp += sw.getComponent(i, j); return wp }
    const wmOf = (i: number) => { let wm = 0; for (let j = 0; j < 4; j++) if (metac[si.getComponent(i, j)]) wm += sw.getComponent(i, j); return wm }
    for (let i = 0; i < n; i++) {
      const wp = wpOf(i), wm = wmOf(i)
      if (wp < 0.3 && wm < 0.3) continue
      v.fromBufferAttribute(pos, i).sub(w0)
      const X = v.dot(ex) * k, Y = v.dot(ey) * k, Z = v.dot(ez) * k
      const b = Math.floor((Y - Y0) / BIN)
      if (b < 0 || b >= NB) continue
      if (wp >= 0.3) { bx0[b] = Math.min(bx0[b], X); bx1[b] = Math.max(bx1[b], X) }
      bz0[b] = Math.min(bz0[b], Z); bz1[b] = Math.max(bz1[b], Z)
    }
    const fill = (arr: number[], isMin: boolean) => {
      // running envelope: the opening is a ring (a bin sees only part of it), so take the widest of a +-1 neighbourhood
      const o = arr.slice()
      for (let b = 0; b < NB; b++) for (let d = -1; d <= 1; d++) { const q = arr[b + d]; if (q !== undefined && Number.isFinite(q)) o[b] = isMin ? Math.min(o[b], q) : Math.max(o[b], q) }
      let last = NaN
      for (let b = 0; b < NB; b++) { if (Number.isFinite(o[b])) last = o[b]; else if (Number.isFinite(last)) o[b] = last }
      for (let b = NB - 1; b >= 0; b--) { if (!Number.isFinite(o[b]) && Number.isFinite(o[b + 1])) o[b] = o[b + 1] }
      return o
    }
    const X0 = fill(bx0, true), X1 = fill(bx1, false), Z0 = fill(bz0, true), Z1 = fill(bz1, false)
    const at = (arr: number[], Y: number) => { const f = (Y - Y0) / BIN - 0.5, b = Math.max(0, Math.min(NB - 2, Math.floor(f))), u = Math.max(0, Math.min(1, f - b)); return arr[b] * (1 - u) + arr[b + 1] * u }
    this.palmReport = Array.from({ length: 12 }, (_, q) => { const Y = -8 + q * 10; return `${Y}: W ${(at(X1, Y) - at(X0, Y)).toFixed(0)} D ${(at(Z1, Y) - at(Z0, Y)).toFixed(0)}` }).join(' | ')
    let nx = 0
    for (let i = 0; i < n && PALM_REMAP; i++) {
      const wp = wpOf(i), wm = wmOf(i)
      if (wp <= 0 && wm <= 0) continue
      v.fromBufferAttribute(pos, i).sub(w0)
      const X = v.dot(ex) * k, Y = v.dot(ey) * k, Z = v.dot(ez) * k
      const kx = interp(PALM_W_TARGET, Y) / Math.max(10, at(X1, Y) - at(X0, Y))
      const kz = interp(PALM_D_TARGET, Y) / Math.max(10, at(Z1, Y) - at(Z0, Y))
      const X2 = (X - (at(X0, Y) + at(X1, Y)) / 2) * kx
      const Z2 = (Z - (at(Z0, Y) + at(Z1, Y)) / 2) * kz
      const dx = (X2 - X) * wp / k, dz = (Z2 - Z) * (wp + wm) / k
      v.fromBufferAttribute(pos, i)
      v.addScaledVector(ex, dx).addScaledVector(ez, dz)
      pos.setXYZ(i, v.x, v.y, v.z)
      nx++
    }
    pos.needsUpdate = true
  }

  /** pose joint for an entry */
  joint(e: Entry, p: HandPose, out: THREE.Vector3) {
    let v: Vec3
    if (e.kind === 'wrist' || e.kind === 'palm') v = p.wrist
    else if (e.base) v = p.bases[e.f]
    else v = p.fingers[e.f][e.ci]
    return out.set(v[0], v[1], v[2])
  }

  update(p: HandPose | null, st: TipStats, showForearm: boolean, debug = false) {
    this.group.visible = !!p && this.ready
    if (!p || !this.ready) return
    if (this.zpre) { this.zpre.visible = perf.zpre; this.mat.polygonOffset = perf.zpre }
    this.step(p, st, showForearm, debug || SKEL)
  }

  private step(p: HandPose, st: TipStats, showForearm: boolean, debug: boolean) {
    const E = this.entries
    // hand frame from the pose
    this.ex.set(p.fingers[4][0][0] - p.fingers[1][0][0], p.fingers[4][0][1] - p.fingers[1][0][1], p.fingers[4][0][2] - p.fingers[1][0][2]).normalize()
    tmpV.set(0, 0, 0)
    for (let f = 1; f < 5; f++) tmpV.x += p.fingers[f][0][0] * 0.25, tmpV.y += p.fingers[f][0][1] * 0.25, tmpV.z += p.fingers[f][0][2] * 0.25
    tmpV.x -= p.wrist[0]; tmpV.y -= p.wrist[1]; tmpV.z -= p.wrist[2]
    this.ey.copy(tmpV).addScaledVector(this.ex, -tmpV.dot(this.ex)).normalize()
    this.ez.crossVectors(this.ex, this.ey).multiplyScalar(this.sgn)
    this.fr.makeBasis(this.ex, this.ey, this.ez)
    this.delta.multiplyMatrices(this.fr, this.restFrameT) // rest hand frame -> current hand frame
    const hq = new THREE.Quaternion() // (one small allocation-free reuse below)
    void hq
    // joint positions + aim directions + stretch
    for (let i = 0; i < E.length; i++) this.joint(E[i], p, this.P[i])
    for (let i = 0; i < E.length; i++) {
      const e = E[i]
      if (e.kind !== 'chain') continue
      if (e.next >= 0) {
        this.A[i].copy(this.P[e.next]).sub(this.P[i])
        const len = this.A[i].length()
        this.K[i] = len / (e.restLen * this.s)
        // distal bone: the pose's distal phalanx is longer than the model's (index 17.3 mm to the capsule end vs ~13 mm), so a plain
        // len / restLen would stretch the fingertip 1.4-1.9x. Stretch so the mesh's pad extremity lands exactly where the pose's capsule
        // ends (tip + r): K = (len + r) / padRest.
        if (E[e.next].next === -1 && e.padRest > 0) this.K[i] = (len + fingerRadius(e.f, 1)) / (e.padRest * this.s)
        if (len > 1e-6) this.A[i].multiplyScalar(1 / len)
        else this.A[i].copy(e.prev >= 0 ? this.A[e.prev] : this.ey)
      } else {
        this.A[i].copy(this.A[e.prev])
        this.K[i] = this.K[e.prev]
      }
    }
    // Twist reference per finger: the pose's hinge (the normal of the finger's bend plane, exact at any bend, oriented like the knuckle row),
    // projected off each bone by frameMatrix. Without it (an older runtime) the knuckle-row axis.
    for (let f = 1; f < 5; f++) {
      const h = p.hinge?.[f - 1]
      if (h) this.latRef[f].set(h[0], h[1], h[2])
      else this.latRef[f].copy(this.ex)
    }
    const s = this.s
    // bend-volume compensation: linear blend skinning pinches a segment by ~cos(theta/2) at a bent joint, so a segment
    // between two bent joints (the middle phalanx) is squashed most; widen it by the larger of its two end bends.
    for (let i = 0; i < E.length; i++) {
      const e = E[i]
      if (e.kind !== 'chain' || e.next < 0) continue
      const bend = (a: THREE.Vector3, b: THREE.Vector3) => Math.acos(Math.min(1, Math.max(-1, a.dot(b))))
      const t0 = e.prev >= 0 ? bend(this.A[e.prev], this.A[i]) : 0
      const t1 = E[e.next].next >= 0 ? bend(this.A[i], this.A[e.next]) : 0
      e.th = e.thBase * (1 + BEND_BULGE * (1 / Math.cos(0.5 * Math.min(1.4, Math.max(t0, t1))) - 1))
      if (E[e.next].next < 0) E[e.next].th = e.th
    }
    for (let i = 0; i < E.length; i++) {
      const e = E[i]
      if (e.kind === 'wrist') {
        tmpQ.setFromRotationMatrix(this.delta).multiply(e.restQ)
        tmpS.set(s, s, s)
        e.bone.matrixWorld.compose(this.P[i], tmpQ, tmpS)
      } else if (e.kind === 'palm') {
        tmpV.copy(e.restPos).sub(this.wristRest).applyMatrix4(tmpM.extractRotation(this.delta)).multiplyScalar(s).add(this.P[0])
        tmpQ.setFromRotationMatrix(this.delta).multiply(e.restQ)
        tmpS.set(s, s, s)
        e.bone.matrixWorld.compose(tmpV, tmpQ, tmpS)
      } else {
        if (e.f === 0 && p.thumbRef) {
          // Round 32: the thumb's roll follows the CMC / MCP / IP axes (the hand's dorsal axis carried down the chain), not the palm normal
          const r = p.thumbRef[Math.min(e.ci, 2)]
          this.thumbL.set(r[0], r[1], r[2])
          frameMatrix(this.b1, this.A[i], this.thumbL, this.ex)
        } else frameMatrix(this.b1, this.A[i], e.f === 0 ? this.ez : this.latRef[e.f], e.f === 0 ? this.ex : this.ez)
        tmpM2.multiplyMatrices(this.b1, e.restBasisT)
        tmpQ.setFromRotationMatrix(tmpM2).multiply(e.restQ)
        const th = e.th, k = this.K[i] - th
        tmpS.set(s * (th + k * e.axisL.x * e.axisL.x), s * (th + k * e.axisL.y * e.axisL.y), s * (th + k * e.axisL.z * e.axisL.z))
        e.bone.matrixWorld.compose(this.P[i], tmpQ, tmpS)
      }
    }
    if (ARM && this.arm.length) this.stepArm(p)
    // forearm tube
    this.forearm.visible = showForearm
    if (showForearm) {
      const o = this.ringOff
      const cx = p.wrist[0] + s * (o.x * this.ex.x + o.y * this.ey.x + o.z * this.ez.x)
      const cy = p.wrist[1] + s * (o.x * this.ex.y + o.y * this.ey.y + o.z * this.ez.y)
      const cz = p.wrist[2] + s * (o.x * this.ex.z + o.y * this.ey.z + o.z * this.ez.z)
      const fx = cx - p.elbow[0], fy = cy - p.elbow[1], fz = cz - p.elbow[2]
      const len = Math.hypot(fx, fy, fz) || 1
      tmpV.set(fx / len, fy / len, fz / len) // forearm axis, toward the hand
      tmpV2.copy(this.ex).addScaledVector(tmpV, -this.ex.dot(tmpV)).normalize() // lateral
      const zf = new THREE.Vector3() // small, only per hand per frame — replaced below by scratch
      void zf
      const m = this.forearm.matrix
      // columns: X = lateral * a, Y = axis * len, Z = dorsal * b (dorsal = sgn * lateral x axis)
      const zx = this.sgn * (tmpV2.y * tmpV.z - tmpV2.z * tmpV.y)
      const zy = this.sgn * (tmpV2.z * tmpV.x - tmpV2.x * tmpV.z)
      const zz = this.sgn * (tmpV2.x * tmpV.y - tmpV2.y * tmpV.x)
      const a = this.ringA * s, b = this.ringB * s
      m.set(
        tmpV2.x * a, tmpV.x * len, zx * b, cx,
        tmpV2.y * a, tmpV.y * len, zy * b, cy,
        tmpV2.z * a, tmpV.z * len, zz * b, cz,
        0, 0, 0, 1,
      )
      this.forearm.matrixWorldNeedsUpdate = true
    }
    this.drawDebug(debug)
    // tip error vs the pose (pressed fingers only)
    if (st.enabled) this.measure(p, st)
  }

  /** Prototype forearm: axis elbow -> wrist, segments stretched to the pose's forearm; the hand's roll about the axis is spread
   *  over the bones (Elbow: none, Forearm0: 1/4, Forearm1: 3/4, Wrist: all), the elbow end keeping a world-horizontal lateral. */
  private stepArm(p: HandPose) {
    const s = this.s
    const pE = tmpA.set(p.elbow[0], p.elbow[1], p.elbow[2])
    const pW = tmpB.set(p.wrist[0], p.wrist[1], p.wrist[2])
    const a = tmpC.copy(pW).sub(pE)
    const len = a.length() || 1
    a.multiplyScalar(1 / len)
    const ref = tmpD.set(this.sgn, 0, 0) // R: index -> little is +x, so the lateral is +x; L: -x (this.sgn = +1 for R)
    ref.addScaledVector(a, -ref.dot(a)).normalize()
    const hl = tmpE.copy(this.ex).addScaledVector(a, -this.ex.dot(a)).normalize()
    const half = len / 2
    for (const ab of this.arm) {
      const lat = tmpF.copy(ref).multiplyScalar(1 - ab.w).addScaledVector(hl, ab.w)
      if (lat.lengthSq() < 1e-6) lat.copy(ref)
      lat.normalize()
      frameMatrix(this.b1, a, lat, this.ez)
      tmpM2.multiplyMatrices(this.b1, ab.restBasisT)
      tmpQ.setFromRotationMatrix(tmpM2).multiply(ab.restQ)
      let K = 1
      if (ab.role === 0) tmpV.copy(pE).addScaledVector(a, -ab.restLen * s)
      else { K = half / (ab.restLen * s); tmpV.copy(pE).addScaledVector(a, ab.role === 1 ? 0 : half) }
      const k = K - 1
      tmpS.set(s * (1 + k * ab.axisL.x * ab.axisL.x), s * (1 + k * ab.axisL.y * ab.axisL.y), s * (1 + k * ab.axisL.z * ab.axisL.z))
      ab.bone.matrixWorld.compose(tmpV, tmpQ, tmpS)
    }
  }


  /** Dev check: where the SKINNED mesh's cross-section centre (area centroid of the skin around the finger) lies against the pose
   *  skeleton, in mm (1 wu = 10^2 mm): at each joint plane (normal = the two segments' bisector) and at 25 / 50 / 75 % of each
   *  segment (plane normal = the segment, point = the pose chord). `dor` / `lat` = dorsal / lateral part of (centre - pose point).
   *  Also the pad gap at each tip: mesh extremity along the distal axis minus (pose tip + r). */
  /** dev: this frame's stretch factor K of every chain bone (1 = drawn at the model's own length), keyed by bone name */
  kReport() {
    const o: Record<string, number> = {}
    for (const e of this.entries) if (e.kind === 'chain' && e.next >= 0) o[e.bone.name] = +this.K[this.entries.indexOf(e)].toFixed(3)
    return o
  }
  skelCheck() {
    const m = this.mesh, E = this.entries
    const pos = m.geometry.attributes.position as THREE.BufferAttribute
    const si = m.geometry.attributes.skinIndex as THREE.BufferAttribute
    const sw = m.geometry.attributes.skinWeight as THREE.BufferAttribute
    const bones = m.skeleton.bones
    const M = bones.map((b, i) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, m.skeleton.boneInverses[i]))
    const n = pos.count
    const S = new Float32Array(n * 3)
    const chainOf = new Int16Array(n).fill(-1) // finger of the dominant bone (chain bones only)
    const bi2e = new Map<number, number>()
    E.forEach((e, i) => bi2e.set(bones.indexOf(e.bone), i))
    const fw = new Float32Array(n * 5) // per-finger weight
    for (let i = 0; i < n; i++) {
      const v = tmpV.fromBufferAttribute(pos, i)
      let x = 0, y = 0, z = 0
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(i, k)
        if (w === 0) continue
        const bj = si.getComponent(i, k)
        tmpS.copy(v).applyMatrix4(M[bj])
        x += tmpS.x * w; y += tmpS.y * w; z += tmpS.z * w
        const ei = bi2e.get(bj)
        if (ei !== undefined && E[ei].kind === 'chain') fw[i * 5 + E[ei].f] += w
      }
      S[i * 3] = x; S[i * 3 + 1] = y; S[i * 3 + 2] = z
      let bf = -1, bw = 0.5
      for (let f = 0; f < 5; f++) if (fw[i * 5 + f] > bw) { bw = fw[i * 5 + f]; bf = f }
      chainOf[i] = bf
    }
    const ex = this.ex.clone(), ez = this.ez.clone()
    const centroid = (f: number, c: THREE.Vector3, d: THREE.Vector3, half: number, rmax: number) => {
      const u = ez.clone().addScaledVector(d, -ez.dot(d)).normalize()
      const l = new THREE.Vector3().crossVectors(d, u)
      const pts: [number, number][] = []
      for (let i = 0; i < n; i++) {
        if (chainOf[i] !== f) continue
        tmpV.set(S[i * 3] - c.x, S[i * 3 + 1] - c.y, S[i * 3 + 2] - c.z)
        if (Math.abs(tmpV.dot(d)) > half) continue
        const a = tmpV.dot(u), b = tmpV.dot(l)
        if (a * a + b * b > rmax * rmax) continue
        pts.push([a, b])
      }
      if (pts.length < 6) return null
      let mx = 0, my = 0
      for (const q of pts) { mx += q[0]; my += q[1] }
      mx /= pts.length; my /= pts.length
      pts.sort((p, q) => Math.atan2(p[1] - my, p[0] - mx) - Math.atan2(q[1] - my, q[0] - mx))
      let A = 0, cx = 0, cy = 0
      for (let i = 0; i < pts.length; i++) {
        const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length]
        const cr = x0 * y1 - x1 * y0
        A += cr; cx += (x0 + x1) * cr; cy += (y0 + y1) * cr
      }
      if (Math.abs(A) < 1e-12) return { dor: mx * 100, lat: my * 100, n: pts.length, u, l }
      A /= 2
      return { dor: (cx / (6 * A)) * 100, lat: (cy / (6 * A)) * 100, n: pts.length, u, l }
    }
    const out: Record<string, number | string> = {}
    const name = ['Thumb', 'Index', 'Middle', 'Ring', 'Little']
    for (let f = 0; f < 5; f++) {
      const ids = E.map((_, i) => i).filter((i) => E[i].f === f && E[i].kind === 'chain')
      ids.forEach((i) => {
        const e = E[i]
        if (e.next < 0) return
        const tag = `${this.hand} ${name[f]} ${f === 0 ? ['CMC', 'MCP', 'IP'][e.ci] : e.base ? 'base' : ['MCP', 'PIP', 'DIP'][e.ci]}`
        // joint plane (not at the bases)
        if (!e.base) {
          const d = tmpA.copy(this.A[e.prev]).add(this.A[i]).normalize().clone()
          const r = centroid(f, this.P[i], d, 0.012, 0.3)
          if (r) {
            // dor along u (dorsal); lat along ex's projection
            const lx = ex.clone().addScaledVector(d, -ex.dot(d)).normalize()
            const l2 = r.l.dot(lx) >= 0 ? r.lat : -r.lat
            out[tag + ' joint dor'] = +r.dor.toFixed(2); out[tag + ' joint lat'] = +l2.toFixed(2)
          }
        }
        // along the segment
        let sd = 0, sl = 0, c = 0
        for (const t of [0.25, 0.5, 0.75]) {
          const pt = tmpB.copy(this.P[i]).lerp(this.P[e.next], t).clone()
          const r = centroid(f, pt, this.A[i], 0.012, 0.3)
          if (!r) continue
          const lx = ex.clone().addScaledVector(this.A[i], -ex.dot(this.A[i])).normalize()
          sd += r.dor; sl += r.l.dot(lx) >= 0 ? r.lat : -r.lat; c++
        }
        if (c) { out[tag + ' seg dor'] = +(sd / c).toFixed(2); out[tag + ' seg lat'] = +(sl / c).toFixed(2) }
      })
      // pad gap at the tip
      const ti = ids[ids.length - 1], di = E[ti].prev
      const tip = this.P[ti], a = this.A[di]
      let ext = -Infinity
      for (let i = 0; i < n; i++) {
        if (chainOf[i] !== f) continue
        tmpV.set(S[i * 3] - tip.x, S[i * 3 + 1] - tip.y, S[i * 3 + 2] - tip.z)
        const rad = tmpV.clone().addScaledVector(a, -tmpV.dot(a)).length()
        if (rad > 0.15 || tmpV.dot(a) < -0.1) continue
        ext = Math.max(ext, tmpV.dot(a))
      }
      out[`${this.hand} ${name[f]} K per segment`] = ids.map((i) => (E[i].next >= 0 ? this.K[i] : 0).toFixed(2)).join(' ')
      out[`${this.hand} ${name[f]} pose seg mm`] = ids.map((i) => (E[i].next >= 0 ? this.P[E[i].next].distanceTo(this.P[i]) * 100 : 0).toFixed(1)).join(' ')
      out[`${this.hand} ${name[f]} info K(dist) / dist len mm / rest len mm`] = [this.K[di], this.P[ti].distanceTo(this.P[di]) * 100, E[di].restLen * this.s * 100].map((x) => x.toFixed(2)).join(' / ')
      out[`${this.hand} ${name[f]} tip pad gap`] = +((ext - fingerRadius(f, 1)) * 100).toFixed(2)
    }
    return out
  }

  dbgLines: THREE.LineSegments | null = null
  dbgPts: THREE.Points | null = null
  /** pose skeleton on top of the mesh: lines joint -> next joint (white), joint dots (yellow; PIP/DIP-ish = red). */
  private drawDebug(on: boolean) {
    if (!this.dbgLines) {
      const mk = (o: THREE.Object3D) => { o.frustumCulled = false; o.renderOrder = 20; o.matrixAutoUpdate = false; this.group.add(o) }
      const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.entries.length * 6), 3))
      this.dbgLines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }))
      const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.entries.length * 3), 3))
      this.dbgPts = new THREE.Points(pg, new THREE.PointsMaterial({ color: 0xffe000, size: 7, sizeAttenuation: false, depthTest: false, transparent: true }))
      mk(this.dbgLines); mk(this.dbgPts)
    }
    this.dbgLines.visible = this.dbgPts!.visible = on
    if (!on) return
    const lp = this.dbgLines.geometry.attributes.position as THREE.BufferAttribute
    const pp = this.dbgPts!.geometry.attributes.position as THREE.BufferAttribute
    this.entries.forEach((e, i) => {
      const a = this.P[i]
      pp.setXYZ(i, a.x, a.y, a.z)
      const b = e.next >= 0 ? this.P[e.next] : a
      lp.setXYZ(i * 2, a.x, a.y, a.z); lp.setXYZ(i * 2 + 1, b.x, b.y, b.z)
    })
    lp.needsUpdate = true; pp.needsUpdate = true
  }

  private measure(p: HandPose, st: TipStats) {
    const E = this.entries
    for (const pr of this.probes) {
      if (p.press[pr.f] <= 0.5) continue
      // CPU skin of one vertex
      const m = this.mesh
      const si = m.geometry.attributes.skinIndex as THREE.BufferAttribute
      const sw = m.geometry.attributes.skinWeight as THREE.BufferAttribute
      tmpS.set(0, 0, 0)
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(pr.vertex, k)
        if (w === 0) continue
        const bi = si.getComponent(pr.vertex, k)
        tmpM.multiplyMatrices(m.skeleton.bones[bi].matrixWorld, m.skeleton.boneInverses[bi])
        tmpS.addScaledVector(tmpV.copy(pr.bind).applyMatrix4(tmpM), w)
      }
      const tip = p.fingers[pr.f][3]
      const r = fingerRadius(pr.f, 1)
      const ai = pr.e
      if (pr.palmar) tmpV.set(tip[0] - this.ez.x * r, tip[1] - this.ez.y * r, tip[2] - this.ez.z * r)
      else tmpV.set(tip[0] + this.A[ai].x * r, tip[1] + this.A[ai].y * r, tip[2] + this.A[ai].z * r)
      const err = tmpS.distanceTo(tmpV)
      if (pr.palmar) { const dz = tmpS.z - (tip[2] - r); st.zSigned += dz; st.zMin = Math.min(st.zMin, dz); st.zMax = Math.max(st.zMax, dz) } else { st.axisSigned += tmpS.sub(tmpV).dot(this.A[ai]); st.nAxis++; tmpS.add(tmpV) }
      if (pr.palmar) { st.palmErrSum += err; st.palmErrMax = Math.max(st.palmErrMax, err); st.n++ } else { st.axisErrSum += err; st.axisErrMax = Math.max(st.axisErrMax, err) }
      st.boneErrMax = Math.max(st.boneErrMax, E[ai].bone.matrixWorld.elements.length ? tmpV2.setFromMatrixPosition(E[ai].bone.matrixWorld).distanceTo(tmpV.set(tip[0], tip[1], tip[2])) : 0)
    }
  }
}

// Matte, slightly darker than a plain skin tone: the keys multiply their albedo by the same brightness and sit in the same light.

// A grey multiplier on the model's baked skin map.
const SKIN = { L: 0xf0f0f0, R: 0xf0f0f0 }
/** The look: dark warm skin, the keys' light only on the parts near a lit key.
 *  SKIN_GAIN scales the unlit skin and the fill (handsBrightness 0.7), FLASH_GAIN the key light (handsFlashLight 0.7). */
const SKIN_GAIN = 0.36 * Math.pow(3, 1 / 2.2), FLASH_GAIN = 8
/** The key light: Gaussian falloff from each lit key (the keys' own widths × LIGHT_FALL_X / _Y: tighter than on the keys), half wrap / half lambert,
 *  a soft specular, LIGHT_ALBEDO_MIX of it through the skin colour, its colour saturated LIGHT_SAT, and the sum softly saturated (LIGHT_SOFT). A small
 *  share of the same light glows from the hit line (HIT_LINE_GLOW). */
const LIGHT_FALL_X = 1.15 * 3.33, LIGHT_FALL_Y = 1.15 * 1.2, GLOW_FALL_X = 0.6 * 3.33, LIGHT_SPEC = 0.12, LIGHT_ALBEDO_MIX = 0.5, LIGHT_SAT = 1.3, LIGHT_SOFT = 0.5
const HIT_LINE_GLOW = 0.7 * 0.8 * 0.3
/** A soft warm-neutral fill from the keyboard / hit-line side (up the frame, a little toward the camera), strongest over the keys, fading to the wrist
 *  (world y over FILL_Y0..FILL_Y1 above the keys' front edge). Away from any lit key only FILL_FLOOR of it (FILL_REACH: the sideways reach of "near" in
 *  the key glow's falloff units, 0.5 ≈ 5 white keys to 1/e), so fingertips far from the light don't glow. */
const FILL = 3.5, FILL_Y0 = -0.5, FILL_Y1 = 0.9, FILL_FLOOR = 0.5, FILL_REACH = 0.5
/** LOD bias on the skin's colour and normal maps: their pixel-sized detail (pores, fine creases) read as drawn. */
const SKIN_MAP_SOFT = 1.5

export function createMeshHands(parent: THREE.Object3D) {
  const root = new THREE.Group()
  root.name = 'meshHands'
  parent.add(root)
  // Lighting shared by both hands. Albedo / sheen / rim are scaled by `keyboardBrightness` (the keys do the same), so on a
  // dark scene the hands are as dim as the keys; the flash lights (`keyboard/flashLights.ts`) are added on top like the
  // white-key shader does. Standard-material path, so three handles the Bloom on/off colour space; the composer's buffers pose as tone-mapped targets (`scene/bloomSource.tsx`), so three maps the hands the same with Bloom on and off.
  const lightU = {
    uBright: { value: 1 },
    uSkinGain: { value: 1 },
    uFlashStrength: { value: 0 },
    // the lit keys' slots: the keys' own packed arrays under `?real=1`, else the six strongest
    ...(REAL
      ? { uLightA: slotU.uLightA, uLightB: slotU.uLightB, uLightC: slotU.uLightC, uLightN: slotU.uLightN }
      : { uFlashXY: { value: flashLights.xy }, uFlashI: { value: flashLights.handIntensities }, uFlashC: { value: flashLights.colors } }),
    uFlashFall: { value: new THREE.Vector2(1, 1) },
  }
  const handX = { L: { value: new THREE.Vector2(-99, 99) }, R: { value: new THREE.Vector2(-99, 99) } }
  const mkMat = (c: number, part: 'hand' | 'endDepth' | 'end' | 'zpre' = 'hand', hx: { value: THREE.Vector2 } = handX.L) => {
    const mat = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.82, metalness: 0, specularIntensity: 0.25, envMapIntensity: 0, side: THREE.DoubleSide })
    if (part === 'end' || part === 'endDepth') { mat.transparent = true; mat.forceSinglePass = true; mat.defines = { ...mat.defines, WRIST_END: '' } }
    if (part === 'hand' && SKIN_REAL && SKIN_CONTACT.common) mat.defines = { ...mat.defines, NF_SSS: '' } // the subsurface prepass (scene/SkinSss.tsx) renders these
    if (part === 'zpre') { mat.colorWrite = false; mat.defines = { ...mat.defines, WRIST_DEPTH: '' } } // the skin's depth alone (same discards): drawn before it, so the lighting runs once per pixel
    if (part === 'endDepth') { mat.colorWrite = false; mat.defines = { ...mat.defines, WRIST_DEPTH: '' } } // depth only: its colour is never written, so none of the lighting below is run
    // cheap AO (contact darkening toward the key plane, world z) + a barely visible neutral rim; matte skin, no sheen.
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, lightU, depthLightU)
      sh.uniforms.uHandX = hx
      // the hands' own shadow / AO / march maps (declared by SKIN_CONTACT.common): without the uniform objects the program's copies stay 0 and every contact term is inert
      if (SKIN_CONTACT.common) Object.assign(sh.uniforms, contactUniforms)
      if (SKIN_REAL) Object.assign(sh.uniforms, skinTune)
      if (SKIN_REAL && FLASHSRC_FIT) { Object.assign(sh.uniforms, fitUniforms); sh.uniforms.uBlackBounds = { value: BLACK_KEY_BOUNDS }; sh.uniforms.uKeySceneK = keySceneK; sh.uniforms.uKeyGrade = keyGrade }
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vSkinW;\nattribute float aWrist;\nvarying float vWrist;' + (SKIN_CONTACT.common ? '\nvarying vec4 vNfClip;' : ''))
        .replace('#include <project_vertex>', '#include <project_vertex>\nvSkinW = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvWrist = aWrist;\n' + SKIN_CONTACT.vertex)
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec3 vSkinW;
          varying float vWrist;
          ${SLOT_GLSL_SKIN}
          uniform float uBright;
          ${SKIN_REAL && FLASHSRC_FIT ? 'uniform vec2 uKeySceneK;\nuniform vec4 uKeyGrade;' : ''}
          uniform float uSkinGain;
          uniform float uFlashStrength;
          uniform vec2 uFlashFall;
          ${DEPTH_LIGHT_GLSL}
          ${SKIN_CONTACT.common}
          ${SKIN_REAL ? REAL_COMMON : ''}
          ${SKIN_REAL && FLASHSRC_FIT ? `#define BLACK_KEY_COUNT ${BLACK_KEY_COUNT}\nuniform vec4 uBlackBounds[BLACK_KEY_COUNT];\n${FIT_LIGHT_GLSL}` : ''}`)
        .replace('#include <map_fragment>', `#ifdef USE_MAP
          diffuseColor *= texture(map, vMapUv, ${SKIN_REAL ? 'uSkinMapQ.x' : SKIN_MAP_SOFT.toFixed(2)});
          #endif
          ${SKIN_REAL && FLASHSRC_FIT ? 'diffuseColor.rgb *= uSkinAlb; // the skin albedo multiplier of the photoreal room (the grey taken back, times the skin tone)' : ''}`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
          ${SKIN_REAL && FLASHSRC_FIT ? 'reflectedLight.indirectDiffuse *= uKeySceneK.x; reflectedLight.directDiffuse *= uKeySceneK.y; // the keys\' own share of the scene lights (modelKeys.ts)' : ''}`)
        .replace('#include <normal_fragment_maps>', `#if defined( USE_NORMALMAP_TANGENTSPACE )
          vec3 mapN = texture(normalMap, vNormalMapUv, ${SKIN_REAL ? 'uSkinMapQ.x' : SKIN_MAP_SOFT.toFixed(2)}).xyz * 2.0 - 1.0;
          mapN.xy *= normalScale;
          ${SKIN_REAL ? 'if (uSkinSw.x > 0.5) mapN = nfSkinMicro(mapN, vNormalMapUv);' : ''}
          normal = normalize(tbn * mapN);
          #else
          #include <normal_fragment_maps>
          #endif`)
        .replace('#include <opaque_fragment>', `
          // (the skin seen from inside, through the clear part, is not drawn)
          if (vWrist > -1.0 && dot(normalize(vNormal), normalize(vViewPosition)) < -0.2) discard;
          #ifdef WRIST_END
          if (vWrist <= 0.0) discard;
          // (a late start and a long end: evenly darker to the eye, not bright up to a sudden edge)
          diffuseColor.a *= pow(1.0 - smoothstep(0.0, 1.0, pow(min(vWrist, 1.0), 1.4)), 1.5);
          if (diffuseColor.a < 0.004) discard;
          #else
          if (vWrist > 0.0) discard;
          #endif
          #ifndef WRIST_DEPTH
          ${SKIN_REAL ? realSkinBlock(!!SKIN_CONTACT.common) : `          float skinAO = mix(0.62, 1.0, smoothstep(0.02, 0.5, vSkinW.z));
          float grazing = pow(1.0 - clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0), 2.5);
          outgoingLight = (outgoingLight * skinAO + vec3(0.03) * uBright * grazing * (0.4 + 0.6 * skinAO)) * uSkinGain;
          vec3 fillAdd = vec3(0.0);
          {
            // fill: warm-neutral light from the keyboard / hit-line side (up the frame, a little toward the camera), fading to the wrist
            vec3 nF = normalize(inverseTransformDirection(normal, viewMatrix));
            float fillLam = pow(clamp(dot(nF, normalize(vec3(0.0, 0.8, 0.6))) * 0.5 + 0.5, 0.0, 1.0), 1.5);
            float fillY = smoothstep(${FILL_Y0.toFixed(2)}, ${FILL_Y1.toFixed(2)}, vSkinW.y - ${KEYBOARD_Y.toFixed(3)});
            fillAdd = diffuseColor.rgb * vec3(1.0, 0.86, 0.74) * (${FILL.toFixed(2)} * uBright * fillLam * fillY) * uSkinGain;
          }
          float fillOpen = 0.0;
          if (uFlashStrength > 0.001) {
            // Flash lights: half wrap / half lambert diffuse + a small specular, Gaussian falloff (the key glow's X / Y widths, tightened, and a
            // tight one in height) so only fingers near a lit key pick it up. Flash y is keyboard-local, hands are in world space: + KEYBOARD_Y.
            vec3 nW = normalize(inverseTransformDirection(normal, viewMatrix));
            vec3 vW = normalize(cameraPosition - vSkinW);
            vec3 flashSum = vec3(0.0);
            vec3 glowSum = vec3(0.0);
            for (int fi = 0; fi < FLASH_N; fi++) {
              float fInt = uFlashI[fi];
              if (fInt < 0.005) continue;
              { float dxn = uFlashXY[fi].x - vSkinW.x; fillOpen = 1.0 - (1.0 - fillOpen) * (1.0 - min(fInt, 1.0) * exp(-dxn * dxn * uFlashFall.x * ${FILL_REACH.toFixed(2)})); }
              vec3 cF = uFlashC[fi];
              float cLum = dot(cF, vec3(0.2126, 0.7152, 0.0722));
              cF = max(vec3(0.0), vec3(cLum) + (cF - vec3(cLum)) * ${LIGHT_SAT.toFixed(2)});
              vec3 toL = vec3(uFlashXY[fi].x, uFlashXY[fi].y + ${KEYBOARD_Y.toFixed(3)}, 0.04) - vSkinW;
              float fall = exp(-toL.x * toL.x * uFlashFall.x * ${LIGHT_FALL_X.toFixed(4)} - toL.y * toL.y * uFlashFall.y * ${LIGHT_FALL_Y.toFixed(4)} - toL.z * toL.z * 5.0);
              vec3 lW = normalize(toL);
              float wrap = 0.5 * (pow(clamp(dot(nW, lW) * 0.5 + 0.5, 0.0, 1.0), 2.0) + max(dot(nW, lW), 0.0));
              float spec = pow(max(dot(nW, normalize(lW + vW)), 0.0), 24.0) * ${LIGHT_SPEC.toFixed(2)};
              // The same light also glows from the hit line above the keys (luminous notes landing + the line): a soft,
              // wide area term that reaches the back of the hand / knuckles, using the slot's note colour.
              vec3 toG = vec3(uFlashXY[fi].x, uFlashXY[fi].y + ${KEYBOARD_Y.toFixed(3)}, 0.35) - vSkinW;
              float gFall = exp(-toG.x * toG.x * uFlashFall.x * ${GLOW_FALL_X.toFixed(4)} - toG.y * toG.y * 0.9 - toG.z * toG.z * 0.8);
              float gWrap = 0.5 * (clamp(dot(nW, normalize(toG)) * 0.6 + 0.4, 0.0, 1.0) + sqrt(max(dot(nW, normalize(toG)), 0.0)));
              glowSum += cF * fInt * gFall * gWrap * gWrap * mix(vec3(1.0), diffuseColor.rgb * 2.0, ${LIGHT_ALBEDO_MIX.toFixed(2)}) * ${HIT_LINE_GLOW.toFixed(4)};
              flashSum += cF * fInt * fall * (wrap * mix(vec3(1.0), diffuseColor.rgb * 2.0, ${LIGHT_ALBEDO_MIX.toFixed(2)}) + spec);
            }
            // softly saturated, so overlapping lights don't burn to flat white
            outgoingLight += (vec3(1.0) - exp(-${LIGHT_SOFT.toFixed(2)} * (flashSum + glowSum) * uFlashStrength)) / ${LIGHT_SOFT.toFixed(2)};
          }
          // the fill in full only where a lit key is near
          outgoingLight += fillAdd * (${FILL_FLOOR.toFixed(2)} + ${(1 - FILL_FLOOR).toFixed(2)} * fillOpen);
          ${SKIN_CONTACT.apply}
          outgoingLight *= nfDepthK(vSkinW); // away from the lit keyboard (below the keys / back toward the player) the light fades
`}
          #endif
          #include <opaque_fragment>`)
    }
    patchFilmGrain(mat)
    return mat
  }
  const mats = { L: mkMat(SKIN.L, 'hand', handX.L), R: mkMat(SKIN.R, 'hand', handX.R) }
  const ends = { L: [mkMat(SKIN.L, 'endDepth', handX.L), mkMat(SKIN.L, 'end', handX.L)], R: [mkMat(SKIN.R, 'endDepth', handX.R), mkMat(SKIN.R, 'end', handX.R)] }
  // the depth pre-pass twin and the skin's depth offset exist only in the photoreal look (the standard hands are drawn once, as they always were)
  const zpres = REAL ? { L: mkMat(SKIN.L, 'zpre', handX.L), R: mkMat(SKIN.R, 'zpre', handX.R) } : { L: undefined, R: undefined }
  if (REAL) for (const m of [mats.L, mats.R]) { m.polygonOffsetFactor = 0; m.polygonOffsetUnits = -2 } // (on only while the depth twin is drawn; a slope-scaled factor lifted the skin at silhouettes and left isolated dark pixels with the silhouette ring)
  const hands = { L: new MeshHand('L', mats.L, ends.L, root, handX.L.value, zpres.L), R: new MeshHand('R', mats.R, ends.R, root, handX.R.value, zpres.R) }
  const stats: TipStats = { enabled: false, n: 0, axisErrSum: 0, axisErrMax: 0, palmErrSum: 0, palmErrMax: 0, boneErrMax: 0, axisSigned: 0, nAxis: 0, zSigned: 0, zMin: Infinity, zMax: -Infinity }
  if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__nfHandCheck = () => ({ ...hands.L.skelCheck(), ...hands.R.skelCheck() })
  if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__nfHandK = () => ({ L: hands.L.kReport(), R: hands.R.kReport() })
  // dev: skinning matrices + bone positions per hand (offline measurements of the posed mesh)
  if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__nfHandDump = () => {
    const one = (h: MeshHand) => {
      const sk = h.mesh.skeleton
      return { names: sk.bones.map((b) => b.name), M: sk.bones.map((b, i) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, sk.boneInverses[i]).toArray()), pos: sk.bones.map((b) => new THREE.Vector3().setFromMatrixPosition(b.matrixWorld).toArray()) }
    }
    return { L: one(hands.L), R: one(hands.R) }
  }
  const loaded = Promise.all([hands.L.load(), hands.R.load()]).then(() => undefined)
  loaded.catch((e) => console.error('mesh hands failed', e))
  return {
    loaded,
    get ready() { return hands.L.ready && hands.R.ready },
    setVisible(v: boolean) { root.visible = v },
    /** Per-frame lighting: `brightness` = resolved keyboardBrightness, `skin` = handsBrightness (the scene-lit skin only, not the
     *  flash lights; perceptual: 2 looks about twice as bright, so the gain is skin^2.2 in linear light), `flashLight` = handsFlashLight (0 = off). */
    setLighting(brightness: number, skin: number, flashLight: number) {
      lightU.uBright.value = brightness
      lightU.uSkinGain.value = Math.pow(Math.max(0, skin) * SKIN_GAIN, 2.2)
      lightU.uFlashStrength.value = REAL ? flashLights.strength * flashLights.boost : flashLights.strength * flashLights.boost * flashLight * FLASH_GAIN
      lightU.uFlashFall.value.set(flashLights.falloffX, flashLights.falloffY)
      mats.L.color.setHex(SKIN.L).multiplyScalar(brightness); mats.R.color.setHex(SKIN.R).multiplyScalar(brightness)
      ends.L[1].color.copy(mats.L.color); ends.R[1].color.copy(mats.R.color)
    },
    stats,
    update(poses: HandPoses, showForearm: boolean, debug = false) {
      hands.L.update(poses.L, stats, showForearm, debug)
      hands.R.update(poses.R, stats, showForearm, debug)
    },
    dispose() { parent.remove(root); mats.L.dispose(); mats.R.dispose(); [...ends.L, ...ends.R].forEach((m) => m.dispose()) },
  }
}
