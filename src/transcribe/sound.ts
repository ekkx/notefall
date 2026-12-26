// The sound handed to the engine, and how decoded pieces are put together: one or two channels at the model's rate,
// sample 0 at time 0 of the file's timeline.
import { FS } from './consts'
import { createResampler } from './resample'

export type Sound = { channels: Float32Array[]; sampleRate: number }

export type SoundErrorCode = 'no-audio-track' | 'silent' | 'protected' | 'unsupported-format' | 'unsupported-codec' | 'too-long' | 'too-large' | 'corrupt'

export class SoundError extends Error {
  constructor(
    readonly code: SoundErrorCode,
    message: string = code,
  ) {
    super(message)
    this.name = 'SoundError'
  }
}

/** Longer files are refused: the decoded sound alone would take over 2 GB. */
export const MAX_SECONDS = 3 * 3600
/** Longer files are mixed to one channel (10 minutes of stereo take 212 MB). */
export const STEREO_SECONDS = 20 * 60
/** A gap or an overlap smaller than this between pieces is timestamp rounding (WebM counts milliseconds). */
const JITTER_SECONDS = 0.02
const SILENCE = 1e-4

/** Any channel count -> at most `max` channels (5.1 and up: centre and surrounds folded into left and right). */
export function downmix(planes: Float32Array[], max: 1 | 2): Float32Array[] {
  let out = planes
  if (planes.length > 2) {
    const length = planes[0].length
    const surround = planes.length >= 6
    out = [0, 1].map((side) => {
      const y = new Float32Array(length)
      const parts: [Float32Array, number][] = surround
        ? [[planes[side], 1], [planes[2], Math.SQRT1_2], [planes[4 + side], Math.SQRT1_2]]
        : planes.filter((_, c) => c % 2 === side).map((p) => [p, 1])
      const total = parts.reduce((s, [, g]) => s + g, 0)
      for (const [p, g] of parts) for (let i = 0; i < length; i++) y[i] += (p[i] * g) / total
      return y
    })
  }
  if (max === 1 && out.length === 2) {
    const [l, r] = out
    return [Float32Array.from(l, (v, i) => (v + r[i]) / 2)]
  }
  return out
}

export function createAssembler(maxChannels: 1 | 2) {
  let rate = 0
  let resamplers: ReturnType<typeof createResampler>[] = []
  const pieces: Float32Array[][] = []
  /** Timeline position of the next input sample, in input samples. */
  let at = 0
  let peak = 0

  const feed = (planes: Float32Array[]) => resamplers.forEach((r, c) => pieces[c].push(r.push(planes[c])))

  return {
    /** `timestamp`: the file timeline's time of the piece's first sample. */
    push(planes: Float32Array[], sampleRate: number, timestamp: number): void {
      let input = downmix(planes, maxChannels)
      if (!rate) {
        rate = sampleRate
        resamplers = input.map(() => createResampler(rate, FS))
        for (let c = 0; c < input.length; c++) pieces.push([])
      } else if (sampleRate !== rate || input.length !== resamplers.length) {
        throw new SoundError('corrupt', 'The sound changes its format midway')
      }
      for (const p of input) for (let i = 0; i < p.length; i++) if (p[i] > peak || -p[i] > peak) peak = Math.abs(p[i])
      let gap = Math.round(timestamp * rate) - at
      // The first piece is placed exactly; later ones only when they are really elsewhere.
      if (at !== 0 && Math.abs(gap) <= JITTER_SECONDS * rate) gap = 0
      if (gap > 0) {
        if ((at + gap) / rate > MAX_SECONDS) throw new SoundError('too-long')
        for (let left = gap; left > 0; left -= rate) {
          const zeros = new Float32Array(Math.min(left, rate))
          feed(input.map(() => zeros))
        }
        at += gap
      } else if (gap < 0) {
        const drop = Math.min(-gap, input[0].length)
        input = input.map((p) => p.subarray(drop))
      }
      if (!input[0].length) return
      feed(input)
      at += input[0].length
      if (at / rate > MAX_SECONDS) throw new SoundError('too-long')
    },
    finish(): Sound {
      if (!rate || peak < SILENCE) throw new SoundError('silent')
      const channels = resamplers.map((r, c) => {
        pieces[c].push(r.end())
        const out = new Float32Array(pieces[c].reduce((n, p) => n + p.length, 0))
        let offset = 0
        for (const p of pieces[c]) {
          out.set(p, offset)
          offset += p.length
        }
        pieces[c] = []
        return out
      })
      return { channels, sampleRate: FS }
    },
  }
}

/** A whole decoded sound already at the model's rate and starting at time 0: copied once. */
export function soundFromPlanes(planes: Float32Array[], sampleRate: number, maxChannels: 1 | 2): Sound {
  const mixed = downmix(planes, maxChannels)
  if (!mixed.some((p) => p.some((v) => v >= SILENCE || v <= -SILENCE))) throw new SoundError('silent')
  return { channels: mixed.map((p) => (planes.includes(p) ? p.slice() : p)), sampleRate }
}
