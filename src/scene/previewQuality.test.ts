import { describe, expect, it } from 'vitest'
import { FULL_DPR_CAP, MIN_RATIO, RATIO_STEPS, getEffectiveRatio, previewGrainBoost, setEffectiveRatio, setExporting, setPreviewQuality, subscribePreviewQuality } from './previewQuality'

describe('previewQuality state', () => {
  it('the ladder is descending, from the full cap to the floor', () => {
    expect(RATIO_STEPS[0]).toBe(FULL_DPR_CAP)
    expect(RATIO_STEPS[RATIO_STEPS.length - 1]).toBe(MIN_RATIO)
    for (let i = 1; i < RATIO_STEPS.length; i++) expect(RATIO_STEPS[i]).toBeLessThan(RATIO_STEPS[i - 1])
  })
  it('the effective ratio is clamped to [MIN_RATIO, dprCap] and notifies only on a change', () => {
    setPreviewQuality({ dprCap: 2, adaptive: true })
    let n = 0
    const off = subscribePreviewQuality(() => n++)
    setEffectiveRatio(1.5)
    expect(getEffectiveRatio()).toBe(1.5)
    setEffectiveRatio(1.5)
    expect(n).toBe(1)
    setEffectiveRatio(0.2)
    expect(getEffectiveRatio()).toBe(MIN_RATIO)
    setEffectiveRatio(9)
    expect(getEffectiveRatio()).toBe(2)
    off()
  })
  it('lowering the cap pulls the effective ratio down; non-adaptive follows the cap', () => {
    setPreviewQuality({ dprCap: 2, adaptive: true })
    setEffectiveRatio(2)
    setPreviewQuality({ dprCap: 1.5 })
    expect(getEffectiveRatio()).toBe(1.5)
    setPreviewQuality({ adaptive: false, dprCap: 2 })
    expect(getEffectiveRatio()).toBe(2)
  })
})

describe('previewGrainBoost (no window: full dpr = 1)', () => {
  it('is 1 at or above the full ratio and in an export, and grows below it', () => {
    expect(previewGrainBoost(1)).toBe(1)
    expect(previewGrainBoost(2)).toBe(1)
    expect(previewGrainBoost(0.5)).toBeCloseTo(1.185)
    setExporting(true)
    expect(previewGrainBoost(0.5)).toBe(1)
    setExporting(false)
  })
})
