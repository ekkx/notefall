import { afterEach, describe, expect, it, vi } from 'vitest'
import { addNote, deleteNotes, moveNotes, nextNoteId, setNotesVelocity, splitNote } from './edit'
import { parseMidi, parseWithLibrary } from './parse'
import { serializeMidi } from './serialize'
import { chunk, END, fileOf, header, meta, nasty, smf, tempo, text, track, varLen, type Raw } from './smfFixture'
import type { NoteEvent, ParsedSong } from './types'

afterEach(() => vi.restoreAllMocks())

const hex = (file: ArrayBuffer) => Buffer.from(file).toString('hex').replace(/(..)/g, '$1 ')
/** Both as text: a difference shows where it is, and thousands of numbers do not. */
const expectBytes = (got: ArrayBuffer, want: ArrayBuffer) => expect(hex(got)).toBe(hex(want))
const open = async (file: ArrayBuffer) => {
  const song = await parseMidi(file, 'x.mid')
  expect(song.source, 'read by the library').toBeDefined()
  return song
}
const at = (song: ParsedSong, midi: number, nth = 0): NoteEvent => song.notes.filter((n) => n.midi === midi)[nth]
const change = (song: ParsedSong, id: number, to: Partial<NoteEvent>): ParsedSong => ({
  ...song,
  notes: song.notes.map((n) => (n.id === id ? { ...n, ...to } : n)).sort((a, b) => a.time - b.time),
})

// 120 bpm, 480 ticks a beat: 960 ticks are a second.
const conductor = track(
  [0, ...meta(0x00, 0, 7)],
  [0, ...text(0x03, 'Conductor')],
  [0, ...meta(0x54, 0x60, 0, 0, 0, 0)],
  [0, ...tempo(120)],
  [0, ...meta(0x58, 3, 2, 24, 8)],
  [0, ...meta(0x59, 0xfd, 1)],
  [10, ...text(0x06, 'Verse')],
  END,
)
const before: Raw[] = [
  [0, ...text(0x03, 'Melody')],
  [0, ...meta(0x21, 1)],
  [0, ...meta(0x20, 2)],
  [0, 0xb2, 0, 1],
  [0, 32, 3],
  [0, 0xc2, 40],
  [0, 0xb2, 101, 0],
  [0, 100, 0],
  [0, 6, 12],
  [0, 99, 1],
  [0, 98, 8],
  [0, 0xf0, 4, 0x7e, 0x7f, 9, 0xf7],
]
const middle: Raw[] = [
  [0, ...text(0x05, 'la')],
  [5, 0xe2, 0, 0x50],
  [5, 0xd2, 33],
  [5, 0xa2, 60, 21],
  [5, 0xb2, 64, 127],
  [0, ...meta(0x60, 1, 2, 3)],
  [0, ...meta(0x7f, 0x43, 0)],
  [0, 0xf7, 2, 0xf3, 1],
]
const extra = chunk('XFIH', [1, 2, 3, 4, 5])
/** A file with some of everything, and `notes` in the middle of its second track. 60 plays from 960 to 1440. */
const rich = (...notes: Raw[]) => fileOf(header(1, 2), conductor, extra, track(...before, ...middle, ...notes), extra, [9, 9])
const richNotes: Raw[] = [[940, 0x92, 60, 80], [0, 64, 70], [480, 0x82, 60, 31], [0, 64, 32], [100, 0xb2, 64, 0], END]

