// Skinned-mesh hands with their forearms: the rig's bones are driven straight from the HandPose joints. Bones live OUTSIDE the scene graph and we write each bone.matrixWorld ourselves:
//   position = our joint, orientation = rest orientation swung so the bone axis points at our next joint (twist from the
//   hand's lateral axis, so fingers keep their hinge plane), scale = model scale with the bone axis stretched to OUR
//   segment length. So the pose skeleton is the truth for contact; the mesh is just skinned onto it.
// Nothing is allocated per frame. The forearm runs from the wrist toward the pose's elbow (`stepArm`).

import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { flashLights } from '../keyboard/flashLights'
import { KEYBOARD_Y } from '../keyboard/layout'
import { perf } from '../scene/perfFlags'
import { BLACK_KEY_COUNT, BLACK_KEY_BOUNDS } from '../keyboard/whiteKeyShader'
import { SLOT_GLSL_SKIN, slotU } from '../keyboard/slotUniforms'
import { FIT_LIGHT_GLSL, REAL_COMMON, camAvailable, fitUniforms, patchFilmGrain, realSkinBlock, skinTune } from '../scene/photorealHost'
import { devHandModel, devHandSize, devHandSkeleton } from '../dev/mode'
import { FINGER_R, TIP_TAPER, fingerRadius } from './handDims'
import { FLASHSRC_FIT, SKIN_CONTACT, SKIN_REAL, REAL, contactUniforms, keySceneK, keyGrade } from '../scene/contactShading'
import { armU, HAND_BLEND_FILM_GLSL, HAND_BLEND_GLSL, HAND_FADE_GLSL, HAND_LIGHT_GLSL, handBlendU, handFadeU, INNER_END, KEYS_REACH_GLSL, OPAQUE_GLSL, SEE_THROUGH_GLSL, setArms } from './handFade'
import { bloomSource } from '../scene/bloomSource'
import { film } from '../scene/filmState'
import { isLinearTarget } from '../scene/linearTarget'
import { DRAWN_HAND } from './handPose'
import { setTips } from './fingertips'
import { SKIN_FAIR, SKIN_MAP_GLSL, SKIN_ROOM, handContrastGlsl, handToneGlsl, skinInRoom, skinInRoomU } from './skinLook'
import type { Hand, HandPose, HandPoses, Vec3 } from './types'
import { closeWrist } from './wristEnd'

/** The models: a hand with its forearm. Content-hashed, immutable, hosted on the sample CDN under `hands/`. `VITE_HANDS_MODEL_URL` (a base URL ending in
 *  `/`) overrides; `npm run dev` goes through Vite's `/samples-cdn` proxy (the bucket's CORS allows only notefall.app, see audio/sampler.ts). */
const FILES = { L: 'arm-l.111d9c97d4.glb', R: 'arm-r.bd5a28cd36.glb' } as const
const MODEL_BASE =
  (import.meta.env.VITE_HANDS_MODEL_URL as string | undefined) ??
  (import.meta.env.DEV ? '/samples-cdn/hands/' : 'https://samples.notefall.app/hands/')
/** Dev only (`?dev=1&handModel=local`, constant false in production): the copies under `_local/hand-model/` instead of the CDN's. */
const DEV_MODEL = import.meta.env.DEV && devHandModel()
/** Dev only: draw the pose skeleton over the mesh (`?handSkel=1`). */
const SKEL = import.meta.env.DEV && devHandSkeleton()
/** Wrist to middle fingertip the joints of `DRAWN_HAND` are given for (mm). */
const SHAPE_MM = 178

// The forearm. `t` = place along it at rest, model units (844 mm of a hand of 178), 0 at the wrist joint, + toward the elbow. The model's own forearm bones
// are replaced by a row of stations, each vertex between its two neighbours: round the wrist they follow a curve from the hand's direction into the
// forearm's, so the skin bends in an arc and keeps its cross-section; from there to the elbow they share out the hand's turn about the forearm (all of
// it at the wrist, none at the elbow).
/** How far the curve reaches into the hand and up the arm, and how far its middle lies in front of the joint. Shorter, the inner side of the bend folds. */
const BEND_HAND = 24 / 844, BEND_ARM = 24 / 844, BEND_FORWARD = 5 / 844
const BEND_STATIONS = 9, TURN_STATIONS = 8
/** Bones of the palm that reach into the curve: within it their skin bends along (over this length before it they take over from the other bones). */
const PALM_BONES = ['Thumb_Metacarpal', 'Little_Metacarpal']
const PALM_BLEND = 0.012
/** Where the point of the elbow faces: down, and this much outward (rad). On the model at rest it faces the little finger's side, ELBOW_REST toward the palm. */
const ELBOW_OUT = (20 * Math.PI) / 180, ELBOW_REST = (17 * Math.PI) / 180

export const FINGER_THICK = 1.12
const TH_MIN = 0.92, TH_MAX = 1.12
/** Share of linear-blend skinning's volume loss at a bend (1/cos(theta/2) - 1) that is given back as extra cross-section. */
const BEND_BULGE = 0.7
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
/** `u` = place on the wrist's curve (0 hand to 1 forearm; -1 = past it), `t` = rest place along the forearm, `w` = share of the hand's turn */
type Station = { bone: THREE.Bone; u: number; t: number; w: number }
/** A palm bone within the curve: moves with station `k`, from where the hand has it. */
type Carried = { bone: THREE.Bone; k: number; palm: number }
const tmpV = new THREE.Vector3()
const tmpV2 = new THREE.Vector3()
const tmpM = new THREE.Matrix4()
const tmpM2 = new THREE.Matrix4()
const tmpQ = new THREE.Quaternion()
const tmpS = new THREE.Vector3()
const armQ = new THREE.Quaternion(), armH = new THREE.Vector3(), armL = new THREE.Vector3()
const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3(), tmpC = new THREE.Vector3(), tmpD = new THREE.Vector3(), tmpE = new THREE.Vector3(), tmpF = new THREE.Vector3()

