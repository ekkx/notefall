import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../audio/smoothRelease', () => ({ holdRelease: () => null }))
vi.mock('../kit', () => ({ showToast: vi.fn() }))
vi.mock('../shell/uiState', () => ({ useShell: { getState: () => ({ setLookOpen: () => {} }) } }))
const detectTier = vi.fn()
vi.mock('../../scene/previewQualityDevice', () => ({ detectTier: (o: unknown) => detectTier(o), hasDeviceQuality: () => false, setAutoTier: vi.fn() }))

import { getLookSwitch, measureAndAnnounce, remeasure } from './lookSwitch'

beforeEach(() => { detectTier.mockReset() })

describe('look switch: the measuring state never sticks', () => {
  it('a measurement that returns nothing (no scene, cancelled, back to standard) gives the chips back', async () => {
    detectTier.mockResolvedValue(null)
    await measureAndAnnounce()
    expect(getLookSwitch()).toEqual({ busy: 'none', progress: 0 })
  })
  it('a measurement that throws gives the chips back and rejects to the caller (which handles it)', async () => {
    detectTier.mockImplementation(() => Promise.reject(new Error('context lost')))
    await expect(measureAndAnnounce()).rejects.toThrow('context lost')
    expect(getLookSwitch()).toEqual({ busy: 'none', progress: 0 })
  })
  it('a manual re-measure that throws is swallowed (no unhandled rejection)', async () => {
    detectTier.mockImplementation(() => Promise.reject(new Error('context lost')))
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(remeasure(new AbortController().signal, () => {})).resolves.toBeUndefined()
    expect(err).toHaveBeenCalled()
    err.mockRestore()
  })
})
