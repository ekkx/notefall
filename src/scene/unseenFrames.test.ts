import * as THREE from 'three'
import { expect, it } from 'vitest'
import { drawNextEmpty } from './unseenFrames'

it('empty instanced meshes are drawn once each, one a frame, with one instance; everything else as ever', () => {
  const drawn: string[] = []
  const box = new THREE.BoxGeometry(), material = () => new THREE.MeshBasicMaterial()
  const named = <T extends THREE.Object3D>(o: T, name: string) => Object.assign(o, { name })
  const notes = named(new THREE.InstancedMesh(box, material(), 10), 'notes')
  notes.count = 0
  const points = new THREE.InstancedBufferGeometry()
  points.instanceCount = 0
  const particles = named(new THREE.Mesh(points, material()), 'particles')
  const flashes = named(new THREE.InstancedMesh(box, material(), 88), 'flashes')
  const keys = named(new THREE.Mesh(box, material()), 'keys')
  const gl = {
    getRenderTarget: () => null,
    renderBufferDirect: (...[, , geometry, , o]: unknown[]) => {
      const m = o as THREE.InstancedMesh
      const n = m.isInstancedMesh ? m.count : (geometry as THREE.InstancedBufferGeometry).instanceCount ?? ''
      if (n !== 0) drawn.push(`${m.name}${n}`)
    },
  } as unknown as THREE.WebGLRenderer
  const own = gl.renderBufferDirect
  const frame = () => { for (const o of [keys, notes, particles, flashes]) gl.renderBufferDirect(new THREE.Camera(), new THREE.Scene(), o.geometry, o.material as THREE.Material, o, null) }
  const done = new Set<string>()
  const next = () => { drawn.length = 0; return [drawNextEmpty(gl, done, frame), drawn.join(' ')] }

  expect(next()).toEqual([true, 'keys notes1 flashes88'])
  expect(next()).toEqual([true, 'keys particles1 flashes88'])
  expect(next()).toEqual([false, 'keys flashes88'])
  // another program for the notes: once more
  ;(notes.material as THREE.Material).needsUpdate = true
  expect(next()).toEqual([true, 'keys notes1 flashes88'])
  expect(next()[0]).toBe(false)
  expect([notes.count, points.instanceCount, gl.renderBufferDirect]).toEqual([0, 0, own])
})
