import { describe, expect, it } from 'vitest'
import { EMPTY_SPEED_MAP, MAX_SPEED, MIN_SPEED, buildSpeedMap, midiToTimeline, speedAt, timelineToMidi } from './speedMap'

describe('speed map', () => {
  it('is the identity with no points', () => {
    expect(midiToTimeline(EMPTY_SPEED_MAP, 3.3)).toBe(3.3)
    expect(timelineToMidi(EMPTY_SPEED_MAP, 3.3)).toBe(3.3)
    expect(speedAt(EMPTY_SPEED_MAP, 9)).toBe(1)
  })

  it('a single point holds its speed everywhere (half speed doubles the timeline)', () => {
    const m = buildSpeedMap([{ time: 2, value: 0.5 }])
    expect(midiToTimeline(m, 1)).toBeCloseTo(2, 6)
    expect(midiToTimeline(m, 2)).toBeCloseTo(4, 6)
    expect(midiToTimeline(m, 5)).toBeCloseTo(10, 6)
    expect(speedAt(m, 0)).toBe(0.5)
    expect(speedAt(m, 100)).toBe(0.5)
  })

  it('constant speed between equal points is exact', () => {
    const m = buildSpeedMap([
      { time: 0, value: 2 },
      { time: 10, value: 2 },
    ])
    expect(midiToTimeline(m, 6)).toBeCloseTo(3, 4)
  })

  it('clamps speeds into [MIN_SPEED, MAX_SPEED]', () => {
    const m = buildSpeedMap([{ time: 0, value: 100 }, { time: 1, value: 0 }])
    expect(m.points[0].value).toBe(MAX_SPEED)
    expect(m.points[1].value).toBe(MIN_SPEED)
  })

  it('sorts unsorted input', () => {
    const m = buildSpeedMap([{ time: 5, value: 1 }, { time: 1, value: 2 }])
    expect(m.points.map((p) => p.time)).toEqual([1, 5])
  })

  it('a log-linear ramp 1 -> 2 matches the closed-form integral', () => {
    const m = buildSpeedMap([{ time: 0, value: 1 }, { time: 8, value: 2 }])
    // c(t) = 2^(t/8): integral of 1/c = (8/ln2) (1 - 2^(-t/8))
    const exact = (t: number) => (8 / Math.LN2) * (1 - Math.pow(2, -t / 8))
    for (const t of [1, 3, 5.5, 8]) expect(midiToTimeline(m, t)).toBeCloseTo(exact(t), 2)
  })

  it('midiToTimeline is strictly increasing', () => {
    const m = buildSpeedMap([
      { time: 1, value: 0.4, curvature: 0.7 },
      { time: 4, value: 3, curvature: -0.8 },
      { time: 9, value: 0.8 },
    ])
    let prev = -1
    for (let t = 0; t <= 14; t += 0.05) {
      const v = midiToTimeline(m, t)
      expect(v).toBeGreaterThan(prev)
      prev = v
    }
  })

  it('timelineToMidi inverts midiToTimeline within 2 ms, for any curvature', () => {
    for (const curvature of [-1, -0.5, 0, 0.5, 1]) {
      const m = buildSpeedMap([
        { time: 0.5, value: 0.5, curvature },
        { time: 5, value: 4, curvature },
        { time: 11, value: 0.7 },
      ])
      for (let t = 0; t <= 16; t += 0.37) {
        const back = timelineToMidi(m, midiToTimeline(m, t))
        expect(Math.abs(back - t)).toBeLessThan(0.002)
      }
    }
  })

  it('positive curvature eases in (stays near the start value longer), negative eases out', () => {
    const mk = (c: number) => buildSpeedMap([{ time: 0, value: 1, curvature: c }, { time: 10, value: 4 }])
    expect(speedAt(mk(0.8), 5)).toBeLessThan(speedAt(mk(0), 5))
    expect(speedAt(mk(-0.8), 5)).toBeGreaterThan(speedAt(mk(0), 5))
    expect(speedAt(mk(0.8), 0)).toBe(1)
    expect(speedAt(mk(0.8), 10)).toBe(4)
  })

  it('stacked points at one time make a speed jump', () => {
    const m = buildSpeedMap([
      { time: 0, value: 1 },
      { time: 4, value: 1 },
      { time: 4, value: 2 },
    ])
    expect(midiToTimeline(m, 4)).toBeCloseTo(4, 4)
    expect(midiToTimeline(m, 6)).toBeCloseTo(5, 4)
  })

  it('a point before the first note still shifts later timing', () => {
    const m = buildSpeedMap([{ time: 2, value: 2 }, { time: 4, value: 2 }])
    expect(midiToTimeline(m, 4)).toBeCloseTo(2, 4)
  })
})
