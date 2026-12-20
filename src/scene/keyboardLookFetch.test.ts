import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../audio/smoothRelease', () => ({ holdRelease: () => null }))
vi.stubGlobal('document', {})

const h = vi.hoisted(() => ({
  covers: 0,
  removed: [] as boolean[],
  fetches: 0,
  pending: null as { resolve: (v: unknown) => void; reject: (e: unknown) => void } | null,
}))
vi.mock('./gpuCaps', async (orig) => ({
  ...(await orig<typeof import('./gpuCaps')>()),
  probeGpu: () => ({}),
  judgeGpu: () => ({ kind: 'supported', slotBudget: 1000, warnings: [] }),
}))
vi.mock('./lookCover', () => ({
  coverLookChange: () => { h.covers++; return true },
  removeLookCover: (fade: boolean) => { h.removed.push(fade) },
  newCanvasDrawn: async () => true,
}))
vi.mock('./photorealHost', () => ({
  photorealLoaded: () => null,
  loadPhotoreal: () => {
    h.fetches++
    return new Promise((resolve, reject) => { h.pending = { resolve, reject } })
  },
}))

import { useStore } from '../store'
import { REAL } from './contactShading'
import './keyboardLook'

const set = (look: 'standard' | 'photoreal') => useStore.getState().updateSettings({ keyboardLook: look })
const flush = () => new Promise((r) => setTimeout(r, 0))

describe('look switch while the photoreal code is on its way', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  it('flipping back to standard ends the cover at once', async () => {
    set('photoreal')
    expect(h.covers).toBe(1)
    expect(h.removed).toEqual([])
    set('standard')
    expect(h.removed).toEqual([true])
    h.pending!.resolve({})
    await flush()
    expect(REAL).toBe(false)
  })
  it('a failed fetch ends the cover, keeps the GPU verdict and tries again on the next switch', async () => {
    h.removed.length = 0
    const fetches = h.fetches
    set('photoreal')
    h.pending!.reject(new Error('offline'))
    await flush()
    expect(h.removed).toEqual([true])
    expect(REAL).toBe(false)
    set('standard')
    set('photoreal')
    expect(h.fetches).toBe(fetches + 2)
    set('standard')
  })
})
