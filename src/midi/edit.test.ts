import { describe, expect, it } from 'vitest'
import { addNote, moveNotes, resolveOverlaps, splitNote, deleteNotes, nextNoteId, setNotesHand } from './edit'
import { applyNoteHands, collectNoteHands } from './noteHands'
import type { NoteEvent, ParsedSong } from './types'

const note = (id: number, midi: number, time: number, duration: number, extra: Partial<NoteEvent> = {}): NoteEvent => ({
  id,
  midi,
  time,
  duration,
  velocity: 0.7,
  track: 0,
  ...extra,
})
const song = (notes: NoteEvent[], duration = 10): ParsedSong => ({
  name: 't',
  duration,
  notes,
  pedals: [],
  tracks: [{ name: 'a', hasNotes: true }],
})
const byId = (s: ParsedSong, id: number) => s.notes.find((n) => n.id === id)

/** No two same-pitch notes overlap and the list is sorted by time. */
function expectSolid(s: ParsedSong) {
  for (let i = 1; i < s.notes.length; i++) expect(s.notes[i].time).toBeGreaterThanOrEqual(s.notes[i - 1].time)
  const by = new Map<number, NoteEvent[]>()
  for (const n of s.notes) by.set(n.midi, [...(by.get(n.midi) ?? []), n])
  for (const list of by.values()) {
    const sorted = [...list].sort((a, b) => a.time - b.time)
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i].time).toBeGreaterThanOrEqual(sorted[i - 1].time + sorted[i - 1].duration - 1e-9)
    }
  }
}

describe('resolveOverlaps', () => {
  it('leaves non-overlapping notes alone, and other pitches never interact', () => {
    const s = song([note(0, 60, 0, 1), note(1, 60, 1, 1), note(2, 61, 0.5, 1)])
    const r = resolveOverlaps(s, [2])
    expect(r.notes.map((n) => [n.id, n.time, n.duration])).toEqual([[0, 0, 1], [2, 0.5, 1], [1, 1, 1]])
  })

  it('a priority note drops notes fully inside it', () => {
    const r = resolveOverlaps(song([note(0, 60, 1, 1), note(1, 60, 0, 4)]), [1])
    expect(r.notes.map((n) => n.id)).toEqual([1])
  })

  it('a priority note inside another note keeps the head only', () => {
    const r = resolveOverlaps(song([note(0, 60, 0, 4), note(1, 60, 1, 1)]), [1])
    expect(byId(r, 0)).toMatchObject({ time: 0, duration: 1 })
    expect(byId(r, 1)).toMatchObject({ time: 1, duration: 1 })
  })

  it('trims the end of a note that starts before the priority note', () => {
    const r = resolveOverlaps(song([note(0, 60, 0, 2), note(1, 60, 1, 2)]), [1])
    expect(byId(r, 0)).toMatchObject({ time: 0, duration: 1 })
    expect(byId(r, 1)).toMatchObject({ time: 1, duration: 2 })
  })

  it('trims the start of a note that starts inside the priority note', () => {
    const r = resolveOverlaps(song([note(0, 60, 1, 3), note(1, 60, 0, 2)]), [1])
    expect(byId(r, 0)).toMatchObject({ time: 2, duration: 2 })
    expect(byId(r, 1)).toMatchObject({ time: 0, duration: 2 })
  })

  it('drops fragments shorter than 20 ms', () => {
    const r = resolveOverlaps(song([note(0, 60, 0, 2), note(1, 60, 0.01, 1)]), [1])
    expect(r.notes.map((n) => n.id)).toEqual([1])
  })

  it('without priority the later note wins and the earlier one is trimmed', () => {
    const r = resolveOverlaps(song([note(0, 60, 0, 3), note(1, 60, 2, 2)]))
    expect(byId(r, 0)).toMatchObject({ duration: 2 })
    expect(byId(r, 1)).toMatchObject({ time: 2, duration: 2 })
  })

  it('grows the song duration to the last note end, never shrinks it', () => {
    expect(resolveOverlaps(song([note(0, 60, 0, 1)], 5)).duration).toBe(5)
    expect(resolveOverlaps(song([note(0, 60, 9, 4), note(1, 60, 20, 1)], 5)).duration).toBe(21)
  })
})

describe('addNote', () => {
  it('assigns a fresh id and wins over what it lands on', () => {
    const s = song([note(3, 60, 0, 4)])
    const { song: r, id } = addNote(s, 60, 1, 1, 0.5)
    expect(id).toBe(nextNoteId(s))
    expect(byId(r, id)).toMatchObject({ time: 1, duration: 1 })
    expect(byId(r, 3)).toMatchObject({ time: 0, duration: 1 }) // the old note keeps only its head
    expectSolid(r)
  })

  it('leaves overlaps between other notes of the file as they are', () => {
    // Two instruments in unison, and a long note over a short one.
    const s = song([note(0, 60, 0, 2), note(1, 60, 0, 2, { track: 1 }), note(2, 60, 4, 3), note(3, 60, 5, 1, { track: 1 })])
    const { song: r, id } = addNote(s, 60, 8, 1, 0.5)
    expect(r.notes.filter((n) => n.id !== id)).toEqual(s.notes)
  })

  it('clamps midi / time / duration / velocity into range and keeps notes sorted', () => {
    const { song: r, id } = addNote(song([note(0, 60, 5, 1)]), 200, -3, 0, 5)
    expect(byId(r, id)).toMatchObject({ midi: 127, time: 0, duration: 0.01, velocity: 1 })
    expect(r.notes[0].id).toBe(id)
  })
})

