import { describe, expect, it } from 'vitest'
import { addNote, resolveOverlaps, setNotesFinger, setNotesVelocity } from '../midi/edit'
import { applyNoteHands, collectNoteHands } from '../midi/noteHands'
import { parseMidi } from '../midi/parse'
import { serializeMidi } from '../midi/serialize'
import { buildSpeedMap, EMPTY_SPEED_MAP } from '../midi/speedMap'
import type { NoteEvent, ParsedSong } from '../midi/types'
import { next as rnd } from '../notes/seeded'
import { askedNotes, changesOf, columnsOf, type AskedNote } from './askedNotes'
import { songWithTrackHands } from './effectiveHands'

const note = (id: number, midi: number, time: number, duration = 0.5, more: Partial<NoteEvent> = {}): NoteEvent => ({ id, midi, time, duration, velocity: 0.5, track: 0, ...more })
const song = (notes: NoteEvent[]): ParsedSong => ({ name: 'x', duration: 100, notes, pedals: [], tracks: [] }) as unknown as ParsedSong
const map = { speedMap: EMPTY_SPEED_MAP, trimStartSec: 0, trimEndSec: 100, transpose: 0 }
const asked = (notes: NoteEvent[]) => askedNotes(song(notes), map)

describe('the notes asked for', () => {
  it('are whole numbers on the clock of the clip, with only what the user set', () => {
    expect(asked([note(7, 60, 1.00004, 0.5, { hand: 'L', finger: 3 }), note(8, 64, 2)])).toEqual([
      { id: 7, midi: 60, on: 10000, off: 15000, velocity: 63, hand: 0, finger: 3 },
      { id: 8, midi: 64, on: 20000, off: 25000, velocity: 63, hand: -1, finger: 0 },
    ])
  })
  it('sound one at a time on a key', () => {
    const n = asked([note(1, 60, 1, 2), note(2, 60, 2, 1), note(3, 60, 2.005, 3)])
    expect(n.map((q) => [q.id, q.on, q.off])).toEqual([[1, 10000, 20000], [2, 20000, 50052]])
  })
  it('never last no time at all', () => {
    expect(asked([note(1, 60, 1, 0)])[0].off).toBeGreaterThan(10000)
  })
})

describe('a song saved and opened again', () => {
  /** two tracks of notes at any time, some of them drawn in the app, some set louder or given a finger there */
  const played = (): ParsedSong => {
    const seed = new Int32Array([7]), next = () => rnd(seed, 0)
    const all = Array.from({ length: 900 }, (_, i) => note(i, 40 + Math.floor(next() * 45), next() * 170, 0.03 + next() * 1.4, { velocity: Math.ceil(next() * 127) / 127, track: i % 2 }))
    let s: ParsedSong = resolveOverlaps({ ...song(all), duration: 172, tracks: [{ name: 'a', hasNotes: true }, { name: 'b', hasNotes: true }] })
    for (let i = 0; i < 60; i++) s = addNote(s, 40 + Math.floor(next() * 45), next() * 170, 0.1 + next(), 0.7, 0).song
    // both tracks on one key, not quite together
    const both = s.notes.filter((n) => n.id < 900 && n.id % 40 === 0).map((n, i): NoteEvent => ({ ...n, id: 5000 + i, time: Math.max(0, n.time - 0.0003), track: 1 - n.track, velocity: 0.3 }))
    s = { ...s, notes: [...s.notes, ...both].sort((a, b) => a.time - b.time) }
    s = setNotesVelocity(s, s.notes.slice(100, 300).map((n) => n.id), (v) => v * 1.137)
    return setNotesFinger(s, s.notes.filter((n) => n.id >= 900 && n.id < 930).map((n) => n.id), 3)
  }
  const reopened = async (s: ParsedSong) => applyNoteHands(await parseMidi(serializeMidi(s, { preserveTracks: true }), 'x'), JSON.parse(JSON.stringify(collectNoteHands(s))))

  it.each([
    ['as it is', {}],
    ['at a slow speed', { speedMap: buildSpeedMap([{ time: 0, value: 0.2 }]) }],
    ['slower and slower', { speedMap: buildSpeedMap([{ time: 0, value: 1 }, { time: 160, value: 0.05 }]) }],
    ['trimmed', { trimStartSec: 20.12345, trimEndSec: 140.6789 }],
    ['transposed', { transpose: -5 }],
  ])('is asked for with the same numbers: %s', async (_how, more) => {
    const s = played()
    const all = { ...map, trimEndSec: Infinity, ...more }
    const again = await reopened(s)
    for (const of of [(q: ParsedSong) => q, songWithTrackHands]) {
      const numbers = (q: ParsedSong) => askedNotes(of(q), all).map(({ id: _id, ...n }) => n)
      expect(numbers(again)).toEqual(numbers(s))
    }
  })
})

describe('what changed', () => {
  const before = asked([note(1, 60, 1), note(2, 64, 2), note(3, 60, 3), note(4, 67, 9)])
  const of = (now: AskedNote[]) => { const { was, ...rest } = changesOf(before, now); return { was: [...was], ...rest } }

  it('nothing, also after a file has rounded the times', () => {
    expect(of(before.map((n) => ({ ...n, id: n.id + 50, on: n.on + 12, off: n.off - 9 })))).toMatchObject({ was: [0, 1, 2, 3], added: 0, gone: 0 })
  })
  it('a finger: the span of its note', () => {
    expect(of(before.map((n) => (n.id === 2 ? { ...n, finger: 2 } : n)))).toMatchObject({ was: [0, -1, 2, 3], added: 1, gone: 1, from: 20000, to: 25000, spans: [{ from: 20000, to: 25000 }] })
  })
  it('a moved note: from where it was to where it is', () => {
    expect(of(before.map((n) => (n.id === 2 ? { ...n, on: 40000, off: 45000 } : n)).sort((a, b) => a.on - b.on))).toMatchObject({ added: 1, gone: 1, from: 20000, to: 45000 })
  })
  it('a deleted and an added one', () => {
    expect(of(before.slice(1))).toMatchObject({ added: 0, gone: 1, from: 10000, to: 15000 })
    expect(of([...before, { ...before[0], id: 9, on: 95000, off: 99000 }])).toMatchObject({ added: 1, gone: 0, from: 95000, to: 99000 })
  })
})

describe('the columns', () => {
  const [a] = asked([note(1, 60, 1, 0.5, { finger: 4 })])
  it("pin what the user set, and what was made only when it is to be kept", () => {
    expect(columnsOf([a])).toMatchObject({ hand: [-1], finger: [4], pinned: [2] })
    expect(columnsOf([a], () => ({ hand: 1, finger: 2, keep: false }))).toMatchObject({ hand: [1], finger: [4], pinned: [2] })
    expect(columnsOf([a], () => ({ hand: 1, finger: 2, keep: true }))).toMatchObject({ hand: [1], finger: [4], pinned: [3] })
  })
})
