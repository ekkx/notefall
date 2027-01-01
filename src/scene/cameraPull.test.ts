import { describe, expect, it } from 'vitest'
import { letGo, nextStep, pulled, pullFrom, restingGaze, stretched } from './cameraPull'
import type { Orbit } from './orbit'

const at = (heading: number, height = 45): Orbit => ({ target: [0, 0, 0], distance: 12, heading, height, roll: 0 })
/** The camera's headings while the hand goes on in steps of 1 deg. */
const way = (from: number, steps: number) => {
  let pull = pullFrom(at(from))
  return Array.from({ length: Math.abs(steps) }, () => {
    const p = pulled(pull, -Math.sign(steps), 0)
    pull = p.pull
    return p.heading
  })
}

describe('straight positions', () => {
  it('draw a camera that comes near: without a jump, and it nearly stands there', () => {
    const headings = way(40, 90)
    const moves = headings.map((h, i) => h - (headings[i - 1] ?? 40))
    for (const m of moves) {
      expect(m).toBeGreaterThanOrEqual(0)
      expect(m).toBeLessThan(2)
    }
    expect(headings[49]).toBe(90)
    expect(Math.abs(headings[51] - 90)).toBeLessThan(0.6)
    // (past its reach the camera is again where the hand is)
    expect(headings[59]).toBeCloseTo(100, 9)
  })
  it('do not hold one that starts from there, until it has been away', () => {
    expect(way(0, 7)).toEqual([1, 2, 3, 4, 5, 6, 7])
    let p = pulled(pullFrom(at(0)), -20, 0)
    p = pulled(p.pull, 16, 0)
    expect(p.heading).toBeCloseTo(2, 9)
  })
  it('go all the way around', () => {
    expect(way(170, 10).at(-1)).toBe(180)
    expect(letGo(at(-178.5)).heading).toBe(180)
    expect(letGo(at(91.8)).heading).toBe(90)
    expect(letGo(at(94)).heading).toBe(94)
    expect(letGo(at(30, 87))).toMatchObject({ heading: 30, height: 90 })
  })
})

describe('the look', () => {
  it('gives past its end, less and less, and rests within it', () => {
    expect(stretched([12, -8])).toEqual([12, -8])
    const [a, b] = [stretched([40, 0])[0], stretched([60, 0])[0]]
    expect(a).toBeGreaterThan(20)
    expect(b).toBeGreaterThan(a)
    expect(b).toBeLessThan(31)
    expect(restingGaze([b, -30])).toEqual([20, -12])
    expect(restingGaze([1, -1])).toEqual([0, 0])
    expect(restingGaze([1, -5])).toEqual([1, -5])
  })
})

it('an arrow key goes to the next whole step', () => {
  expect([nextStep(7, 1, 5), nextStep(7, -1, 5), nextStep(5, 1, 5), nextStep(5, -1, 5), nextStep(5, 0, 5)]).toEqual([10, 5, 10, 0, 5])
})
