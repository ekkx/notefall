// Mel front end: one segment of 44.1 kHz audio -> the model's `featuresBatch` [1, T, 229, 6], as
// transkun's makeFrame + processFramesBatch + MelSpectrum compute it. Gain normalisation is over all frames of the
// segment (all channels); each frame is multiplied by six windows, transformed (rfft, "ortho"), and the channels'
// power spectra are averaged before the mel filterbank and the log.
import { EPS, F_MAX, F_MIN, FS, HOP, N_MELS, N_WINDOWS, WINDOW } from './consts'

const N_BINS = WINDOW / 2 + 1

/** [center, sigma] of the checkpoint's five learned Gaussian windows (both as a share of the window length). */
const GAUSSIANS: readonly (readonly [number, number])[] = [
  [0.3427625254, 0.236730493707],
  [0.446380167897, 0.307658952835],
  [0.492102330539, 0.651332166659],
  [0.582854525152, 0.336031316509],
  [0.720033592715, 0.229250590115],
]

/** The six analysis windows: a periodic Hann, then the learned Gaussians. */
export function makeWindows(): Float64Array[] {
  const hann = Float64Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW))
  const rest = GAUSSIANS.map(([c, s]) => Float64Array.from({ length: WINDOW }, (_, i) => Math.exp(-0.5 * ((i - WINDOW * c) / ((s * WINDOW) / 2)) ** 2)))
  return [hann, ...rest]
}

/** One triangular filter: weights over the rfft bins from `start` on. */
export type MelFilter = { start: number; weights: Float64Array }

/** torchaudio `melscale_fbanks` with its defaults (HTK mel scale, no area normalisation). */
export function makeMelFilters(): MelFilter[] {
  const hzToMel = (f: number) => 2595 * Math.log10(1 + f / 700)
  const melToHz = (m: number) => 700 * (10 ** (m / 2595) - 1)
  const lo = hzToMel(F_MIN)
  const hi = hzToMel(F_MAX)
  const points = Array.from({ length: N_MELS + 2 }, (_, i) => melToHz(lo + ((hi - lo) * i) / (N_MELS + 1)))
  const binHz = FS / 2 / (N_BINS - 1)
  return Array.from({ length: N_MELS }, (_, m) => {
    const [a, b, c] = [points[m], points[m + 1], points[m + 2]]
    let start = -1
    const weights: number[] = []
    for (let k = 0; k < N_BINS; k++) {
      const f = k * binHz
      const w = Math.min((f - a) / (b - a), (c - f) / (c - b))
      if (w > 0) {
        if (start < 0) start = k
        weights.push(w)
      } else if (start >= 0) break
    }
    return { start: Math.max(0, start), weights: Float64Array.from(weights) }
  })
}

// Radix-2 complex FFT of size WINDOW / 2, used to transform WINDOW real samples.
const M = WINDOW / 2
const BITREV = (() => {
  const bits = Math.log2(M)
  return Uint16Array.from({ length: M }, (_, i) => {
    let r = 0
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
    return r
  })
})()
const TW_RE = Float64Array.from({ length: M / 2 }, (_, i) => Math.cos((-2 * Math.PI * i) / M))
const TW_IM = Float64Array.from({ length: M / 2 }, (_, i) => Math.sin((-2 * Math.PI * i) / M))
const SPLIT_RE = Float64Array.from({ length: M + 1 }, (_, i) => Math.cos((-2 * Math.PI * i) / WINDOW))
const SPLIT_IM = Float64Array.from({ length: M + 1 }, (_, i) => Math.sin((-2 * Math.PI * i) / WINDOW))

