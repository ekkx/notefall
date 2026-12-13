/**
 * Synthetic room impulse response for the piano's ConvolverNode.
 *
 * Deterministic (seeded PRNG, no Math.random), so the realtime engine and the
 * offline export build the very same IR for the same settings. Pure maths on
 * Float32Arrays; `createReverbIr` only wraps them in an AudioBuffer.
 *
 * The IR is the WET part only: the direct sound travels the dry path (see
 * `listening.ts`). Its SHAPE comes from numbers measured once from a real
 * hall (`reverbProfile.ts`): per band (nine bands) the level over the first
 * 260 ms after the direct sound, relative to the direct sound's energy, and
 * the late decay time. Our controls only scale that shape:
 *
 * - Late field: noise split into nine bands (Linkwitz-Riley band-passes), each
 *   shaped by the measured level curve and then falling at the measured decay.
 *   The bands overlap, so their amplitudes are solved until the measurement's
 *   own (sharper) bands see the measured levels. The two lowest bands are
 *   partly room resonances (a seeded subset of the shoebox's modes) instead of
 *   noise, at the measured share, so the bass has the measured peaky spectrum. `decayTime` scales every band's decay
 *   by the same factor (the measured ratios between bands stay), `bassRatio`
 *   and `damping` adjust the bass / treble around the measured shape (1 and 0
 *   = exactly as measured), `size` stretches the early part of the curve in
 *   time. Two independent noise streams per band, mixed with a frequency-
 *   dependent coherence (bass more coherent between the ears than treble),
 *   give the stereo image.
 * - Early reflections: the image-source method for a shoebox room (source on
 *   the stage, two "ears" 18 cm apart at the listening position) gives the
 *   TIMING structure: every image arrives at its true time relative to the
 *   direct sound, each wall hit darkens it a little, and it differs between
 *   the ears. On top of them come the measured discrete arrivals (time, sign,
 *   three-band level, scaled with the room size): the cluster within 4 ms that
 *   fuses with the direct sound, the group ~10 ms behind that reads as a second
 *   copy when it is as strong as measured (default: -6 dB and slightly
 *   smeared; `earlyLevel` 0..2 takes it from none to the measured level), and
 *   three near 16 ms. The noise gives up the energy they carry. The images
 *   carry a fixed share of the measured early energy, per band
 *   (the band balance of the reflections is set from the measured curve at the
 *   measured seat; a seat nearer / further changes their level and timing the
 *   way geometry does); the noise carries the rest, so the early energy keeps
 *   the measured level and spectrum.
 *
 * LEVEL: the IR is calibrated against the direct sound at the measured seat
 * (`PROFILE_SEAT_METRES`, dry gain 1 in `listening.ts`): reverb amount 1 at
 * that seat reproduces the measured direct-to-reverberant ratio in every band.
 * Size, distance, width and early level do not change the late field's level
 * (the early level only moves energy between the arrivals and the noise); only
 * the amount and the decay time (longer = more energy) do. A small per-band
 * correction (`PROFILE_LATE_TRIM_DB`) makes the late energy equal the measured
 * one over 0.26-2 s.
 */
import {
  PROFILE_ARRIVALS,
  PROFILE_KNOTS_MS,
  PROFILE_LATE_TRIM_DB,
  PROFILE_LF_TRIM_DB,
  PROFILE_LEVEL_DB,
  PROFILE_MODAL_PER_100HZ,
  PROFILE_MODAL_SHARE,
  PROFILE_MID_T,
  PROFILE_SEAT_METRES,
  PROFILE_TAIL_T,
} from './reverbProfile'

export type ReverbParams = {
  /** Room scale: 1 = concert hall (24 x 18 x 11 m); 0.3 = a small room; 3 = a cathedral. Also stretches the early part of the level curve in time. */
  size: number
  /** RT60 in the mid frequencies, seconds (the measured band ratios are kept). */
  decayTime: number
  /** Bass decay as a multiple of the measured shape (1 = as measured). */
  bassRatio: number
  /** 0..1: extra treble decay on top of the measured shape (0 = as measured). */
  damping: number
  /** Level of the early reflections: 1 = the measured share. */
  earlyLevel: number
  /** Stereo spread of the whole IR: 1 = natural, 0 = mono, up to 2 = wider. */
  width: number
  /** Source-to-listener distance in metres (limited by the room's depth). */
  distance: number
}

const SPEED_OF_SOUND = 343
const MAX_IR_SECONDS = 12
/** Sample rate the profile's per-sample levels refer to. */
const PROFILE_RATE = 44100
/** Share of the measured early energy (3-50 ms) the image-source reflections carry. */
const ER_SHARE = 0.4
/** The reflections are full until this time and gone at `ER_END` (seconds). */
const ER_FULL = 0.04
const ER_END = 0.1
/** Upper limit of the image reflections' band gains (the fit at the default room size): they are never scaled above it. */
const IMAGE_SCALE_CAP = [0.88, 1.35, 1.14, 1.0, 0.95, 0.65, 0.55, 0.41, 0.2]
/** Where the measured level curve ends and the exponential decay takes over (seconds, before the size stretch). */
const JOIN_S = PROFILE_KNOTS_MS[PROFILE_KNOTS_MS.length - 1] / 1000

