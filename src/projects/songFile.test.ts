import { describe, expect, it, vi } from 'vitest'
import { asSaved } from '../midi/asWritten'
import { addNote, deleteNotes, moveNotes, setNotesHand, setNotesVelocity, splitNote } from '../midi/edit'
import { parseMidi } from '../midi/parse'
import { serializeMidi } from '../midi/serialize'
import { END, nasty, seeded, smf, tempo, text, track } from '../midi/smfFixture'
import type { NoteEvent, ParsedSong } from '../midi/types'
import { pack, unpack } from './io'
import { packSong, unpackSong } from './songFile'
import type { Project } from './types'

// The engine needs Web Audio.
vi.mock('../audio/engine', () => ({ audioEngine: {} }))
vi.stubGlobal('__APP_VERSION__', 'test')

const save = async (song: ParsedSong): Promise<Project> => {
  const rest = { createdAt: 0, updatedAt: 0, settings: {}, customTexture: null, stageBackground: null, userAudio: null, handVideo: null, soundfont: null, hands: null }
  return unpack(await pack({ name: 'p', ...rest, ...packSong(song) }).arrayBuffer())
}
const reopen = async (song: ParsedSong): Promise<ParsedSong> => (await unpackSong(await save(song), 'p'))!
const noIds = (notes: NoteEvent[]) => notes.map(({ id: _, ...n }) => n)
const bytes = (file: ArrayBuffer) => Buffer.from(file).toString('hex')
const ids = (song: ParsedSong, of: (n: NoteEvent) => boolean) => song.notes.filter(of).map((n) => n.id)
const byPitch = (song: ParsedSong) => Object.fromEntries(song.notes.map((n) => [n.midi, n.track]))

describe('a song from a MIDI file in a project', () => {
  // Track numbers: 0 = first track of the file, 1 and 2 = its two channels in the second, 3 = the third.
  const file = smf(1, [
    track([0, ...text(3, 'Lead')], [0, 0x90, 60, 80], [480, 60, 0], END),
    track([0, ...text(3, 'Both')], [0, 0x91, 61, 80], [0, 0x92, 62, 80], [480, 0x91, 61, 0], [0, 0x92, 62, 0], END),
    track([0, ...tempo(120)], [0, 0x93, 63, 80], [100, 0xb3, 64, 127], [380, 0x93, 63, 0], [0, 0xb3, 64, 0], END),
  ])

  it('comes back with everything, however often it is saved', async () => {
    let song = await parseMidi(file, 'p')
    for (let i = 0; i < 3; i++) {
      const next = await reopen(song)
      expect(next.notes).toEqual(song.notes)
      expect(next.pedals).toEqual(song.pedals)
      expect(next.tracks).toEqual(song.tracks)
      expect(bytes(serializeMidi(next))).toBe(bytes(file))
      song = next
    }
  })

  it.each([0, 1, 2, 3])('keeps the number and name of every track when track %i loses its notes', async (emptied) => {
    const song = await parseMidi(file, 'p')
    const edited = deleteNotes(song, ids(song, (n) => n.track === emptied))
    let again = await reopen(await reopen(edited))
    const { [60 + emptied]: _, ...rest } = byPitch(song)
    expect(byPitch(again)).toEqual(rest)
    expect(again.tracks.map((t) => t.name)).toEqual(['Lead', 'Both', 'Track 3', 'Track 4'])
    expect(again.tracks.map((t) => t.hasNotes)).toEqual([0, 1, 2, 3].map((i) => i !== emptied))
    expect(again.pedals).toEqual(song.pedals)
    expect(bytes(serializeMidi(again))).toBe(bytes(serializeMidi(edited)))
    // And a new note still finds its channel.
    again = await reopen(addNote(again, 70, 1, 0.5, 0.5, emptied).song)
    expect(byPitch(again)).toEqual({ ...rest, 70: emptied })
    expect(bytes(serializeMidi(again))).toContain((0x90 | emptied).toString(16) + '4640')
  })

  it('keeps a note in its track when it moves to where the channel plays another program', async () => {
    const programs = smf(0, [track([0, 0xc0, 1], [0, 0x90, 60, 80], [240, 60, 0], [240, 0xc0, 2], [0, 0x90, 62, 80], [480, 62, 0], END)])
    const song = await parseMidi(programs, 'p')
    expect(byPitch(song)).toEqual({ 60: 0, 62: 1 })
    // Behind the program change, and across it.
    for (const by of [1, 0.4]) {
      const moved = moveNotes(song, [ids(song, (n) => n.midi === 60)[0]], by, 0)
      const again = await reopen(await reopen(moved))
      expect(byPitch(again)).toEqual({ 60: 0, 62: 1 })
      expect(again.notes.find((n) => n.midi === 60)).toMatchObject({ time: expect.closeTo(by, 6), duration: expect.closeTo(0.25, 6) })
      expect(bytes(serializeMidi(again))).toBe(bytes(serializeMidi(moved)))
    }
  })

  it('takes the first notes of a file that has none', async () => {
    const empty = smf(1, [track([0, ...text(3, 'Tempo')], [0, ...tempo(100)], END)])
    const song = await parseMidi(empty, 'p')
    expect(song.tracks).toEqual([])
    const again = await reopen(addNote(await reopen(song), 60, 0.6, 0.6, 0.5, 0).song)
    expect(again.notes).toMatchObject([{ midi: 60, track: 0, time: expect.closeTo(0.6, 6) }])
    expect(bytes(serializeMidi(again))).toBe(bytes(smf(1, [track([0, ...text(3, 'Tempo')], [0, ...tempo(100)], [480, 0x90, 60, 64], [480, 0x80, 60, 64], END)])))
  })

  it('keeps hands on edited notes although the ticks of the file are far apart', async () => {
    // A tick is 42 ms.
    const coarse = smf(0, [track([0, ...tempo(60)], [24, 0x90, 60, 80], [24, 60, 0], END)], 24)
    const song = moveNotes(await parseMidi(coarse, 'p'), [0], 0.02, 0)
    expect((await reopen(setNotesHand(song, [0], 'L'))).notes).toMatchObject([{ hand: 'L' }])
  })

  it('survives a map that makes no sense', async () => {
    const project = await save(await parseMidi(file, 'p'))
    for (const map of [{}, { tracks: 'x' }, { tracks: [{ chunk: 99, channel: 0, program: 0, name: '' }] }, { ...project.songMap, links: [[9999, 1, 0], 'x'] }]) {
      const again = await unpack(await pack({ ...project, songMap: map as Project['songMap'] }).arrayBuffer())
      const song = (await unpackSong(again, 'p'))!
      expect(song.notes).toHaveLength(4)
      expect(bytes(serializeMidi(song))).toBe(bytes(file))
    }
  })
})

