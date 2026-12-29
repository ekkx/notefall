import { describe, expect, it } from 'vitest'
import { thereByPlace } from './handFade'
import { Away, goneBy, GOING } from './handsAway'
import { poseOf } from './handPose'
import { madeUpNumbers } from './testHands'

/** `away` stepped at 60 a second from `from` on */
const run = (away: Away, from: number, seconds: number, there: boolean, lost: boolean) => {
  let far = 0
  for (let i = 1; i <= Math.round(seconds * 60); i++) far = away.step(from + i / 60, 0, there, lost)
  return far
}

describe('hands that do not fit any more', () => {
  it('go, stay away, and come back', () => {
    const a = new Away()
    a.step(0, 0, true, false)
    expect(run(a, 0, GOING / 2, false, true)).toBeCloseTo(0.5)
    expect(a.moving(false)).toBe(true)
    // a way once begun is finished, also when there is nothing in memory any more
    expect(run(a, 1, GOING, false, false)).toBe(1)
    expect(a.moving(false)).toBe(false)
    expect(run(a, 2, GOING / 2, true, false)).toBeCloseTo(0.5)
    expect(run(a, 3, GOING, true, false)).toBe(0)
  })

  it('are not sent off when there never were any to lose', () => {
    const a = new Away()
    expect(run(a, 0, 1, false, false)).toBe(0)
  })

  it('are at the end of their way on another clock, as in an export', () => {
    const a = new Away()
    a.step(0, 0, true, false)
    run(a, 0, GOING / 2, false, true)
    expect(a.step(0, 1, true, false)).toBe(0)
    expect(a.step(0, 2, false, true)).toBe(1)
  })

  it('go to where nothing is seen of them any more', () => {
    const p = poseOf(madeUpNumbers(1, 100), 'R')
    const tips = (far: number) => Math.max(...goneBy(p, far).fingers.flat().map((v) => v[1]))
    expect(goneBy(p, 0)).toBe(p)
    expect(tips(0.5)).toBeLessThan(tips(0.1))
    expect([0, 0.1, 1].map((far) => thereByPlace(goneBy(p, far)))).toEqual([1, 1, 0])
  })
})
