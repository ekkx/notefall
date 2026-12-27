import { describe, expect, it } from 'vitest'
import { carryMasterGain, clampMasterGainDb, dbToGain, snapMasterGainDb } from './masterGain'

describe('master gain', () => {
  it('clamps and snaps to the control', () => {
    expect(clampMasterGainDb(20)).toBe(6)
    expect(clampMasterGainDb(-40)).toBe(-12)
    expect(clampMasterGainDb(NaN)).toBe(0)
    expect(snapMasterGainDb(1.3)).toBe(1.5)
    expect(dbToGain(0)).toBe(1)
  })

  it('carries a saved piano gain over, also 0 dB', () => {
    expect(carryMasterGain({ pianoGainDb: -4.5 }).masterGainDb).toBe(-4.5)
    expect(carryMasterGain({ pianoGainDb: 0 }).masterGainDb).toBe(0)
  })

  it('keeps a saved master gain, and adds nothing when there is neither', () => {
    expect(carryMasterGain({ masterGainDb: 2, pianoGainDb: -4 }).masterGainDb).toBe(2)
    expect('masterGainDb' in carryMasterGain({})).toBe(false)
  })
})
