import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { KEYBOARD_Y, NOTE_HIT_Y } from '../keyboard/layout'
import { between, cameraOf, clearOf, CLASSIC_UP, isClassicUp, kept, LOWEST, orbitOf, settled, shift, turn, type Orbit } from './orbit'

const START = { cameraPos: [0, 0, 12] as [number, number, number], cameraLookAt: [0, 0, 0] as [number, number, number], cameraUp: [0, 1, 0] as [number, number, number] }
const at = (o: Partial<Orbit>): Orbit => ({ target: [0, 0, 0], distance: 12, heading: 0, height: 90, roll: 0, ...o })
const seen = (c: ReturnType<typeof cameraOf>) => {
  const cam = new THREE.PerspectiveCamera(32, 16 / 9)
  cam.position.set(...c.cameraPos)
  cam.up.set(...c.cameraUp)
  cam.lookAt(...c.cameraLookAt)
  cam.updateMatrixWorld()
  return (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).project(cam)
}

describe('orbit', () => {
  it('gives the start back exactly', () => {
    expect(orbitOf(START)).toEqual(at({}))
    expect(cameraOf(orbitOf(START))).toEqual(START)
    expect(isClassicUp(cameraOf(at({})).cameraUp)).toBe(true)
  })

  it('comes back to the same camera from every place', () => {
    for (const heading of [-170, -90, -30, 0, 45, 90, 135, 180]) for (const height of [5, 33, 70, 89.9, 90]) for (const roll of height === 90 ? [0] : [0, 25, -120]) {
      const o = at({ heading, height, roll, distance: 7, target: [1, -0.9, 0.2] })
      const back = orbitOf(cameraOf(o))
      expect(back.heading).toBeCloseTo(heading, 5)
      expect(back.height).toBeCloseTo(height, 5)
      expect(back.roll).toBeCloseTo(roll, 5)
      expect(back.distance).toBeCloseTo(7, 9)
    }
  })

  it('shows the piano the right way up from everywhere', () => {
    for (let heading = -180; heading < 180; heading += 15) for (const height of [5, 30, 60, 85]) {
      const p = seen(cameraOf(at({ heading, height })))
      expect(p(0, 0, 1).y).toBeGreaterThan(p(0, 0, 0).y)
      expect(p(0, 0, 1).x).toBeCloseTo(p(0, 0, 0).x, 6)
    }
  })

  it('from behind the high keys are on the left and the player is far away', () => {
    const p = seen(cameraOf(at({ heading: 180, height: 33 })))
    expect(p(5, 0, 0).x).toBeLessThan(0)
    expect(p(0, KEYBOARD_Y, 0).y).toBeGreaterThan(p(0, NOTE_HIT_Y, 0).y)
  })

  it('knows the cameras from before: tilted to the front, sideways, and upside down behind', () => {
    const c = (cameraPos: [number, number, number]) => orbitOf({ cameraPos, cameraLookAt: [0, 0, 0] })
    expect(c([0, -6, 6])).toMatchObject({ heading: 0, roll: 0 })
    expect(c([0, -6, 6]).height).toBeCloseTo(45, 9)
    expect(Math.abs(c([0, 6, 6]).roll)).toBeCloseTo(180, 6)
    expect(Math.abs(c([6, 0, 6]).roll)).toBeCloseTo(90, 6)
    // the same picture from what it is taken apart into
    const now = seen(cameraOf(c([4, 3, 7])))
    const then = seen({ cameraPos: [4, 3, 7], cameraLookAt: [0, 0, 0], cameraUp: [...CLASSIC_UP] as [number, number, number] })
    for (const [x, y, z] of [[1, 2, 0], [-4, -1, 0.3]]) expect(now(x, y, z).distanceTo(then(x, y, z))).toBeLessThan(1e-9)
  })

  it('passing over the top it neither flips nor spins', () => {
    let o = at({ height: 80, heading: 20 })
    for (let i = 0; i < 40; i++) o = turn(o, 0, 1)
    expect(o).toMatchObject({ height: 90, heading: 20, roll: 0 })
    const a = seen(cameraOf(turn(o, 0, -0.01)))(3, 1, 0)
    expect(a.distanceTo(seen(cameraOf(o))(3, 1, 0))).toBeLessThan(1e-3)
  })

  it('goes round without an end', () => {
    let o = at({ height: 40 })
    for (let i = 0; i < 73; i++) o = turn(o, 5, 0)
    expect(o.heading).toBeCloseTo(-5, 9)
  })

  it('stays over the floor and out of keys, hands and arms', () => {
    for (let heading = -180; heading < 180; heading += 7) for (const height of [-20, 5, 20, 60, 90]) for (const distance of [0.1, 1, 3, 8]) for (const y of [-3, -1, 0, 4]) {
      const o = kept(at({ heading, height, distance, target: [2, y, 0] }))
      const [x, py, z] = cameraOf(o).cameraPos
      expect(z).toBeGreaterThan(0.29)
      expect(o.height).toBeGreaterThanOrEqual(LOWEST)
      const inside = Math.abs(x) < 6.2 && py > KEYBOARD_Y - 1.6 && py < NOTE_HIT_Y + 0.2 && z < 1.4
      expect(inside).toBe(false)
    }
  })

  it('takes the distance up again where there is room', () => {
    const target: [number, number, number] = [0, -1, 0]
    expect(clearOf(target, 0, 10, 2)).toBeGreaterThan(2)
    expect(clearOf(target, 0, 90, 2)).toBe(2)
    expect(kept(at({ target, height: 90, distance: clearOf(target, 0, 10, 2) }), 2).distance).toBe(2)
  })

  it('shifts with the pointer, and no farther than the limits', () => {
    const o = shift(at({ heading: 180, height: 90 }), 1, 0)
    expect(o.target[0]).toBeCloseTo(1, 9) // (from behind the picture's right is the low end)
    const p = seen(cameraOf(shift(at({ heading: 130, height: 40 }), 0.5, 0.25)))
    const q = seen(cameraOf(at({ heading: 130, height: 40 })))
    expect(p(0, 0, 0).x).toBeGreaterThan(q(0, 0, 0).x)
    expect(p(0, 0, 0).y).toBeLessThan(q(0, 0, 0).y)
    expect(shift(at({}), -500, 0).target[0]).toBe(10)
  })

  it('goes between two places around the piano, the shorter way', () => {
    const a = at({ heading: 150, height: 30 })
    const b = at({ heading: -150, height: 50, distance: 3 })
    expect(Math.abs(between(a, b, 0.5).heading)).toBeCloseTo(180, 9)
    expect(between(a, b, 0.5).distance).toBeCloseTo(6, 9)
    expect(between(a, b, 1)).toMatchObject({ height: 50 })
  })

  it('settles straight when it is almost straight above', () => {
    expect(settled(at({ height: 86, heading: -9 }))).toMatchObject({ height: 90, heading: 0 })
    expect(settled(at({ height: 86, heading: -172 }))).toMatchObject({ height: 90, heading: 180 })
    expect(settled(at({ height: 86, heading: 50 }))).toMatchObject({ height: 90, heading: 50 })
    expect(settled(at({ height: 70, heading: 3 }))).toMatchObject({ height: 70, heading: 3 })
  })
})