/** Right-handed (a, l', a x l') frame: l' = l with its component along a removed. */
function frameMatrix(out: THREE.Matrix4, a: THREE.Vector3, l: THREE.Vector3, alt: THREE.Vector3) {
  tmpV.copy(l).addScaledVector(a, -a.dot(l))
  if (tmpV.lengthSq() < 1e-6) tmpV.copy(alt).addScaledVector(a, -a.dot(alt))
  tmpV.normalize()
  tmpV2.crossVectors(a, tmpV)
  out.makeBasis(a, tmpV, tmpV2)
}

/**
 * A mesh's skins in the photoreal look (`userData.nfSkin`), one for each way it is drawn (`scene/SkinSss.tsx`, `NF_SSS_*` in `skin/common.ts`): `lit` works its light out and shows it,
 * `pre` and `ring` write it for the main pass, which draws `read`. The see-through part always works its light out itself: another surface can stand behind it.
 */
export type SkinSet = { lit: THREE.Material; read: THREE.Material; pre?: THREE.Material; ring?: THREE.Material }
/** Of the skin and, where it needs others, of its depth-only twin. */
type Skins = { hand: SkinSet; depth?: SkinSet }
/** All but the `lit` ones. */
const skinsOf = (...sets: (SkinSet | undefined)[]): THREE.MeshPhysicalMaterial[] =>
  sets.flatMap((k) => (k ? [k.pre, k.ring, k.read] : [])).filter((m): m is THREE.MeshPhysicalMaterial => !!m)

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
  // the forearm (only with its model): its stations, rest axis (elbow to wrist), rest lateral, the row of the palm bones' inner ends (index to little),
  // and the length scale past the wrist
  arm: Station[] = []
  private carried: Carried[] = []
  private palmRest: { bone: THREE.Bone; ibm: THREE.Matrix4 }[] = []
  private stationIbm: THREE.Matrix4[] = []
  private armAxis = new THREE.Vector3()
  private armLat = new THREE.Vector3()
  private armRow = new THREE.Vector3()
  private armK = 1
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

  constructor(hand: Hand, mat: THREE.Material, endMats: THREE.Material[], parent: THREE.Object3D, rangeX?: THREE.Vector2, zpreMat?: THREE.Material, skins: Skins | null = null) {
    this.hand = hand
    this.rangeX = rangeX
    this.sgn = hand === 'R' ? 1 : -1
    this.group.visible = false
    parent.add(this.group)
    this.mat = mat
    this.endMats = endMats
    this.zpreMat = zpreMat
    this.skins = skins
  }
  mat: THREE.Material
  /** the photoreal look's skins (their `lit` is `mat` and `zpreMat`); none in the standard look */
  skins: Skins | null
  /** depth-only twin of the skin (same discards, no lighting), drawn first so the lit skin is shaded once per pixel (dev switch `__nfPerf.zpre`) */
  zpreMat?: THREE.Material
  zpre?: THREE.SkinnedMesh
  endMats: THREE.Material[]
  ends: THREE.SkinnedMesh[] = []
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
    const url = DEV_MODEL ? `/_local/hand-model/arm-${this.hand.toLowerCase()}.glb` : MODEL_BASE + FILES[this.hand]
    const g = await new GLTFLoader().loadAsync(url)
    let mesh: THREE.SkinnedMesh | null = null
    g.scene.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh })
    if (!mesh) throw new Error('no skinned mesh')
    this.mesh = mesh
    const m = this.mesh
    // the glb carries baked base colour / roughness (G) / normal maps: put them on our skin materials
    const gm = m.material as THREE.MeshStandardMaterial
    for (const mt of [this.mat, ...this.endMats, ...skinsOf(this.skins?.hand, this.skins?.depth), ...(this.zpreMat ? [this.zpreMat] : [])] as THREE.MeshPhysicalMaterial[]) {
      mt.map = gm.map; mt.normalMap = gm.normalMap; mt.roughnessMap = gm.roughnessMap
      mt.roughness = 1
      mt.needsUpdate = true
    }
    m.removeFromParent()
    m.material = this.mat
    if (this.skins) m.userData.nfSkin = this.skins.hand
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
    const fileLen = posOf(byName.get('Middle_Tip' + sfx)!).distanceTo(posOf(byName.get('Wrist' + sfx)!))
    this.moveJoints(DRAWN_HAND.joints, rest, ibm, (n) => byName.get(n + sfx)!, fileLen / SHAPE_MM)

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
    // E[tip] restLen was read before the previous entry's was set only if order differs; chains are in order so ok.
    this.s = DRAWN_HAND.length / fileLen
    this.P = E.map(() => new THREE.Vector3())
    this.A = E.map(() => new THREE.Vector3())
    this.K = E.map(() => 1)
    this.buildArm(m, posOf(byName.get('Forearm0' + sfx)!), (n) => byName.get(n + sfx)!, DRAWN_HAND.forearm)

    // ---- rest-geometry re-proportioning (bind space; the bones stay where they are) ----
    this.reshape(m, byName, sfx)

    const closed = closeWrist(m.geometry, this.wristRest, tmpV2.copy(this.armAxis).negate(), INNER_END.at / this.s, INNER_END.high / this.s)
    // the skin that is not whole (`nfThere` < 1, handFade.ts): the opaque mesh leaves it out, a second mesh draws it see-through (its depth first, so only its nearest surface shows).
    // `aWrist` = the place along the forearm (wu, 0 at the wrist joint), the hand (0 left, 1 right; + 2 = its end inside the wrist)
    const wp = m.geometry.attributes.position as THREE.BufferAttribute
    m.geometry.setAttribute('aWrist', new THREE.BufferAttribute(Float32Array.from({ length: 2 * wp.count }, (_, q) => (q % 2 ? +(this.hand === 'R') + (q / 2 > closed ? 2 : 0) : this.armPlace(tmpV.fromBufferAttribute(wp, q / 2)) * this.s)), 2))
    for (const [k, mat] of this.endMats.entries()) {
      const end = new THREE.SkinnedMesh(m.geometry, mat)
      end.bind(m.skeleton, m.bindMatrix)
      end.frustumCulled = false
      end.renderOrder = 5 + 0.1 * k
      end.raycast = () => {}
      end.onBeforeRender = (renderer) => {
        film.beforeClear?.()
        this.refreshRange()
        // where the skin ends up: the filmed layer lays its own picture over the background at the end
        handBlendU.uHandBlend.value.x = (film.active ? bloomSource.composer !== null : isLinearTarget(renderer.getRenderTarget())) ? 1 : 0
      }
      end.matrixAutoUpdate = false
      this.ends.push(end)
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
      if (this.skins?.depth) z.userData.nfSkin = this.skins.depth
      this.group.add(z)
      this.zpre = z
    }

    const pos = m.geometry.attributes.position as THREE.BufferAttribute
    const n = pos.count
    const bp = Array.from({ length: n }, (_, i) => new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.bindMatrix))

    // how far each fingertip's pad reaches beyond its last joint
    const si = m.geometry.attributes.skinIndex as THREE.BufferAttribute
    const sw = m.geometry.attributes.skinWeight as THREE.BufferAttribute
    for (let f = 0; f < 5; f++) {
      const ei = E.findIndex((e) => e.f === f && e.next === -1 && e.kind === 'chain')
      const e = E[ei]
      const bi = byName.get(e.bone.name)!
      const bj = byName.get(E[e.prev].bone.name)!
      const a = tmpV2.copy(e.restPos).sub(E[e.prev].restPos).normalize().clone()
      let best = -Infinity
      for (let i = 0; i < n; i++) {
        let w = 0
        for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === bi || si.getComponent(i, k) === bj) w += sw.getComponent(i, k)
        if (w < 0.5) continue
        best = Math.max(best, tmpV.copy(bp[i]).sub(e.restPos).dot(a))
      }
      if (best > -Infinity) E[e.prev].padRest = best + E[e.prev].restLen
    }

    this.ready = true
  }


  /** Puts joints of the rest pose somewhere else (what the skin turns about; the skin itself stays): mm in the hand's own axes, `u` = model units a mm. */
  private moveJoints(to: Record<string, Vec3>, rest: THREE.Matrix4[], ibm: THREE.Matrix4[], bone: (name: string) => number, u: number) {
    const at = (n: string) => new THREE.Vector3().setFromMatrixPosition(rest[bone(n)])
    const w = at('Wrist')
    const roots = ['Index', 'Middle', 'Ring', 'Little'].map((f) => at(f + '_Proximal'))
    const ex = roots[3].clone().sub(roots[0]).normalize()
    const ey = roots[0].clone().add(roots[1]).add(roots[2]).add(roots[3]).multiplyScalar(0.25).sub(w)
    ey.addScaledVector(ex, -ey.dot(ex)).normalize()
    const ez = ex.clone().cross(ey).multiplyScalar(this.sgn)
    for (const [n, q] of Object.entries(to)) {
      const i = bone(n)
      rest[i].setPosition(w.clone().addScaledVector(ex, q[0] * u).addScaledVector(ey, q[1] * u).addScaledVector(ez, q[2] * u))
      ibm[i].copy(rest[i]).invert()
    }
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

  update(p: HandPose | null, debug = false) {
    this.group.visible = !!p && this.ready
    if (!p || !this.ready) return
    if (this.zpre) { this.zpre.visible = perf.zpre; for (const mt of [this.mat, ...skinsOf(this.skins?.hand)]) mt.polygonOffset = perf.zpre }
    this.step(p, debug || SKEL)
    if (import.meta.env.DEV && devHandSize() !== 1) this.resize(p, devHandSize())
  }

  private step(p: HandPose, debug: boolean) {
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
    // projected off each bone by frameMatrix.
    for (let f = 1; f < 5; f++) this.latRef[f].set(...p.hinge[f - 1])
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
        if (e.f === 0) {
          // Round 32: the thumb's roll follows the CMC / MCP / IP axes (the hand's dorsal axis carried down the chain), not the palm normal
          const r = p.thumbRef[Math.min(e.ci, 2)]
          this.thumbL.set(r[0], r[1], r[2])
          frameMatrix(this.b1, this.A[i], this.thumbL, this.ex)
        } else frameMatrix(this.b1, this.A[i], this.latRef[e.f], this.ez)
        tmpM2.multiplyMatrices(this.b1, e.restBasisT)
        tmpQ.setFromRotationMatrix(tmpM2).multiply(e.restQ)
        const th = e.th, k = this.K[i] - th
        tmpS.set(s * (th + k * e.axisL.x * e.axisL.x), s * (th + k * e.axisL.y * e.axisL.y), s * (th + k * e.axisL.z * e.axisL.z))
        e.bone.matrixWorld.compose(this.P[i], tmpQ, tmpS)
      }
    }
    this.stepArm(p)
    this.drawDebug(debug)
  }

  /** rest place of a vertex along the forearm */
  private armPlace = (v: THREE.Vector3) => tmpS.copy(this.wristRest).sub(v).dot(this.armAxis)

  /** Puts the stations in the place of the model's forearm bones: bones along the straight rest forearm and new weights for its skin (the hand's own bones
   *  keep theirs). `length` = wrist joint to elbow as drawn (wu); the model's own is longer and is shortened along the arm alone. */
  private buildArm(m: THREE.SkinnedMesh, elbowRest: THREE.Vector3, bone: (name: string) => number, length: number) {
    this.armAxis.copy(this.wristRest).sub(elbowRest)
    const own = this.armAxis.length()
    this.armAxis.normalize()
    const base = (f: number) => this.entries.find((e) => e.f === f && e.base)!.restPos
    this.armRow.copy(base(4)).sub(base(1))
    this.armLat.copy(this.restEx).addScaledVector(this.armAxis, -this.restEx.dot(this.armAxis)).normalize()
    this.armK = (length / this.s - BEND_ARM) / (own - BEND_ARM)
    for (let k = 0; k < BEND_STATIONS; k++) {
      const u = k / (BEND_STATIONS - 1)
      this.arm.push({ bone: new THREE.Bone(), u, t: BEND_ARM * u * u - BEND_HAND * (1 - u) * (1 - u) - BEND_FORWARD, w: 1 })
    }
    for (let k = 1; k <= TURN_STATIONS; k++) {
      const x = k / TURN_STATIONS
      this.arm.push({ bone: new THREE.Bone(), u: -1, t: BEND_ARM - BEND_FORWARD + (own - BEND_ARM) * x, w: 1 - x })
    }
    const bones = m.skeleton.bones.slice(), ibm = m.skeleton.boneInverses.slice()
    const first = bones.length, count = this.arm.length
    frameMatrix(tmpM, this.armAxis, this.armLat, this.restEz)
    for (const st of this.arm) {
      bones.push(st.bone)
      tmpM.setPosition(tmpV.copy(this.wristRest).addScaledVector(this.armAxis, -st.t))
      this.stationIbm.push(tmpM.clone().invert())
    }
    ibm.push(...this.stationIbm)

    const pos = m.geometry.attributes.position, si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight
    const index = new Uint16Array(pos.count * 4), weight = new Float32Array(pos.count * 4)
    const wrist = bone('Wrist'), along = [wrist, ...['Forearm1', 'Forearm0', 'Elbow'].map(bone)], palms = PALM_BONES.map(bone)
    const carriedBy = (palm: number, k: number) => {
      let q = this.carried.findIndex((c) => c.palm === palm && c.k === k)
      if (q < 0) q = this.carried.push({ bone: new THREE.Bone(), k, palm }) - 1
      return first + count + q
    }
    const v = new THREE.Vector3()
    for (let i = 0; i < pos.count; i++) {
      const t = this.armPlace(v.fromBufferAttribute(pos, i))
      let inf: [bone: number, weight: number][] = []
      let share = 0 // of the wrist and the forearm
      for (let j = 0; j < 4; j++) {
        const b = si.getComponent(i, j), w = sw.getComponent(i, j)
        if (along.includes(b)) share += w
        else if (w > 0) inf.push([b, w])
      }
      // the stations before and after the vertex: k - 1 and k, `x` between them
      let k = this.arm.findIndex((st) => st.t > t)
      if (k < 0) k = count
      const x = k > 0 && k < count ? (t - this.arm[k - 1].t) / (this.arm[k].t - this.arm[k - 1].t) : 0
      const into = (t - this.arm[0].t + PALM_BLEND) / PALM_BLEND
      if (into > 0) {
        // toward the curve the small shares of the other bones go over to the wrist; the strongest of PALM_BONES stays and bends along
        const u = Math.min(1, into), keep = 1 - u * u * (3 - 2 * u)
        const own = inf.filter(([b]) => palms.includes(b)).sort((p, q) => q[1] - p[1])[0]?.[0]
        inf = inf.flatMap(([b, w]): typeof inf => {
          if (b === own) return k > 0 ? [[carriedBy(palms.indexOf(b), k - 1), w * (1 - x)], [carriedBy(palms.indexOf(b), Math.min(k, count - 1)), w * x]] : [[b, w]]
          share += w * (1 - keep)
          return w * keep > 1e-5 ? [[b, w * keep]] : []
        })
      }
      if (k === 0) inf.push([wrist, share])
      else if (k === count) inf.push([first + k - 1, share])
      else inf.push([first + k - 1, share * (1 - x)], [first + k, share * x])
      inf.sort((p, q) => q[1] - p[1]).length = Math.min(4, inf.length)
      const sum = inf.reduce((q, p) => q + p[1], 0) || 1
      inf.forEach(([b, w], j) => { index[i * 4 + j] = b; weight[i * 4 + j] = w / sum })
    }
    m.geometry.setAttribute('skinIndex', new THREE.BufferAttribute(index, 4))
    m.geometry.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4))
    this.palmRest = [wrist, ...palms].map((b) => ({ bone: bones[b], ibm: ibm[b] }))
    for (const c of this.carried) { bones.push(c.bone); ibm.push(new THREE.Matrix4()) }
    m.bind(new THREE.Skeleton(bones, ibm), m.bindMatrix)
  }

  /** The forearm: from the wrist toward the pose's elbow, always as long as `DRAWN_HAND` has it. The hand stays where the pose has it. */
  private stepArm(p: HandPose) {
    const s = this.s
    const wrist = tmpB.set(p.wrist[0], p.wrist[1], p.wrist[2])
    const a = tmpC.set(wrist.x - p.elbow[0], wrist.y - p.elbow[1], wrist.z - p.elbow[2]).normalize()
    // the rest forearm carried along by the hand: where the arm would point with a straight wrist
    tmpM.extractRotation(this.delta)
    armH.copy(this.armAxis).applyMatrix4(tmpM)
    armL.copy(this.armLat).applyMatrix4(tmpM)
    // the hand's turn about the forearm, counted from the elbow's own side. The drawn hand turns with its knuckles, which also tilt as the palm cups; the
    // forearm follows the inner ends of the palm bones (`cup` = the angle between the two)
    const lat = tmpD.copy(armL).applyQuaternion(armQ.setFromUnitVectors(armH, a))
    const row = tmpE.copy(this.armRow).applyMatrix4(tmpM)
    row.addScaledVector(armH, -row.dot(armH))
    const now = tmpF.set(p.bases[4][0] - p.bases[1][0], p.bases[4][1] - p.bases[1][1], p.bases[4][2] - p.bases[1][2])
    const cup = Math.atan2(tmpS.crossVectors(row, now).dot(armH), row.dot(now))
    lat.applyAxisAngle(a, cup)
    const side = tmpE.set(this.sgn * Math.sin(ELBOW_OUT), 0, -Math.cos(ELBOW_OUT))
    side.addScaledVector(a, -side.dot(a)).normalize().applyAxisAngle(a, -this.sgn * ELBOW_REST)
    let turn = Math.atan2(tmpF.crossVectors(side, lat).dot(a), side.dot(lat))
    const level = -this.sgn * (Math.PI / 2 - ELBOW_OUT - ELBOW_REST) // a level hand's: the turn stays within half a turn of it
    if (turn - level > Math.PI) turn -= 2 * Math.PI
    else if (turn - level < -Math.PI) turn += 2 * Math.PI
    for (const st of this.arm) {
      const u = st.u, along = tmpA
      if (u >= 0) {
        along.copy(armH).multiplyScalar(BEND_HAND * (1 - u)).addScaledVector(a, BEND_ARM * u).normalize()
        tmpF.copy(armL).applyQuaternion(armQ.setFromUnitVectors(armH, along)).applyAxisAngle(along, cup * u)
        tmpS.copy(wrist).addScaledVector(armH, (BEND_FORWARD + BEND_HAND * (1 - u) * (1 - u)) * s).addScaledVector(a, -BEND_ARM * u * u * s)
      } else {
        along.copy(a)
        tmpF.copy(side).applyAxisAngle(a, turn * st.w)
        tmpS.copy(wrist).addScaledVector(armH, BEND_FORWARD * s).addScaledVector(a, -(BEND_ARM + (st.t + BEND_FORWARD - BEND_ARM) * this.armK) * s)
      }
      frameMatrix(st.bone.matrixWorld, along, tmpF, this.ez)
      st.bone.matrixWorld.scale(tmpF.set(u < 0 ? s * this.armK : s, s, s)).setPosition(tmpS)
    }
    const hand = this.palmRest[0]
    const back = tmpM.multiplyMatrices(hand.bone.matrixWorld, hand.ibm).invert()
    for (const c of this.carried) {
      const palm = this.palmRest[1 + c.palm]
      c.bone.matrixWorld.multiplyMatrices(this.arm[c.k].bone.matrixWorld, this.stationIbm[c.k]).multiply(back).multiply(tmpM2.multiplyMatrices(palm.bone.matrixWorld, palm.ibm))
    }
  }

  /** Dev only: the posed hand drawn `k` times as large round the middle of its fingertips on the keys. */
  private resize(p: HandPose, k: number) {
    const tips = p.fingers.map((f) => f[3])
    const x = tips.reduce((q, t) => q + t[0], 0) / 5, y = tips.reduce((q, t) => q + t[1], 0) / 5
    tmpM.makeScale(k, k, k).setPosition(x * (1 - k), y * (1 - k), 0)
    for (const b of this.mesh.skeleton.bones) b.matrixWorld.premultiply(tmpM)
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
}

