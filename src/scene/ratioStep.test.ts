import { describe, expect, it } from 'vitest'
import { BAN_MAX_MS, BAN_MS, DWELL_DOWN_MS, DWELL_UP_MS, TARGET_MS, decideRatio, type RatioInput, previewTargetMs } from './ratioStep'
import { RATIO_STEPS } from './previewQuality'

const base = (o: Partial<RatioInput> = {}): RatioInput => ({ now: 100000, cur: 2, dprCap: 2, allSteps: RATIO_STEPS, ema: TARGET_MS, since: 10000, filmed: true, ban: new Map(), fails: new Map(), ...o })

describe('decideRatio: going down', () => {
  it('holds while the frame time is within 12 % of the target', () => {
    expect(decideRatio(base({ ema: TARGET_MS * 1.1 })).next).toBe(2)
  })
  it('does not step before the down dwell', () => {
    expect(decideRatio(base({ ema: 40, since: DWELL_DOWN_MS - 1 })).next).toBe(2)
  })
  it('jumps straight to the first step predicted to hold the target (filmed share 0.7)', () => {
    // ema 25 at 2: predict(r) = 25 * (0.3 + 0.7 (r/2)^2); 1.5 -> 25*(0.3+0.39375)=17.3 (> 15.8); 1.25 -> 25*(0.3+0.273)=14.3 ok
    expect(decideRatio(base({ ema: 25 })).next).toBe(1.25)
  })
  it('without the filmed layer the whole frame follows the pixel count', () => {
    // 25 * (1.5/2)^2 = 14.06 <= 15.8
    expect(decideRatio(base({ ema: 25, filmed: false })).next).toBe(1.5)
  })
  it('falls to the lowest step when nothing is predicted to hold', () => {
    expect(decideRatio(base({ ema: 200 })).next).toBe(1)
  })
  it('never goes above dprCap and ignores steps above the current ratio', () => {
    expect(decideRatio(base({ cur: 1.5, dprCap: 1.5, ema: 22 })).next).toBeLessThan(1.5)
  })
  it('the ratio left is banned, the ban doubles per failure and is capped', () => {
    const d = decideRatio(base({ ema: 25 }))
    expect(d.ban).toEqual({ ratio: 2, until: 100000 + BAN_MS, fails: 1 })
    const d2 = decideRatio(base({ ema: 25, fails: new Map([[2, 1]]) }))
    expect(d2.ban?.until).toBe(100000 + 2 * BAN_MS)
    const d9 = decideRatio(base({ ema: 25, fails: new Map([[2, 20]]) }))
    expect(d9.ban?.until).toBe(100000 + BAN_MAX_MS)
  })
  it('no ban when already at the floor', () => {
    expect(decideRatio(base({ cur: 1, ema: 100 }))).toEqual({ next: 1, ban: undefined })
  })
  it('a lower target (30 Hz display) tolerates a slower frame', () => {
    expect(decideRatio(base({ ema: 25, targetMs: 1000 / 30 })).next).toBe(2)
  })
})

describe('decideRatio: probing up', () => {
  it('waits for the up dwell', () => {
    expect(decideRatio(base({ cur: 1, ema: 10, since: DWELL_UP_MS - 1 })).next).toBe(1)
  })
  it('steps one up when the rate sits at the target', () => {
    expect(decideRatio(base({ cur: 1, ema: TARGET_MS, since: DWELL_UP_MS + 1 })).next).toBe(1.25)
  })
  it('does not probe when the frame time is above 1.06 x target', () => {
    expect(decideRatio(base({ cur: 1, ema: TARGET_MS * 1.08, since: DWELL_UP_MS + 1 })).next).toBe(1)
  })
  it('does not probe a banned step until the ban has ended', () => {
    const mk = (until: number) => decideRatio(base({ cur: 1, ema: 10, since: 9999, ban: new Map([[1.25, until]]) })).next
    expect(mk(100001)).toBe(1)
    expect(mk(100000)).toBe(1) // ends strictly after now
    expect(mk(99999)).toBe(1.25)
  })
  it('stays put at the cap', () => {
    expect(decideRatio(base({ cur: 2, ema: 5, since: 99999 })).next).toBe(2)
  })
  it('empty steps (cap below every step) keep the ratio', () => {
    expect(decideRatio(base({ dprCap: 0.5 })).next).toBe(2)
  })
})

describe('the pace the preview is aimed at', () => {
  const at = (ema: number, highFps: boolean) =>
    decideRatio({ now: 10000, cur: 2, dprCap: 2, allSteps: [2, 1.75, 1.5, 1.25, 1], ema, since: 5000, filmed: true, ban: new Map(), fails: new Map(), targetMs: previewTargetMs(highFps) }).next
  it('a frame on the preview pace is on time, not slow', () => {
    expect(at(33.3, false)).toBe(2)
    expect(at(33.3, true)).toBeLessThan(2)
    expect(at(16.7, true)).toBe(2)
    expect(at(50, false)).toBeLessThan(2)
  })
})
