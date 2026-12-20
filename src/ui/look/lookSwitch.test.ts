import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../audio/smoothRelease', () => ({ holdRelease: () => null }))
const detectTier = vi.fn()
vi.mock('../../scene/previewQualityDevice', () => ({ detectTier: (o: unknown) => detectTier(o), hasDeviceQuality: () => false, setAutoTier: vi.fn() }))

import { getLookSwitch, measureDevice } from './lookSwitch'

beforeEach(() => { detectTier.mockReset() })

describe('look switch: the measuring state never sticks', () => {
  it('a measurement that returns nothing (no scene, cancelled, back to standard) gives the chips back', async () => {
    detectTier.mockResolvedValue(null)
    await measureDevice()
    expect(getLookSwitch()).toEqual({ busy: 'none', progress: 0 })
  })
  it('a measurement that throws gives the chips back and rejects to the caller (which handles it)', async () => {
    detectTier.mockImplementation(() => Promise.reject(new Error('context lost')))
    await expect(measureDevice()).rejects.toThrow('context lost')
    expect(getLookSwitch()).toEqual({ busy: 'none', progress: 0 })
  })
})