/** Seeded PRNG (mulberry32): same sequence everywhere. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Band edges (Hz) of the nine-band split and each band's representative
// frequency (geometric centre; the lowest / highest are open-ended).
const CROSSOVERS = [100, 200, 400, 800, 1600, 3200, 6400, 12800]
const BAND_CENTRES = [70, 141, 283, 566, 1131, 2263, 4525, 9051, 16000]
// Interaural coherence of the tail per band: bass nearly shared, treble apart.
const LF_TRIM = PROFILE_LF_TRIM_DB.map((d) => 10 ** (d / 20))
const BAND_COHERENCE = [0.55, 0.45, 0.3, 0.2, 0.12, 0.08, 0.05, 0.03, 0.02]

/**
 * Decay-time multiplier at `f` Hz for the two adjustments around the measured
 * shape: treble falls faster with `damping` (0 = as measured), the bass lasts
 * `bassRatio` times as long at ~180 Hz (1 = as measured).
 */
function decayMultiplier(f: number, damping: number, bassRatio: number): number {
  const bass = 1 + (bassRatio - 1) * Math.min(1.4, Math.max(0, Math.log2(500 / f) / 1.5))
  const n = Math.max(0, Math.log2(f / 1000))
  const treble = Math.exp(-damping * 0.14 * n * n)
  return bass * treble
}

/** Decay time (s) of each band for these settings. */
function bandDecays(T: number, damping: number, bassRatio: number): number[] {
  return PROFILE_TAIL_T.map(
    (t, k) => t * (T / PROFILE_MID_T) * decayMultiplier(BAND_CENTRES[k], damping, bassRatio),
  )
}

// Cached white noise (per stream) so a parameter change does not redraw it.
const noiseCache = new Map<string, Float32Array>()
function whiteNoise(stream: number, length: number): Float32Array {
  const key = String(stream)
  const have = noiseCache.get(key)
  if (have && have.length >= length) return have
  const out = new Float32Array(length)
  const rnd = mulberry32(0x9e3779b9 ^ (stream * 0x85ebca6b))
  for (let i = 0; i < length; i++) out[i] = rnd() * 2 - 1
  noiseCache.set(key, out)
  return out
}

/** Pole of a one-pole low-pass at `fc` for sample rate `sr`. */
const onePole = (fc: number, sr: number) => Math.exp((-2 * Math.PI * fc) / sr)

/** One biquad (RBJ low-pass / high-pass) over a signal. */
function biquad(x: Float32Array, type: 'lp' | 'hp', fc: number, q: number, sr: number): Float32Array {
  // An edge at or above Nyquist (the 12.8 kHz crossover at a 24 kHz or 16 kHz context, as on
  // Bluetooth hands-free) makes the filter unstable: the whole IR turned NaN. Keep it just below.
  const w0 = (2 * Math.PI * Math.min(fc, sr * 0.45)) / sr
  const cos = Math.cos(w0), alpha = Math.sin(w0) / (2 * q)
  const a0 = 1 + alpha
  const lp = type === 'lp'
  const b0 = (lp ? (1 - cos) / 2 : (1 + cos) / 2) / a0
  const b1 = (lp ? 1 - cos : -(1 + cos)) / a0
  const a1 = (-2 * cos) / a0, a2 = (1 - alpha) / a0
  const out = new Float32Array(x.length)
  let z1 = 0, z2 = 0
  for (let i = 0; i < x.length; i++) {
    const v = x[i]
    const o = b0 * v + z1
    z1 = b1 * v - a1 * o + z2
    z2 = b0 * v - a2 * o
    out[i] = o
  }
  return out
}

/** A Linkwitz-Riley (4th-order) edge: two Butterworth sections, -6 dB at `fc`. */
const lr4 = (x: Float32Array, type: 'lp' | 'hp', fc: number, sr: number) =>
  biquad(biquad(x, type, fc, Math.SQRT1_2, sr), type, fc, Math.SQRT1_2, sr)

/**
 * Split `x` into the nine bands: each is a band-pass with Linkwitz-Riley edges
 * at the crossovers (-6 dB there, 24 dB/octave beyond), so a band holds its own
 * octave and little else and can have its own decay and level.
 */
function splitBands(x: Float32Array, sr: number): Float32Array[] {
  const out: Float32Array[] = []
  for (let k = 0; k <= CROSSOVERS.length; k++) {
    let y = x
    if (k > 0) y = lr4(y, 'hp', CROSSOVERS[k - 1], sr)
    if (k < CROSSOVERS.length) y = lr4(y, 'lp', CROSSOVERS[k], sr)
    out.push(y)
  }
  return out
}

/** Energy of a unit impulse in each band (what the profile's levels are relative to). */
const bandEnergyCache = new Map<number, number[]>()
function bandEnergies(sr: number): number[] {
  const have = bandEnergyCache.get(sr)
  if (have) return have
  const imp = new Float32Array(8192)
  imp[0] = 1
  const e = splitBands(imp, sr).map((b) => b.reduce((acc, v) => acc + v * v, 0))
  bandEnergyCache.set(sr, e)
  return e
}

// The white-noise bands only depend on the sample rate and the length: kept
// for the next build (dragging the decay or the amount rebuilds often).
const noiseBandCache = new Map<number, { sr: number; bands: Float32Array[] }>()
function noiseBands(stream: number, length: number, sr: number): Float32Array[] {
  const have = noiseBandCache.get(stream)
  if (have && have.sr === sr && have.bands[0].length >= length) return have.bands
  const bands = splitBands(whiteNoise(stream, length), sr)
  noiseBandCache.set(stream, { sr, bands })
  return bands
}

// ---- amplitudes that reproduce the measured band levels --------------------------

