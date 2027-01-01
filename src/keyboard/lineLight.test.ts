import { beforeEach, describe, expect, it, vi } from 'vitest'

// the store pulls in the audio engine, whose sampler patches the Web Audio prototypes when it loads (no Web Audio here)
vi.mock('../audio/smoothRelease', () => ({ holdRelease: () => null }))

import { defaultSettings } from '../store'
import { lineLightU, setLineLight } from './lineLight'

describe('the hit line in the black keys', () => {
  const seen = () => lineLightU.uLineSeen.value
  beforeEach(() => setLineLight(defaultSettings, 1))

  it('is the thin straight line, not the soft one that wobbles over it', () => {
    expect(seen().x).toBeCloseTo(defaultSettings.hitLineLine)
    expect(seen().y).toBeLessThan(0.005)
  })
  it('goes out, and does not smear, when the line that is left is no straight one', () => {
    setLineLight({ ...defaultSettings, hitLineLineEnabled: false }, 1)
    expect(seen().x).toBe(0)
    setLineLight({ ...defaultSettings, hitLineWobble: 0.1, hitLine2LineEnabled: false }, 1)
    expect(seen().x).toBe(0)
  })
  it('is not there from straight above, nor without a line, nor for a bar', () => {
    setLineLight(defaultSettings, 0)
    expect(seen().x + lineLightU.uLineLight.value).toBe(0)
    for (const s of [{ hitLineEnabled: false }, { hitLineStyle: 'bar' as const }]) {
      setLineLight({ ...defaultSettings, ...s }, 1)
      expect(seen().x + lineLightU.uLineLight.value).toBe(0)
    }
  })
})