/** `|rfft(x)|^2 / WINDOW` (the "ortho" norm) of a real `x` of length WINDOW, for bins `0..nBins-1`, added to `out`. */
export function addPowerSpectrum(x: Float64Array, out: Float64Array, nBins: number, re = new Float64Array(M), im = new Float64Array(M)): void {
  for (let i = 0; i < M; i++) {
    const j = BITREV[i]
    re[j] = x[2 * i]
    im[j] = x[2 * i + 1]
  }
  for (let size = 2; size <= M; size <<= 1) {
    const half = size >> 1
    const step = M / size
    for (let start = 0; start < M; start += size) {
      for (let k = 0, t = 0; k < half; k++, t += step) {
        const a = start + k
        const b = a + half
        const wr = TW_RE[t]
        const wi = TW_IM[t]
        const br = re[b] * wr - im[b] * wi
        const bi = re[b] * wi + im[b] * wr
        re[b] = re[a] - br
        im[b] = im[a] - bi
        re[a] += br
        im[a] += bi
      }
    }
  }
  for (let k = 0; k < nBins; k++) {
    const i = k === M ? 0 : k
    const j = k === 0 ? 0 : M - k
    const er = 0.5 * (re[i] + re[j])
    const ei = 0.5 * (im[i] - im[j])
    const or = 0.5 * (im[i] + im[j])
    const oi = -0.5 * (re[i] - re[j])
    const xr = er + SPLIT_RE[k] * or - SPLIT_IM[k] * oi
    const xi = ei + SPLIT_RE[k] * oi + SPLIT_IM[k] * or
    out[k] += (xr * xr + xi * xi) / WINDOW
  }
}

/** Number of frames of a segment of `samples` samples (half a window of zeros is added on the left). */
export const frameCount = (samples: number) => Math.ceil(samples / HOP) + 1

export type Frontend = {
  /** `segment`: one Float32Array per channel, all of the same length. Returns [T, 229, 6], row-major. */
  features(segment: Float32Array[]): { data: Float32Array; frames: number }
}

export function createFrontend(): Frontend {
  const windows = makeWindows()
  const filters = makeMelFilters()
  const nBins = Math.max(...filters.map((f) => f.start + f.weights.length))
  const frame = new Float64Array(WINDOW)
  const windowed = new Float64Array(WINDOW)
  const power = new Float64Array(nBins)
  const re = new Float64Array(M)
  const im = new Float64Array(M)
  const logEps = Math.log(EPS)

  return {
    features(segment) {
      const channels = segment.length
      const samples = segment[0].length
      const frames = frameCount(samples)
      // Sample s of the segment sits at position s + WINDOW / 2 of the padded signal.
      const bounds = (t: number) => {
        const origin = t * HOP - WINDOW / 2
        return { origin, from: Math.max(0, -origin), to: Math.min(WINDOW, samples - origin) }
      }
      // Mean and unbiased standard deviation over every element of every frame (padding included).
      const count = channels * frames * WINDOW
      let sum = 0
      let squares = 0
      for (const x of segment) {
        for (let t = 0; t < frames; t++) {
          const { origin, from, to } = bounds(t)
          for (let i = from; i < to; i++) {
            const v = x[origin + i]
            sum += v
            squares += v * v
          }
        }
      }
      const mean = sum / count
      const std = Math.sqrt(Math.max(0, squares - sum * mean) / (count - 1))
      const gain = 1 / (std + 1e-8)

      const data = new Float32Array(frames * N_MELS * N_WINDOWS)
      for (let t = 0; t < frames; t++) {
        const { origin, from, to } = bounds(t)
        for (let w = 0; w < N_WINDOWS; w++) {
          power.fill(0)
          const win = windows[w]
          for (let c = 0; c < channels; c++) {
            const x = segment[c]
            frame.fill(-mean * gain)
            for (let i = from; i < to; i++) frame[i] = (x[origin + i] - mean) * gain
            for (let i = 0; i < WINDOW; i++) windowed[i] = frame[i] * win[i]
            addPowerSpectrum(windowed, power, nBins, re, im)
          }
          for (let m = 0; m < N_MELS; m++) {
            const { start, weights } = filters[m]
            let e = 0
            for (let k = 0; k < weights.length; k++) e += weights[k] * power[start + k]
            data[(t * N_MELS + m) * N_WINDOWS + w] = (Math.log(e / channels + EPS) - logEps) / -logEps
          }
        }
      }
      return { data, frames }
    },
  }
}
