import { expect, it, vi } from 'vitest'

vi.mock('../audio/smoothRelease', () => ({ holdRelease: () => null }))
vi.stubGlobal('document', {})
vi.mock('./gpuCaps', async (orig) => ({
  ...(await orig<typeof import('./gpuCaps')>()),
  probeGpu: () => ({}),
  judgeGpu: () => ({ kind: 'supported', slotBudget: 1000, warnings: [] }),
}))
vi.mock('./lookCover', () => ({ coverLookChange: () => true, removeLookCover: () => {}, newCanvasDrawn: async () => true }))
vi.mock('./photorealHost', () => ({ photorealLoaded: () => ({}), loadPhotoreal: async () => ({}) }))

import { useStore } from '../store'
import { REAL } from './contactShading'
import { knownPhotorealSupport, lookToDraw, photorealInterrupted, setKeyboardLook } from './keyboardLook'

const setting = () => useStore.getState().settings.keyboardLook

it('a lost canvas leaves the photoreal look, which can be chosen again; the second time it stays off', () => {
  setKeyboardLook('photoreal')
  expect(REAL).toBe(true)

  photorealInterrupted()
  expect([REAL, setting(), lookToDraw(), knownPhotorealSupport()?.ok]).toEqual([false, 'photoreal', 'standard', true])
  const undo = useStore.getState().editHistory.length
  expect(setKeyboardLook('photoreal')).toBe(true)
  expect([REAL, useStore.getState().editHistory.length]).toEqual([true, undo])

  photorealInterrupted()
  expect([REAL, setting(), knownPhotorealSupport()]).toEqual([false, 'photoreal', { ok: false, reason: 'interrupted', detail: expect.any(String) }])
  expect(setKeyboardLook('photoreal')).toBe(false)
  expect(REAL).toBe(false)
})
