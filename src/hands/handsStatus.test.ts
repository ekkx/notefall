import { beforeEach, expect, it, vi } from 'vitest'
import { drawHandsAgain, getHandsStatus, holdHands, setHandsStatus, setHandsUndrawn, subscribeHandsStatus, unlessExporting } from './handsStatus'

beforeEach(() => { setHandsStatus({ state: 'idle' }); setHandsUndrawn(null) })

it('hands whose models did not load are an error, whether they are still being made or there', () => {
  setHandsStatus({ state: 'ready' })
  const told = vi.fn()
  const stop = subscribeHandsStatus(told)
  setHandsUndrawn('failed')
  expect(told).toHaveBeenCalledTimes(1)
  expect(getHandsStatus()).toEqual({ state: 'error', why: 'failed' })
  setHandsStatus({ state: 'working', fraction: 0.5 })
  expect(getHandsStatus()).toEqual({ state: 'error', why: 'failed' })
  stop()
})

it('but not without a song, and what was wrong with the making is said first', () => {
  setHandsUndrawn('failed')
  expect(getHandsStatus().state).toBe('idle')
  setHandsStatus({ state: 'error', why: 'too_long' })
  expect(getHandsStatus()).toEqual({ state: 'error', why: 'too_long' })
})

it('are asked for again on request, and the error is gone as soon as they are on their way', () => {
  const again = vi.fn(() => setHandsUndrawn(null))
  setHandsStatus({ state: 'ready' })
  setHandsUndrawn('offline', again)
  drawHandsAgain()
  expect(again).toHaveBeenCalledTimes(1)
  expect(getHandsStatus()).toEqual({ state: 'ready' })
  drawHandsAgain()
  expect(again).toHaveBeenCalledTimes(1)
})

it('what would change the hands by itself waits for the export to end', () => {
  const f = vi.fn()
  const one = holdHands(), two = holdHands()
  unlessExporting(f)
  unlessExporting(f)
  one()
  one()
  expect(f).not.toHaveBeenCalled()
  two()
  expect(f).toHaveBeenCalledTimes(1)
  unlessExporting(f)
  expect(f).toHaveBeenCalledTimes(2)
})

it('.. and one that fails then keeps neither the others nor the end of the export back', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const next = vi.fn()
  const release = holdHands()
  unlessExporting(() => { throw new Error('x') })
  unlessExporting(next)
  expect(release).not.toThrow()
  expect(next).toHaveBeenCalledTimes(1)
  holdHands()()
  expect(next).toHaveBeenCalledTimes(1)
  vi.restoreAllMocks()
})
