import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VELOCITY_CURVE,
  MIN_DX,
  clampVelocityCurve,
  evaluateVelocityCurve,
  parseVelocityCurve,
  serializeVelocityCurve,
  velocityCurvesEqual,
  type VelocityCurve,
} from './velocityCurve'
import {
  NOTE_SAMPLE_NAMES,
  PEDAL_SAMPLE_NAMES,
  buildPianoDescriptor,
  applyVelocityCompensation,
  neighbourSampleNames,
  pianoSampleNames,
  velocityGainDb,
} from './pianoDescriptor'

/** Touch / mouse / PC-keyboard input always sends this (engine.ts FIXED_LIVE_VELOCITY). */
const FIXED_LIVE_VELOCITY = 0.78

describe('velocity curve', () => {
  it('the default curve is a valid, clamp-stable curve through the corners', () => {
    expect(velocityCurvesEqual(clampVelocityCurve(DEFAULT_VELOCITY_CURVE), DEFAULT_VELOCITY_CURVE)).toBe(true)
    expect(evaluateVelocityCurve(DEFAULT_VELOCITY_CURVE, 0)).toBeCloseTo(0, 9)
    expect(evaluateVelocityCurve(DEFAULT_VELOCITY_CURVE, 1)).toBeCloseTo(1, 9)
  })

  it('passes through its control points', () => {
    for (const p of [DEFAULT_VELOCITY_CURVE.p1, DEFAULT_VELOCITY_CURVE.p2, DEFAULT_VELOCITY_CURVE.p3]) {
      expect(evaluateVelocityCurve(DEFAULT_VELOCITY_CURVE, p.x)).toBeCloseTo(p.y, 6)
    }
  })

  it('is non-decreasing over velocity', () => {
    let prev = -1
    for (let i = 0; i <= 1000; i++) {
      const y = evaluateVelocityCurve(DEFAULT_VELOCITY_CURVE, i / 1000)
      expect(y).toBeGreaterThanOrEqual(prev - 1e-12)
      prev = y
    }
  })

  it('stays monotone for a clamped wild curve', () => {
    const wild = clampVelocityCurve({
      p0: { x: 0, y: 0.6 },
      p1: { x: 0.05, y: 0.1 },
      p2: { x: 0.5, y: 0.9 },
      p3: { x: 0.52, y: 0.2 },
      p4: { x: 1, y: 0.3 },
    })
    let prev = -1
    for (let i = 0; i <= 500; i++) {
      const y = evaluateVelocityCurve(wild, i / 500)
      expect(y).toBeGreaterThanOrEqual(prev - 1e-12)
      prev = y
    }
  })

  it('non-finite input gives 0 and out-of-range input is clamped', () => {
    expect(evaluateVelocityCurve(DEFAULT_VELOCITY_CURVE, NaN)).toBe(0)
    expect(evaluateVelocityCurve(DEFAULT_VELOCITY_CURVE, -3)).toBe(evaluateVelocityCurve(DEFAULT_VELOCITY_CURVE, 0))
    expect(evaluateVelocityCurve(DEFAULT_VELOCITY_CURVE, 7)).toBe(evaluateVelocityCurve(DEFAULT_VELOCITY_CURVE, 1))
  })

  it('clampVelocityCurve pins the ends, keeps x ordered by MIN_DX and the top above 0', () => {
    const c = clampVelocityCurve({
      p0: { x: 0.3, y: -1 },
      p1: { x: 0.9, y: 0.5 },
      p2: { x: 0.1, y: 0.4 },
      p3: { x: 0.1, y: 0.2 },
      p4: { x: 0.5, y: 0 },
    })
    expect(c.p0.x).toBe(0)
    expect(c.p4.x).toBe(1)
    expect(c.p1.x).toBeGreaterThan(0)
    expect(c.p2.x - c.p1.x).toBeGreaterThanOrEqual(MIN_DX - 1e-12)
    expect(c.p3.x - c.p2.x).toBeGreaterThanOrEqual(MIN_DX - 1e-12)
    expect(1 - c.p3.x).toBeGreaterThanOrEqual(MIN_DX - 1e-12)
    expect(c.p0.y).toBe(0)
    const ys = [c.p0, c.p1, c.p2, c.p3, c.p4].map((p) => p.y)
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThanOrEqual(ys[i - 1])
    expect(c.p4.y).toBeGreaterThan(0)
  })

  it('serialises to MIDI units and round-trips within 2-decimal precision', () => {
    const text = serializeVelocityCurve(DEFAULT_VELOCITY_CURVE)
    const data = JSON.parse(text) as { velocityCurve: number[][] }
    expect(data.velocityCurve).toEqual([[0, 0], [13.53, 16.24], [74.84, 61.76], [102.36, 103.14], [127, 127]])
    const back = parseVelocityCurve(text)!
    expect(velocityCurvesEqual(back, DEFAULT_VELOCITY_CURVE, 1e-3)).toBe(true)
  })

  it('rejects text that is not a curve', () => {
    for (const bad of [
      'nope',
      '{}',
      '{"velocityCurve":[[0,0]]}',
      '{"velocityCurve":[[0,0],[1,1],[2,2],[3,3],[4,"x"]]}',
      '{"velocityCurve":[[0,0],[1,1],[2,2],[3,3],[4,300]]}',
      '{"velocityCurve":[[0,0],[1,1],[2,2],[3,3],[4,-1]]}',
      'null',
    ]) {
      expect(parseVelocityCurve(bad)).toBeNull()
    }
  })

  it('a pasted curve is clamped (a decreasing paste becomes non-decreasing)', () => {
    const c = parseVelocityCurve('{"velocityCurve":[[0,0],[20,80],[40,20],[80,10],[127,5]]}') as VelocityCurve
    expect(c.p2.y).toBeGreaterThanOrEqual(c.p1.y)
    expect(c.p4.y).toBeGreaterThanOrEqual(c.p3.y)
  })
})

