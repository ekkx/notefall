import { beforeEach, expect, it, vi } from 'vitest'

const track = vi.hoisted(() => vi.fn())
vi.mock('./usage', () => ({ track, markSettingsChanged: vi.fn() }))
vi.mock('./audio/engine', () => ({ audioEngine: { updateSong: vi.fn() } }))

import { deleteNotes, moveNotes } from './midi/edit'
import type { ParsedSong } from './midi/types'
import { useStore } from './store'

const song: ParsedSong = {
  name: 's',
  duration: 10,
  notes: [{ id: 1, midi: 60, time: 1, duration: 1, velocity: 0.5, track: 0 } as ParsedSong['notes'][number]],
  pedals: [],
  tracks: [],
}
const edits = () => track.mock.calls.filter(([name]) => name === 'note_edited').map(([, p]) => p.action)

beforeEach(() => {
  useStore.getState().setSong(song)
  track.mockClear()
})

it('a drag is one edit, however many previews it draws', () => {
  const s = useStore.getState()
  s.pushUndoSnapshot(song, 'move')
  for (let i = 1; i < 5; i++) s.setSongPreview(moveNotes(song, [1], i / 10, 0))
  expect(edits()).toEqual(['move'])
})

it('a held arrow key is one edit, and an edit that changes nothing is none', () => {
  const s = useStore.getState()
  const nudge = (repeat: boolean) => s.applySongEdit((prev) => moveNotes(prev, [1], 0.05, 0), repeat ? null : 'nudge')
  nudge(false)
  nudge(true)
  nudge(true)
  s.applySongEdit((prev) => deleteNotes(prev, [99]), 'delete')
  expect(edits()).toEqual(['nudge'])
})

it('undo and redo are not edits', () => {
  const s = useStore.getState()
  s.applySongEdit(deleteNotes(song, [1]), 'delete')
  s.undoEdit()
  s.redoEdit()
  expect(edits()).toEqual(['delete'])
})
