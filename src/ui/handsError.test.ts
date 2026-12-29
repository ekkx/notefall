import { beforeEach, expect, it, vi } from 'vitest'
import type { TFunction } from 'i18next'
import { setHandsUndrawn, type HandsStatus } from '../hands/handsStatus'
import type { HandsRefusal } from '../hands/requestHands'

vi.mock('../hands/serverHands', () => ({ keeper: { again: vi.fn() } }))

import { askAgain, handsErrorText, isNews, wayOut } from './handsError'

const working: HandsStatus = { state: 'working', fraction: 0 }
const ready: HandsStatus = { state: 'ready' }
const no = (why: 'limit' | 'failed', of?: string): HandsStatus => ({ state: 'error', why, of })
/** how often the user is told; every status is a new one, as from the keeper */
const told = (all: HandsStatus[], on = true, song = 1) => all.map((s) => isNews({ ...s }, on, song)).filter(Boolean).length

beforeEach(() => { told([{ state: 'idle' }], false) }) // (switched off)

it('one reason is told once, not once an edit', () => {
  expect(told([working, no('limit', 'edits'), working, no('limit', 'edits'), no('limit', 'edits')])).toBe(1)
  // nor after an undo, which takes hands that were there
  expect(told([ready, working, no('limit', 'edits')])).toBe(0)
  // another reason is, and the first one is not news after it
  expect(told([working, no('failed'), working, no('limit', 'edits')])).toBe(1)
})

it('a failure is not taken for one of the song opened after it', () => {
  const st = no('failed')
  expect(isNews(st, true, 1)).toBe(true)
  expect(isNews(st, true, 2)).toBe(false)
  expect(told([working, ready], true, 2)).toBe(0)
})

it('and again after hands were made, after they were switched off and on, for another song, and when the user asks for it', () => {
  expect(told([working, no('failed')])).toBe(1)
  expect(told([working, ready, working, no('failed')])).toBe(1)
  told([no('failed')], false)
  expect(told([no('failed')])).toBe(1)
  expect(told([no('failed')], true, 2)).toBe(1)
  askAgain()
  expect(told([working, no('failed')], true, 2)).toBe(1)
})

it('a press on "Try again" loads the models too, if it was they that did not come', () => {
  const load = vi.fn()
  setHandsUndrawn('failed', load)
  askAgain()
  expect(load).toHaveBeenCalledTimes(1)
  setHandsUndrawn(null)
})

it('a page too old for the server is to be loaded again; asking again is offered only where it can help', () => {
  const t = ((key: string) => key) as unknown as TFunction
  const st = (why: HandsRefusal) => ({ state: 'error', why }) as const
  expect(handsErrorText(t, st('reload'))).toBe('inspector:hands.refused.reload')
  const reload = vi.fn()
  vi.stubGlobal('window', { location: { reload } })
  const way = wayOut(t, st('reload'))!
  expect(way.label).toBe('common:reload')
  way.onAction()
  expect(reload).toHaveBeenCalledTimes(1)
  vi.unstubAllGlobals()
  expect(wayOut(t, st('failed'))).toEqual({ label: 'common:retry', onAction: askAgain })
  for (const why of ['limit', 'closed', 'offline', 'too_long', 'too_many', 'too_dense'] as const) expect(wayOut(t, st(why))).toBeNull()
  expect(wayOut(t, { state: 'ready' })).toBeNull()
})