// Matte, slightly darker than a plain skin tone: the keys multiply their albedo by the same brightness and sit in the same light.

// A grey multiplier on the model's baked skin map.
const SKIN = { L: 0xf0f0f0, R: 0xf0f0f0 }
/** The look (its color, room light and contrast: `skinLook.ts`): the lit keys' light only on the parts near them.
 *  SKIN_GAIN scales the unlit skin and the fill (handsBrightness 0.7), FLASH_GAIN the key light (calibrated at handsFlashLight 0.7, not the default). */
const SKIN_GAIN = 0.36 * Math.pow(3, 1 / 2.2), FLASH_GAIN = 8
/** (`SKIN_ROOM` is meant for a handsBrightness of 0.7) */
const ROOM_GAIN = SKIN_ROOM.standard / Math.pow(0.7 * SKIN_GAIN, 2.2)
/** The key light: Gaussian falloff from each lit key (the keys' own widths × LIGHT_FALL_X / _Y: tighter than on the keys), half wrap / half lambert,
 *  a soft specular, LIGHT_ALBEDO_MIX of it through the skin colour, its colour saturated LIGHT_SAT, and the sum softly saturated (LIGHT_SOFT). A small
 *  share of the same light glows from the hit line (HIT_LINE_GLOW). */
const LIGHT_FALL_X = 1.15 * 3.33, LIGHT_FALL_Y = 1.15 * 1.2, GLOW_FALL_X = 0.6 * 3.33, LIGHT_SPEC = 0.12, LIGHT_ALBEDO_MIX = 0.5, LIGHT_SAT = 1.3, LIGHT_SOFT = 0.5
const HIT_LINE_GLOW = 0.7 * 0.8 * 0.3
/** A soft fill from the keyboard / hit-line side (up the frame, a little toward the camera), strongest over the keys, fading to the wrist
 *  (world y over FILL_Y0..FILL_Y1 above the keys' front edge). None of it away from any lit key (FILL_REACH: the sideways reach of "near" in
 *  the key glow's falloff units, 0.5 ≈ 5 white keys to 1/e), so fingertips far from the light don't glow. */
