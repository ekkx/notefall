import { beforeEach, expect, it, vi } from 'vitest'

const live = vi.hoisted(() => ({ play: null as ((e: object) => void) | null }))
vi.mock('../usage', () => ({ track: vi.fn(), trackOnce: vi.fn(), markSettingsChanged: vi.fn() }))
vi.mock('../hands/handsSoon', () => ({ handsSoon: () => {} }))
vi.mock('./engine', () => ({
  audioEngine: { isReady: () => true, loadSong: vi.fn(), unloadSong: vi.fn(), stop: vi.fn(), dropPendingStart: vi.fn(), addLiveListener: (f: (e: object) => void) => { live.play = f; return () => { live.play = null } } },
}))
const countIn = vi.hoisted(() => ({ cancel: vi.fn() }))
vi.mock('./click', () => ({ scheduleCountIn: () => countIn }))

import { useStore } from '../store'
import { endRecording, toggleRecord } from './recordControl'
import { recorder } from './recorder'

const song = { name: 'before', duration: 1, notes: [], pedals: [], tracks: [] }
const now = () => useStore.getState()

beforeEach(() => {
  now().setSong(song)
  now().setCurrentFile({ name: 'before.nfz', handle: null })
  now().setCountInEnabled(false)
})

it('a recording that is ended without the toolbar: the take is kept and open, not saved yet, and Save does not write it over the file that was open', async () => {
  await toggleRecord()
  expect([now().song, now().dirty]).toEqual([null, false])
  const t = performance.now() / 1000
  live.play!({ type: 'noteOn', midi: 60, velocity: 0.5, time: t })
  live.play!({ type: 'noteOff', midi: 60, time: t + 1 })
  endRecording()
  expect([recorder.getState(), recorder.getRecordings().length]).toEqual(['idle', 1])
  await vi.waitFor(() => expect([now().song?.notes.length, now().dirty]).toEqual([1, true]))
  await vi.waitFor(() => expect(now().currentFile).toBeNull())
})

it('an empty one, or one still counting in, puts the song back as it was', async () => {
  now().markDirty()
  await toggleRecord()
  endRecording()
  expect([recorder.getState(), now().song?.name, now().dirty, now().currentFile?.name]).toEqual(['idle', 'before', true, 'before.nfz'])

  now().setSong(song)
  now().setCountInEnabled(true)
  await toggleRecord()
  expect(now().song).toBeNull()
  endRecording()
  expect([countIn.cancel.mock.calls.length, now().song?.name, now().dirty]).toEqual([1, 'before', false])
})

it('without a recording it does nothing', () => {
  endRecording()
  expect([recorder.getState(), now().song?.name]).toEqual(['idle', 'before'])
})
