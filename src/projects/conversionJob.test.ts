import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSteadyProgress } from './conversionJob'

afterEach(() => vi.useRealTimers())

describe('steady progress', () => {
  it('keeps moving between reports, stays short of the next step and never goes back', () => {
    vi.useFakeTimers()
    const seen: number[] = []
    const p = createSteadyProgress((v) => seen.push(v))
    p.report(0.2)
    p.report(0.3)
    let last = 0.3
    for (let s = 0; s < 8; s++) {
      vi.advanceTimersByTime(1000)
      expect(seen.at(-1)!).toBeGreaterThan(last)
      last = seen.at(-1)!
    }
    vi.advanceTimersByTime(600_000)
    expect(seen.at(-1)!).toBeLessThanOrEqual(0.4)
    p.report(0.32)
    expect(seen.at(-1)!).toBeGreaterThanOrEqual(last)
    expect(seen.every((v, i) => !i || v >= seen[i - 1])).toBe(true)
    p.stop()
  })
})
