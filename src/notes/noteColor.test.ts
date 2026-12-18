import { describe, expect, it } from 'vitest'
import {
  NOTE_COLOR_DEFAULTS,
  NoteColorResolver,
  evalStops,
  gradientDir,
  hitLineColoring,
  noteColoringDeps,
  noteGradient,
  randomSlot,
  stopBlend,
  type NoteColorSettings,
} from './noteColor'
import { setHandSongSource } from '../midi/noteHands'
import type { Settings } from '../store'
import type { ParsedSong } from '../midi/types'

const settings = (o: Partial<NoteColorSettings> = {}): NoteColorSettings =>
  ({ noteColor: '#336699', trackColors: {}, ...NOTE_COLOR_DEFAULTS, ...o }) as NoteColorSettings

/** What a never-used resolver gives, copied out (the returned tuple is reused). */
function colours(s: NoteColorSettings, notes: { midi: number; track?: number; id?: number }[]) {
  const r = new NoteColorResolver()
  r.update(s)
  return notes.map((n) => [...r.rgb(n.midi, n.track, n.id)])
}
const notes = [
  { midi: 21, track: 0, id: 0 },
  { midi: 60, track: 1, id: 1 },
  { midi: 61, track: 0, id: 2 },
  { midi: 108, track: 2, id: 3 },
  { midi: 60, track: undefined, id: undefined },
]
const sameAsFresh = (r: NoteColorResolver, s: NoteColorSettings) => {
  const got = notes.map((n) => [...r.rgb(n.midi, n.track, n.id)])
  expect(got).toEqual(colours(s, notes))
}

