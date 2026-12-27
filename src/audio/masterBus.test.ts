import { describe, expect, it } from 'vitest'
import { masterBus } from './masterBus'

type Node = { to: unknown[]; gain: Param; connect(n: unknown): void }
type Param = { value: number; setTargetAtTime(v: number): void; cancelScheduledValues(): void }

function fakeContext() {
  const made: Node[] = []
  const targets: number[] = []
  const param = (): Param => ({ value: 1, setTargetAtTime: (v) => targets.push(v), cancelScheduledValues() {} })
  const node = () => {
    const n = { to: [] as unknown[], gain: param(), connect(x: unknown) { n.to.push(x) } }
    made.push(n)
    return n
  }
  const context = {
    currentTime: 0,
    destination: {},
    createGain: node,
    createDynamicsCompressor: () =>
      Object.assign(node(), { threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() }),
  }
  return { context: context as unknown as BaseAudioContext, made, targets }
}

describe('master bus', () => {
  it('is one per context: input, limiter, trim, destination', () => {
    const a = fakeContext()
    const bus = masterBus(a.context)
    expect(masterBus(a.context)).toBe(bus)
    expect(masterBus(fakeContext().context)).not.toBe(bus)
    const [gain, limiter, trim] = a.made
    expect(a.made).toHaveLength(3)
    expect(bus.input).toBe(gain)
    expect(gain.to).toEqual([limiter])
    expect(limiter.to).toEqual([trim])
    expect(trim.to).toEqual([a.context.destination])
  })

  it('sets the gain outright the first time and ramps after that', () => {
    const a = fakeContext()
    const bus = masterBus(a.context)
    bus.setGain(-6)
    expect(a.made[0].gain.value).toBeCloseTo(0.501, 3)
    expect(a.targets).toEqual([])
    bus.setGain(6)
    expect(a.targets[0]).toBeCloseTo(1.995, 3)
  })
})
