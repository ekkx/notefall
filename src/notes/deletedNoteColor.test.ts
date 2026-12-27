import { afterEach, describe, expect, it } from 'vitest'
import { setHandSongSource } from '../midi/noteHands'
import type { NoteEvent, ParsedSong } from '../midi/types'
import { deleteNotes } from '../midi/edit'
import { GRADIENT_AREA_HEIGHT, NOTE_COLOR_DEFAULTS, NoteColorResolver, type NoteColorSettings } from './noteColor'
import { noteDeathFx, type DyingNote } from './noteDeathFx'

const notes: NoteEvent[] = [
  { id: 7, midi: 60, time: 1, duration: 1, velocity: 0.7, track: 1, hand: 'L' },
  { id: 8, midi: 64, time: 1, duration: 1, velocity: 0.7, track: 0, hand: 'R' },
]
const song: ParsedSong = { name: 's', duration: 3, notes, pedals: [], tracks: [] }
const TRANSPOSE = 5
const bounds = { xMin: 1, xMax: 1.2, yMin: 0, yMax: 1 }
let live = song
setHandSongSource(() => live)
afterEach(() => {
  live = song
})

/** Deletes a note the way the canvas does and returns what the ghost and the puff get. */
function deleted(n: NoteEvent): DyingNote {
  let got: DyingNote | undefined
  const off = noteDeathFx.subscribe((d) => (got = d))
  noteDeathFx.emit(n, bounds, TRANSPOSE)
  off()
  live = deleteNotes(live, [n.id])
  return got!
}
const resolver = (o: Partial<NoteColorSettings>) => {
  const r = new NoteColorResolver()
  r.update({ noteColor: '#336699', trackColors: { '1': '#00ff00' }, ...NOTE_COLOR_DEFAULTS, ...o } as NoteColorSettings)
  return r
}

describe('a deleted note keeps its color', () => {
  it.each([
    ['solid with track colors', {}],
    ['by hand', { noteColorMode: 'hand' }],
    ['random by note', { noteColorMode: 'random', noteRandomCount: 5 }],
    ['random by pitch', { noteColorMode: 'random', noteRandomCount: 5, noteRandomBy: 'pitch' }],
  ] as [string, Partial<NoteColorSettings>][])('%s, transposed', (_, o) => {
    const r = resolver(o)
    for (const n of notes) {
      live = song
      const before = [...r.rgb(n.midi + TRANSPOSE, n.track, n.id)]
      const d = deleted(n)
      expect([...r.rgb(d.midi, d.track, d.id, d.hand)]).toEqual(before)
      expect([...r.rgbAt(d, d.x, 1)]).toEqual(before)
    }
  })

  it('gradient: the color at the height of the note, the key color on the hit line', () => {
    const r = resolver({
      noteColorMode: 'gradient',
      noteGradientAngle: 90,
      noteGradientColor1: '#ff0000',
      noteGradientColor2: '#0000ff',
    })
    const d = deleted(notes[0])
    const at = (h: number) => [...r.rgbAt(d, d.x, h)]
    expect(at(0)[2]).toBeCloseTo(1, 5)
    expect(at(GRADIENT_AREA_HEIGHT)[0]).toBeCloseTo(1, 5)
    at(0).forEach((c, i) => expect(c).toBeCloseTo(r.rgb(d.midi, d.track, d.id)[i], 9))
    expect([...r.rgbAt(d, d.x, GRADIENT_AREA_HEIGHT * 2, GRADIENT_AREA_HEIGHT * 2)]).toEqual(at(GRADIENT_AREA_HEIGHT))
  })
})