describe('a MIDI file that is opened and written again', () => {
  it('is the same file when nothing was edited', async () => {
    const file = rich(...richNotes)
    const song = await open(file)
    expect(song.notes.map((n) => [n.midi, n.time, n.duration])).toEqual([[60, 1, 0.5], [64, 1, 0.5]])
    expect(serializeMidi(song)).toBe(file)
    // The bank select plays before the program change, so the app counts it as a track of its own.
    expect(song.tracks.map((t) => t.name)).toEqual(['Melody', 'Track 2'])
    expect(song.notes.map((n) => n.track)).toEqual([1, 1])
  })

  it('is the same file after a note went away and came back', async () => {
    const file = rich(...richNotes)
    const song = await open(file)
    let s = song
    const { id } = at(song, 60)
    for (const [dt, dk] of [[0.3, 3], [0.6, -5], [-0.9, 2]]) s = moveNotes(s, [id], dt, dk)
    expect(at(s, 60).time).not.toBe(1)
    expectBytes(serializeMidi(s), file)
  })

  it('moves a note: same channel, track and release, at the nearest tick', async () => {
    const song = await open(rich(...richNotes))
    const s = moveNotes(song, [at(song, 60).id], 0.1004, 1)
    expectBytes(serializeMidi(s), rich([940, 0x92, 64, 70], [96, 0x92, 61, 80], [384, 0x82, 64, 32], [96, 0x82, 61, 31], [4, 0xb2, 64, 0], END))
  })

  it('resizes either end and leaves the other event alone', async () => {
    const song = await open(rich(...richNotes))
    const n = at(song, 60)
    expectBytes(
      serializeMidi(change(song, n.id, { duration: 0.75 })),
      rich([940, 0x92, 60, 80], [0, 64, 70], [480, 0x82, 64, 32], [100, 0xb2, 64, 0], [140, 0x82, 60, 31], END),
    )
    expectBytes(
      serializeMidi(change(song, n.id, { time: 1.25, duration: 0.25 })),
      rich([940, 0x92, 64, 70], [240, 0x92, 60, 80], [240, 0x82, 60, 31], [0, 64, 32], [100, 0xb2, 64, 0], END),
    )
  })

  it('changes only the velocity byte of a velocity edit', async () => {
    const song = await open(rich(...richNotes))
    const s = setNotesVelocity(song, [at(song, 60).id], () => 99 / 127)
    expectBytes(serializeMidi(s), rich([940, 0x92, 60, 99], [0, 64, 70], ...richNotes.slice(2)))
  })

  it('deletes both events of a note and no other', async () => {
    const song = await open(rich(...richNotes))
    expectBytes(
      serializeMidi(deleteNotes(song, [at(song, 60).id])),
      rich([940, 0x92, 64, 70], [480, 0x82, 64, 32], [100, 0xb2, 64, 0], END),
    )
    // The pedal event keeps its place after the track lost all its notes.
    expectBytes(serializeMidi(deleteNotes(song, song.notes.map((n) => n.id))), rich([1520, 0xb2, 64, 0], END))
  })

  it('adds and splits notes on the channel of the track', async () => {
    const song = await open(rich(...richNotes))
    expectBytes(
      serializeMidi(addNote(song, 72, 1.25, 0.125, 0.5, 1).song),
      rich([940, 0x92, 60, 80], [0, 64, 70], [240, 0x92, 72, 64], [120, 0x82, 72, 64], [120, 0x82, 60, 31], [0, 64, 32], [100, 0xb2, 64, 0], END),
    )
    expectBytes(
      serializeMidi(splitNote(song, at(song, 60).id, 1.25)!.song),
      rich([940, 0x92, 60, 80], [0, 64, 70], [240, 0x82, 60, 31], [0, 0x92, 60, 80], [240, 0x82, 64, 32], [0, 0x82, 60, 64], [100, 0xb2, 64, 0], END),
    )
  })

  it('moves the end of the track only for a note behind it', async () => {
    const song = await open(rich(...richNotes))
    const s = moveNotes(song, [at(song, 60).id], 1, 0)
    expectBytes(
      serializeMidi(s),
      rich([940, 0x92, 64, 70], [480, 0x82, 64, 32], [100, 0xb2, 64, 0], [380, 0x92, 60, 80], [480, 0x82, 60, 31], END),
    )
    // Room behind the last note stays.
    const roomy = await open(smf(0, [track([0, 0x90, 60, 80], [480, 0x80, 60, 0], [9000, 0xff, 0x2f, 0])]))
    expectBytes(
      serializeMidi(moveNotes(roomy, [0], 1, 0)),
      smf(0, [track([960, 0x90, 60, 80], [480, 0x80, 60, 0], [8040, 0xff, 0x2f, 0])]),
    )
  })

  it('leaves the tracks alone in which nothing was edited, also when they are badly written', async () => {
    // Delta times with useless leading bytes, and the status repeated.
    const odd = chunk('MTrk', [0x80, 0x80, 0, 0x91, 50, 1, 0x80, 10, 0x91, 50, 0, 0, 0xff, 0x2f, 0])
    const song = await open(smf(1, [track([0, 0x90, 60, 80], [480, 60, 0], END), odd]))
    const s = deleteNotes(song, [at(song, 60).id])
    expectBytes(serializeMidi(s), smf(1, [track([480, 0xff, 0x2f, 0]), odd]))
  })
})

