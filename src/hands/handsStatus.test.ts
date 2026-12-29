import { beforeEach, expect, it, vi } from 'vitest'
import { drawHandsAgain, getHandsStatus, setHandsStatus, setHandsUndrawn, subscribeHandsStatus } from './handsStatus'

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
