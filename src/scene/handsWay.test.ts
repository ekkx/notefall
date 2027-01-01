import { describe, expect, it } from 'vitest'
import { ROWS, TICKS, type SongHands } from '../hands/songHands'
import { handsWay } from './handsWay'

const TOTAL = 101
/** hands at 20 frames a second whose wrists go along the keyboard; the long fingers reach 40 mm outward */
function song(shown: SongHands['shown']): SongHands {
  const at = ([0, 1] as const).map((h) => {
    const a = new Int16Array(TOTAL * ROWS)
    for (let x = 0; x < TOTAL; x++) {
      a[x * ROWS] = 10 * (h ? 100 + x : -100 - x)
      for (const k of [8, 12, 16]) a[x * ROWS + 3 * k] = 400
    }
    return a
  })
  return { fps: 20, start: 0, total: TOTAL, have: [[0, TOTAL]], shown, fade: 0, at } as unknown as SongHands
}

describe('the way of the hands along the keyboard', () => {
  it('is the middle between the wrist and the long fingers, outward for either hand', () => {
    const [left, right] = handsWay(song(null as never), { start: 0, fps: 20, n: TOTAL })!
    expect(left[50]).toBeCloseTo(-170, 6)
    expect(right[50]).toBeCloseTo(170, 6)
  })
  it('goes on evenly while a hand is away, and holds at the ends', () => {
    const [, right] = handsWay(song([[[0, TOTAL]], [[20, 31], [60, 81]]] as never), { start: 0, fps: 20, n: TOTAL })!
    expect(right[0]).toBe(right[20])
    expect(right[45]).toBeCloseTo(165, 1)
    expect(right[100]).toBe(right[80])
  })
  it('takes the other hand for one that never plays, and is none without any', () => {
    const [left, right] = handsWay(song([[], [[0, TOTAL]]] as never), { start: 0, fps: 20, n: TOTAL })!
    expect(left).toEqual(right)
    expect(handsWay(song([[], []] as never), { start: 0, fps: 20, n: TOTAL })).toBeNull()
  })
  it('reads the clock of the hands', () => {
    const m = { ...song(null as never), start: 2 * TICKS }
    expect(handsWay(m, { start: 2, fps: 20, n: 2 })![1][0]).toBeCloseTo(120, 6)
  })
})
