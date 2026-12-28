import { describe, expect, it, vi } from 'vitest'
import { useStore } from './store'
import type { ParsedSong } from './midi/types'

// The engine needs Web Audio.
vi.mock('./audio/engine', () => ({ audioEngine: {} }))

const song: ParsedSong = { name: 's', duration: 10, notes: [], pedals: [], tracks: [] }
const placed = {
  userAudioOffsetSec: 2,
  userAudioTrimStartSec: 1,
  userAudioTrimEndSec: 9,
  handVideoOffsetSec: 3,
  handVideoTrimStartSec: 1,
  handVideoTrimEndSec: 8,
  midiOffsetSec: 4,
}
const withTracks = (...hasNotes: boolean[]): ParsedSong => ({ ...song, tracks: hasNotes.map((has, i) => ({ name: `${i}`, hasNotes: has })) })
const open = () => useStore.getState().setSong({ ...song }, { resetTimeline: true })

describe('the audio and video clips when a song arrives', () => {
  it('stay where they are when there was no song', () => {
    useStore.getState().newProject()
    useStore.getState().updateSettings(placed)
    open()
    expect(useStore.getState().settings).toMatchObject({ ...placed, midiOffsetSec: 0 })
  })

  it('stay through a take recorded over a loaded song', () => {
    useStore.getState().newProject()
    open()
    useStore.getState().updateSettings(placed)
    useStore.getState().setSong(null) // pressing Record
    open()
    expect(useStore.getState().settings).toMatchObject({ ...placed, midiOffsetSec: 0 })
  })

  it('reset when a song replaces another', () => {
    useStore.getState().newProject()
    open()
    useStore.getState().updateSettings(placed)
    open()
    expect(useStore.getState().settings).toMatchObject({
      userAudioOffsetSec: 0,
      userAudioTrimStartSec: 0,
      userAudioTrimEndSec: null,
      handVideoOffsetSec: 0,
      handVideoTrimStartSec: 0,
      handVideoTrimEndSec: null,
      midiOffsetSec: 0,
    })
  })
})

it('new notes go to a track of the song that is open, not to the one touched in the song before', () => {
  const track = () => useStore.getState().lastNoteParams.track
  useStore.getState().setLastNoteParams({ duration: 1, velocity: 0.5, track: 9 })
  useStore.getState().setSong(withTracks(false, true, true))
  expect(useStore.getState().lastNoteParams).toEqual({ duration: 1, velocity: 0.5, track: 1 })
  useStore.getState().loadProject(useStore.getState().settings, withTracks(true, true), null, 'p')
  expect(track()).toBe(0)
  useStore.getState().setSong(null)
  expect(track()).toBe(0)
  useStore.getState().setLastNoteParams({ duration: 1, velocity: 0.5, track: 9 })
  useStore.getState().newProject()
  expect(track()).toBe(0)
})
