import { describe, expect, it } from 'vitest'
import { pixelsForMeasurement, presetOfLevels, levelsOf, settingsOfLevels, BENCH_PIXELS, GIVE_UP_X, MAX_COMPILE_MS, TIERS, TIER_SETTINGS, chooseTier, estimateRefreshHz, frameBudgetMs, percentile, runBenchmark, tierApplication, tierPreview, type Tier } from './qualityTier'
import { KNOB_DEFAULTS } from './perfKnobs'
import type { GpuVerdict } from './gpuCaps'

const ok: GpuVerdict = { kind: 'supported', slotBudget: 88, warnings: [] }

describe('tier data', () => {
  it('high equals today\'s shipped knob values (KNOB_DEFAULTS) and preview (REAL_DEFAULT)', () => {
    for (const [k, v] of Object.entries(TIER_SETTINGS.high.knobs)) expect(KNOB_DEFAULTS[k as keyof typeof KNOB_DEFAULTS], k).toBe(v)
    expect(TIER_SETTINGS.high.preview).toEqual({ msaa: 8, dprCap: 2, adaptive: true, filmed: true })
  })
  it('no tier reduces the lit-key slots or the light reach (owner rule: never drop lights)', () => {
    for (const t of TIERS) {
      expect(TIER_SETTINGS[t].knobs.handSlots).toBe(88)
      expect(TIER_SETTINGS[t].knobs.keySlots).toBe(88)
      expect(TIER_SETTINGS[t].knobs.keyReach).toBe(2)
    }
  })
  it('every tier sets every knob that the table lists, with the right type', () => {
    const keys = Object.keys(TIER_SETTINGS.high.knobs).sort()
    for (const t of TIERS) {
      expect(Object.keys(TIER_SETTINGS[t].knobs).sort()).toEqual(keys)
      for (const [k, v] of Object.entries(TIER_SETTINGS[t].knobs)) expect(typeof v).toBe(typeof KNOB_DEFAULTS[k as keyof typeof KNOB_DEFAULTS])
    }
  })
  it('cost rises with the tier; the ordering holds for the numeric knobs that cost time', () => {
    for (let i = 1; i < TIERS.length; i++) {
      const a = TIER_SETTINGS[TIERS[i - 1]], b = TIER_SETTINGS[TIERS[i]]
      expect(b.cost).toBeGreaterThan(a.cost)
      for (const k of ['skinRays', 'skinMarchTaps', 'skinChordTaps', 'skinBounceTaps', 'aoSamples', 'shadowScale', 'pcssSearch', 'pcssFilter'] as const) {
        expect(b.knobs[k]!, `${TIERS[i]}.${k}`).toBeGreaterThanOrEqual(a.knobs[k]!)
      }
      expect(b.knobs.sssDiv!).toBeLessThanOrEqual(a.knobs.sssDiv!)
      expect(b.preview.dprCap).toBeGreaterThanOrEqual(a.preview.dprCap)
      expect(b.preview.msaa).toBeGreaterThanOrEqual(a.preview.msaa)
    }
    expect(TIER_SETTINGS.high.cost).toBe(1)
  })
  it('items at one level are a preset; mixed levels are custom', () => {
    expect(presetOfLevels(levelsOf('medium'))).toBe('medium')
    expect(presetOfLevels({ ...levelsOf('medium'), skin: 'high' })).toBeNull()
  })
  it('item levels combine into the values of a mixed set', () => {
    const s = settingsOfLevels({ ...levelsOf('high'), smooth: 'low', shadow: 'ultra' })
    expect(s.preview.msaa).toBe(2)
    expect(s.preview.dprCap).toBe(2)
    expect(s.knobs.shadowQuality).toBe(4)
    expect(s.knobs.skinRays).toBe(3)
  })
  it('msaa is clamped to what the GPU has and stays one of 0 / 2 / 4 / 8', () => {
    expect(tierPreview('high', 4).msaa).toBe(4)
    expect(tierPreview('high', 8).msaa).toBe(8)
    expect(tierPreview('medium', 2).msaa).toBe(2)
    expect(tierPreview('low', 0).msaa).toBe(0)
    expect(tierApplication('ultra', 4).knobs.keySlots).toBe(88)
    expect(tierApplication('ultra', 4).preview.msaa).toBe(4)
  })
})

describe('refresh and budget', () => {
  it('snaps the median interval to a common rate', () => {
    expect(estimateRefreshHz(Array(20).fill(16.7))).toBe(60)
    expect(estimateRefreshHz(Array(20).fill(33.4))).toBe(30)
    expect(estimateRefreshHz(Array(20).fill(8.3))).toBe(120)
  })
  it('too few or absurd intervals = 60', () => {
    expect(estimateRefreshHz([16, 16])).toBe(60)
    expect(estimateRefreshHz(Array(10).fill(500))).toBe(60)
  })
  it('the budget is capped at 60 Hz and 90 % of it', () => {
    expect(frameBudgetMs(60)).toBeCloseTo(15, 5)
    expect(frameBudgetMs(144)).toBeCloseTo(15, 5)
    expect(frameBudgetMs(30)).toBeCloseTo(30, 5)
  })
})

