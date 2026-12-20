import { describe, expect, it } from 'vitest'
import { listedCount, presetMenu } from './presetMenu'
import type { SoundfontPreset } from './types'

const p = (bank: number, program: number, name = `n${bank}.${program}`): SoundfontPreset => ({
  key: `${bank}:${program}`,
  bank,
  program,
  name,
  zones: [],
})

describe('presetMenu', () => {
  it('groups the bank-0 pianos in program order and the rest by bank then program', () => {
    const m = presetMenu([p(0, 40), p(8, 1), p(0, 3), p(0, 0), p(0, 8), p(128, 0)])
    expect(m.piano.map((e) => e.key)).toEqual(['0:0', '0:3'])
    expect(m.other.map((e) => e.key)).toEqual(['0:8', '0:40', '8:1'])
    expect(listedCount(m)).toBe(5)
  })

  it('never lists drum kits', () => {
    const m = presetMenu([p(128, 0), p(128, 8), p(0, 5)])
    expect([...m.piano, ...m.other].map((e) => e.key)).toEqual(['0:5'])
  })

  it('lists everything flat when the file has no GM piano', () => {
    const m = presetMenu([p(1, 2), p(0, 40), p(0, 9)])
    expect(m.piano).toEqual([])
    expect(m.other.map((e) => e.key)).toEqual(['0:9', '0:40', '1:2'])
  })

  it('adds bank:program only to names that repeat', () => {
    const m = presetMenu([p(0, 0, 'Piano'), p(0, 1, 'Piano'), p(0, 2, 'Bright')])
    expect(m.piano.map((e) => e.label)).toEqual(['Piano · 0:0', 'Piano · 0:1', 'Bright'])
    expect(m.labelOf('0:1')).toBe('Piano · 0:1')
  })

  it('names an unlisted preset for the trigger', () => {
    expect(presetMenu([p(128, 0, 'Kit'), p(0, 0, 'A')]).labelOf('128:0')).toBe('Kit')
  })
})