describe('NoteColorResolver caches', () => {
  it('gives the same colours as a fresh resolver after settings change, in every mode', () => {
    const seq: NoteColorSettings[] = [
      settings(),
      settings({ noteColor: '#ff0000' }),
      settings({ trackColors: { '1': '#00ff00' } }),
      settings({ noteColorMode: 'gradient' }),
      settings({ noteColorMode: 'gradient', noteGradientAngle: 90 }),
      settings({ noteColorMode: 'gradient', noteGradientStops: 4 }),
      settings({ noteColorMode: 'gradient', noteGradientColor1: '#ffffff' }),
      settings({ noteColorMode: 'random', noteRandomSeed: 5 }),
      settings({ noteColorMode: 'random', noteRandomSeed: 5, noteRandomCount: 5, noteRandomBy: 'pitch' }),
      settings({ noteColorMode: 'random', noteRandomBy: 'pitchClass', noteRandomColor2: '#010203' }),
      settings({ noteColorMode: 'hand', noteHandColorL: '#111111' }),
      settings(),
    ]
    const r = new NoteColorResolver()
    for (const s of seq) {
      r.update(s)
      sameAsFresh(r, s)
    }
    // and again in reverse, hitting every transition both ways
    for (const s of [...seq].reverse()) {
      r.update(s)
      sameAsFresh(r, s)
    }
  })

  it('an unchanged update keeps the result (same settings object or an equal copy)', () => {
    const s = settings({ noteColorMode: 'gradient' })
    const r = new NoteColorResolver()
    r.update(s)
    const first = notes.map((n) => [...r.rgb(n.midi, n.track, n.id)])
    r.update(s)
    r.update({ ...s, trackColors: { ...s.trackColors } })
    expect(notes.map((n) => [...r.rgb(n.midi, n.track, n.id)])).toEqual(first)
  })

  it('sees a per-track colour edited in place on the same map object', () => {
    const tc: Record<string, string> = { '0': '#ff0000' }
    const s = settings({ trackColors: tc })
    const r = new NoteColorResolver()
    r.update(s)
    const before = [...r.rgb(60, 0, 1)]
    tc['0'] = '#00ff00'
    r.update(s)
    expect([...r.rgb(60, 0, 1)]).not.toEqual(before)
    sameAsFresh(r, s)
  })

  it('solid: a track without its own colour takes noteColor; live notes (no track) too', () => {
    const s = settings({ trackColors: { '1': '#ff0000' } })
    const r = new NoteColorResolver()
    r.update(s)
    const base = [...r.rgb(60, undefined)]
    expect([...r.rgb(60, 0)]).toEqual(base)
    expect([...r.rgb(60, 1)]).not.toEqual(base)
  })

  it('random: the same note id always picks the same palette entry; the slot is within the count', () => {
    const s = settings({ noteColorMode: 'random', noteRandomCount: 3, noteRandomSeed: 9 })
    for (let id = 0; id < 200; id++) {
      const slot = randomSlot(s, 60, id)
      expect(slot).toBe(randomSlot(s, 60, id))
      expect(slot).toBeGreaterThanOrEqual(0)
      expect(slot).toBeLessThan(3)
    }
    expect(new Set(Array.from({ length: 200 }, (_, id) => randomSlot(s, 60, id))).size).toBe(3)
    expect(randomSlot({ ...s, noteRandomBy: 'pitch' }, 60, 1)).toBe(randomSlot({ ...s, noteRandomBy: 'pitch' }, 60, 99))
    expect(randomSlot({ ...s, noteRandomBy: 'pitchClass' }, 60, 1)).toBe(randomSlot({ ...s, noteRandomBy: 'pitchClass' }, 72, 5))
  })

  it('hand mode reads the note\'s hand from the registered song, noteColor otherwise', () => {
    const song = {
      name: '', duration: 1, pedals: [], tracks: [],
      notes: [
        { id: 1, midi: 60, time: 0, duration: 1, velocity: 1, track: 0, hand: 'L' },
        { id: 2, midi: 62, time: 0, duration: 1, velocity: 1, track: 0, hand: 'R' },
        { id: 3, midi: 64, time: 0, duration: 1, velocity: 1, track: 0 },
      ],
    } as ParsedSong
    setHandSongSource(() => song)
    const s = settings({ noteColorMode: 'hand', noteHandColorL: '#ff0000', noteHandColorR: '#0000ff' })
    const r = new NoteColorResolver()
    r.update(s)
    const [L, R, none, live] = [[...r.rgb(60, 0, 1)], [...r.rgb(62, 0, 2)], [...r.rgb(64, 0, 3)], [...r.rgb(64, 0, undefined)]]
    expect(L[0]).toBeGreaterThan(L[2])
    expect(R[2]).toBeGreaterThan(R[0])
    expect(none).toEqual(live)
    expect(none).not.toEqual(L)
    setHandSongSource(() => null)
  })

  it('gradient: left-to-right at angle 0 runs from the first stop to the last along the keyboard', () => {
    const s = settings({ noteColorMode: 'gradient', noteGradientAngle: 0, noteGradientStops: 2, noteGradientColor1: '#000000', noteGradientColor2: '#ffffff', noteGradientPos1: 0, noteGradientPos2: 1 })
    const r = new NoteColorResolver()
    r.update(s)
    const lum = (m: number) => r.rgb(m, 0, 0)[0]
    const l21 = lum(21)
    const l60 = lum(60)
    const l108 = lum(108)
    expect(l21).toBeLessThan(0.05)
    expect(l108).toBeGreaterThan(0.95)
    expect(l60).toBeGreaterThan(l21)
    expect(l108).toBeGreaterThan(l60)
    // outside the keyboard falls back to the plain colour
    expect([...r.rgb(10, 0, 0)]).not.toEqual([...r.rgb(60, 0, 0)])
  })

  it('hex() of a solid colour is the setting back', () => {
    const r = new NoteColorResolver()
    r.update(settings({ noteColor: '#336699' }))
    expect(r.hex(60, undefined)).toBe('#336699')
  })

  it('noteColoringDeps changes with every colouring key and not otherwise', () => {
    const a = noteColoringDeps(settings())
    expect(noteColoringDeps(settings())).toEqual(a)
    expect(noteColoringDeps(settings({ noteGradientColor3: '#abcdef' }))).not.toEqual(a)
    expect(noteColoringDeps(settings({ noteRandomSeed: 2 }))).not.toEqual(a)
  })
})

