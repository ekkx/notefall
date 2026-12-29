import { expect, it } from 'vitest'
import { KEYBOARD_Y } from '../keyboard/layout'
import { thereByPlace } from './handFade'
import { poseOf } from './handPose'
import { madeUpNumbers } from './testHands'
import type { HandPose, Vec3 } from './types'

/** A hand whose middle fingertip, the foremost, stands `mm` over the keys (minus = in front of them) and `up` mm over their tops. */
const at = (mm: number, up = 30): HandPose => {
  const p = poseOf(madeUpNumbers(1, 100), 'R'), tip = p.fingers[2][3]
  const by = (v: Vec3): Vec3 => [v[0], v[1] + KEYBOARD_Y + mm / 100 - tip[1], v[2] + up / 100 - tip[2]]
  return { ...p, wrist: by(p.wrist), elbow: by(p.elbow), bases: p.bases.map(by), fingers: p.fingers.map((f) => f.map(by)) }
}
const there = (mm: number, up?: number) => thereByPlace(at(mm, up))

it('a hand over the keys is all there, however few of its fingers are', () => {
  expect([120, 40, 13].map((mm) => there(mm))).toEqual([1, 1, 1])
  expect([10, 0, -8].map((up) => there(13, up))).toEqual([1, 1, 1])
  // only the thumb or the little finger still on them
  for (const f of [0, 4]) {
    const p = at(-60, -60), tip = p.fingers[f][3]
    p.fingers[f][3] = [tip[0], KEYBOARD_Y + 0.13, 0]
    expect(thereByPlace(p)).toBe(1)
  }
})

it('it goes evenly the further it is past them, and is gone before it rests', () => {
  const way = Array.from({ length: 101 }, (_, i) => there(20 - i, 40 - 1.5 * i))
  way.slice(1).forEach((v, i) => {
    expect(v).toBeLessThanOrEqual(way[i])
    expect(way[i] - v).toBeLessThan(0.06) // (a millimeter's worth)
  })
  expect([there(-80, 20), there(-50, -100), there(-60, -70)]).toEqual([0, 0, 0])
})
