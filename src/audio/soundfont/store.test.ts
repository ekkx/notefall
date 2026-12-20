import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./parser', () => ({
  parseSoundfont: vi.fn(async (bytes: Uint8Array) => {
    if (bytes[0] === 0) throw new Error('bad file')
    return { samples: [], instruments: [], presets: [{ key: '0:0', bank: 0, program: 0, name: 'x', zones: [] }] }
  }),
}))

vi.mock('../../store', () => ({
  useStore: { getState: () => ({ updateSettings: vi.fn(), markDirty: vi.fn() }) },
}))

import { useSoundfont } from './store'

const good = (n: number) => new Uint8Array([1, n]).buffer
const bad = () => new Uint8Array([0]).buffer

describe('useSoundfont load', () => {
  beforeEach(() => useSoundfont.getState().clearFromLoad())

  it('loads a readable file', async () => {
    await useSoundfont.getState().setFromBytes(good(1), 'a.sf2')
    expect(useSoundfont.getState().fileName).toBe('a.sf2')
  })

  it('keeps the current file when a replacement cannot be read', async () => {
    await useSoundfont.getState().setFromBytes(good(1), 'a.sf2')
    const before = useSoundfont.getState().file
    await expect(useSoundfont.getState().setFromBytes(bad(), 'b.sf2')).rejects.toThrow()
    const s = useSoundfont.getState()
    expect(s.fileName).toBe('a.sf2')
    expect(s.file).toBe(before)
    expect(s.loading).toBe(false)
  })
})
