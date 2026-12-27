import { describe, expect, it } from 'vitest'
import { CEILING_KNEE, CEILING_RANGE, ceiling, ceilingCurve } from './ceiling'
import { levelReading } from './levelTap'
import { masterBus } from './masterBus'

type Param = { value: number; setTargetAtTime(v: number): void; cancelScheduledValues(): void }
type Node = { kind: string; to: unknown[]; gain: Param; connect(n: unknown): void }

function fakeContext() {
  const made: Node[] = []
  const targets: number[] = []
  const param = (): Param => ({ value: 1, setTargetAtTime: (v) => targets.push(v), cancelScheduledValues() {} })
  const node = (kind: string) => {
    const n = { kind, to: [] as unknown[], gain: param(), connect(x: unknown) { n.to.push(x) } }
    made.push(n)
    return n
  }
  const context = {
    currentTime: 0,
    destination: {},
    createGain: () => node('gain'),
    createWaveShaper: () => Object.assign(node('shaper'), { curve: null }),
    createDynamicsCompressor: () =>
      Object.assign(node('limiter'), { threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() }),
  }
  return { context: context as unknown as BaseAudioContext, made, targets }
}

describe('master bus', () => {
  it('is one per context: two limited branches into one ceiling', () => {
    const a = fakeContext()
    const bus = masterBus(a.context)
    expect(masterBus(a.context)).toBe(bus)
    expect(masterBus(fakeContext().context)).not.toBe(bus)
    const [sum, shaper] = a.made
    expect(sum.to).toEqual([shaper])
    expect(shaper.to).toEqual([a.context.destination])
    for (const input of [bus.piano, bus.accompaniment] as unknown as Node[]) {
      const limiter = input.to[0] as Node
      const trim = limiter.to[0] as Node
      expect(limiter.kind).toBe('limiter')
      expect(trim.to).toEqual([sum])
    }
  })

  it('drives both branches with one gain, outright the first time and ramped after that', () => {
    const a = fakeContext()
    const bus = masterBus(a.context)
    const piano = bus.piano as unknown as Node
    const acc = bus.accompaniment as unknown as Node
    const pad = acc.gain.value
    bus.setGain(-6)
    expect(piano.gain.value).toBeCloseTo(0.501, 3)
    expect(acc.gain.value).toBeCloseTo(0.501 * pad, 3)
    expect(a.targets).toEqual([])
    bus.setGain(6)
    expect(a.targets[0]).toBeCloseTo(1.995, 3)
    expect(a.targets[1]).toBeCloseTo(1.995 * pad, 3)
  })
})

describe('ceiling', () => {
  it('leaves everything up to the knee as it is and never passes full scale', () => {
    for (const x of [0, 0.3, -0.85, CEILING_KNEE]) expect(ceiling(x)).toBe(x)
    expect(ceiling(1)).toBeLessThan(1)
    expect(ceiling(-3)).toBeGreaterThanOrEqual(-1)
  })

  it('is exact on the curve points below the knee', () => {
    const curve = ceilingCurve()
    const mid = (curve.length - 1) / 2
    expect(curve[mid]).toBe(0)
    for (const i of [mid + 1, mid + 4000, mid - 7000]) expect(curve[i]).toBe(((i - mid) / mid) * CEILING_RANGE)
    expect(curve[curve.length - 1]).toBe(1)
  })
})

describe('meter reading', () => {
  const quiet = { peak: 0, reductionDb: 0 }
  it('takes the larger limiter cut, and only from a loud branch', () => {
    expect(levelReading({ peak: 0.7, reductionDb: -3 }, { peak: 0.8, reductionDb: -5 }, 0.8).heldBackDb).toBe(5)
    expect(levelReading({ peak: 0.1, reductionDb: -14 }, quiet, 0.1).heldBackDb).toBe(0)
  })

  it('counts a cut by the ceiling alone', () => {
    const r = levelReading(quiet, quiet, 1.4)
    expect(r.peak).toBeCloseTo(1, 3)
    expect(r.heldBackDb).toBeCloseTo(20 * Math.log10(1.4), 2)
  })
})
