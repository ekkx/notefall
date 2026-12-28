import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStore } from './store'
import { addNote, deleteNotes, moveNotes, setNotesVelocity } from './midi/edit'
import type { ParsedSong } from './midi/types'

// The engine needs Web Audio.
vi.mock('./audio/engine', () => ({ audioEngine: { updateSong: () => {} } }))

const note = (id: number, midi: number, time: number) => ({ id, midi, time, duration: 0.5, velocity: 0.7, track: 0 })
const song: ParsedSong = {
  name: 's',
  duration: 10,
  notes: [note(1, 60, 1), note(2, 64, 2)],
  pedals: [],
  tracks: [],
}
const EMPTY: ParsedSong = { name: 'Untitled', duration: 0, notes: [], pedals: [], tracks: [] }

const st = () => useStore.getState()
const dirty = () => st().dirty
/** What every canvas gesture does: one undo snapshot, then a preview per move. */
function gesture(...steps: ParsedSong[]) {
  st().pushUndoSnapshot(st().song!, 'move')
  for (const s of steps) st().setSongPreview(s)
}
/** The gesture is over and nothing more is said to the store: gestures have no end call to forget. */
const rest = () => vi.advanceTimersByTime(1000)

beforeEach(() => {
  vi.useFakeTimers()
  st().newProject()
  st().setSong(song, { resetTimeline: true })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('unsaved work after a note gesture', () => {
  it('is reported from the first move on, for a move, an erase and a velocity change', () => {
    const edits = [
      moveNotes(song, new Set([1]), 0.5, 0),
      deleteNotes(song, [1]),
      setNotesVelocity(song, new Set([1]), () => 0.3),
    ]
    for (const next of edits) {
      st().setSong(song)
      expect(dirty()).toBe(false)
      gesture(next)
      expect(dirty()).toBe(true)
      rest()
      expect(dirty()).toBe(true)
    }
  })

  it('is gone when the notes end where they began', () => {
    gesture(moveNotes(song, new Set([1]), 0.5, 2), moveNotes(song, new Set([1]), 0, 0))
    rest()
    expect(dirty()).toBe(false)
  })

  it('follows undo and redo', () => {
    gesture(moveNotes(song, new Set([1]), 0.5, 0))
    st().undoEdit()
    expect(dirty()).toBe(false)
    rest()
    expect(dirty()).toBe(false)
    st().redoEdit()
    expect(dirty()).toBe(true)
    expect(st().editHistory).toHaveLength(1)
  })

  it('is measured from a save in between', () => {
    gesture(moveNotes(song, new Set([1]), 0.5, 0))
    st().markClean()
    rest()
    expect(dirty()).toBe(false)
    st().undoEdit()
    expect(dirty()).toBe(true)
    st().redoEdit()
    expect(dirty()).toBe(false)
  })

  it('counts what moved on while the file was being written', () => {
    gesture(moveNotes(song, new Set([1]), 0.5, 0))
    const written = st()
    st().setSongPreview(moveNotes(song, new Set([1]), 0.8, 0))
    st().markClean(written)
    expect(dirty()).toBe(true)
    rest()
    expect(dirty()).toBe(true)
    st().setSongPreview(written.song!)
    rest()
    expect(dirty()).toBe(false)
  })

  it('does not hash the song on every move', () => {
    gesture()
    let reads = 0
    const steps = Array.from({ length: 50 }, (_, i) => {
      const s = moveNotes(song, new Set([1]), 0.01 * (i + 1), 0)
      // `controls` is read by the content hash only
      return Object.defineProperty({ ...s }, 'controls', { enumerable: true, get: () => void reads++ }) as ParsedSong
    })
    for (const s of steps) st().setSongPreview(s)
    expect(reads).toBe(0)
    rest()
    expect(reads).toBeGreaterThan(0)
  })

  it('keeps an undone picture or SoundFont unsaved', () => {
    st().pushSoundfontSnapshot({ bytes: null, fileName: null, active: false, preset: null })
    st().markClean()
    st().undoEdit()
    expect(dirty()).toBe(true)
    gesture(moveNotes(song, new Set([1]), 0.5, 0), song)
    rest()
    expect(dirty()).toBe(true)
  })
})

describe('the first note without a song', () => {
  const addFirst = () => {
    st().setSong(EMPTY, { sameProject: true })
    gesture(addNote(EMPTY, 60, 1, 0.5, 0.7, 0).song)
  }

  it('is unsaved, and undoing it leaves a clean project', () => {
    st().newProject()
    addFirst()
    expect(dirty()).toBe(true)
    st().undoEdit()
    rest()
    expect(dirty()).toBe(false)
  })

  it('does not hide settings changed before it', () => {
    st().newProject()
    st().updateSettings({ noteColor: '#123456' })
    expect(dirty()).toBe(true)
    addFirst()
    st().undoEdit()
    rest()
    expect(dirty()).toBe(true)
  })
})