describe('order at one tick', () => {
  it('ends a note before the next of its pitch starts, whichever of the two was edited', async () => {
    const song = await open(smf(0, [track([0, 0x90, 60, 80], [240, 60, 0], [240, 60, 81], [480, 60, 0], END)]))
    const joined = smf(0, [track([0, 0x90, 60, 80], [480, 0x90, 60, 0], [0, 60, 81], [480, 60, 0], END)])
    expectBytes(serializeMidi(change(song, 0, { duration: 0.5 })), joined)
    const moved = serializeMidi(change(song, 1, { time: 0.25, duration: 0.75 }))
    expectBytes(moved, smf(0, [track([0, 0x90, 60, 80], [240, 60, 0], [0, 0x90, 60, 81], [720, 60, 0], END)]))
    // Both edited, with the float noise of a drag between the two times.
    const both = change(change(song, 0, { duration: 0.375 + 1e-13 }), 1, { time: 0.375, duration: 0.2 })
    expect((await open(serializeMidi(both))).notes.map((n) => [n.time, n.duration])).toEqual([[0, 0.375], [0.375, expect.closeTo(0.2, 9)]])
  })

  it('starts a note after the program and the controllers of its tick', async () => {
    const song = await open(smf(0, [track([0, 0x90, 60, 80], [240, 60, 0], [240, 0xc0, 5], [0, 0xb0, 64, 127], [0, 0x90, 72, 9], [240, 72, 0], END)]))
    const s = change(song, at(song, 60).id, { time: 0.5 })
    expectBytes(
      serializeMidi(s),
      smf(0, [track([480, 0xc0, 5], [0, 0xb0, 64, 127], [0, 0x90, 72, 9], [0, 0x90, 60, 80], [240, 72, 0], [0, 0x90, 60, 0], END)]),
    )
  })

  it('never writes the off of a note without length before its on', async () => {
    // The off at 480 comes first, and the app shows the pair as a note without length.
    const song = await open(smf(0, [track([480, 0x80, 60, 0], [0, 0x90, 60, 80], [480, 0xff, 0x2f, 0])]))
    expect(song.notes).toMatchObject([{ time: 0.5, duration: 0 }])
    expectBytes(serializeMidi(moveNotes(song, [0], 0.25, 0)), smf(0, [track([720, 0x90, 60, 80], [0, 0x80, 60, 0], [240, 0xff, 0x2f, 0])]))
  })
})