describe('piano descriptor', () => {
  it('has 30 sampled keys x 16 layers = 480 note samples, all distinct, plus 4 pedal noises', () => {
    expect(NOTE_SAMPLE_NAMES).toHaveLength(480)
    expect(new Set(NOTE_SAMPLE_NAMES).size).toBe(480)
    expect(PEDAL_SAMPLE_NAMES).toEqual(['pedalD1', 'pedalD2', 'pedalU1', 'pedalU2'])
  })

  it('velocityGainDb rises strictly with velocity 1..127 (every layer boundary too)', () => {
    let prev = -Infinity
    for (let v = 1; v <= 127; v++) {
      const g = velocityGainDb(v)
      expect(Number.isFinite(g)).toBe(true)
      expect(g).toBeGreaterThan(prev)
      prev = g
    }
  })

  it('stays strictly increasing at other compensation levels', () => {
    for (const c of [0, 0.5, 1]) {
      let prev = -Infinity
      for (let v = 1; v <= 127; v++) {
        const g = velocityGainDb(v, c)
        expect(g).toBeGreaterThan(prev)
        prev = g
      }
    }
  })

  it('a layer never ends louder than the next one starts (the step across a layer boundary is >= 0.1 dB up)', () => {
    const d = buildPianoDescriptor('x')
    for (let i = 0; i < 15; i++) {
      const hi = (d.groups[i].velRange as [number, number])[1]
      const nextLo = (d.groups[i + 1].velRange as [number, number])[0]
      expect(velocityGainDb(nextLo) - velocityGainDb(hi)).toBeGreaterThan(0.09)
    }
  })

  it('the 16 groups partition velocity 1..127 with no gap or overlap, then the pedal groups', () => {
    const d = buildPianoDescriptor('https://example.invalid/set')
    expect(d.groups).toHaveLength(20)
    let expected = 1
    for (let i = 0; i < 16; i++) {
      const [lo, hi] = d.groups[i].velRange as [number, number]
      expect(lo).toBe(expected)
      expect(hi).toBeGreaterThanOrEqual(lo)
      expected = hi + 1
    }
    expect(expected).toBe(128)
    for (let i = 16; i < 20; i++) expect(d.groups[i].velRange).toEqual([1, 127])
  })

  it('applyVelocityCompensation rewrites only the 16 note groups\' volumes', () => {
    const d = buildPianoDescriptor('x', 1)
    const pedal = d.groups.slice(16).map((g) => g.volume)
    const before = d.groups.slice(0, 16).map((g) => g.volume)
    applyVelocityCompensation(d, 0)
    expect(d.groups.slice(0, 16).map((g) => g.volume)).not.toEqual(before)
    expect(d.groups.slice(16).map((g) => g.volume)).toEqual(pedal)
  })

  it('every sample a note can pick exists in the set, for every key and velocity', () => {
    const all = new Set(NOTE_SAMPLE_NAMES)
    for (let m = 21; m <= 108; m++) {
      for (let v = 1; v <= 127; v++) {
        const names = pianoSampleNames(m, v)
        expect(names).toHaveLength(1)
        expect(all.has(names[0])).toBe(true)
      }
    }
  })

  it('notes outside A0..C8 and velocity 0 pick nothing (so pedal pseudo-notes never sound as notes)', () => {
    expect(pianoSampleNames(20, 64)).toEqual([])
    expect(pianoSampleNames(109, 64)).toEqual([])
    expect(pianoSampleNames(0, 64)).toEqual([])
    expect(pianoSampleNames(60, 0)).toEqual([])
    expect(neighbourSampleNames(10, 64)).toEqual([])
  })

  it('a harder hit on one key picks the same or a higher layer, never a lower one', () => {
    const layer = (n: string) => Number(/v(\d+)$/.exec(n)![1])
    for (const m of [21, 60, 108]) {
      let prev = 0
      for (let v = 1; v <= 127; v++) {
        const l = layer(pianoSampleNames(m, v)[0])
        expect(l).toBeGreaterThanOrEqual(prev)
        prev = l
      }
      expect(prev).toBe(16)
    }
  })

  it('every key maps to the nearest-owned root (same root for neighbours of a split, all 88 covered)', () => {
    const roots = new Set<string>()
    for (let m = 21; m <= 108; m++) roots.add(pianoSampleNames(m, 64)[0].replace(/v\d+$/, ''))
    expect(roots.size).toBe(30)
  })

  it('neighbours include the played sample and are adjacent roots x adjacent layers (max 9)', () => {
    const played = pianoSampleNames(60, 64)[0]
    const n = neighbourSampleNames(60, 64)
    expect(n).toContain(played)
    expect(n.length).toBe(9)
    expect(new Set(n).size).toBe(9)
    // edges have fewer
    expect(neighbourSampleNames(21, 1).length).toBe(4)
    expect(neighbourSampleNames(108, 127).length).toBe(4)
  })

  it('fixed live velocity: the default curve maps it to one layer, the same one for every key', () => {
    const shaped = evaluateVelocityCurve(DEFAULT_VELOCITY_CURVE, FIXED_LIVE_VELOCITY)
    const v127 = Math.max(1, Math.min(127, Math.round(shaped * 127)))
    const layers = new Set<string>()
    for (let m = 21; m <= 108; m++) layers.add(/v(\d+)$/.exec(pianoSampleNames(m, v127)[0])![1])
    expect(layers.size).toBe(1)
    // 30 sampled keys: pinning that layer of every root is 30 files (about 150 MB decoded in the app)
    const pinned = new Set<string>()
    for (let m = 21; m <= 108; m++) pianoSampleNames(m, v127).forEach((n) => pinned.add(n))
    expect(pinned.size).toBe(30)
  })

  it('a flatter curve can move the fixed velocity to another layer (pin set follows the curve)', () => {
    const softCurve: VelocityCurve = {
      p0: { x: 0, y: 0 },
      p1: { x: 0.25, y: 0.05 },
      p2: { x: 0.5, y: 0.1 },
      p3: { x: 0.75, y: 0.2 },
      p4: { x: 1, y: 0.4 },
    }
    const layerFor = (c: VelocityCurve) => {
      const v = Math.max(1, Math.min(127, Math.round(evaluateVelocityCurve(c, FIXED_LIVE_VELOCITY) * 127)))
      return pianoSampleNames(60, v)[0]
    }
    expect(layerFor(softCurve)).not.toBe(layerFor(DEFAULT_VELOCITY_CURVE))
  })
})
