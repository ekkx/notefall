import { describe, expect, it } from 'vitest'
import { defaultPresetKey, MAX_DECODED_BYTES, presetDecodedBytes, soundfontToPreset } from './toPreset'
import type { SoundfontFile, SoundfontPreset } from './types'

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

const sample = (frames: number) => ({
  name: 's',
  rate: 44100,
  originalPitch: 60,
  pitchCorrectionCents: 0,
  loopStartFrame: 0,
  loopEndFrame: 0,
  data: { length: frames } as Int16Array,
})

const fileWith = (frames: number[]): SoundfontFile => ({
  samples: frames.map(sample),
  instruments: [{ name: 'i', zones: frames.map((_, i) => ({ sample: i, gens: {} })) }],
  presets: [{ key: '0:0', bank: 0, program: 0, name: 'p', zones: [{ instrument: 0, gens: {} }] }],
})

describe('presetDecodedBytes', () => {
  it('counts each sample of the preset once, as Float32', () => {
    const f = fileWith([1000, 2000, 1])
    f.presets[0].zones.push({ instrument: 0, gens: {} })
    expect(presetDecodedBytes(f, '0:0')).toBe(3000 * 4)
  })
  it('a preset over the limit is refused before anything is decoded', () => {
    const f = fileWith([MAX_DECODED_BYTES / 4 + 1])
    const ctx = { createBuffer: () => { throw new Error('decoded') } } as unknown as BaseAudioContext
    expect(() => soundfontToPreset(f, '0:0', ctx)).toThrow(/limit/)
  })
})