/** In-place radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) { const tr = re[i]; re[i] = re[j]; re[j] = tr; const ti = im[i]; im[i] = im[j]; im[j] = ti }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    const wr = Math.cos(ang), wi = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = i + k + len / 2
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr
        re[b] = re[a] - xr; im[b] = im[a] - xi
        re[a] += xr; im[a] += xi
        const t = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = t
      }
    }
  }
}

/**
 * The bands overlap and the same noise goes through all of them, so the
 * spectrum at an instant is |sum_k a_k H_k(f)|^2, not a_k^2 per band. The
 * profile's levels are what the measurement's own (sharp, non-overlapping)
 * bands saw, so the amplitudes a_k are solved (Gauss-Newton) until the same
 * bands see the same levels in the synthesised signal.
 */
type BandModel = { H: [Float64Array, Float64Array][]; W: Float64Array[]; wSum: number[] }
const bandModelCache = new Map<number, BandModel>()
function bandModel(sr: number): BandModel {
  const have = bandModelCache.get(sr)
  if (have) return have
  const N = 8192, M = N / 2
  const imp = new Float32Array(N)
  imp[0] = 1
  const bands = splitBands(imp, sr)
  const H = bands.map((b) => {
    const re = new Float64Array(N), im = new Float64Array(N)
    for (let i = 0; i < N; i++) re[i] = b[i]
    fft(re, im)
    return [re.subarray(0, M), im.subarray(0, M)] as [Float64Array, Float64Array]
  })
  // The measurement's bands: 12th-order band-passes (zero-phase, so the response is applied twice in amplitude).
  const edges = [0, ...CROSSOVERS, Infinity]
  const W: Float64Array[] = []
  const wSum: number[] = []
  for (let b = 0; b <= CROSSOVERS.length; b++) {
    const w = new Float64Array(M)
    let sum = 0
    for (let m = 0; m < M; m++) {
      const f = ((m + 0.5) / M) * (sr / 2)
      let p: number
      if (b === 0) p = 1 / (1 + (f / CROSSOVERS[0]) ** 12)
      else if (b === CROSSOVERS.length) p = 1 / (1 + (CROSSOVERS[b - 1] / f) ** 12)
      else {
        const f0 = Math.sqrt(edges[b] * edges[b + 1]), bw = edges[b + 1] - edges[b]
        p = 1 / (1 + Math.abs((f / f0 - f0 / f) * (f0 / bw)) ** 12)
      }
      w[m] = p * p
      sum += w[m]
    }
    W.push(w)
    wSum.push(sum)
  }
  const v = { H, W, wSum }
  bandModelCache.set(sr, v)
  return v
}

/** Energy (per unit input energy) the measurement's band `b` sees from the signal sum_k a_k * band_k, relative to what an ideal flat impulse has there. */
function seenLevels(model: BandModel, a: number[]): number[] {
  const M = model.W[0].length
  const gr = new Float64Array(M), gi = new Float64Array(M)
  for (let k = 0; k < a.length; k++) {
    const hr = model.H[k][0], hi = model.H[k][1]
    for (let m = 0; m < M; m++) { gr[m] += a[k] * hr[m]; gi[m] += a[k] * hi[m] }
  }
  return model.W.map((w, b) => {
    let s = 0
    for (let m = 0; m < M; m++) s += w[m] * (gr[m] * gr[m] + gi[m] * gi[m])
    return s / model.wSum[b]
  })
}

/** Amplitudes a_k whose seen levels equal `target` (linear, per band): damped Gauss-Newton, signs allowed. */
function solveAmplitudes(model: BandModel, target: number[]): number[] {
  const n = target.length
  // start from the diagonal approximation
  const diag = model.H.map((h, k) => {
    let s = 0
    for (let m = 0; m < h[0].length; m++) s += model.W[k][m] * (h[0][m] * h[0][m] + h[1][m] * h[1][m])
    return s / model.wSum[k]
  })
  let a = target.map((t, k) => Math.sqrt(Math.max(t, 1e-30) / Math.max(diag[k], 1e-30)))
  const eps = 1e-3
  for (let it = 0; it < 14; it++) {
    const f0 = seenLevels(model, a)
    // residual in log domain (relative), Jacobian by finite differences (cheap: 9 evaluations)
    const r = f0.map((v, b) => Math.log((v + 1e-30) / (target[b] + 1e-30)))
    let worst = 0
    for (const x of r) worst = Math.max(worst, Math.abs(x))
    if (worst < 0.02) break
    const J: number[][] = Array.from({ length: n }, () => new Array(n).fill(0))
    for (let k = 0; k < n; k++) {
      const ap = a.slice()
      const d = Math.max(Math.abs(a[k]) * eps, 1e-9)
      ap[k] += d
      const fp = seenLevels(model, ap)
      for (let b = 0; b < n; b++) J[b][k] = (Math.log((fp[b] + 1e-30) / (target[b] + 1e-30)) - r[b]) / d
    }
    // solve (J^T J + lambda I) delta = -J^T r
    const A: number[][] = Array.from({ length: n }, () => new Array(n + 1).fill(0))
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) { let s = 0; for (let b = 0; b < n; b++) s += J[b][i] * J[b][j]; A[i][j] = s }
      A[i][i] += 1e-3 * (A[i][i] + 1e-12)
      let s = 0; for (let b = 0; b < n; b++) s -= J[b][i] * r[b]
      A[i][n] = s
    }
    for (let c = 0; c < n; c++) {
      let piv = c
      for (let rr = c + 1; rr < n; rr++) if (Math.abs(A[rr][c]) > Math.abs(A[piv][c])) piv = rr
      ;[A[c], A[piv]] = [A[piv], A[c]]
      for (let rr = c + 1; rr < n; rr++) {
        const f = A[rr][c] / (A[c][c] || 1e-30)
        for (let cc = c; cc <= n; cc++) A[rr][cc] -= f * A[c][cc]
      }
    }
    const delta = new Array(n).fill(0)
    for (let i = n - 1; i >= 0; i--) {
      let s = A[i][n]
      for (let j = i + 1; j < n; j++) s -= A[i][j] * delta[j]
      delta[i] = s / (A[i][i] || 1e-30)
    }
    // limit the step (a quarter of the amplitude's size per sign-safe iteration)
    a = a.map((v, k) => v + Math.max(-0.5 * Math.abs(v), Math.min(0.5 * Math.abs(v), delta[k])))
  }
  return a
}