describe('what a file can look like', () => {
  it('events that the app does not show stay', async () => {
    // A note-on without an off, and an off without an on.
    const notes: Raw[] = [[0, 0x80, 61, 1], [0, 0x90, 62, 90], [0, 60, 80], [480, 60, 0], END]
    const song = await open(smf(0, [track(...notes)]))
    expect(song.notes).toHaveLength(1)
    expectBytes(serializeMidi(deleteNotes(song, [0])), smf(0, [track([0, 0x80, 61, 1], [0, 0x90, 62, 90], [480, 0xff, 0x2f, 0])]))
  })

  it('running status: an event without its own status byte gets one when the event before it goes', async () => {
    const song = await open(smf(0, [track([0, 0x90, 60, 80], [0, 0xb0, 7, 90], [10, 10, 64], [470, 0x90, 60, 0], [0, 64, 5], [9, 64, 0], END)]))
    expectBytes(
      serializeMidi(deleteNotes(song, [at(song, 60).id])),
      smf(0, [track([0, 0xb0, 7, 90], [10, 10, 64], [470, 0x90, 64, 5], [9, 64, 0], END)]),
    )
  })

  it('tempo changes: a moved note lands on the right tick on both sides', async () => {
    const t = (...notes: Raw[]) => smf(1, [track([0, ...tempo(120)], [960, ...tempo(60)], END), track(...notes)])
    const song = await open(t([0, 0x90, 60, 80], [480, 60, 0], END))
    // From 0..0.5 s to 1.5..2 s; a second has 960 ticks before 1 s and 480 after.
    expectBytes(serializeMidi(moveNotes(song, [0], 1.5, 0)), t([1200, 0x90, 60, 80], [240, 0x90, 60, 0], END))
    expectBytes(serializeMidi(moveNotes(song, [0], 0.75, 0)), t([720, 0x90, 60, 80], [360, 0x90, 60, 0], END))
  })

  it('a first tempo that comes late: a note moved away and back returns to its tick', async () => {
    const file = smf(0, [track([240, 0x90, 60, 80], [240, 60, 0], [480, ...tempo(240)], [0, 0x90, 62, 80], [480, 62, 0], END)])
    let song = await open(file)
    expect(song.notes.map((n) => n.time)).toEqual([0.25, 0.5])
    for (const id of [0, 1]) song = moveNotes(moveNotes(song, [id], 0.0123, 0), [id], -0.0123, 0)
    expectBytes(serializeMidi(song), file)
  })

  it('formats 0, 1 and 2, and several channels in one track', async () => {
    const notes = track([0, 0x90, 60, 80], [0, 0x99, 36, 100], [480, 0x80, 60, 0], [0, 0x89, 36, 0], END)
    for (const format of [0, 1, 2]) {
      const song = await open(smf(format, [notes, notes]))
      expect(song.notes.map((n) => [n.midi, n.track])).toEqual([[60, 0], [36, 1], [60, 2], [36, 3]])
      const out = serializeMidi(addNote(song, 38, 1, 0.5, 100 / 127, 1).song)
      expectBytes(out, smf(format, [track([0, 0x90, 60, 80], [0, 0x99, 36, 100], [480, 0x80, 60, 0], [0, 0x89, 36, 0], [480, 0x99, 38, 100], [480, 0x89, 38, 64], END), notes]))
    }
  })

  it('SMPTE time: ticks are parts of a second, whatever the tempo', async () => {
    // 25 frames of 40 ticks: a tick is a millisecond.
    const file = (at: number) => smf(0, [track([0, ...tempo(60)], [at, 0x90, 60, 80], [500, 60, 0], END)], 0xe728)
    const song = await open(file(1000))
    expect(song.notes).toMatchObject([{ time: 1, duration: 0.5 }])
    const out = await open(serializeMidi(moveNotes(song, [0], 0.25, 0)))
    expect(out.notes).toMatchObject([{ time: 1.25, duration: 0.5 }])
  })

  it('a missing end of track, a cut one, padding after it and a chunk that claims too much', async () => {
    const note: Raw[] = [[0, 0x90, 60, 80], [480, 0x80, 60, 5]]
    const events = note.flatMap(([d, ...b]) => [...varLen(d), ...b])
    const moved = [...varLen(960), 0x90, 60, 80, ...varLen(480), 0x80, 60, 5]
    const cases: [number[], number[]][] = [
      [chunk('MTrk', events), chunk('MTrk', moved)],
      [chunk('MTrk', [...events, 0, 0xff, 0x2f]), chunk('MTrk', [...moved, 0, 0xff, 0x2f, 0])],
      [chunk('MTrk', [...events, 0, 0xff, 0x2f, 0, 0]), chunk('MTrk', [...moved, 0, 0xff, 0x2f, 0, 0])],
      [chunk('MTrk', [...events, 0, 0xff, 0x2f, 0], 999), chunk('MTrk', [...moved, 0, 0xff, 0x2f, 0])],
    ]
    for (const [data, want] of cases) {
      const file = fileOf(header(0, 1), data)
      const song = await open(file)
      expect(serializeMidi(song)).toBe(file)
      expectBytes(serializeMidi(moveNotes(song, [0], 1, 0)), fileOf(header(0, 1), want))
    }
  })

  it('gaps of more than 2^21 ticks', async () => {
    const far = 3_000_000
    const song = await open(smf(0, [track([0, 0x90, 60, 80], [480, 60, 0], [far, 0x90, 62, 80], [480, 62, 0], END)]))
    expectBytes(serializeMidi(deleteNotes(song, [0])), smf(0, [track([far + 480, 0x90, 62, 80], [480, 62, 0], END)]))
  })

  it('a file that only the library can read opens, and is written with its notes and pedals', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // Cut off in the middle of an event.
    const file = fileOf(header(0, 1), chunk('MTrk', [0, 0x90, 60, 80, ...varLen(480), 0x80, 60, 0, 0, 0x90, 62]))
    const song = await parseMidi(file, 'x.mid')
    expect(song.source).toBeUndefined()
    expect(song.notes).toMatchObject([{ midi: 60, time: 0, duration: 0.5 }])
    expect(warn).toHaveBeenCalledOnce()
    expect((await parseMidi(serializeMidi(song), 'y.mid')).notes).toMatchObject([{ midi: 60, time: 0, duration: 0.5 }])
  })

  it('a file that cannot be edited is written with its notes and pedals', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // Without the notes the gap would not fit into a delta time.
    const gap = 0x0fffffff
    const song = await open(smf(0, [track([0, 0x90, 64, 1], [gap, 60, 80], [gap, 60, 0], [1, 64, 0], END)]))
    const out = serializeMidi(deleteNotes(song, [at(song, 60).id]))
    expect(warn).toHaveBeenCalledOnce()
    expect((await parseMidi(out, 'y.mid')).notes).toHaveLength(1)
  })

  it('no MIDI file at all is an error', async () => {
    await expect(parseMidi(fileOf([0x50, 0x4b, 3, 4, 0, 0, 0, 0]), 'x.mid')).rejects.toBeTruthy()
    await expect(parseMidi(smf(1, []), 'x.mid')).rejects.toBeTruthy()
  })
})