const FILL = 3.5, FILL_Y0 = -0.5, FILL_Y1 = 0.9, FILL_REACH = 0.5
/** LOD bias on the skin's colour and normal maps: their pixel-sized detail (pores, fine creases) read as drawn. */
const SKIN_MAP_SOFT = 1.5

/** Which arm is nearer to the eye where the two come closest: elbow to middle knuckle, against each other. */
export function nearer(l: HandPose, r: HandPose, eye: THREE.Vector3): Hand {
  const [p, a, q, b] = [l.elbow, l.fingers[2][0], r.elbow, r.fingers[2][0]].map((v) => new THREE.Vector3(...v))
  a.sub(p); b.sub(q)
  const w = p.clone().sub(q)
  const aa = a.dot(a), bb = b.dot(b), ab = a.dot(b), aw = a.dot(w), bw = b.dot(w)
  const cut = (v: number) => Math.min(1, Math.max(0, v))
  const det = aa * bb - ab * ab
  const s = det > 1e-6 ? cut((ab * bw - bb * aw) / det) : 0.5
  const t = cut((ab * s + bw) / bb)
  return p.addScaledVector(a, cut((ab * t - aw) / aa)).distanceToSquared(eye) < q.addScaledVector(b, t).distanceToSquared(eye) ? 'L' : 'R'
}

