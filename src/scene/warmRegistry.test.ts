import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { pendingWarmJobs, registerWarm } from './warmRegistry'

const mesh = (opts: { skinned?: boolean; color?: boolean } = {}): THREE.Mesh => {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3))
  if (opts.color) g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(9), 3))
  const m = opts.skinned ? new THREE.SkinnedMesh(g, new THREE.MeshStandardMaterial()) : new THREE.Mesh(g, new THREE.MeshStandardMaterial())
  return m
}

describe('warm-up registry', () => {
  it('compiles one object per kind for an override pass, and each quad once', () => {
    const scene = new THREE.Scene()
    scene.add(mesh(), mesh(), mesh({ skinned: true }), mesh({ color: true }))
    const depth = new THREE.MeshDepthMaterial()
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial())
    const off = registerWarm({ kind: 'override', material: depth, draws: () => true }, { kind: 'quad', mesh: quad, toScreen: true })
    const done = new Set<string>()
    const jobs = pendingWarmJobs(scene, done)
    // plain, skinned and with-colour objects are three kinds; the two plain meshes share one
    expect(jobs.filter((j) => j.material === depth)).toHaveLength(3)
    const q = jobs.filter((j) => j.mesh === quad)
    expect(q).toHaveLength(1)
    expect(q[0].toScreen).toBe(true)
    // nothing is handed out twice
    expect(pendingWarmJobs(scene, done)).toHaveLength(0)
    off()
  })

  it('only offers the objects a pass draws, and forgets an unregistered pass', () => {
    const scene = new THREE.Scene()
    const a = mesh()
    const b = mesh({ skinned: true })
    scene.add(a, b)
    const normal = new THREE.MeshNormalMaterial()
    const off = registerWarm({ kind: 'override', material: normal, draws: (o) => (o as THREE.SkinnedMesh).isSkinnedMesh === true })
    const jobs = pendingWarmJobs(scene, new Set())
    expect(jobs.map((j) => j.mesh)).toEqual([b])
    off()
    expect(pendingWarmJobs(scene, new Set())).toHaveLength(0)
  })

  it('sees objects that arrive later (the hands load after the first pass over the scene)', () => {
    const scene = new THREE.Scene()
    const depth = new THREE.MeshDepthMaterial()
    const off = registerWarm({ kind: 'override', material: depth, draws: () => true })
    const done = new Set<string>()
    expect(pendingWarmJobs(scene, done)).toHaveLength(0)
    scene.add(mesh({ skinned: true }))
    expect(pendingWarmJobs(scene, done)).toHaveLength(1)
    off()
  })
})