// Amplitudes at the profile's knots (noise: amplitude of unit-variance-white-noise bands), solved once per sample rate.
const knotAmpCache = new Map<number, number[][]>()
function knotAmplitudes(sr: number): number[][] {
  const have = knotAmpCache.get(sr)
  if (have) return have
  const model = bandModel(sr)
  const rate2 = PROFILE_RATE / sr
  const out: number[][] = PROFILE_KNOTS_MS.map((_ms, j) => {
    // target seen level for white noise of variance 1/3 through the bank: (1/3) * |sum a H|^2 weighted -> R
    const target = PROFILE_LEVEL_DB.map((row) => 10 ** (row[j] / 10) * rate2 * 3)
    return solveAmplitudes(model, target)
  })
  knotAmpCache.set(sr, out)
  return out
}

/** Solved amplitude of band `k` at `u` seconds after the direct sound (linear between the knots). */
function ampAt(amps: number[][], k: number, u: number): number {
  const ms = u * 1000
  const knots = PROFILE_KNOTS_MS
  if (ms <= knots[0]) return amps[0][k]
  for (let i = 1; i < knots.length; i++) {
    if (ms <= knots[i]) {
      const f = (ms - knots[i - 1]) / (knots[i] - knots[i - 1])
      return amps[i - 1][k] + f * (amps[i][k] - amps[i - 1][k])
    }
  }
  return amps[knots.length - 1][k]
}

// ---- discrete early arrivals ------------------------------------------------

/** Band split of a unit impulse (the band "shapes" the arrivals are built from), and the same smeared by a short noise burst. */
const impulseCache = new Map<number, { plain: Float32Array[]; diffused: Float32Array[] }>()
function bandImpulses(sr: number): { plain: Float32Array[]; diffused: Float32Array[] } {
  const have = impulseCache.get(sr)
  if (have) return have
  const N = 4096
  const imp = new Float32Array(N)
  imp[0] = 1
  const plain = splitBands(imp, sr)
  // A seeded noise burst of ~5 ms (decaying over ~1.5 ms), unit energy.
  const nk = Math.ceil(sr * 0.005)
  const rnd = mulberry32(0x5bd1e995)
  const kern = new Float32Array(nk)
  let ke = 0
  for (let i = 0; i < nk; i++) {
    kern[i] = (rnd() * 2 - 1) * Math.exp(-i / (sr * 0.0015))
    ke += kern[i] * kern[i]
  }
  for (let i = 0; i < nk; i++) kern[i] /= Math.sqrt(ke)
  const diffused = plain.map((b) => {
    const out = new Float32Array(N)
    for (let i = 0; i < N; i++) {
      if (b[i] === 0) continue
      const lim = Math.min(nk, N - i)
      for (let j = 0; j < lim; j++) out[i + j] += b[i] * kern[j]
    }
    return out
  })
  const v = { plain, diffused }
  impulseCache.set(sr, v)
  return v
}

/** Coarse band group (0 = below 800 Hz, 1 = 0.8-3.2 kHz, 2 = above) of each of the nine bands. */
const COARSE = [0, 0, 0, 0, 1, 1, 2, 2, 2]

type ArrivalGains = { cluster: number; doubling: number; extra: number; diffuse: number }

/** Gains of the arrival groups for an `earlyLevel` (1 = the default, restrained; 2 = the measured level of the doubling group). */
function arrivalGains(earlyLevel: number): ArrivalGains {
  return {
    cluster: Math.min(1, 2 * earlyLevel),
    doubling: 0.5 * earlyLevel,
    extra: Math.min(1, 2 * earlyLevel),
    // Share of the doubling group's energy that is smeared into a short burst (0 at the measured level).
    diffuse: 0.6 * Math.min(1, Math.max(0, 1 - earlyLevel / 2)),
  }
}

const arrivalAmpCache = new Map<string, number[]>()
/** Band amplitudes of one arrival so the measurement's bands see its measured energy (levels are per coarse group). */
function arrivalAmplitudes(model: BandModel, sr: number, a: (typeof PROFILE_ARRIVALS)[number]): number[] {
  const key = `${sr}|${a.ms}`
  const have = arrivalAmpCache.get(key)
  if (have) return have
  const target = COARSE.map((c) => 10 ** (a.levelDb[c] / 10) * (PROFILE_RATE / sr))
  const r = solveAmplitudes(model, target)
  arrivalAmpCache.set(key, r)
  return r
}

/**
 * The arrivals as a signal (same in both channels) and, per band, the share
 * of the measured early energy they carry at each sample (the noise gives up
 * that much, so the early energy stays what was measured).
 */
