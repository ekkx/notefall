import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** One gain parameter as the audio thread would run it, and the sources. Only what a release and the pedal use. */
vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>
  g.AudioParam ??= class {
    value = 1
    /** [time, target, time constant] */
    events: [number, number, number][] = []
    setValueAtTime() { return this }
    linearRampToValueAtTime() { return this }
    cancelScheduledValues() { return this }
    setTargetAtTime(target: number, t: number, tc: number) {
      const i = this.events.findIndex((e) => e[0] > t)
      this.events.splice(i < 0 ? this.events.length : i, 0, [t, target, tc])
      return this
    }
  }
  g.AudioNode ??= class { connect() {} }
  g.AudioScheduledSourceNode ??= class { ends = Infinity; stop(t: number) { this.ends = t } }
  g.AudioBufferSourceNode ??= class extends (g.AudioScheduledSourceNode as new () => object) { connect() {} }
  g.window ??= globalThis
})

const created = vi.hoisted(() => ({ piano: null as unknown }))
vi.mock('./sampler', () => ({ createPiano: async () => created.piano }))
vi.mock('../dev/mode', () => ({ devNoAudio: () => false }))

import { AudioEngine } from './engine'
import { VirtualClock, resetActiveClock, setActiveClock } from './clock'
import { defaultSettings, type Settings } from '../store'
import { computeExportTimeline } from '../export/timeline'
import { RENDER_LEAD, STOP_BUFFER } from '../export/synth/consts'
import { scheduleSongNotes } from '../export/synth/schedule'
import type { OfflinePiano } from '../export/synth/types'
import { buildSpeedMap, midiToTimeline } from '../midi/speedMap'
import type { NoteEvent, ParsedSong, PedalEvent } from '../midi/types'

type FakeParam = AudioParam & { events: [number, number, number][] }
class Voice {
  param = new (AudioParam as unknown as new () => FakeParam)()
  source = new (AudioBufferSourceNode as unknown as new () => AudioBufferSourceNode & { ends: number })()
  constructor(readonly midi: number, readonly start: number, readonly release: number) {}
  /** The calls of smplr's `Voice.stop`. */
  stop = (t: number) => {
    this.param.cancelScheduledValues(t)
    this.param.linearRampToValueAtTime(1, t)
    this.param.linearRampToValueAtTime(0, t + this.release)
    this.source.stop(t + this.release)
  }
  /** Gain at `time`, 0 once the source has stopped. */
  level(time: number): number {
    if (time < this.start || time >= this.source.ends) return 0
    let v = 1
    const e = this.param.events
    for (let i = 0; i < e.length && e[i][0] <= time; i++) {
      const [t, target, tc] = e[i]
      v = target + (v - target) * Math.exp(-(Math.min(time, i + 1 < e.length ? e[i + 1][0] : time) - t) / tc)
    }
    return v
  }
}

const RELEASE = 0.45
const db = (level: number) => 20 * Math.log10(level)

function fakePiano(context: { currentTime: number; state: string }) {
  const voices = new Map<string, Voice>()
  const store = new Proxy({ stats: { budgetBytes: 1e9 } } as Record<string, unknown>, { get: (o, k: string) => o[k] ?? (() => () => {}) })
  const piano = {
    context,
    store,
    namesFor: () => [],
    prefetch() {},
    pedalNoise() {},
    stopAll() {
      for (const v of voices.values()) if (v.source.ends === Infinity) v.stop(context.currentTime)
    },
    start(midi: number, _v: number, at: number | undefined, id: string) {
      const v = new Voice(midi, at ?? context.currentTime, RELEASE)
      voices.set(id, v)
      return (t?: number) => v.stop(t ?? context.currentTime)
    },
  }
  return { voices, piano: new Proxy(piano as Record<string, unknown>, { get: (o, k: string) => (k === 'then' ? undefined : (o[k] ?? (() => {}))) }) as unknown as OfflinePiano }
}

