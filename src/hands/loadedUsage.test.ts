import { beforeEach, expect, it, vi } from 'vitest'

const track = vi.hoisted(() => vi.fn())
vi.mock('../usage', () => ({ track, markSettingsChanged: vi.fn() }))
// The engine needs Web Audio.
vi.mock('../audio/engine', () => ({ audioEngine: {} }))

import { useStore } from '../store'
import { handsLoaded, handsNotWanted, handsWanted } from './loadedUsage'

const open = () => useStore.getState().setSong({ name: 's', duration: 200, notes: [], pedals: [], tracks: [] })
const outcomes = () => track.mock.calls.filter(([name]) => name === 'hands_loaded').map(([, p]) => p.outcome)

beforeEach(() => {
  handsNotWanted()
  track.mockClear()
  open()
})

it('counts a song once, however often its hands are made again', () => {
  handsWanted()
  handsWanted() // an edit while they are being made
  handsLoaded('ok')
  handsWanted() // an edit afterwards
  handsLoaded('ok')
  expect(outcomes()).toEqual(['ok'])
  expect(track.mock.calls[0][1]).toMatchObject({ first: true, song: 'own', length: '3-5m', wait: '<1s' })
})

it('switched off before they showed: left, and again when switched on for the next song', () => {
  handsWanted()
  handsNotWanted()
  handsNotWanted()
  open()
  handsWanted()
  handsLoaded('error')
  expect(outcomes()).toEqual(['left', 'error'])
})

it('another song opened meanwhile: the first one was left', () => {
  handsWanted()
  open()
  handsLoaded('ok') // of the song before, too late
  handsWanted()
  handsLoaded('ok')
  expect(outcomes()).toEqual(['left', 'ok'])
})