describe('percentile / runBenchmark', () => {
  it('median and p90', () => {
    expect(percentile([5, 1, 3], 0.5)).toBe(3)
    expect(percentile([], 0.5)).toBe(0)
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9)
  })
  it('skips the warm-up frames and times the rest', async () => {
    let t = 0, calls = 0
    const r = await runBenchmark({ now: () => t, renderOnce: () => { calls++; t += calls <= 5 ? 500 : 10 }, warmup: 5, frames: 20 })
    expect(calls).toBe(25)
    expect(r.medianMs).toBe(10)
    expect(r.frames).toBe(20)
    expect(r.truncated).toBe(false)
  })
  it('stops early when the time cap is reached, with at least 5 frames', async () => {
    let t = 0
    const r = await runBenchmark({ now: () => t, renderOnce: () => { t += 100 }, warmup: 0, frames: 40, maxMs: 900 })
    expect(r.frames).toBeLessThan(40)
    expect(r.frames).toBeGreaterThanOrEqual(5)
    expect(r.truncated).toBe(true)
  })
  it('awaits an async renderOnce', async () => {
    let t = 0
    const r = await runBenchmark({ now: () => t, renderOnce: async () => { await Promise.resolve(); t += 7 }, warmup: 1, frames: 5 })
    expect(r.medianMs).toBe(7)
  })
})

describe('chooseTier', () => {
  const pick = (medianMs: number, o: Partial<Parameters<typeof chooseTier>[0]> = {}) => chooseTier({ verdict: ok, bench: { medianMs }, pixels: BENCH_PIXELS, ...o })
  const tierOf = (d: ReturnType<typeof chooseTier>): Tier | string => (d.kind === 'tier' ? d.tier : d.kind + ':' + d.reason)
  it('fast machine -> ultra, 60 Hz', () => {
    expect(tierOf(pick(4))).toBe('ultra') // 5.2 <= 7.5
  })
  // the measured costs 0.84 / 0.93 / 1 / 1.3 against a 15 ms budget: a level is only worth stepping down to when the frame is close to the budget
  it.each([[6, 'high'], [14, 'high'], [15, 'high'], [16, 'medium'], [17, 'low'], [20, 'low'], [28, 'low']] as const)('median %s ms -> %s', (ms, tier) => {
    expect(tierOf(pick(ms))).toBe(tier)
  })
  it('the 30 fps benchmark budget of the real measurement picks sensible levels', () => {
    const real = (ms: number) => tierOf(pick(ms, { refreshHz: 30 })) // budget 30 ms
    expect(real(8)).toBe('ultra') // 10.4 <= 15
    expect(real(20)).toBe('high')
    expect(real(31)).toBe('medium') // 28.8
    expect(real(33)).toBe('low') // 27.7
    expect(real(70)).toBe('standard:too_slow') // 58.8 > 48
  })
  it('too slow even for low -> standard', () => {
    const d = pick(15 / TIER_SETTINGS.low.cost * GIVE_UP_X + 5)
    expect(tierOf(d)).toBe('standard:too_slow')
  })
  it('an unsupported verdict or a slow compile -> standard', () => {
    expect(tierOf(pick(1, { verdict: { kind: 'unsupported', reason: 'no_webgl2', detail: '' } }))).toBe('standard:unsupported')
    expect(tierOf(pick(1, { compileMs: MAX_COMPILE_MS + 1 }))).toBe('standard:compile_slow')
  })
  it('a bigger canvas predicts a slower frame', () => {
    expect(tierOf(pick(10))).toBe('high')
    expect(tierOf(pick(10, { pixels: BENCH_PIXELS * 2 }))).toBe('low') // 10 x 2^0.8 = 17.4 > 15: only low (14.6) fits
    expect(tierOf(pick(10, { pixels: BENCH_PIXELS * 4 }))).toBe('standard:too_slow') // 30.3: even low (25.5) is over 1.6 budgets
  })
  it('a 30 Hz display doubles the budget', () => {
    expect(tierOf(pick(20, { refreshHz: 30 }))).toBe('high')
  })
  it('a benchmark run at another tier is normalised by that tier\'s cost', () => {
    expect(tierOf(pick(9, { benchTier: 'medium' }))).toBe('high') // 9 / 0.93 = 9.7 at high
  })
  it('predictions are consistent with the cost table', () => {
    const d = pick(10)
    if (d.kind !== 'tier') throw new Error('tier expected')
    expect(d.predictedMs.high).toBeCloseTo(10)
    expect(d.predictedMs.low).toBeCloseTo(8.4)
    expect(d.predictedMs.ultra).toBeCloseTo(13)
  })
})

describe('the size a benchmark was measured at', () => {
  it('leaves the reference picture as it is', () => {
    expect(pixelsForMeasurement(2891, 1626)).toBe(BENCH_PIXELS)
  })
  it('scales a smaller picture up to the reference and a larger one down', () => {
    expect(pixelsForMeasurement(1440, 810)).toBeGreaterThan(BENCH_PIXELS * 4)
    expect(pixelsForMeasurement(5120, 2880)).toBeLessThan(BENCH_PIXELS / 3)
  })
})