describe('gradient spec cache', () => {
  it('returns the same object while nothing changed and a correct new one after a change', () => {
    const s = settings()
    const g1 = noteGradient(s)
    expect(noteGradient({ ...s })).toBe(g1)
    const changed = noteGradient({ ...s, noteGradientColor2: '#000000' })
    expect(changed).not.toBe(g1)
    expect(changed.stops[1].c).toEqual([0, 0, 0])
    // flipping back gives a result equal to the first
    expect(noteGradient(s)).toEqual(g1)
  })

  it('stops are sorted by position and the count is clamped to 2..5', () => {
    const g = noteGradient(settings({ noteGradientStops: 99, noteGradientPos1: 0.9, noteGradientPos2: 0.1 }))
    expect(g.stops).toHaveLength(5)
    for (let i = 1; i < g.stops.length; i++) expect(g.stops[i].pos).toBeGreaterThanOrEqual(g.stops[i - 1].pos)
    expect(noteGradient(settings({ noteGradientStops: 0 })).stops).toHaveLength(2)
  })

  it('hitLineColoring is one object while unchanged and follows the mode', () => {
    const s = { ...settings(), hitLineColorMode: 'solid', hitLineColor: '#aabbcc' } as unknown as Settings
    const a = hitLineColoring(s)
    expect(hitLineColoring({ ...s })).toBe(a)
    expect(a).toEqual({ gradient: null, hex: '#aabbcc' })
    const note = hitLineColoring({ ...s, hitLineColorMode: 'note', noteColorMode: 'solid' } as Settings)
    expect(note).toEqual({ gradient: null, hex: '#336699' })
    const grad = hitLineColoring({ ...s, hitLineColorMode: 'note', noteColorMode: 'gradient' } as Settings)
    expect(grad.gradient).toBe(noteGradient(settings()))
  })
})

describe('gradient maths', () => {
  it('gradientDir is a unit L1 vector: 0 deg points right, 90 deg up', () => {
    const [x0, y0] = gradientDir(0)
    expect(x0).toBeCloseTo(1, 9)
    expect(y0).toBeCloseTo(0, 9)
    const [x90, y90] = gradientDir(90)
    expect(x90).toBeCloseTo(0, 9)
    expect(y90).toBeCloseTo(-1, 9)
    const [x, y] = gradientDir(338)
    expect(Math.abs(x) + Math.abs(y)).toBeCloseTo(1, 9)
  })

  it('stopBlend: linear at softness 1, a hard switch at the midpoint at 0, 0..1 clamped', () => {
    expect(stopBlend(0, 1, 0.25, 1)).toBeCloseTo(0.25, 9)
    expect(stopBlend(0, 1, 0.49, 0)).toBe(0)
    expect(stopBlend(0, 1, 0.5, 0)).toBe(1)
    expect(stopBlend(0, 1, -5, 1)).toBe(0)
    expect(stopBlend(0, 1, 5, 1)).toBe(1)
    expect(stopBlend(0, 1, 0.5, 0.5)).toBeCloseTo(0.5, 9)
  })

  it('evalStops clamps beyond the end stops and blends between', () => {
    const stops = [
      { pos: 0.2, c: [0, 0, 0] as [number, number, number] },
      { pos: 0.8, c: [1, 1, 1] as [number, number, number] },
    ]
    expect(evalStops(stops, 0, [0, 0, 0])).toEqual([0, 0, 0])
    expect(evalStops(stops, 1, [0, 0, 0])).toEqual([1, 1, 1])
    expect(evalStops(stops, 0.5, [0, 0, 0])[0]).toBeCloseTo(0.5, 9)
  })
})