describe('note ids', () => {
  it('a new note never takes the id of a deleted one, so it cannot be written in its place', async () => {
    const song = await open(rich(...richNotes))
    const last = Math.max(...song.notes.map((n) => n.id))
    const s = deleteNotes(song, [last])
    expect(nextNoteId(s)).toBe(last + 1)
    const out = await open(serializeMidi(addNote(s, 30, 5, 0.5, 0.5, 0).song))
    expect(out.notes.map((n) => n.midi)).toEqual([60, 30])
    expect(hex(out.source!.file)).toContain('82 1e 40') // its own release, not that of the deleted note
  })

  it('a song without a file starts at 0', () => {
    expect(nextNoteId({ name: '', duration: 0, notes: [], pedals: [], tracks: [] })).toBe(0)
  })
})

it('a song without a file is written as one track at 120 bpm', async () => {
  const recorded = await parseMidi(rich(...richNotes), 'take', { ownFile: true })
  expect(recorded.source).toBeUndefined()
  const out = await open(serializeMidi(recorded))
  expect(out.tracks).toHaveLength(1)
  expect(out.notes).toHaveLength(2)
  expect(out.pedals).toHaveLength(2)
})

describe('random files', () => {
  it('read exactly as the library reads them', async () => {
    let notes = 0
    for (let seed = 0; seed < 400; seed++) {
      const file = nasty(seed)
      let want: ParsedSong | null = null
      try {
        want = parseWithLibrary(file, 'x.mid')
      } catch {
        continue
      }
      const { source, ...song } = await open(file)
      expect(song, `seed ${seed}`).toEqual(want)
      notes += want.notes.length
    }
    expect(notes).toBeGreaterThan(1000)
  })
})
