import { describe, expect, it } from 'vitest'
import { asSaved } from '../midi/asWritten'
import { addNote, deleteNotes, moveNotes, resolveOverlaps, setNotesFinger, setNotesVelocity, splitNote } from '../midi/edit'
import { parseMidi } from '../midi/parse'
import { END, smf, tempo, track, type Raw } from '../midi/smfFixture'
import { buildSpeedMap, EMPTY_SPEED_MAP } from '../midi/speedMap'
import type { NoteEvent, ParsedSong } from '../midi/types'
import { next as rnd } from '../notes/seeded'
import { packSong, unpackSong } from '../projects/songFile'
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
  const drawn = (): ParsedSong => {
    const seed = new Int32Array([7]), next = () => rnd(seed, 0)
    const all = Array.from({ length: 900 }, (_, i) => note(i, 40 + Math.floor(next() * 45), next() * 170, 0.03 + next() * 1.4, { velocity: Math.ceil(next() * 127) / 127, track: i % 2 }))
    return edited(resolveOverlaps({ ...song(all), duration: 172, tracks: [{ name: 'a', hasNotes: true }, { name: 'b', hasNotes: true }] }))
  }
  /** .. or from a MIDI file with a tempo of its own every few bars, ticks far apart and both tracks often on one key, edited in the app */
  const opened = async (): Promise<ParsedSong> => {
    const seed = new Int32Array([9]), next = () => rnd(seed, 0)
    const tempos = track(...Array.from({ length: 40 }, (_, i): Raw => [i ? 192 : 0, ...tempo(50 + next() * 150)]), END)
    const notes = (key: number) => {
      const at: [tick: number, ...bytes: number[]][] = []
      for (let t = 0, k = 0; t < 7000; t += Math.floor(next() * 40), k++) {
        const midi = key + ((k * 5) % 30)
        at.push([t, 0x90, midi, 1 + Math.floor(next() * 127)], [t + 1 + Math.floor(next() * 30), 0x80, midi, 0])
      }
      at.sort((a, b) => a[0] - b[0] || a[1] - b[1])
      return track(...at.map(([t, ...bytes], i): Raw => [t - (i ? at[i - 1][0] : 0), ...bytes]), END)
    }
    const s = await parseMidi(smf(1, [tempos, notes(40), notes(50)], 48), 'x')
    expect(s.source).toBeDefined()
    return edited(s)
  }
  const edited = (s: ParsedSong): ParsedSong => {
    const seed = new Int32Array([8]), next = () => rnd(seed, 0)
    const were = s.notes.length
    const some = () => [s.notes[Math.floor(next() * s.notes.length)].id]
    for (let i = 0; i < 60; i++) s = addNote(s, 40 + Math.floor(next() * 45), next() * 170, 0.1 + next(), 0.7, 0).song
    const added = s.notes.filter((n) => n.id >= were).map((n) => n.id)
    for (let i = 0; i < 40; i++) s = moveNotes(s, some(), next() - 0.5, Math.floor(next() * 5) - 2)
    for (let i = 0; i < 20; i++) s = deleteNotes(s, some())
    for (let i = 0; i < 20; i++) s = splitNote(s, some()[0], s.notes[0].time + next() * 170)?.song ?? s
    // both tracks on one key, not quite together
    const both = s.notes.filter((n) => n.id < were && n.id % 40 === 0).map((n, i): NoteEvent => ({ ...n, id: 5000 + i, time: Math.max(0, n.time - 0.0003), track: 1 - n.track, velocity: 0.3 }))
    s = { ...s, notes: [...s.notes, ...both].sort((a, b) => a.time - b.time) }
    s = setNotesVelocity(s, s.notes.slice(100, 300).map((n) => n.id), (v) => v * 1.137)
    return setNotesFinger(s, added.slice(0, 30), 3)
  }
  const reopened = async (s: ParsedSong) => (await unpackSong(packSong(s), 'x'))!
  const noIds = (notes: readonly { id: number }[]) => notes.map(({ id: _id, ...n }) => n)

  describe.each([['drawn in the app', async () => drawn()], ['from a file with a tempo map', opened]])('%s', (_kind, make) => {
    it('has exactly the notes that were foretold, in that order, and keeps them from then on', async () => {
      const s = await make()
      const again = await reopened(s)
      expect(noIds(again.notes)).toEqual(noIds(asSaved(s)))
      expect(noIds((await reopened(again)).notes)).toEqual(noIds(again.notes))
      // saved once, nothing is rounded any more
      expect(asSaved(again)).toEqual(again.notes)
    })

    it.each([
      ['as it is', {}],
      ['at a slow speed', { speedMap: buildSpeedMap([{ time: 0, value: 0.2 }]) }],
      ['slower and slower', { speedMap: buildSpeedMap([{ time: 0, value: 1 }, { time: 160, value: 0.05 }]) }],
      ['trimmed', { trimStartSec: 20.12345, trimEndSec: 140.6789 }],
      ['transposed', { transpose: -5 }],
    ])('is asked for with the same numbers: %s', async (_how, more) => {
      const s = await make()
      const all = { ...map, trimEndSec: Infinity, ...more }
      const again = await reopened(s)
      const twice = await reopened(again)
      for (const of of [(q: ParsedSong) => q, songWithTrackHands]) {
        const numbers = (q: ParsedSong) => noIds(askedNotes(of(q), all))
        expect(numbers(again)).toEqual(numbers(s))
        expect(numbers(twice)).toEqual(numbers(s))
      }
    })
  })

  it('a file nobody edited is asked for with its own values', async () => {
    const s = await parseMidi(smf(0, [track([0, ...tempo(97)], [7, 0x90, 60, 80], [11, 60, 0], END)], 24), 'x')
    expect(asSaved(s)[0]).toBe(s.notes[0])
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