const note = (id: number, midi: number, time: number, duration: number): NoteEvent => ({ id, midi, time, duration, velocity: 0.6, track: 0 })
const song = (notes: NoteEvent[], pedals: [number, number][], duration = 20): ParsedSong => ({
  name: 's',
  duration,
  notes: [...notes].sort((a, b) => a.time - b.time),
  pedals: pedals.map(([time, value]): PedalEvent => ({ time, value })),
  tracks: [{ name: 'P', hasNotes: true }],
})

let clock: VirtualClock
const T0 = 100
beforeEach(() => {
  clock = new VirtualClock()
  clock.setTime(T0)
  setActiveClock(clock)
})
afterEach(() => resetActiveClock())

/** Plays `s` for `until` seconds in ticks of about `frame` seconds. Times in the result are the timeline's. */
async function live(s: ParsedSong, until: number, frame = 1 / 60, during?: (e: AudioEngine, t: number) => void, clip: Partial<Settings> = {}) {
  clock.setTime(T0)
  const context = { currentTime: T0, state: 'running' }
  const { voices, piano } = fakePiano(context)
  created.piano = piano
  const engine = new AudioEngine()
  engine.setReleaseTime(RELEASE)
  await engine.init()
  engine.loadSong(s)
  engine.setMidiOffset(clip.midiOffsetSec ?? 0)
  engine.setSpeedAutomation(clip.midiSpeedAutomation ?? [])
  ;(engine as unknown as { playing: boolean }).playing = true
  for (let i = 0, t = 0; t <= until; i++, t += frame * (0.6 + 0.8 * ((i * 0.618) % 1))) {
    clock.setTime(T0 + t)
    context.currentTime = T0 + t
    during?.(engine, t)
    engine.tick()
  }
  return { engine, voices, level: (id: string, t: number) => voices.get(id)!.level(T0 + t + STOP_BUFFER) }
}

/** The export's schedule of `s`, with the timeline's times. */
function exported(s: ParsedSong, o: Partial<Settings> = {}) {
  const settings = { ...defaultSettings, releaseTime: RELEASE, ...o }
  const { voices, piano } = fakePiano({ currentTime: 0, state: 'running' })
  scheduleSongNotes(piano, s, settings, computeExportTimeline(s, settings, null), (_at, run) => run())
  return { voices, level: (id: string, t: number) => voices.get(id)!.level(RENDER_LEAD + t + STOP_BUFFER) }
}

/** What the default release loses in `sec` under the dampers. */
const lost = (sec: number) => (-8.686 * sec * 5) / RELEASE

describe('a note caught by the pedal while it fades', () => {
  // Key up at 1.0 with the pedal up; the pedal comes at 1.04 and goes at 2.
  const caught = song([note(0, 60, 0.5, 0.5)], [[1.04, 1], [2, 0]])

  it('rings on at the level it had reached, until the next lift', async () => {
    for (const r of [exported(caught), await live(caught, 4)]) {
      expect(db(r.level('s0', 1.2))).toBeCloseTo(lost(0.04), 1)
      expect(db(r.level('s0', 1.95))).toBeCloseTo(lost(0.04), 1)
      expect(db(r.level('s0', 2.25))).toBeLessThan(lost(0.24))
      expect(r.level('s0', 2.6)).toBe(0)
    }
  })

  it('is not caught when its release is over, or nearly', async () => {
    for (const press of [1.4, 1.5]) {
      const s = song([note(0, 60, 0.5, 0.5)], [[press, 1], [3, 0]])
      for (const r of [exported(s), await live(s, 4)]) expect(r.level('s0', 1.55)).toBe(0)
    }
  })

  it('keeps what a lift leaves of the old harmony, a little less each time', async () => {
    const s = song([note(0, 48, 0.2, 0.2)], [[0.3, 1], [1, 0], [1.08, 1], [2, 0], [2.08, 1], [3, 0]])
    for (const r of [exported(s), await live(s, 5)]) {
      expect(db(r.level('s0', 0.9))).toBeCloseTo(0, 2)
      expect(db(r.level('s0', 1.5))).toBeCloseTo(lost(0.08), 1)
      expect(db(r.level('s0', 2.5))).toBeCloseTo(lost(0.16), 1)
      expect(r.level('s0', 3.6)).toBe(0)
    }
  })

  it('counts a lift and a press within one tick for as long as they are apart', async () => {
    const s = song([note(0, 48, 0.2, 0.2)], [[0.3, 1], [1.001, 0], [1.011, 1], [3, 0]])
    // Ticks of 50 ms: both events are seen at once.
    for (const r of [exported(s), await live(s, 5, 0.05)]) expect(db(r.level('s0', 2))).toBeCloseTo(lost(0.01), 1)
  })

  it('catches a key let go within the tick that sees the press, and holds one let go after it', async () => {
    const s = song([note(0, 60, 0.5, 0.501), note(1, 64, 0.5, 0.52)], [[1.012, 1], [3, 0]])
    for (const r of [exported(s), await live(s, 5, 0.05)]) {
      expect(db(r.level('s0', 2))).toBeCloseTo(lost(0.011), 1)
      expect(db(r.level('s1', 2))).toBeCloseTo(0, 2)
    }
  })

  it('leaves it to the new note when its key was struck again', async () => {
    const s = song([note(0, 60, 0.5, 0.5), note(1, 60, 1.02, 0.4)], [[1.04, 1], [3, 0]])
    for (const r of [exported(s), await live(s, 5)]) {
      expect(r.level('s0', 1.6)).toBe(0)
      expect(db(r.level('s1', 2))).toBeCloseTo(0, 2)
    }
  })
})