function arrivalSignal(
  sr: number,
  size: number,
  earlyLevel: number,
  nEarly: number,
  rate: number,
): { signal: Float32Array; power: Float32Array[] } {
  const { plain, diffused } = bandImpulses(sr)
  const g = arrivalGains(earlyLevel)
  const signal = new Float32Array(nEarly)
  const power = plain.map(() => new Float32Array(nEarly))
  const kw = Math.max(8, Math.floor(0.004 * size * sr)) | 1
  const kernel = new Float32Array(kw)
  let ks = 0
  for (let i = 0; i < kw; i++) {
    kernel[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / kw)
    ks += kernel[i]
  }
  for (let i = 0; i < kw; i++) kernel[i] /= ks
  const model = bandModel(sr)
  for (const a of PROFILE_ARRIVALS) {
    const gains = arrivalAmplitudes(model, sr, a)
    const gain = a.group === 'cluster' ? g.cluster : a.group === 'doubling' ? g.doubling : g.extra
    if (gain <= 0) continue
    const d = a.group === 'doubling' ? g.diffuse : 0
    const pos = Math.round(((a.ms * size) / 1000) * sr)
    for (let b = 0; b < plain.length; b++) {
      const amp = a.sign * gain * gains[b] * LF_TRIM[b]
      if (amp === 0) continue
      const pb = plain[b], db = diffused[b]
      const aSharp = amp * Math.sqrt(1 - d), aDiff = amp * Math.sqrt(d)
      for (let i = 0; i < pb.length && pos + i < nEarly; i++) signal[pos + i] += aSharp * pb[i] + aDiff * db[i]
      // power the arrival takes from the diffuse field, per sample around it
      const e = gain * gain * 10 ** (a.levelDb[COARSE[b]] / 10) * rate * rate
      const pw = power[b]
      for (let i = 0; i < kw; i++) {
        const idx = pos - (kw >> 1) + i
        if (idx >= 0 && idx < nEarly) pw[idx] += e * kernel[i]
      }
    }
  }
  return { signal, power }
}

// ---- low-frequency resonances -----------------------------------------------

const MODE_BANDS: [number, number][] = [[20, 100], [100, 200]]
const modalCache = new Map<string, Float32Array>()

/** Frequencies of the shoebox room's modes in a band (axial, tangential and oblique), for a room scaled by `size`. */
function roomModes(size: number, lo: number, hi: number): number[] {
  const dims = [24 * size, 18 * size, 11 * size]
  const out: number[] = []
  const nMax = dims.map((l) => Math.ceil((2 * hi * l) / SPEED_OF_SOUND))
  for (let nx = 0; nx <= nMax[0]; nx++)
    for (let ny = 0; ny <= nMax[1]; ny++)
      for (let nz = 0; nz <= nMax[2]; nz++) {
        if (nx + ny + nz === 0) continue
        const f = (SPEED_OF_SOUND / 2) * Math.sqrt((nx / dims[0]) ** 2 + (ny / dims[1]) ** 2 + (nz / dims[2]) ** 2)
        if (f >= lo && f < hi) out.push(f)
      }
  return out.sort((x, y) => x - y)
}

/** Noise of low band `k` with the measured share of its power replaced by room resonances. */
function withModes(noise: Float32Array, k: number, stream: number, size: number, length: number, sr: number, variance: number): Float32Array {
  const m = PROFILE_MODAL_SHARE[k]
  const modes = modalBand(k, stream, size, length, sr, variance)
  const out = new Float32Array(length)
  const a = Math.sqrt(1 - m), b = Math.sqrt(m)
  for (let i = 0; i < length; i++) out[i] = a * noise[i] + b * modes[i]
  return out
}

/**
 * A stationary sum of resonances for low band `k` (a seeded subset of the
 * room's modes at the measured density), scaled to the variance white noise
 * has in that band (`variance`), so it replaces the band's noise.
 */
function modalBand(k: number, stream: number, size: number, length: number, sr: number, variance: number): Float32Array {
  const key = `${k}|${stream}|${size}|${length}|${sr}`
  const have = modalCache.get(key)
  if (have) return have
  const [lo, hi] = MODE_BANDS[k]
  const modes = roomModes(size, lo, hi)
  const want = Math.min(modes.length, Math.max(2, Math.round((PROFILE_MODAL_PER_100HZ[k] * (hi - lo)) / 100)))
  // Which modes: seeded and the same for both streams (the modes are the room's); amplitudes and phases differ per stream.
  const pick = mulberry32(0x3c6ef372 + k)
  const chosen: number[] = []
  const pool = modes.slice()
  for (let i = 0; i < want && pool.length; i++) chosen.push(pool.splice(Math.floor(pick() * pool.length), 1)[0])
  const rnd = mulberry32(0xa54ff53a + stream * 977 + k * 31)
  const out = new Float32Array(length)
  let power = 0
  for (const f of chosen) {
    const amp = Math.sqrt(-2 * Math.log(1 - rnd() * 0.999)) // Rayleigh
    const ph = rnd() * 2 * Math.PI
    power += (amp * amp) / 2
    const w = (2 * Math.PI * f) / sr
    const c2 = 2 * Math.cos(w)
    let s1 = Math.sin(ph - w), s2 = Math.sin(ph - 2 * w)
    for (let i = 0; i < length; i++) {
      const s0 = c2 * s1 - s2
      out[i] += amp * s0
      s2 = s1
      s1 = s0
    }
  }
  const scale = power > 0 ? Math.sqrt(variance / power) : 0
  for (let i = 0; i < length; i++) out[i] *= scale
  if (modalCache.size >= 8) modalCache.clear()
  modalCache.set(key, out)
  return out
}

type Image = { t: number; amp: number; bounces: number }

/**
 * Image sources of one ear, direct sound excluded; delays relative to it.
 * Amplitudes are absolute: the direct sound at the measured seat is 1, so an
 * image's level is its wall losses times the measured seat's distance over its
 * path length (a seat nearer than that hears the reflections louder).
 */
