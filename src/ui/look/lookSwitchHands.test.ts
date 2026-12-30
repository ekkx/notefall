import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ REAL: true, measured: 0 }))
vi.mock('../../audio/smoothRelease', () => ({ holdRelease: () => null }))
vi.mock('../../scene/contactShading', () => ({ get REAL() { return h.REAL } }))
vi.mock('../../scene/keyboardLook', () => ({ setKeyboardLook: () => true, photorealSupport: () => ({ ok: true }) }))
vi.mock('../../scene/lookCover', () => ({ NEW_CANVAS_MOST_MS: 60, newCanvasDrawn: async () => true }))
vi.mock('../../scene/photorealHost', () => ({ detectTier: async () => { h.measured++; return null }, hasDeviceQuality: () => false, setAutoTier: () => {} }))

import { trackHandsWork } from '../../hands/handsStatus'
import { getLookSwitch, switchKeyboardLook } from './lookSwitch'

let come = () => {}
beforeEach(() => {
  h.REAL = true
  h.measured = 0
  trackHandsWork(new Promise<void>((ok) => { come = ok }))
})
afterEach(() => come())

it('the quality is measured once the hands are there', async () => {
  const switched = switchKeyboardLook('photoreal')
  await new Promise((go) => setTimeout(go, 20))
  expect(h.measured).toBe(0)
  come()
  await switched
  expect(h.measured).toBe(1)
})

it('not when the look has fallen meanwhile, and not without hands that never come; the chips are given back', async () => {
  const fell = switchKeyboardLook('photoreal')
  h.REAL = false
  come()
  await fell
  h.REAL = true
  trackHandsWork(new Promise<void>((ok) => { come = ok }))
  await switchKeyboardLook('photoreal')
  expect([h.measured, getLookSwitch().busy]).toEqual([0, 'none'])
})