describe('moveNotes', () => {
  it('moves by the requested delta when nothing is in the way', () => {
    const r = moveNotes(song([note(0, 60, 1, 1)]), [0], 0.5, 2)
    expect(byId(r, 0)).toMatchObject({ time: 1.5, midi: 62 })
  })

  it('does nothing for an empty selection or a zero move', () => {
    const s = song([note(0, 60, 1, 1)])
    expect(moveNotes(s, [], 1, 1)).toBe(s)
    expect(moveNotes(s, [0], 0, 0)).toBe(s)
  })

  it('stops at the neighbouring same-pitch note going forward (touching allowed)', () => {
    const r = moveNotes(song([note(0, 60, 0, 1), note(1, 60, 3, 1)]), [0], 5, 0)
    expect(byId(r, 0)!.time).toBeCloseTo(2, 9)
  })

  it('stops at the neighbouring same-pitch note going backward, and at time 0', () => {
    const a = moveNotes(song([note(0, 60, 0, 1), note(1, 60, 3, 1)]), [1], -9, 0)
    expect(byId(a, 1)!.time).toBeCloseTo(1, 9)
    const b = moveNotes(song([note(0, 60, 0.5, 1)]), [0], -9, 0)
    expect(byId(b, 0)!.time).toBe(0)
  })

  it('a multi-note move is limited by the most constrained note, keeping spacing', () => {
    const s = song([note(0, 60, 0, 1), note(1, 62, 2, 1), note(2, 62, 3.5, 1)])
    const r = moveNotes(s, [0, 1], 5, 0)
    // note 1 may move 0.5 s before it touches note 2; note 0 moves the same
    expect(byId(r, 0)!.time).toBeCloseTo(0.5, 9)
    expect(byId(r, 1)!.time).toBeCloseTo(2.5, 9)
    expectSolid(r)
  })

  it('pitch shift uses time overlap: a same-pitch note elsewhere in time does not block', () => {
    const s = song([note(0, 60, 0, 1), note(1, 61, 10, 1)])
    expect(byId(moveNotes(s, [0], 0, 1), 0)!.midi).toBe(61)
  })

  it('pitch shift into an overlapping same-pitch note backs off toward the origin, but jumps past it when the target is free', () => {
    const s = song([note(0, 60, 0, 1), note(1, 62, 0, 1)])
    expect(byId(moveNotes(s, [0], 0, 2), 0)!.midi).toBe(61)
    expect(byId(moveNotes(s, [0], 0, 3), 0)!.midi).toBe(63)
  })

  it('never leaves overlapping notes', () => {
    const s = song([note(0, 60, 0, 2), note(1, 60, 3, 2), note(2, 62, 1, 2)])
    expectSolid(moveNotes(s, [0, 2], 1.5, -2))
  })
})

describe('other edits', () => {
  it('splitNote cuts in two and refuses slivers', () => {
    const s = song([note(0, 60, 1, 4)])
    expect(splitNote(s, 0, 1.01)).toBeNull()
    expect(splitNote(s, 0, 9)).toBeNull()
    expect(splitNote(s, 7, 2)).toBeNull()
    const r = splitNote(s, 0, 3)!
    expect(r.song.notes).toHaveLength(2)
    expect(byId(r.song, 0)).toMatchObject({ time: 1, duration: 2 })
    expect(byId(r.song, r.tailId)).toMatchObject({ time: 3, duration: 2 })
  })

  it('deleteNotes never shrinks the duration', () => {
    const r = deleteNotes(song([note(0, 60, 0, 1), note(1, 61, 0, 1)], 30), [0])
    expect(r.notes).toHaveLength(1)
    expect(r.duration).toBe(30)
  })

  it('setNotesHand returns the same song when nothing changes', () => {
    const s = song([note(0, 60, 0, 1, { hand: 'L' })])
    expect(setNotesHand(s, [0], 'L')).toBe(s)
    expect(byId(setNotesHand(s, [0], 'R'), 0)!.hand).toBe('R')
    expect(byId(setNotesHand(s, [0], undefined), 0)!.hand).toBeUndefined()
  })
})

describe('noteHands round trip', () => {
  const base = song([
    note(0, 60, 0.5, 1, { hand: 'R', finger: 2 }),
    note(1, 60, 2, 1),
    note(2, 48, 0.5, 1, { hand: 'L' }),
    note(3, 60, 4, 1, { finger: 5 }),
  ])

  it('collects only notes with a hand or a finger, as [midi, ms, hand, finger]', () => {
    expect(collectNoteHands(base)).toEqual([
      [60, 500, 'R', 2],
      [48, 500, 'L', null],
      [60, 4000, null, 5],
    ])
  })

  it('returns each entry to the same-pitch note starting nearest, even after the times drifted a few ms', () => {
    const entries = collectNoteHands(base)
    const reloaded = song(base.notes.map((n) => ({ id: n.id, midi: n.midi, time: n.time + 0.007, duration: n.duration, velocity: n.velocity, track: 0 })))
    const r = applyNoteHands(reloaded, entries)
    expect(byId(r, 0)).toMatchObject({ hand: 'R', finger: 2 })
    expect(byId(r, 1)!.hand).toBeUndefined()
    expect(byId(r, 2)).toMatchObject({ hand: 'L' })
    expect(byId(r, 2)!.finger).toBeUndefined()
    expect(byId(r, 3)).toMatchObject({ finger: 5 })
    expect(byId(r, 3)!.hand).toBeUndefined()
  })

  it('does not match beyond 10 ms or on another pitch', () => {
    const reloaded = song([note(0, 60, 0.5 + 0.02, 1), note(1, 61, 0.5, 1)])
    const r = applyNoteHands(reloaded, [[60, 500, 'R', 1]])
    expect(r).toBe(reloaded)
  })

  it('with no entries returns the same song', () => {
    expect(applyNoteHands(base, null)).toBe(base)
    expect(applyNoteHands(base, [])).toBe(base)
  })
})
