import * as THREE from 'three'
import { expect, it } from 'vitest'
import { closeWrist } from './wristEnd'

/** An open tube that gets wider toward the elbow (down the y axis), its skin turned by the bones 0 to 9 along it. */
function tube(): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(1, 2, 10, 24, 40, true)
  const n = g.attributes.position.count, along = (i: number) => 5 - g.attributes.position.getY(i)
  g.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(Array.from({ length: 4 * n }, (_, q) => (q % 4 ? 0 : Math.min(9, Math.floor(along(q / 4))))), 4))
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: 4 * n }, (_, q) => (q % 4 ? 0 : 1)), 4))
  return g
}
const joint = new THREE.Vector3(0, 5, 0), elbow = new THREE.Vector3(0, -1, 0)

it('the hand gets a closed end inside its wrist, turned to the elbow, with the bones of the skin around it', () => {
  const g = tube(), was = g.attributes.position.count, from = g.index!.count, first = closeWrist(g, joint, elbow, 2, 1.5)
  expect(first).toBe(was)
  const p = g.attributes.position, at = (i: number) => new THREE.Vector3().fromBufferAttribute(p, i)
  for (let i = first; i < p.count; i++) {
    const { x, y, z } = at(i), along = 5 - y
    expect(along).toBeGreaterThan(2 - 1e-5)
    expect(along).toBeLessThan(3.5 + 1e-5)
    expect(Math.hypot(x, z)).toBeLessThan(1 + along / 10) // (within the skin)
    expect(Math.abs(g.attributes.skinIndex.getX(i) - along)).toBeLessThan(1.3)
    expect(new THREE.Vector3().fromBufferAttribute(g.attributes.normal as THREE.BufferAttribute, i).dot(elbow)).toBeGreaterThan(-1e-6)
  }
  // every way in from the elbow ends at it, and at its front
  const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', p).setIndex([...(g.index!.array as Uint16Array)].slice(from)), new THREE.MeshBasicMaterial())
  for (let i = 0; i < 60; i++) {
    const r = 1.1 * Math.sqrt((i + 0.5) / 60), a = i * 2.4
    expect(new THREE.Raycaster(new THREE.Vector3(r * Math.cos(a), -5, r * Math.sin(a)), new THREE.Vector3(0, 1, 0)).intersectObject(mesh).length).toBeGreaterThan(0)
  }
})