function earlyImages(
  room: [number, number, number],
  src: [number, number, number],
  ear: [number, number, number],
  maxSeconds: number,
): Image[] {
  const beta = [
    [0.88, 0.88], // x walls (front / back)
    [0.9, 0.9], // y walls (sides)
    [0.8, 0.85], // z: stage floor, ceiling
  ]
  const direct = Math.hypot(src[0] - ear[0], src[1] - ear[1], src[2] - ear[2])
  const rMax = direct + SPEED_OF_SOUND * maxSeconds
  const out: Image[] = []
  const nMax = room.map((l) => Math.ceil(rMax / (2 * l)) + 1)
  for (let nx = -nMax[0]; nx <= nMax[0]; nx++)
    for (let qx = 0; qx < 2; qx++) {
      const x = (1 - 2 * qx) * src[0] + 2 * nx * room[0]
      const bx0 = Math.abs(nx - qx), bx1 = Math.abs(nx)
      const dx = x - ear[0]
      if (Math.abs(dx) > rMax) continue
      for (let ny = -nMax[1]; ny <= nMax[1]; ny++)
        for (let qy = 0; qy < 2; qy++) {
          const y = (1 - 2 * qy) * src[1] + 2 * ny * room[1]
          const by0 = Math.abs(ny - qy), by1 = Math.abs(ny)
          const dy = y - ear[1]
          if (dx * dx + dy * dy > rMax * rMax) continue
          for (let nz = -nMax[2]; nz <= nMax[2]; nz++)
            for (let qz = 0; qz < 2; qz++) {
              const z = (1 - 2 * qz) * src[2] + 2 * nz * room[2]
              const bz0 = Math.abs(nz - qz), bz1 = Math.abs(nz)
              const dz = z - ear[2]
              const r = Math.hypot(dx, dy, dz)
              if (r > rMax || r < 0.5) continue
              const bounces = bx0 + bx1 + by0 + by1 + bz0 + bz1
              if (bounces === 0) continue // the direct sound
              const refl =
                beta[0][0] ** bx0 * beta[0][1] ** bx1 *
                beta[1][0] ** by0 * beta[1][1] ** by1 *
                beta[2][0] ** bz0 * beta[2][1] ** bz1
              out.push({ t: (r - direct) / SPEED_OF_SOUND, amp: (refl * PROFILE_SEAT_METRES) / r, bounces })
            }
        }
    }
  return out
}

/** The two ears' reflection signals (full band, windowed) for a listener `dist` metres from the source in this room. */
function earlyReflections(sr: number, room: [number, number, number], dist: number): Float32Array[] {
  const srcX = Math.max(1.2, 0.12 * room[0])
  const d = Math.max(1, Math.min(dist, room[0] - srcX - 0.8))
  const src: [number, number, number] = [srcX, 0.5 * room[1], 1.2]
  const earMid: [number, number, number] = [srcX + d, 0.55 * room[1], 1.7]
  const out: Float32Array[] = []
  const nSamp = Math.ceil(sr * ER_END) + 4
  for (const side of [-1, 1]) {
    const ear: [number, number, number] = [earMid[0], earMid[1] + side * 0.09, earMid[2]]
    const images = earlyImages(room, src, ear, ER_END)
    const buckets: Float32Array[] = []
    for (const im of images) {
      // The first ~2.5 ms (the stage-floor reflection) are part of the measured level curve, not separate images.
      if (im.t < 0.0025) continue
      const b = Math.min(im.bounces, 8)
      const buf = (buckets[b] ??= new Float32Array(nSamp))
      const pos = im.t * sr
      const i0 = Math.floor(pos)
      const f = pos - i0
      if (i0 + 1 < nSamp) {
        buf[i0] += im.amp * (1 - f)
        buf[i0 + 1] += im.amp * f
      }
    }
    // Each wall hit darkens a reflection: b one-pole low-passes in series.
    const a = onePole(7000, sr)
    const sum = new Float32Array(nSamp)
    buckets.forEach((buf, b) => {
      if (!buf) return
      for (let pass = 0; pass < b; pass++) {
        let y = 0
        for (let i = 0; i < nSamp; i++) {
          y = a * y + (1 - a) * buf[i]
          buf[i] = y
        }
      }
      for (let i = 0; i < nSamp; i++) sum[i] += buf[i]
    })
    // Full until ER_FULL, gone at ER_END.
    for (let i = 0; i < nSamp; i++) {
      const sec = i / sr
      sum[i] *= sec <= ER_FULL ? 1 : sec >= ER_END ? 0 : Math.cos((0.5 * Math.PI * (sec - ER_FULL)) / (ER_END - ER_FULL)) ** 2
    }
    out.push(sum)
  }
  return out
}

/** Measured level (dB) of band `k` at `u` seconds after the direct sound, linear in dB between the knots. */
function profileDb(k: number, u: number): number {
  const ms = u * 1000
  const knots = PROFILE_KNOTS_MS
  const row = PROFILE_LEVEL_DB[k]
  if (ms <= knots[0]) return row[0]
  for (let i = 1; i < knots.length; i++) {
    if (ms <= knots[i]) {
      const f = (ms - knots[i - 1]) / (knots[i] - knots[i - 1])
      return row[i - 1] + f * (row[i] - row[i - 1])
    }
  }
  return row[row.length - 1]
}

