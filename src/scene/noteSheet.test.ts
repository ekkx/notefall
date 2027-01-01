import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'
import { NOTE_HIT_Y } from '../keyboard/layout'
import { LINE_Z } from './footLine'
import { fadeNear, notesEndAt, raycastOnSheet, rayOnSheet, seenOnSheet, sheetCamera, sheetMatrix, sheetU, stand, standSheet } from './noteSheet'

const camera = () => {
  const c = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 100)
  c.position.set(0.4, -3.8, 5.1)
  c.up.set(0, 0.7, 0.7)
  c.lookAt(0, -1, 0.5)
  c.updateMatrixWorld()
  return c
}
afterEach(() => standSheet(0))
const ANGLES = [15, 45, 75, 90]

describe('the sheet of the notes', () => {
  it('is the world itself while it lies: the same camera, the same ray, no matrix', () => {
    const c = camera(), ray = new THREE.Ray(new THREE.Vector3(1, 2, 3), new THREE.Vector3(0, 0, -1))
    expect(sheetCamera(c)).toBe(c)
    expect(rayOnSheet(ray.clone())).toEqual(ray)
    expect(sheetMatrix.equals(new THREE.Matrix4())).toBe(true)
  })
  it('stands upright over the keys’ back edge at 90 degrees', () => {
    standSheet(90)
    const at = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyMatrix4(sheetMatrix).toArray().map((v) => +v.toFixed(6))
    expect(at(2, NOTE_HIT_Y, LINE_Z)).toEqual([2, +NOTE_HIT_Y.toFixed(6), LINE_Z]) // the hit line
    expect(at(2, NOTE_HIT_Y + 3, LINE_Z)).toEqual([2, +NOTE_HIT_Y.toFixed(6), LINE_Z + 3]) // what is later is higher
  })
  it('turns about the hit line, which stays where it is for every camera, and leaves lengths as they are', () => {
    for (const eye of [undefined, [0, -4, 4]] as const) for (const deg of [0, ...ANGLES]) {
      standSheet(deg, eye)
      const line = new THREE.Vector3(1, NOTE_HIT_Y, LINE_Z).applyMatrix4(sheetMatrix), later = new THREE.Vector3(1, NOTE_HIT_Y + 2, LINE_Z).applyMatrix4(sheetMatrix)
      expect(line.y).toBeCloseTo(NOTE_HIT_Y, 9)
      expect(line.z).toBeCloseTo(LINE_Z, 9)
      expect(later.distanceTo(line)).toBeCloseTo(2, 6)
      expect(Math.atan2(later.z - line.z, later.y - line.y)).toBeCloseTo((deg * Math.PI) / 180, 6)
    }
  })
  it('goes back with a bar: the notes end at its upper edge, whose foot is level with the keys’ end, and nothing else moves it', () => {
    const line = { hitLineEnabled: true, hitLineStyle: 'line', hitBarDistance: 0.1, hitBarHeight: 0.04 } as const, bar = { ...line, hitLineStyle: 'bar' } as const
    for (const s of [line, { ...bar, hitLineEnabled: false }]) expect(notesEndAt(s)).toEqual([0, 0])
    for (const deg of [0, ...ANGLES]) {
      standSheet(deg, undefined, false, notesEndAt(bar))
      const at = (y: number) => new THREE.Vector3(0, NOTE_HIT_Y + y, LINE_Z).applyMatrix4(sheetMatrix), foot = at(-0.04)
      expect([foot.y, foot.z].map((v) => +v.toFixed(6))).toEqual([+(NOTE_HIT_Y + 0.1).toFixed(6), LINE_Z])
      const c = camera(), seen = sheetCamera(c)
      expect(new THREE.Vector3(0, NOTE_HIT_Y, LINE_Z).project(seen).y).toBeCloseTo(at(0).project(c).y, 6)
      expect(seen).not.toBe(c)
    }
    standSheet(0)
    expect(sheetMatrix.equals(new THREE.Matrix4())).toBe(true)
  })
  it('brings its light and its board in from nothing', () => {
    standSheet(1)
    expect(stand.risen).toBeLessThan(0.01)
    standSheet(45)
    expect(stand.risen).toBe(1)
    standSheet(0)
    expect(stand.risen).toBe(0)
  })
  it('knows how far up on it the picture shows', () => {
    for (const deg of [0, ...ANGLES]) {
      standSheet(deg)
      const c = camera(), top = seenOnSheet(c, 0.1, 30)
      const at = (h: number) => new THREE.Vector3(0, NOTE_HIT_Y + h, 0.1).applyMatrix4(sheetMatrix).project(c).y
      expect(at(top)).toBeGreaterThan(0.999) // (the corners of the picture reach a little further than its middle)
      expect(at(top)).toBeLessThan(1.15)
    }
  })
  it('fades before the camera, and leaves one that looks at it alone', () => {
    const there = (h: number) => { const { uNear: { value: n }, uNearTo: { value: to } } = sheetU; return THREE.MathUtils.smoothstep(Math.hypot(n.x, NOTE_HIT_Y + h - n.y, 0.1 - n.z), n.w, to) }
    const above = new THREE.PerspectiveCamera(32, 16 / 9, 0.1, 100)
    above.position.set(0, 0, 12)
    above.updateMatrixWorld()
    for (const deg of [0, 30]) {
      standSheet(deg)
      fadeNear(above)
      for (const h of [0, 4, 8, 12]) expect(there(h)).toBe(1)
    }
    standSheet(90)
    fadeNear(above)
    expect(there(0.2)).toBeGreaterThan(0.95)
    expect(there(9)).toBe(0)
    fadeNear(camera()) // (as the player's eyes)
    for (const h of [0, 2, 4]) expect(there(h)).toBe(1)
  })
  it.each(ANGLES)('gives the same place on the screen by its own camera as the world’s gives in the world, at %i degrees', (deg) => {
    standSheet(deg)
    const c = camera(), p = new THREE.Vector3(1.3, 1.7, 0.1)
    const inWorld = p.clone().applyMatrix4(sheetMatrix).project(c), onSheet = p.clone().project(sheetCamera(c))
    expect(onSheet.distanceTo(inWorld)).toBeLessThan(1e-9)
  })
  it.each(ANGLES)('finds what is laid out on it where the pointer meets it, in its own coordinates, at %i degrees', (deg) => {
    standSheet(deg)
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial())
    mesh.position.set(1, 2, 0.1)
    mesh.updateMatrixWorld()
    const c = camera(), caster = new THREE.Raycaster(), hits: THREE.Intersection[] = []
    const screen = new THREE.Vector3(1.2, 2.1, 0.1).applyMatrix4(sheetMatrix).project(c)
    caster.setFromCamera(new THREE.Vector2(screen.x, screen.y), c)
    const before = caster.ray.clone()
    raycastOnSheet(THREE.Mesh.prototype.raycast).call(mesh, caster, hits)
    expect(hits[0].point.distanceTo(new THREE.Vector3(1.2, 2.1, 0.1))).toBeLessThan(1e-6)
    expect(caster.ray).toEqual(before)
  })
})
