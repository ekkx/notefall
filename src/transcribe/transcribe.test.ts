import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { N_SYMBOLS } from './consts'
import { continuousBernoulliMean, headInputs, segmentEvents, viterbiBackward, type Interval, type ModelEvent } from './decode'
import { createFrontend, makeMelFilters, makeWindows } from './frontend'
import { ORT_WASM } from './model'
import { resample } from './resample'
import { EXPECTED, matches } from './selfCheck'
import { eventsToSong } from './song'
import { FIRST_START_FRAME, SEGMENT_SAMPLES, STEP_SAMPLES, createStitcher, resolveOverlapping, segmentAt, segmentCount } from './stitch'

describe('front end', () => {
  it('matches transkun on a short two-channel signal', () => {
    // fixtures/features.f32: transkun 2.0.1's features of the same signal, [6, 229, 6].
    const bytes = readFileSync(new URL('./fixtures/features.f32', import.meta.url))
    const expected = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
    const n = 4410
    const left = new Float32Array(n)
    const right = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const t = i / 44100
      left[i] = 0.3 * Math.sin(2 * Math.PI * 220 * t) + 0.1 * Math.sin(2 * Math.PI * 1320 * t + 1) + 0.02
      right[i] = 0.2 * Math.sin(2 * Math.PI * 523.25 * t) * (t > 0.03 ? 1 : 0)
    }
    const { data, frames } = createFrontend().features([left, right])
    expect(frames).toBe(6)
    expect(data.length).toBe(expected.length)
    let worst = 0
    for (let i = 0; i < data.length; i++) worst = Math.max(worst, Math.abs(data[i] - expected[i]))
    expect(worst).toBeLessThan(2e-4)
  })

  it('has the periodic Hann and five Gaussian windows, and 229 filters', () => {
    const windows = makeWindows()
    expect(windows).toHaveLength(6)
    expect(windows[0][2048]).toBeCloseTo(1, 12)
    expect(makeMelFilters()).toHaveLength(229)
  })
})

/** Every set of non-overlapping intervals of one track (they may touch at an end), with its score. */
function bruteForce(score: (end: number, begin: number) => number, T: number): number {
  const best = (from: number): number => {
    if (from >= T - 1) return Math.max(0, score(T - 1, T - 1))
    const single = Math.max(0, score(from, from))
    let v = best(from + 1)
    for (let e = from + 1; e < T; e++) v = Math.max(v, score(e, from) + best(e))
    return v + single
  }
  return best(0)
}

describe('viterbiBackward', () => {
  it('finds the best set of intervals', () => {
    let seed = 1
    const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1.3
    const T = 7
    for (let trial = 0; trial < 50; trial++) {
      const S = Float32Array.from({ length: T * T * 2 }, random)
      const paths = viterbiBackward(S, T, 2)
      paths.forEach((path, k) => {
        const score = (e: number, b: number) => S[(e * T + b) * 2 + k]
        const got = path.reduce((s, [b, e]) => s + score(e, b), 0)
        expect(got).toBeCloseTo(bruteForce(score, T), 5)
      })
    }
  })

  it('decodes a hand-made score, and skips what lies before the forced start', () => {
    const T = 6
    const S = new Float32Array(T * T * 3).fill(-5)
    const set = (e: number, b: number, k: number, v: number) => (S[(e * T + b) * 3 + k] = v)
    set(3, 1, 0, 4)
    set(5, 5, 0, 2)
    set(4, 0, 1, 6)
    set(2, 2, 2, 3)
    expect(viterbiBackward(S, T, 3)).toEqual([[[1, 3], [5, 5]], [[0, 4]], [[2, 2]]])
    expect(viterbiBackward(S, T, 3, [4, 0, 0])[0]).toEqual([[5, 5]])
  })
})

describe('heads', () => {
  it('gathers both ends and their product', () => {
    const ctx = Float32Array.from({ length: 2 * 4 * 256 }, (_, i) => i % 7)
    const paths: Interval[][] = [[], [[1, 3]]]
    const { data, count } = headInputs(ctx, 4, paths)
    expect(count).toBe(1)
    const a = ctx[(4 + 1) * 256]
    const b = ctx[(4 + 3) * 256]
    expect([data[0], data[256], data[512]]).toEqual([a, b, a * b])
  })

  it('takes the continuous Bernoulli mean', () => {
    expect(continuousBernoulliMean(0)).toBeCloseTo(0.5, 6)
    // p / (2p - 1) + 1 / (2 atanh(1 - 2p)) at p = sigmoid(2)
    const p = 1 / (1 + Math.exp(-2))
    expect(continuousBernoulliMean(2)).toBeCloseTo(p / (2 * p - 1) + 1 / (2 * Math.atanh(1 - 2 * p)), 10)
    expect(continuousBernoulliMean(-2)).toBeCloseTo(1 - continuousBernoulliMean(2), 10)
  })

  it('turns intervals into events with velocity, sub-frame times and presence', () => {
    const paths: Interval[][] = Array.from({ length: N_SYMBOLS }, () => [])
    paths[2] = [[0, 689]]
    const vel = new Float32Array(128)
    vel[90] = 1
    const { events, lastEnd } = segmentEvents(paths, vel, new Float32Array([0, 0, -1, -1]), 689)
    expect(events[0]).toMatchObject({ pitch: 21, velocity: 90, start: 0, hasOnset: false, hasOffset: false })
    expect(lastEnd[2]).toBe(0)
  })
})