// Calibration of the reflections' band balance, per room size (the reflections
// of the measured seat's geometry, scaled so their per-band energy over
// 3-50 ms is `ER_SHARE` of the measured one).
const erScaleCache = new Map<string, number[]>()
function erBandScales(sr: number, size: number, room: [number, number, number], energies: number[]): number[] {
  const key = `${sr}|${size}`
  const have = erScaleCache.get(key)
  if (have) return have
  const er = earlyReflections(sr, room, PROFILE_SEAT_METRES)
  const a = Math.floor(sr * 0.003), b = Math.floor(sr * 0.05)
  const bands = er.map((x) => splitBands(x, sr))
  const rate = Math.sqrt(PROFILE_RATE / sr)
  const scales: number[] = []
  for (let k = 0; k < CROSSOVERS.length + 1; k++) {
    // Reflection energy (mean of the two ears) in this band, relative to a unit impulse's energy there.
    let eEr = 0
    for (const ch of bands) for (let i = a; i < b; i++) eEr += ch[k][i] * ch[k][i]
    eEr = eEr / bands.length / energies[k]
    // Measured energy over the same window (sum of the per-sample power ratio).
    let eMeas = 0
    for (let i = a; i < b; i++) eMeas += 10 ** (profileDb(k, (i / sr) / size) / 10) * rate * rate
    scales.push(eEr > 0 ? Math.sqrt((ER_SHARE * eMeas) / eEr) : 0)
  }
  erScaleCache.set(key, scales)
  return scales
}

/** Length (seconds) of the IR for these settings. */
export function reverbIrSeconds(decayTime: number, bassRatio: number, damping = 0): number {
  const T = Math.max(0.1, Math.min(10, decayTime))
  const longest = Math.max(...bandDecays(T, damping, Math.max(1, bassRatio)))
  return Math.min(MAX_IR_SECONDS, longest * 1.1 + 0.2)
}

/** Build the stereo IR as two Float32Arrays. */
export function generateReverbIr(sampleRate: number, params: ReverbParams): [Float32Array, Float32Array] {
  const { left, right } = generateReverbIrDetailed(sampleRate, params)
  return [left, right]
}

/**
 * Share of the input power each of the nine bands carries for piano (mostly
 * bass and low mids), against the share white noise would put there. The IR
 * has a profile-shaped spectrum, so a signal concentrated in the low bands
 * comes out of the reverb at a different level than white noise would; this is
 * what the loudness trim needs to know.
 */
const PIANO_BAND_SHARE = [0.12, 0.3, 0.28, 0.17, 0.08, 0.035, 0.01, 0.004, 0.001]
const BAND_EDGES = [20, ...CROSSOVERS, 24000]

export type ReverbIr = {
  left: Float32Array
  right: Float32Array
  /** Energy per channel the IR adds to a piano-like signal of unit power. */
  pianoEnergy: number
}

