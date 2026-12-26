// Windowed-sinc resampling, the same in every browser, usable piece by piece.
const ZEROS = 32
const KAISER_BETA = 9.5
/** The pass band's edge as a share of the lower Nyquist frequency. */
const ROLLOFF = 0.95

function besselI0(x: number): number {
  let sum = 1
  let term = 1
  for (let k = 1; term > sum * 1e-12; k++) {
    term *= (x / (2 * k)) ** 2
    sum += term
  }
  return sum
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)

/** One channel. `push` returns the output that is complete so far, `end` the rest (the input counts as silent outside). */
export function createResampler(from: number, to: number) {
  const g = gcd(from, to)
  const up = to / g
  const down = from / g
  const cutoff = ROLLOFF * Math.min(1, to / from)
  const half = Math.ceil(ZEROS / cutoff)
  const taps = 2 * half
  // One filter per phase of the output position between two input samples.
  const bank = new Float64Array(from === to ? 0 : up * taps)
  const norm = besselI0(KAISER_BETA)
  for (let p = 0; p * taps < bank.length; p++) {
    for (let j = 0; j < taps; j++) {
      const d = j - half + 1 - p / up // input sample minus output position
      const r = d / half
      if (Math.abs(r) >= 1) continue
      const s = Math.PI * cutoff * d
      bank[p * taps + j] = cutoff * (d === 0 ? 1 : Math.sin(s) / s) * (besselI0(KAISER_BETA * Math.sqrt(1 - r * r)) / norm)
    }
  }

  let kept = new Float32Array(0) // input still needed, the first sample of it at index `keptAt`
  let keptAt = 0
  let n = 0 // the next output sample

  /** Output samples up to `total` whose filter lies wholly before input index `available`. */
  function run(available: number, total: number): Float32Array {
    // Output n reads the input from floor(n * down / up) - half + 1 to floor(n * down / up) + half.
    const last = Math.min(total, Math.max(0, Math.ceil(((available - half) * up) / down)))
    const out = new Float32Array(Math.max(0, last - n))
    for (let o = 0; o < out.length; o++, n++) {
      const pos = n * down
      const i = Math.floor(pos / up)
      const offset = (pos - i * up) * taps
      const first = i - half + 1 - keptAt
      let v = 0
      for (let j = Math.max(0, -first), stop = Math.min(taps, kept.length - first); j < stop; j++) v += kept[first + j] * bank[offset + j]
      out[o] = v
    }
    return out
  }

  return {
    push(x: Float32Array): Float32Array {
      if (from === to) return x.slice()
      const drop = Math.max(0, Math.min(kept.length, Math.floor((n * down) / up) - half + 1 - keptAt))
      const next = new Float32Array(kept.length - drop + x.length)
      next.set(kept.subarray(drop))
      next.set(x, kept.length - drop)
      kept = next
      keptAt += drop
      return run(keptAt + kept.length, Infinity)
    },
    end(): Float32Array {
      if (from === to) return new Float32Array(0)
      const length = keptAt + kept.length
      return run(Infinity, Math.ceil((length * up) / down))
    },
  }
}

export function resample(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return x
  const r = createResampler(from, to)
  const head = r.push(x)
  const tail = r.end()
  const out = new Float32Array(head.length + tail.length)
  out.set(head)
  out.set(tail, head.length)
  return out
}