const event = (pitch: number, start: number, end: number, more: Partial<ModelEvent> = {}): ModelEvent => ({ pitch, start, end, velocity: 64, hasOnset: true, hasOffset: true, ...more })

describe('stitching', () => {
  it('cuts 16 s segments every 8 s, rounded up to whole frames', () => {
    expect(SEGMENT_SAMPLES).toBe(705600)
    expect(STEP_SAMPLES).toBe(353280)
    expect(FIRST_START_FRAME).toBe(344)
    expect(segmentCount(44100 * 300)).toBe(40)
    const x = new Float32Array(1000).fill(1)
    const first = segmentAt([x], 0)
    expect(first.beginTime).toBeCloseTo(-8)
    expect(first.audio[0][352799]).toBe(0)
    expect(first.audio[0][352800]).toBe(1)
    expect(segmentAt([x], 1).audio[0][0]).toBe(1)
  })

  it('continues an event without an onset and replaces one that has it', () => {
    const s = createStitcher()
    s.add([event(60, 7, 10, { hasOffset: false }), event(62, 8, 9)], 0)
    s.add([event(60, 0, 4, { hasOnset: false }), event(62, 0.5, 2), event(64, 1, 2, { hasOnset: false })], 8)
    expect(s.finish().map((e) => [e.pitch, e.start, e.end])).toEqual([
      [60, 7, 12],
      [62, 8.5, 10],
    ])
  })

  it('leaves no two events of a pitch overlapping', () => {
    const out = resolveOverlapping([event(60, 0, 3), event(60, 1, 2), event(60, 1, 4), event(61, 0, 3)])
    expect(out.map((e) => [e.pitch, e.start, e.end])).toEqual([
      [60, 0, 1],
      [61, 0, 3],
      [60, 1, 4],
    ])
  })
})

describe('song', () => {
  it('makes one note track and pedal on / off pairs', () => {
    const song = eventsToSong([event(60, 1, 2, { velocity: 127 }), event(-64, 0, 1, { velocity: 127 }), event(-64, 1, 3, { velocity: 127 }), event(-67, 0, 1)], 'x')
    expect(song.notes).toEqual([{ id: 0, midi: 60, time: 1, duration: 1, velocity: 1, track: 0 }])
    expect(song.pedals.map((p) => [p.time, p.value])).toEqual([
      [0, 1],
      [1, 0],
      [1, 1],
      [3, 0],
    ])
    expect(song.controls).toEqual([
      { number: 67, time: 0, value: 64 / 127 },
      { number: 67, time: 1, value: 0 },
    ])
    expect(song.duration).toBe(3)
  })
})

describe('resample', () => {
  it('keeps a tone from 48 kHz and removes what lies above the new Nyquist', () => {
    const tone = (hz: number, rate: number, n: number) => Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * hz * i) / rate))
    const out = resample(tone(1000, 48000, 4800), 48000, 44100)
    expect(out.length).toBe(4410)
    const expected = tone(1000, 44100, 4410)
    let worst = 0
    for (let i = 200; i < 4200; i++) worst = Math.max(worst, Math.abs(out[i] - expected[i]))
    expect(worst).toBeLessThan(1e-3)
    const high = resample(tone(23500, 48000, 4800), 48000, 44100)
    expect(Math.max(...high.slice(200, 4200).map(Math.abs))).toBeLessThan(1e-2)
  })
})

describe('onnxruntime', () => {
  it('has the WebAssembly of the installed package on the CDN', () => {
    const wasm = readFileSync(new URL('../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm', import.meta.url))
    expect(ORT_WASM).toEqual({ name: `ort-wasm-${createHash('sha256').update(wasm).digest('hex').slice(0, 10)}.wasm`, bytes: wasm.length })
  })
})

describe('WebGPU self-check', () => {
  it('accepts rounding and refuses wrong values', () => {
    expect(EXPECTED).toHaveLength(48)
    expect(matches(EXPECTED.map((v) => v * 1.001), EXPECTED)).toBe(true)
    expect(matches(EXPECTED.map((v, i) => (i === 3 ? v + 0.2 : v)), EXPECTED)).toBe(false)
    expect(matches(EXPECTED.map((v, i) => (i >= 24 ? v * 1.1 : v)), EXPECTED)).toBe(false)
    expect(matches([], EXPECTED)).toBe(false)
  })
})