it('a project without the original file opens and saves as before', async () => {
  const drawn: ParsedSong = {
    name: 'p',
    duration: 2,
    notes: [
      { id: 0, midi: 60, time: 0, duration: 0.5, velocity: 80 / 127, track: 0 },
      { id: 1, midi: 62, time: 1, duration: 0.5, velocity: 80 / 127, track: 2 },
    ],
    pedals: [{ time: 0, value: 1 }],
    tracks: ['a', 'b', 'c'].map((name) => ({ name, hasNotes: true })),
  }
  const project = await save(drawn)
  expect(project.songMap).toBeNull()
  const song = (await unpackSong(project, 'p'))!
  expect(song.source).toBeUndefined()
  expect(song.notes).toEqual(drawn.notes)
  expect(song.pedals).toEqual(drawn.pedals)
  expect(song.tracks.map((t) => t.name)).toEqual(['a', 'b', 'c'])
})

it('random edits of random files come back from a project, and nothing but notes changes', async () => {
  let edits = 0
  let linked = 0
  for (let seed = 0; seed < 250; seed++) {
    const r = seeded(seed + 1000)
    let song: ParsedSong
    try {
      song = await parseMidi(nasty(seed), 'p')
    } catch {
      continue
    }
    // Without any track, the first note drawn brings one with whatever else is in it.
    if (song.tracks.length === 0) continue
    const { file } = song.source!
    for (let session = 0; session < 3; session++) {
      for (let i = 0; i < 6; i++) {
        const n = song.notes[Math.floor(r() * song.notes.length)]
        const kind = n ? Math.floor(r() * 6) : 0
        if (kind === 0) song = addNote(song, 60 + Math.floor(r() * 4), r() * (Math.max(0, song.duration) + 1), 0.05 + r(), 0.5, Math.floor(r() * song.tracks.length)).song
        else if (kind === 1) song = deleteNotes(song, [n.id])
        else if (kind === 2) song = moveNotes(song, [n.id], r() * 2 - 1, 0)
        else if (kind === 3) song = moveNotes(song, [n.id], r() - 0.5, Math.floor(r() * 5) - 2)
        else if (kind === 4) song = setNotesVelocity(song, [n.id], () => (1 + Math.floor(r() * 127)) / 127)
        else song = splitNote(song, n.id, n.time + n.duration / 2)?.song ?? song
        edits++
      }
      const project = await save(song)
      if (project.songMap?.links) linked++
      const again = (await unpackSong(project, 'p'))!
      const list = (s: ParsedSong) => s.notes.map((n) => `${n.track} ${n.midi} ${Math.round(n.velocity * 127)}`).sort()
      expect(list(again), `seed ${seed}`).toEqual(list(song))
      expect(noIds(again.notes), `seed ${seed}`).toEqual(noIds(asSaved(song)))
      expect(again.pedals, `seed ${seed}`).toEqual(song.pedals)
      expect(again.tracks.map((t) => t.name), `seed ${seed}`).toEqual(song.tracks.map((t) => t.name))
      expect(bytes(serializeMidi(again)), `seed ${seed}`).toBe(bytes(serializeMidi(song)))
      expect((await reopen(again)).notes, `seed ${seed}`).toEqual(again.notes)
      song = again
    }
    expect(othersOf(serializeMidi(song)), `seed ${seed}`).toEqual(othersOf(file))
  }
  expect(edits).toBeGreaterThan(3000)
  expect(linked).toBeGreaterThan(20)
})

/** Every event that is no note and no end of track, with its tick, read without the code under test. */
function othersOf(file: ArrayBuffer): string[] {
  const b = new Uint8Array(file)
  const out: string[] = []
  let p = 14
  while (p < b.length) {
    const end = p + 8 + new DataView(file).getUint32(p + 4)
    p += 8
    let tick = 0
    let status = 0
    const num = () => {
      let v = 0
      do v = v * 128 + (b[p] & 127)
      while (b[p++] & 128)
      return v
    }
    while (p < end) {
      tick += num()
      if (b[p] >= 0xf0) {
        const start = p
        p += b[p] === 0xff ? 2 : 1
        const length = num()
        p += length
        if (b[start + 1] !== 0x2f) out.push(`${tick} ${b.slice(start, p)}`)
      } else {
        if (b[p] >= 0x80) status = b[p++]
        const length = status >> 4 === 0xc || status >> 4 === 0xd ? 1 : 2
        if (status >> 4 > 9 || status >> 4 < 8) out.push(`${tick} ${status} ${b.slice(p, p + length)}`)
        p += length
      }
    }
    out.push('end of chunk')
  }
  return out
}
