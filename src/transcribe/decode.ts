// The semi-CRF decode and the attribute heads' arithmetic, after transkun's CRF/NeuralSemiCRFInterval.py
// (viterbiBackward, with the skip score fixed at 0) and ModelTransformer.transcribeFrames.
import { CTX_DIM, HOP, FS, N_SYMBOLS, SYMBOLS } from './consts'

/** A decoded event as frame indices, both ends inclusive. */
export type Interval = [begin: number, end: number]

/**
 * The best set of non-overlapping intervals per track.
 * `score` is [end, begin, track] row-major (the model's `S`), `frames` x `frames` x `tracks`.
 * `forcedStart[k]`: track k is read from this frame on (what the previous segment already covers is skipped).
 */
export function viterbiBackward(score: Float32Array, frames: number, tracks: number, forcedStart?: ArrayLike<number>): Interval[][] {
  const T = frames
  const K = tracks
  const at = (end: number, begin: number) => (end * T + begin) * K
  const q = new Float32Array(T * K)
  /** For the position b: the chosen interval's end minus b + 1, or -1 to skip. */
  const ptr = new Int32Array(T * K)
  const best = new Float32Array(K)
  for (let k = 0; k < K; k++) {
    const d = score[at(T - 1, T - 1) + k]
    q[(T - 1) * K + k] = d > 0 ? d : 0
  }
  for (let b = T - 2; b >= 0; b--) {
    const sel = b * K
    for (let k = 0; k < K; k++) {
      best[k] = q[(b + 1) * K + k]
      ptr[sel + k] = -1
    }
    for (let e = b + 1; e < T; e++) {
      const s = at(e, b)
      const qe = e * K
      for (let k = 0; k < K; k++) {
        const v = Math.fround(q[qe + k] + score[s + k])
        if (v > best[k]) {
          best[k] = v
          ptr[sel + k] = e - b - 1
        }
      }
    }
    const diag = at(b, b)
    for (let k = 0; k < K; k++) {
      const d = score[diag + k]
      q[sel + k] = d > 0 ? best[k] + d : best[k]
    }
  }

  const result: Interval[][] = []
  for (let k = 0; k < K; k++) {
    const path: Interval[] = []
    let j = forcedStart ? forcedStart[k] : 0
    while (j < T - 1) {
      const c = ptr[j * K + k]
      if (score[at(j, j) + k] > 0) path.push([j, j])
      if (c < 0) j += 1
      else {
        const end = c + j + 1
        path.push([j, end])
        j = end
      }
    }
    if (score[at(T - 1, T - 1) + k] > 0) path.push([T - 1, T - 1])
    result.push(path)
  }
  return result
}

/** The heads' input for every interval, in track order: [ctx at begin, ctx at end, their product]. `ctx` is [track, frame, 256]. */
export function headInputs(ctx: Float32Array, frames: number, paths: Interval[][]): { data: Float32Array; count: number } {
  const count = paths.reduce((n, p) => n + p.length, 0)
  const D = CTX_DIM
  const data = new Float32Array(count * D * 3)
  let row = 0
  paths.forEach((path, k) => {
    for (const [begin, end] of path) {
      const a = (k * frames + begin) * D
      const b = (k * frames + end) * D
      const o = row * D * 3
      for (let i = 0; i < D; i++) {
        data[o + i] = ctx[a + i]
        data[o + D + i] = ctx[b + i]
        data[o + 2 * D + i] = ctx[a + i] * ctx[b + i]
      }
      row++
    }
  })
  return { data, count }
}

/** Mean of the continuous Bernoulli distribution with these logits (torch's, Taylor series around p = 0.5). */
export function continuousBernoulliMean(logit: number): number {
  const eps = 1.1920929e-7
  const p = Math.min(1 - eps, Math.max(eps, 1 / (1 + Math.exp(-logit))))
  if (p > 0.499 && p < 0.501) {
    const x = p - 0.5
    return 0.5 + (1 / 3 + (16 / 45) * x * x) * x
  }
  return p / (2 * p - 1) + 1 / (Math.log1p(-p) - Math.log(p))
}

/** An event of one segment, in seconds from the segment's first sample. */
export type ModelEvent = {
  /** MIDI pitch, or minus the CC number for a pedal. */
  pitch: number
  start: number
  end: number
  /** 0..127 */
  velocity: number
  hasOnset: boolean
  hasOffset: boolean
}

export const compareEvents = (a: ModelEvent, b: ModelEvent) => a.start - b.start || a.end - b.end || a.pitch - b.pitch

/**
 * Intervals plus the heads' outputs -> the segment's events (sorted), and per track the last frame an event with an
 * offset ended at (where the next segment takes over).
 */
export function segmentEvents(
  paths: Interval[][],
  velLogits: Float32Array,
  ofRaw: Float32Array,
  lastFrameIdx: number,
): { events: ModelEvent[]; lastEnd: number[] } {
  const frameDur = HOP / FS
  const events: ModelEvent[] = []
  const lastEnd: number[] = new Array(N_SYMBOLS).fill(0)
  const refine = (logit: number) => Math.min(0.5, Math.max(-0.5, (continuousBernoulliMean(logit) - 0.5) / 0.99))
  let n = 0
  for (let k = 0; k < paths.length; k++) {
    let previous = 0
    for (const [begin, end] of paths[k]) {
      let velocity = 0
      for (let v = 1; v < 128; v++) if (velLogits[n * 128 + v] > velLogits[n * 128 + velocity]) velocity = v
      const start = Math.max((begin + refine(ofRaw[n * 4])) * frameDur, previous)
      const stop = Math.max((end + refine(ofRaw[n * 4 + 1])) * frameDur, start + 1e-8)
      previous = stop
      const hasOnset = begin > 0 || ofRaw[n * 4 + 2] > 0
      const hasOffset = end < lastFrameIdx || ofRaw[n * 4 + 3] > 0
      events.push({ pitch: SYMBOLS[k], start, end: stop, velocity, hasOnset, hasOffset })
      if (hasOffset) lastEnd[k] = end
      n++
    }
  }
  events.sort(compareEvents)
  return { events, lastEnd }
}
