import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { buildRing, type RingBuild } from './ring'
import { createRingMaterial, refreshRingUniforms } from './ringMaterial'
import { findHandRigs } from './rig'
import { accessoryState, ringState } from './state'

// What the virtual hands wear. An accessory is built on the skinned hand (hands/accessories/rig.ts finds the bones and measures the skin
// there), parented under that hand's own group so it follows the hand's visibility and every pass that draws the hands (the filmed layer,
// the shadow / AO passes, the motion-blur path, the export) draws it, and posed each draw from the bone's matrix (`onBeforeRender`: the
// blur path poses the hands several times per frame, so the matrix is read when the object is drawn). To add another accessory (a
// second ring, a wristband): a builder like `ring.ts` that returns geometry in a bone's rest frame, one entry in `ACCESSORIES`.

type Built = { mesh: THREE.Mesh; geometry: THREE.BufferGeometry }

class Accessories {
  private built: Built[] = []
  private material: THREE.MeshStandardMaterial | null = null
  private seen = -1
  private waited = 0

  constructor(private root: THREE.Object3D, private gl: THREE.WebGLRenderer) {}

  private clear() {
    for (const b of this.built) {
      b.mesh.removeFromParent()
      b.geometry.dispose()
    }
    this.built = []
  }

  /** Once per frame (cheap: nothing happens while the state is unchanged and built, or while the hands are still loading, but for a short poll). */
  frame() {
    if (this.seen === accessoryState.version && (this.built.length > 0 || !ringState.enabled)) return
    if (!ringState.enabled) {
      this.clear()
      this.seen = accessoryState.version
      return
    }
    if (this.seen !== accessoryState.version) { this.clear(); this.waited = 0 }
    // hands still loading: look again every 15th frame
    if (this.waited++ % 15 !== 0) return
    const rigs = findHandRigs(this.root).filter((r) => r.hand === ringState.hand)
    if (!rigs.length) return
    const rig = rigs[0]
    const ring = buildRing(rig, ringState)
    this.seen = accessoryState.version
    if (!ring) { console.warn('ring: no first phalanx found for', ringState.hand, ringState.finger); return }
    this.add(ring, rig.mesh)
  }

  private add(r: RingBuild, skinned: THREE.SkinnedMesh) {
    this.material ??= createRingMaterial(this.gl)
    const mesh = new THREE.Mesh(r.geometry, this.material)
    mesh.name = 'ring'
    mesh.frustumCulled = false
    mesh.matrixAutoUpdate = false
    mesh.renderOrder = 5.2 // after the skin (5) and its see-through end (5.1)
    mesh.castShadow = false
    mesh.raycast = () => {}
    const bone = r.bone
    mesh.onBeforeRender = () => {
      // the skinned vertex = mesh world x bind inverse x bone matrix x (bone inverse x bind x v); the band's vertices already are in the bone's rest frame
      skinned.updateWorldMatrix(true, false)
      mesh.matrixWorld.multiplyMatrices(skinned.matrixWorld, skinned.bindMatrixInverse).multiply(bone.matrixWorld)
      refreshRingUniforms()
    }
    skinned.parent!.add(mesh)
    this.built.push({ mesh, geometry: r.geometry })
  }

  dispose() {
    this.clear()
    this.material?.dispose()
    this.material = null
  }
}

export function HandAccessories({ group }: { group: THREE.Object3D }) {
  const gl = useThree((s) => s.gl)
  const acc = useMemo(() => new Accessories(group, gl), [group, gl])
  useEffect(() => () => acc.dispose(), [acc])
  useFrame(() => acc.frame())
  return null
}