/** `oneTarget`: the skin's prepass may only write one target (`onDirect3D` in `scene/programs.ts`). */
export function createMeshHands(parent: THREE.Object3D, oneTarget = false) {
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
  /** what is clear of the arms is drawn from here on in the order of the frame */
  let endOrder = 5
  const handX = { L: { value: new THREE.Vector2(-99, 99) }, R: { value: new THREE.Vector2(-99, 99) } }
  const mkMat = (c: number, part: 'hand' | 'endDepth' | 'end' | 'zpre' = 'hand', hand: Hand = 'L', pass?: 'PRE' | 'RING' | 'READ', pack = false) => {
    const mat = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.82, metalness: 0, specularIntensity: 0.25, envMapIntensity: 0, side: THREE.DoubleSide })
    if (part === 'end' || part === 'endDepth') { mat.transparent = true; mat.forceSinglePass = true; mat.defines = { ...mat.defines, WRIST_END: '' } }
    if (pass) mat.defines = { ...mat.defines, [`NF_SSS_${pass}`]: '' }
    if (pack) mat.defines = { ...mat.defines, NF_SSS_PACK: '' }
    if (pack) Object.assign(mat, { glslVersion: THREE.GLSL3 }) // (then three leaves the output to it)
    if (part === 'zpre') { mat.colorWrite = false; mat.defines = { ...mat.defines, WRIST_DEPTH: '' } } // the skin's depth alone (same discards): drawn before it, so the lighting runs once per pixel
    if (part === 'endDepth') { mat.colorWrite = false; mat.defines = { ...mat.defines, WRIST_DEPTH: '' } } // depth only: its colour is never written, so none of the lighting below is run
    // cheap AO (contact darkening toward the key plane, world z) + a barely visible neutral rim; matte skin, no sheen.
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, lightU, handFadeU, handBlendU, skinInRoomU)
      sh.uniforms.uHandX = handX[hand]
      Object.assign(sh.uniforms, armU(hand))
      // the hands' own shadow / AO / march maps (declared by SKIN_CONTACT.common): without the uniform objects the program's copies stay 0 and every contact term is inert
      if (SKIN_CONTACT.common) Object.assign(sh.uniforms, contactUniforms)
      if (SKIN_REAL) Object.assign(sh.uniforms, skinTune)
      if (SKIN_REAL && FLASHSRC_FIT) { Object.assign(sh.uniforms, fitUniforms); sh.uniforms.uBlackBounds = { value: BLACK_KEY_BOUNDS }; sh.uniforms.uKeySceneK = keySceneK; sh.uniforms.uKeyGrade = keyGrade }
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vSkinW;\nattribute vec2 aWrist;\nvarying float vAlong;\nvarying float vEnd;' + (SKIN_CONTACT.common ? '\nvarying vec4 vNfClip;' : ''))
        .replace('#include <project_vertex>', '#include <project_vertex>\nvSkinW = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvAlong = aWrist.x;\nvEnd = step(1.5, aWrist.y);\n' + SKIN_CONTACT.vertex)
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
          #ifdef NF_SSS_PACK
          layout(location = 0) out highp uvec4 nfPacked;
          vec4 nfShown;
          #define gl_FragColor nfShown
          #endif
          varying vec3 vSkinW;
          varying float vAlong;
          varying float vEnd;
          ${SLOT_GLSL_SKIN}
          uniform float uBright;
          ${SKIN_REAL && FLASHSRC_FIT ? 'uniform vec2 uKeySceneK;\nuniform vec4 uKeyGrade;' : ''}
          uniform float uSkinGain;
          uniform vec3 uSkinInRoom;
          uniform float uFlashStrength;
          uniform vec2 uFlashFall;
          uniform vec4 uArm[2];
          ${HAND_FADE_GLSL}
          ${HAND_LIGHT_GLSL}
          ${KEYS_REACH_GLSL}
          ${HAND_BLEND_GLSL}
          ${SKIN_MAP_GLSL}
          ${handContrastGlsl(REAL ? 'photoreal' : 'standard')}
          ${SKIN_CONTACT.common}
          ${SKIN_REAL ? REAL_COMMON : ''}
          ${SKIN_REAL && FLASHSRC_FIT ? `#define BLACK_KEY_COUNT ${BLACK_KEY_COUNT}\nuniform vec4 uBlackBounds[BLACK_KEY_COUNT];\n${FIT_LIGHT_GLSL}` : ''}`)
        // (first of all: no light is worked out for skin that is not there, or drawn by the other mesh)
        .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
          float nfArm = vEnd > 0.5 ? nfEndThere(vSkinW, uArm[0], uArm[1]) : nfArmThere(vSkinW, uArm[0], uArm[1], cameraPosition), nfThere = nfArm * uArm[0].w;
          #ifdef WRIST_END
          ${SEE_THROUGH_GLSL}
          float nfSheen = nfArm; // (what the skin mirrors goes sooner than the skin: what would be left at the end is a pale light)
          #else
          ${OPAQUE_GLSL}
          const float nfSheen = 1.0;
          #endif
          // (nor for the skin seen from inside, through the clear end; looked at along the arm, all but a little of it round the rim of the hand's own end: it would be a ring round that)
          bool nfOpen = dot(normalize(vSkinW - cameraPosition), uArm[1].xyz) < -0.75;
          vec2 nfInside = nfOpen ? vec2(${(INNER_END.at + 0.1).toFixed(2)}, 0.0) : vec2(-0.4, -0.2);
          if (nfArm < 1.0 ? !gl_FrontFacing : vAlong > nfInside.x && dot(normalize(vNormal), normalize(vViewPosition)) < nfInside.y) discard;`)
        .replace('#include <map_fragment>', `#ifdef USE_MAP
          diffuseColor.rgb *= nfSkinMap(map, vMapUv, ${SKIN_REAL ? 'uSkinMapQ.x' : SKIN_MAP_SOFT.toFixed(2)} + 6.0 * vEnd);
          #endif
          ${SKIN_REAL && FLASHSRC_FIT ? 'diffuseColor.rgb *= uSkinAlb; // the skin albedo multiplier of the photoreal room (the grey taken back, times the skin tone)' : ''}`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
          ${SKIN_REAL && FLASHSRC_FIT ? 'reflectedLight.indirectDiffuse *= uKeySceneK.x; reflectedLight.directDiffuse *= uKeySceneK.y; // the keys\' own share of the scene lights (modelKeys.ts)' : ''}`)
        .replace('#include <normal_fragment_maps>', `#if defined( USE_NORMALMAP_TANGENTSPACE )
          vec3 mapN = texture(normalMap, vNormalMapUv, ${SKIN_REAL ? 'uSkinMapQ.x' : SKIN_MAP_SOFT.toFixed(2)}).xyz * 2.0 - 1.0;
          mapN.xy *= normalScale;
          ${SKIN_REAL ? 'if (uSkinSw.x > 0.5) { nfSkinRelief(vNormalMapUv, length(fwidth(vNormalMapUv))); mapN = nfSkinMicroK(mapN, 1.0); }' : ''}
          if (vEnd > 0.5) mapN = vec3(0.0, 0.0, 1.0);
          normal = normalize(tbn * mapN);
          #else
          #include <normal_fragment_maps>
          #endif
          // (what is left to be seen of the wrist from inside, round the hand's end, goes over into that)
          if (nfOpen && vAlong > -0.4 && !gl_FrontFacing) {
            normal = nonPerturbedNormal = normalize((viewMatrix * vec4(uArm[1].xyz, 0.0)).xyz);
            #if defined( USE_NORMALMAP_TANGENTSPACE )
            tbn = mat3(vec3(0.0), vec3(0.0), normal);
            #endif
          }`)
        .replace('#include <opaque_fragment>', `
          #ifdef WRIST_END
          diffuseColor.a *= nfThere;
          #endif
          #ifndef WRIST_DEPTH
          ${SKIN_REAL ? realSkinBlock(!!SKIN_CONTACT.common) : `          float skinAO = mix(0.62, 1.0, smoothstep(0.02, 0.5, vSkinW.z));
          float grazing = pow(1.0 - clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0), 2.5);
          #ifdef WRIST_END
          outgoingLight = mix(totalDiffuse, outgoingLight, nfSheen);
          #endif
          outgoingLight = (outgoingLight * skinAO + vec3(0.03) * uBright * nfSheen * grazing * (0.4 + 0.6 * skinAO)) * (${ROOM_GAIN.toFixed(3)} * uSkinGain) * uSkinInRoom;
          vec3 fillAdd = vec3(0.0);
          {
            // fill: light from the keyboard / hit-line side (up the frame, a little toward the camera), fading to the wrist
            vec3 nF = normalize(inverseTransformDirection(normal, viewMatrix));
            float fillLam = pow(clamp(dot(nF, normalize(vec3(0.0, 0.8, 0.6))) * 0.5 + 0.5, 0.0, 1.0), 1.5);
            float fillY = smoothstep(${FILL_Y0.toFixed(2)}, ${FILL_Y1.toFixed(2)}, vSkinW.y - ${KEYBOARD_Y.toFixed(3)});
            fillAdd = diffuseColor.rgb * (${FILL.toFixed(2)} * uBright * fillLam * fillY) * uSkinGain;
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
          // the fill only where a lit key is near
          outgoingLight += fillAdd * fillOpen;
          ${SKIN_CONTACT.apply}
`}
          // (what the passes before the skin's own write is light inside the skin: this comes after it)
          #if !defined( NF_SSS_PRE ) && !defined( NF_SSS_RING )
          outgoingLight *= nfHandLight(vSkinW, uArm[1]);
          #endif
          #endif
          #include <opaque_fragment>`)
        .replace('#include <tonemapping_fragment>', handToneGlsl(camAvailable()))
        .replace('#include <dithering_fragment>', `#include <dithering_fragment>
          #ifdef NF_SSS_PACK
          #ifdef WRIST_DEPTH
          nfPacked = uvec4(0u);
          #else
          vec4 nfA = gl_FragColor, nfB = nfOut1;
          #ifdef NF_SSS_PRE
          if (uSssShares > 0.5) { nfA = nfOut2; nfB = nfOut3; }
          #endif
          nfPacked = uvec4(packHalf2x16(nfA.xy), packHalf2x16(nfA.zw), packHalf2x16(nfB.xy), packHalf2x16(nfB.zw));
          #endif
          #endif`)
        .replace('#include <colorspace_fragment>', `#include <colorspace_fragment>
          #if defined( WRIST_END ) && !defined( WRIST_DEPTH )
          ${camAvailable() ? HAND_BLEND_FILM_GLSL : 'gl_FragColor = nfBlendOver(gl_FragColor.rgb, gl_FragColor.a);'}
          #endif`)
    }
    patchFilmGrain(mat)
    return mat
  }
  const mats = { L: mkMat(SKIN.L, 'hand', 'L'), R: mkMat(SKIN.R, 'hand', 'R') }
  const ends = { L: [mkMat(SKIN.L, 'endDepth', 'L'), mkMat(SKIN.L, 'end', 'L')], R: [mkMat(SKIN.R, 'endDepth', 'R'), mkMat(SKIN.R, 'end', 'R')] }
  // the depth pre-pass twin and the skin's depth offset exist only in the photoreal look (the standard hands are drawn once, as they always were)
  const zpres = REAL ? { L: mkMat(SKIN.L, 'zpre', 'L'), R: mkMat(SKIN.R, 'zpre', 'R') } : { L: undefined, R: undefined }
  const skinsFor = (h: Hand): Skins | null => {
    if (!(SKIN_REAL && SKIN_CONTACT.common)) return null
    const hand = (pass: 'PRE' | 'RING' | 'READ') => mkMat(SKIN[h], 'hand', h, pass, oneTarget && pass !== 'READ')
    // (packed, the depth-only twin needs one too: what a program writes has to be of the target's kind, also where nothing is written)
    const z = zpres[h], zpack = oneTarget && z ? mkMat(SKIN[h], 'zpre', h, undefined, true) : undefined
    return {
      hand: { lit: mats[h], pre: hand('PRE'), ring: hand('RING'), read: hand('READ') },
      ...(z && zpack && { depth: { lit: z, read: z, pre: zpack, ring: zpack } }),
    }
  }
  const skins = { L: skinsFor('L'), R: skinsFor('R') }
  if (REAL) for (const m of [mats.L, mats.R, ...skinsOf(skins.L?.hand, skins.R?.hand)]) { m.polygonOffsetFactor = 0; m.polygonOffsetUnits = -2 } // (on only while the depth twin is drawn; a slope-scaled factor lifted the skin at silhouettes and left isolated dark pixels with the silhouette ring)
  const hands = { L: new MeshHand('L', mats.L, ends.L, root, handX.L.value, zpres.L, skins.L), R: new MeshHand('R', mats.R, ends.R, root, handX.R.value, zpres.R, skins.R) }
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
    /** What a half clear arm is blended with: how bright the background is (sRGB, 0..1), and the notes, unless they stand before the arms (`beforeArms`). */
    setBehind(brightness: number, beforeArms: boolean) {
      handBlendU.uHandBlend.value.y = brightness
      endOrder = beforeArms ? 1 : 5
    },
    /** Per-frame lighting: `brightness` = resolved keyboardBrightness, `skin` = handsBrightness (the scene-lit skin only, not the
     *  flash lights; perceptual: 2 looks about twice as bright, so the gain is skin^2.2 in linear light), `flashLight` = handsFlashLight (0 = off),
     *  `room` = the light of the room (`skinInRoom`). */
    setLighting(brightness: number, skin: number, flashLight: number, room: Parameters<typeof skinInRoom>[1]) {
      if (!REAL) skinInRoom('standard', room) // (photoreal's: `applyPhotoLook`)
      lightU.uBright.value = brightness
      lightU.uSkinGain.value = Math.pow(Math.max(0, skin) * SKIN_GAIN, 2.2)
      lightU.uFlashStrength.value = REAL ? flashLights.strength * flashLights.boost : flashLights.strength * flashLights.boost * flashLight * FLASH_GAIN
      lightU.uFlashFall.value.set(flashLights.falloffX, flashLights.falloffY)
      mats.L.color.setHex(SKIN.L).multiplyScalar(brightness); mats.R.color.setHex(SKIN.R).multiplyScalar(brightness)
      if (!REAL) for (const { color } of [mats.L, mats.R]) color.setRGB(color.r * SKIN_FAIR.standard[0], color.g * SKIN_FAIR.standard[1], color.b * SKIN_FAIR.standard[2])
      for (const h of ['L', 'R'] as const) for (const m of [ends[h][1], ...skinsOf(skins[h]?.hand)]) m.color.copy(mats[h].color)
    },
    /** `eye` = where the camera is. With neither hand there the passes that look for the hands (shade, light, reflection) find none and do nothing. */
    update(poses: HandPoses, eye: THREE.Vector3, debug = false) {
      root.visible = !!(poses.L || poses.R)
      setArms(poses)
      setTips(poses)
      // the see-through skin farther from the eye is drawn first, so the nearer arm covers it as far as that one is still there
      const near = poses.L && poses.R ? nearer(poses.L, poses.R, eye) : null
      for (const h of ['L', 'R'] as const) hands[h].ends.forEach((m, k) => { m.renderOrder = endOrder + 0.1 * k + (h === near ? 0.2 : 0) })
      hands.L.update(poses.L, debug)
      hands.R.update(poses.R, debug)
    },
    dispose() { setTips({ L: null, R: null }); parent.remove(root); mats.L.dispose(); mats.R.dispose(); [...ends.L, ...ends.R, ...skinsOf(...[skins.L, skins.R].flatMap((k) => [k?.hand, k?.depth]))].forEach((m) => m.dispose()) },
  }
}