describe('half pedal', () => {
  it('a value that does not lift the dampers catches nothing', async () => {
    const s = song([note(0, 60, 0.5, 0.5)], [[1.04, 0.15], [3, 0]])
    for (const r of [exported(s), await live(s, 4)]) expect(r.level('s0', 1.6)).toBe(0)
  })

  it('a half pedal catches the note and lets it fade at its own rate', async () => {
    const s = song([note(0, 60, 0.5, 0.5)], [[1.04, 0.5], [5, 0]])
    // Lift 0.5: a time constant of 0.4 s.
    for (const r of [exported(s), await live(s, 6)]) {
      expect(db(r.level('s0', 1.5))).toBeCloseTo(lost(0.04) - (8.686 * (0.46 - 0.02)) / 0.4, 0)
      expect(r.level('s0', 4.9)).toBe(0)
    }
  })

  it('crossing the threshold back and forth never makes a note louder', async () => {
    const s = song([note(0, 60, 0.5, 0.4)], [[0.6, 1], [1, 0.1], [1.03, 0.3], [1.06, 0.12], [1.09, 0.9], [3, 0]])
    for (const r of [exported(s), await live(s, 4)]) {
      const l = [0.95, 1.2, 1.6, 2, 2.9].map((t) => r.level('s0', t))
      expect([...l].sort((a, b) => b - a)).toEqual(l)
      expect(l[4]).toBeGreaterThan(0.3)
    }
  })
})