export function generateReverbIrDetailed(sampleRate: number, params: ReverbParams): ReverbIr {
  const size = Math.max(0.2, Math.min(4, params.size))
  const T = Math.max(0.1, Math.min(10, params.decayTime))
  const bassRatio = Math.max(1, Math.min(2.5, params.bassRatio))
  const damping = Math.max(0, Math.min(0.99, params.damping))
  const earlyLevel = Math.max(0, Math.min(3, params.earlyLevel))
  const width = Math.max(0, Math.min(2, params.width))
  const sr = sampleRate
  const nBands = CROSSOVERS.length + 1
  const rate = Math.sqrt(PROFILE_RATE / sr)

  const length = Math.ceil(sr * reverbIrSeconds(T, bassRatio, damping))
  const energies = bandEnergies(sr)
  const decays = bandDecays(T, damping, bassRatio)

  // ---- early reflections: timing structure, band balance from the profile ---
  const room: [number, number, number] = [24 * size, 18 * size, 11 * size]
  const erFull = earlyReflections(sr, room, params.distance)
  // The reflections' band balance is fitted so they carry ER_SHARE of the measured early energy, but never LOUDER than
  // the fit at the default room: in a bigger room the images are sparse, and fitting the same energy onto a few of
  // them multiplied their level by hundreds (the bass exploded at the largest size). Where they carry less, the noise
  // gives up less (the share is computed from the images actually present below).
  const scales = erBandScales(sr, size, room, energies).map((v, k) => Math.min(v, IMAGE_SCALE_CAP[k]))
  const erPow: Float32Array[] = Array.from({ length: nBands }, () => new Float32Array(erFull[0].length))
  const er: Float32Array[] = erFull.map((x) => {
    const bands = splitBands(x, sr)
    const sum = new Float32Array(x.length)
    for (let k = 0; k < nBands; k++) {
      const g = scales[k] * earlyLevel
      const bk = bands[k]
      const pw = erPow[k]
      for (let i = 0; i < sum.length; i++) {
        const v = bk[i] * g
        sum[i] += v * LF_TRIM[k]
        pw[i] += (v * v) / (2 * energies[k])
      }
    }
    return sum
  })
  // Power per sample the images take from the diffuse field (smoothed over ~4 ms).
  {
    const box = Math.max(8, Math.floor(0.004 * sr)) | 1
    for (let k = 0; k < nBands; k++) {
      const pw = erPow[k], tmp = new Float32Array(pw.length)
      let acc = 0
      for (let i = 0; i < pw.length; i++) {
        acc += pw[i]
        if (i >= box) acc -= pw[i - box]
        tmp[Math.max(0, i - (box >> 1))] = acc / box
      }
      erPow[k] = tmp
    }
  }

  // ---- late field: noise shaped by the measured level curve and decay ------
  const bandOut = [noiseBands(1, length, sr), noiseBands(2, length, sr)]
  const knotAmps = knotAmplitudes(sr)
  // Stretching the early curve in time with the room size carries more energy (about size^0.7); this takes it back, so a
  // bigger room changes the timing, not the level or the balance of the reverb.
  const sizeComp = Math.pow(size, -0.32)
  const nEarly = Math.min(length, Math.ceil(sr * (0.0175 * size + 0.12)))
  const arrivals = arrivalSignal(sr, size, earlyLevel, nEarly, rate)
  const tail: Float32Array[] = [new Float32Array(length), new Float32Array(length)]
  const bandEnergy = new Array<number>(nBands).fill(0)
  const joinT = JOIN_S * size
  for (let k = 0; k < nBands; k++) {
    const c = BAND_COHERENCE[k]
    const cs = Math.sqrt(1 - c * c)
    const tRef = PROFILE_TAIL_T[k], tNew = decays[k]
    // Extra decay of the new setting over the measured one (amplitude, per second).
    const dAmp = 6.908 * (1 / tNew - 1 / tRef)
    const joinAmp = ampAt(knotAmps, k, JOIN_S) * Math.exp(-dAmp * joinT) * sizeComp * LF_TRIM[k]
    const dec = Math.exp(-6.908 / (tNew * sr))
    // In the two lowest bands part of the noise is resonances of the room (same total power).
    const A = k < MODE_BANDS.length ? withModes(bandOut[0][k], k, 1, size, length, sr, energies[k] / 3) : bandOut[0][k]
    const B = k < MODE_BANDS.length ? withModes(bandOut[1][k], k, 2, size, length, sr, energies[k] / 3) : bandOut[1][k]
    const L = tail[0], R = tail[1]
    const trimLin = 10 ** (PROFILE_LATE_TRIM_DB[k] / 20)
    const arrP = arrivals.power[k]
    let eBand = 0
    let env = 0
    let inTail = false
    for (let i = 0; i < length; i++) {
      const sec = i / sr
      let amp: number
      if (sec < joinT) {
        // Measured curve (stretched with the room size), the new decay on top.
        amp = ampAt(knotAmps, k, sec / size) * Math.exp(-dAmp * sec) * sizeComp * LF_TRIM[k]
        // Onset: from 1.5 ms to 2.5 ms (scaled) the late field fades in.
        const on = Math.min(1, Math.max(0, (sec - 0.0015 * size) / (0.001 * size)))
        amp *= on * on * (3 - 2 * on)
      } else {
        if (!inTail) { env = joinAmp; inTail = true } else env *= dec
        amp = env
      }
      // The late tail's own correction (none before ~80 ms).
      const lt = (sec / size - 0.08) / (JOIN_S - 0.08)
      if (lt > 0) { const u = Math.min(1, lt); amp *= 1 + (trimLin - 1) * u * u * (3 - 2 * u) }
      // The noise carries what the reflections and the arrivals do not.
      if (sec < ER_END || i < nEarly) {
        let share = 0
        if (i < erPow[k].length) share += erPow[k][i] / (10 ** (profileDb(k, sec / size) / 10) * rate * rate)
        if (i < nEarly && arrP[i] > 0) share += arrP[i] / (10 ** (profileDb(k, sec / size) / 10) * rate * rate)
        amp *= Math.sqrt(Math.max(0.15, 1 - share))
      }
      const lv = amp * A[i], rv = amp * (c * A[i] + cs * B[i])
      L[i] += lv
      R[i] += rv
      eBand += lv * lv + rv * rv
    }
    bandEnergy[k] = eBand / 2
  }

  // ---- sum, release, stereo width --------------------------------------------
  const out: [Float32Array, Float32Array] = [new Float32Array(length), new Float32Array(length)]
  const tailFadeN = Math.min(Math.floor(sr * 0.25), length)
  for (let ch = 0; ch < 2; ch++) {
    const o = out[ch], e = er[ch], t = tail[ch]
    for (let i = 0; i < length; i++) {
      let tg = 1
      if (i > length - tailFadeN) tg = Math.cos((0.5 * Math.PI * (i - (length - tailFadeN))) / tailFadeN) ** 2
      o[i] = t[i] * tg + (i < e.length ? e[i] : 0) + (i < nEarly ? arrivals.signal[i] : 0)
    }
  }
  if (Math.abs(width - 1) > 1e-3) {
    const [L, R] = out
    let p0 = 0, p1 = 0
    for (let i = 0; i < length; i++) {
      const m = (L[i] + R[i]) * Math.SQRT1_2, sd = (L[i] - R[i]) * Math.SQRT1_2
      p0 += m * m + sd * sd
      const s2 = sd * width
      p1 += m * m + s2 * s2
      L[i] = (m + s2) * Math.SQRT1_2
      R[i] = (m - s2) * Math.SQRT1_2
    }
    const k = p1 > 0 ? Math.sqrt(p0 / p1) : 1
    for (let i = 0; i < length; i++) { L[i] *= k; R[i] *= k }
  }
  let pianoEnergy = 0
  for (let k = 0; k < nBands; k++) {
    const bw = (BAND_EDGES[k + 1] - BAND_EDGES[k]) / 24000
    pianoEnergy += bandEnergy[k] * (PIANO_BAND_SHARE[k] / bw)
  }
  return { left: out[0], right: out[1], pianoEnergy }
}

/** IR as an AudioBuffer for a ConvolverNode (works for offline contexts too). */
export function createReverbIr(
  ctx: BaseAudioContext,
  params: ReverbParams,
): { buffer: AudioBuffer; pianoEnergy: number } {
  const { left, right, pianoEnergy } = generateReverbIrDetailed(ctx.sampleRate, params)
  const buffer = ctx.createBuffer(2, left.length, ctx.sampleRate)
  buffer.copyToChannel(left as Float32Array<ArrayBuffer>, 0)
  buffer.copyToChannel(right as Float32Array<ArrayBuffer>, 1)
  return { buffer, pianoEnergy }
}
