import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { poseOf } from './handPose'
import { blurGroups, handBounds } from './motionBlur'
import { madeUpNumbers } from './testHands'
import type { Vec3 } from './types'

describe('blurGroups', () => {
  it('shares every sample out exactly once, newest group first, group 0 redrawn at the frame time', () => {
    for (const count of [2, 3, 5, 8]) {
      const g = blurGroups(count, 3)
      expect(g[0].from).toBe(0)
      expect(g[0].rep).toBe(0)
      expect(g[g.length - 1].to).toBe(count)
      for (let i = 1; i < g.length; i++) expect(g[i].from).toBe(g[i - 1].to)
      for (const x of g) { expect(x.to).toBeGreaterThan(x.from); expect(x.rep).toBeGreaterThanOrEqual(x.from); expect(x.rep).toBeLessThan(x.to) }
    }
  })
  it('never makes more groups than samples, and one group when asked for one', () => {
    expect(blurGroups(2, 3)).toHaveLength(2)
    expect(blurGroups(8, 1)).toEqual([{ from: 0, to: 8, rep: 0 }])
  })
})

describe('handBounds', () => {
  const pose = poseOf(madeUpNumbers(1, 100).map((v) => v / 10), 'R'), W = 1600, H = 900
  const from = (eye: Vec3, at: Vec3, fov: number) => {
    const c = new THREE.PerspectiveCamera(fov, W / H, 0.1, 100)
    c.up.set(0, 0, 1)
    c.position.set(...eye)
    c.lookAt(...at)
    c.updateMatrixWorld()
    return c
  }
  it('holds the skin of the whole arm, near as it may be to the camera', () => {
    const c = from([0.6, -9, 7], [0.6, -3, 0.2], 55), [r] = handBounds([{ L: null, R: pose }], c, W, H, 0.5)
    for (const p of [pose.elbow, pose.fingers[2][3]]) for (const [x, y] of [[0.45, 0], [-0.45, 0], [0, 0.45], [0, -0.45]]) {
      const v = new THREE.Vector3(...p).applyMatrix4(c.matrixWorldInverse).add(new THREE.Vector3(x, y, 0)).applyMatrix4(c.projectionMatrix)
      const px = [(v.x * 0.5 + 0.5) * W, (v.y * 0.5 + 0.5) * H]
      expect(px[0]).toBeGreaterThanOrEqual(r.x)
      expect(px[0]).toBeLessThanOrEqual(r.x + r.w)
      expect(px[1]).toBeGreaterThanOrEqual(r.y)
      expect(px[1]).toBeLessThanOrEqual(r.y + r.h)
    }
  })
  it('goes to the edge of the picture where the arm goes past the eye', () => {
    const c = from([pose.wrist[0] + 0.3, pose.wrist[1] - 1, 1], [pose.wrist[0], pose.wrist[1] + 1, 0], 60)
    expect(new THREE.Vector3(...pose.elbow).applyMatrix4(c.matrixWorldInverse).z).toBeGreaterThan(0)
    const [r] = handBounds([{ L: null, R: pose }], c, W, H, 0.5)
    expect(r.y).toBe(0)
    expect(r.x + r.w).toBeLessThanOrEqual(W)
    expect(r.h).toBeGreaterThan(H / 2)
  })
})
