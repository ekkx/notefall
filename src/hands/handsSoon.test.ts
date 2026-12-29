import { beforeEach, expect, it, vi } from 'vitest'

const expectHands = vi.hoisted(() => vi.fn())
vi.mock('./session', () => ({ expectHands }))
vi.mock('../audio/engine', () => ({ audioEngine: {} }))

import { useStore } from '../store'
import { handsSoon } from './handsSoon'

beforeEach(() => { expectHands.mockClear() })

it('the server gets ready only for somebody who has the hands on screen', () => {
  handsSoon()
  const look = expectHands.mock.calls[0][0] as () => void
  const set = (o: object) => useStore.setState((s) => ({ settings: { ...s.settings, ...o } }))
  set({ handsEnabled: false })
  expect(look).toThrow()
  set({ handsEnabled: true })
  expect(look).not.toThrow()
})
