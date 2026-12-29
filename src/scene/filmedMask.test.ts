import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { maskDraws } from './filmedMask'

const mesh = (planes: THREE.Plane[] | null) => {
  const m = new THREE.MeshBasicMaterial()
  m.clippingPlanes = planes
  return new THREE.Mesh(new THREE.BufferGeometry(), m)
}
/** Which draws show the object. */
const shownIn = (o: THREE.Object3D, draws: unknown[]) => draws.map((_, i) => i).filter((i) => o.layers.isEnabled(12 + i))

describe("the draws of the camera's mask", () => {
  const edge = [new THREE.Plane(new THREE.Vector3(0, -1, 0), 0)]

  it('cut every mesh where its own material cuts it, and show it once', () => {
    const keyboard = new THREE.Group(), hands = new THREE.Group()
    const [white, black, hand] = [mesh(edge), mesh(edge), mesh(null)]
    keyboard.add(white, black)
    hands.add(hand)
    const draws = maskDraws([keyboard, hands])
    expect(draws).toEqual([null, edge])
    expect(draws[1]).toBe(edge) // (the planes move with the camera: never a copy)
    expect([white, black, hand].map((m) => shownIn(m, draws))).toEqual([[1], [1], [0]])
  })

  it('follow a mesh whose material changes, and leave its other layers alone', () => {
    const m = mesh(edge)
    m.layers.enable(5)
    maskDraws([m])
    ;(m.material as THREE.Material).clippingPlanes = null
    const draws = maskDraws([m])
    expect(shownIn(m, [...draws, 'before'])).toEqual([0])
    expect([0, 5].map((l) => m.layers.isEnabled(l))).toEqual([true, true])
  })
})
