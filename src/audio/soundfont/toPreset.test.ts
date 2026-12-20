import { describe, expect, it } from 'vitest'
import { defaultPresetKey } from './toPreset'
import type { SoundfontPreset } from './types'

const p = (bank: number, program: number): SoundfontPreset => ({
  key: `${bank}:${program}`,
  bank,
  program,
  name: `p${bank}.${program}`,
  zones: [],
})

describe('defaultPresetKey', () => {
  it('takes the lowest bank-0 program among 0-7', () => {
    expect(defaultPresetKey([p(0, 4), p(0, 1), p(0, 40)])).toBe('0:1')
    expect(defaultPresetKey([p(0, 40), p(0, 0), p(0, 3)])).toBe('0:0')
  })
  it('without a bank-0 piano takes the lowest non-drum bank:program', () => {
    expect(defaultPresetKey([p(128, 0), p(8, 2), p(8, 1), p(1, 40)])).toBe('1:40')
    expect(defaultPresetKey([p(0, 40), p(0, 12)])).toBe('0:12')
  })
  it('falls back to the first preset when only drums exist', () => {
    expect(defaultPresetKey([p(128, 8), p(128, 0)])).toBe('128:8')
  })
})
