import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./parser', () => ({
  parseSoundfont: vi.fn(async (bytes: Uint8Array) => {
    if (bytes[0] === 0) throw new Error('bad file')
    return { samples: [], instruments: [], presets: [{ key: '0:0', bank: 0, program: 0, name: 'x', zones: [] }] }
  }),
}))

const storeMock = vi.hoisted(() => ({
  updateSettings: vi.fn(),
  pushSoundfontSnapshot: vi.fn(),
  markDirty: vi.fn(),
  settings: { soundfontActive: false, soundfontPreset: null as string | null },
}))
vi.mock('../../store', () => ({
  registerSoundfontBridge: vi.fn(),
  useStore: { getState: () => storeMock },
}))

import { useSoundfont } from './store'

const good = (n: number) => new Uint8Array([1, n]).buffer
const bad = () => new Uint8Array([0]).buffer

describe('useSoundfont load', () => {
  beforeEach(() => {
    useSoundfont.getState().clearFromLoad()
    vi.clearAllMocks()
  })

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

  it('a failed replacement from the menu changes no setting and adds no undo entry', async () => {
    await useSoundfont.getState().setFromFile(new File([good(1)], 'a.sf2'))
    expect(storeMock.updateSettings).toHaveBeenCalledWith({ soundfontActive: true, soundfontPreset: null })
    expect(storeMock.pushSoundfontSnapshot).toHaveBeenCalledTimes(1)
    vi.clearAllMocks()
    await expect(useSoundfont.getState().setFromFile(new File([bad()], 'b.sf2'))).rejects.toThrow()
    expect(storeMock.updateSettings).not.toHaveBeenCalled()
    expect(storeMock.pushSoundfontSnapshot).not.toHaveBeenCalled()
    expect(useSoundfont.getState().fileName).toBe('a.sf2')
  })

  it('removing the file records what it was and turns the file off', async () => {
    await useSoundfont.getState().setFromBytes(good(1), 'a.sf2')
    storeMock.settings = { soundfontActive: true, soundfontPreset: '0:1' }
    useSoundfont.getState().clear()
    expect(storeMock.pushSoundfontSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ fileName: 'a.sf2', active: true, preset: '0:1' }),
    )
    expect(storeMock.updateSettings).toHaveBeenCalledWith({ soundfontActive: false, soundfontPreset: null })
    expect(useSoundfont.getState().file).toBeNull()
  })
})