describe('live playback against the export', () => {
  it.each([
    ['as the song is', {}],
    ['moved on the timeline and at changing speed', { midiOffsetSec: 0.4, midiSpeedAutomation: [{ time: 0, value: 0.7 }, { time: 7, value: 1.4 }] }],
  ])('gives every note the same level between the events, %s', async (_name, clip: Partial<Settings>) => {
    let seed = 7
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const notes: NoteEvent[] = []
    for (let i = 0; i < 120; i++) notes.push(note(i, 40 + Math.floor(rnd() * 24), 0.2 + rnd() * 11, 0.03 + rnd() * 0.4))
    const pedals: [number, number][] = [[0.3, 1]]
    for (let t = 0.8; t < 12; t += 0.35 + rnd() * 0.5) pedals.push([t, 0], [t + 0.005 + rnd() * 0.2, rnd() < 0.8 ? 1 : 0.6])
    pedals.push([13, 0])
    const s = song(notes, pedals, 13)
    const [a, b] = [await live(s, 18, 1 / 60, undefined, clip), exported(s, clip)]
    const map = buildSpeedMap(clip.midiSpeedAutomation ?? [])
    const tl = (t: number) => (clip.midiOffsetSec ?? 0) + midiToTimeline(map, t)
    const moves = [...s.pedals.map((p) => p.time), ...s.notes.flatMap((n) => [n.time, n.time + n.duration])].map(tl).sort((x, y) => x - y)
    let checked = 0
    for (let i = 1; i < moves.length; i++) {
      if (moves[i] - moves[i - 1] < 0.07) continue
      const t = moves[i] - 0.005
      for (const n of s.notes) {
        const [x, y] = [a.level(`s${n.id}`, t), b.level(`s${n.id}`, t)]
        // Held by the pedal: a voice on its way out is behind live by up to a tick.
        if (tl(n.time + n.duration) > t || y === 0 || Math.abs(db(b.level(`s${n.id}`, t - 0.02)) - db(y)) > 0.01) continue
        expect(Math.abs(db(x) - db(y)), `note ${n.id} at ${t}`).toBeLessThan(0.1)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(50)
  })

  it('leaves a song without pedal to the plain release', () => {
    const s = song([note(0, 60, 0.5, 0.5), note(1, 62, 0.9, 0.5)], [])
    for (const v of exported(s).voices.values()) {
      expect(v.param.events).toHaveLength(1)
      expect(v.param.events[0][1]).toBe(0)
    }
  })
})

describe('nothing rings on', () => {
  const s = song([note(0, 48, 0.2, 0.2), note(1, 60, 0.5, 0.45)], [[0.3, 1], [1, 0], [1.04, 1]])
  const after = (r: Awaited<ReturnType<typeof live>>, t: number) => [...r.voices.values()].filter((v) => v.source.ends > T0 + t)

  it('after stop, pause and seek, with a caught note sounding', async () => {
    for (const act of [(e: AudioEngine) => e.stop(), (e: AudioEngine) => e.pause(), (e: AudioEngine) => e.seek(15)]) {
      let done = false
      const r = await live(s, 3, 1 / 60, (e, t) => {
        if (t > 1.5 && !done) {
          done = true
          act(e)
        }
      })
      expect(after(r, 1.5 + RELEASE + 0.1)).toEqual([])
    }
  })

  it('after a stop in the middle of a lift', async () => {
    let done = false
    const r = await live(s, 3, 1 / 60, (e, t) => {
      if (t > 1.02 && !done) {
        done = true
        e.stop()
      }
    })
    expect(after(r, 1.02 + RELEASE + 0.1)).toEqual([])
  })

  it('when the song pedal is switched off, and at the end of the song', async () => {
    let done = false
    const off = await live(s, 3, 1 / 60, (e, t) => {
      if (t > 1.5 && !done) {
        done = true
        e.setPedalEnabled(false)
      }
    })
    expect(after(off, 1.5 + RELEASE + 0.1)).toEqual([])
    expect([...exported(s).voices.values()].every((v) => v.source.ends < 100)).toBe(true)
  })
})

describe("the user's own pedal", () => {
  it('catches a key let go just before it, on a MIDI keyboard', async () => {
    let key: { release: () => void } | null = null
    const step = { on: false, off: false, down: false, up: false }
    const r = await live(song([], [], 1000), 3, 1 / 60, (e, t) => {
      const once = (k: keyof typeof step, at: number, run: () => void) => {
        if (t >= at && !step[k]) {
          step[k] = true
          clock.setTime(T0 + at)
          run()
          clock.setTime(T0 + t)
        }
      }
      once('on', 0.5, () => {
        e.setMidiConnected(true)
        key = e.triggerKey(60)
      })
      once('off', 1, () => key!.release())
      once('down', 1.05, () => e.setLivePedal(1))
      once('up', 2, () => e.setLivePedal(0))
    })
    expect(db(r.level('live0', 1.8))).toBeCloseTo(lost(0.05), 1)
    expect(r.level('live0', 2.6)).toBe(0)
  })
})
