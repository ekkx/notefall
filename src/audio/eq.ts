/**
 * Parametric master EQ: the node list (settings), the drawn response, the presets and the Web Audio chain.
 *
 * One definition feeds both the graph and the audio: a node expands to RBJ biquad sections (`sectionsOf`), the graph sums
 * their magnitudes (`eqResponseDb`) and the chain builds the same sections. A section runs on a BiquadFilterNode where the
 * node can express it exactly (so a drag is plain parameter automation) and on an IIRFilterNode otherwise (a shelf with its
 * own slope: the Biquad shelf's slope is fixed). Changing the structure (an IIR section, a type, add / remove) builds a new
 * chain and crossfades to it, so nothing clicks while playing. Realtime and offline export share `createEqChain`.
 */

export type EqType = 'lowcut' | 'lowshelf' | 'bell' | 'notch' | 'highshelf' | 'highcut'
export type EqSlope = 12 | 24 | 48

export interface EqNode {
  type: EqType
  /** Hz, 20..20000 */
  freq: number
  /** dB (bell / shelves only; ignored by notch and cuts) */
  gain: number
  /** Bell / notch Q, shelf slope (cuts ignore it) */
  q: number
  /** Cuts only: dB per octave */
  slope?: EqSlope
}

export const EQ_TYPES: readonly EqType[] = ['lowcut', 'lowshelf', 'bell', 'notch', 'highshelf', 'highcut']
export const EQ_MAX_NODES = 24
export const EQ_FREQ_MIN = 20
export const EQ_FREQ_MAX = 20000
/** The graph's vertical range is ±EQ_GAIN_MAX dB. */
export const EQ_GAIN_MAX = 15
export const EQ_SLOPES: readonly EqSlope[] = [12, 24, 48]

export const isCut = (t: EqType): boolean => t === 'lowcut' || t === 'highcut'
export const isShelf = (t: EqType): boolean => t === 'lowshelf' || t === 'highshelf'
export const hasGain = (t: EqType): boolean => t === 'bell' || isShelf(t)

export function qRange(t: EqType): [number, number] {
  return isShelf(t) ? [0.3, 1.5] : [0.3, 10]
}
export function clampQ(t: EqType, q: number): number {
  const [lo, hi] = qRange(t)
  return Math.round(Math.max(lo, Math.min(hi, q)) * 100) / 100
}
export const clampFreq = (f: number): number => Math.max(EQ_FREQ_MIN, Math.min(EQ_FREQ_MAX, f))
export const clampGain = (g: number): number => Math.max(-EQ_GAIN_MAX, Math.min(EQ_GAIN_MAX, g))

/** A new node of a type at a frequency, with that type's usual Q. */
export function makeNode(type: EqType, freq: number, gain = 0): EqNode {
  const q = type === 'notch' ? 4 : isShelf(type) || isCut(type) ? Math.SQRT1_2 : 1
  return {
    type,
    freq: clampFreq(freq),
    gain: hasGain(type) ? clampGain(gain) : 0,
    q: Math.round(q * 100) / 100,
    ...(isCut(type) ? { slope: 12 as EqSlope } : {}),
  }
}

/** The node as another type, keeping what carries over (frequency, Q between bell and notch, gain). */
export function retypeNode(n: EqNode, type: EqType): EqNode {
  const base = makeNode(type, n.freq, n.gain)
  const bellLike = (t: EqType) => t === 'bell' || t === 'notch'
  if (bellLike(type) && bellLike(n.type)) base.q = clampQ(type, n.q)
  else if (isShelf(type) && isShelf(n.type)) base.q = clampQ(type, n.q)
  if (isCut(type) && isCut(n.type)) base.slope = n.slope ?? 12
  if (hasGain(type) && !base.gain) base.gain = 3
  return base
}

// ── Sections ─────────────────────────────────────────────────────────

export type SectionKind = 'peaking' | 'lowshelf' | 'highshelf' | 'notch' | 'lowpass' | 'highpass'
export interface Section {
  kind: SectionKind
  freq: number
  gain: number
  /** Linear (RBJ) Q */
  q: number
}

/** Butterworth section Qs per cascade (12 / 24 / 48 dB per octave). */
const BUTTER_Q: Record<EqSlope, readonly number[]> = {
  12: [0.7071],
  24: [0.5412, 1.3066],
  48: [0.5098, 0.6013, 0.8999, 2.5629],
}

export function sectionsOf(n: EqNode, sampleRate = 48000): Section[] {
  const freq = Math.max(EQ_FREQ_MIN, Math.min(EQ_FREQ_MAX, sampleRate * 0.45, n.freq))
  switch (n.type) {
    case 'bell':
      return [{ kind: 'peaking', freq, gain: clampGain(n.gain), q: clampQ('bell', n.q) }]
    case 'notch':
      return [{ kind: 'notch', freq, gain: 0, q: clampQ('notch', n.q) }]
    case 'lowshelf':
    case 'highshelf':
      return [{ kind: n.type, freq, gain: clampGain(n.gain), q: clampQ(n.type, n.q) }]
    default: {
      const kind: SectionKind = n.type === 'lowcut' ? 'highpass' : 'lowpass'
      return BUTTER_Q[n.slope ?? 12].map((q) => ({ kind, freq, gain: 0, q }))
    }
  }
}

/** RBJ cookbook, normalised: [b0, b1, b2, a1, a2]. */
export function rbj(s: Section, fs: number): [number, number, number, number, number] {
  const w = (2 * Math.PI * s.freq) / fs
  const c = Math.cos(w)
  const sn = Math.sin(w)
  const A = Math.pow(10, s.gain / 40)
  const al = sn / (2 * s.q)
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number
  switch (s.kind) {
    case 'peaking':
      b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A
      a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A
      break
    case 'lowshelf': {
      const k = 2 * Math.sqrt(A) * al
      b0 = A * (A + 1 - (A - 1) * c + k)
      b1 = 2 * A * (A - 1 - (A + 1) * c)
      b2 = A * (A + 1 - (A - 1) * c - k)
      a0 = A + 1 + (A - 1) * c + k
      a1 = -2 * (A - 1 + (A + 1) * c)
      a2 = A + 1 + (A - 1) * c - k
      break
    }
    case 'highshelf': {
      const k = 2 * Math.sqrt(A) * al
      b0 = A * (A + 1 + (A - 1) * c + k)
      b1 = -2 * A * (A - 1 + (A + 1) * c)
      b2 = A * (A + 1 + (A - 1) * c - k)
      a0 = A + 1 - (A - 1) * c + k
      a1 = 2 * (A - 1 - (A + 1) * c)
      a2 = A + 1 - (A - 1) * c - k
      break
    }
    case 'notch':
      b0 = 1; b1 = -2 * c; b2 = 1
      a0 = 1 + al; a1 = -2 * c; a2 = 1 - al
      break
    case 'highpass':
      b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2
      a0 = 1 + al; a1 = -2 * c; a2 = 1 - al
      break
    default:
      b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2
      a0 = 1 + al; a1 = -2 * c; a2 = 1 - al
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0]
}

function magDb(co: readonly number[], f: number, fs: number): number {
  const w = (2 * Math.PI * f) / fs
  const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w)
  const nr = co[0] + co[1] * c1 + co[2] * c2
  const ni = -(co[1] * s1 + co[2] * s2)
  const dr = 1 + co[3] * c1 + co[4] * c2
  const di = -(co[3] * s1 + co[4] * s2)
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di))
}

/** The summed response of the nodes in dB at each frequency (what the chain really does at that sample rate). */
export function eqResponseDb(nodes: readonly EqNode[], freqs: ArrayLike<number>, fs = 48000): Float64Array {
  const out = new Float64Array(freqs.length)
  for (const n of nodes) {
    for (const s of sectionsOf(n, fs)) {
      const co = rbj(s, fs)
      for (let i = 0; i < freqs.length; i++) out[i] += magDb(co, freqs[i], fs)
    }
  }
  return out
}

// ── Presets (provisional values) ─────────────────────────────────────

const N = makeNode
const withQ = (n: EqNode, q: number): EqNode => ({ ...n, q })

export type EqPresetId = 'natural' | 'bright' | 'warm' | 'soft' | 'flat'
export const EQ_PRESET_IDS: readonly EqPresetId[] = ['natural', 'bright', 'warm', 'soft', 'flat']

export const EQ_PRESETS: Record<EqPresetId, readonly EqNode[]> = {
  natural: [withQ(N('bell', 200, 1), 0.8), withQ(N('bell', 3800, -1.5), 1.1), N('highshelf', 10000, -1.5)],
  bright: [N('lowshelf', 100, -1), withQ(N('bell', 3000, 1.5), 0.9), N('highshelf', 8000, 3)],
  warm: [
    N('lowcut', 30),
    N('lowshelf', 150, 2),
    withQ(N('bell', 400, 1.5), 0.8),
    N('bell', 4000, -3),
    N('highshelf', 8000, -4),
  ],
  soft: [
    N('lowcut', 30),
    N('bell', 250, 1),
    withQ(N('bell', 3500, -4), 0.9),
    N('highshelf', 6000, -5),
    N('highcut', 16000),
  ],
  flat: [],
}

export const cloneEqPreset = (id: EqPresetId): EqNode[] => EQ_PRESETS[id].map((n) => ({ ...n }))
export const DEFAULT_EQ_NODES: EqNode[] = cloneEqPreset('natural')

function sameNode(a: EqNode, b: EqNode): boolean {
  return (
    a.type === b.type &&
    Math.abs(Math.log(a.freq / b.freq)) < 0.01 &&
    (!hasGain(a.type) || Math.abs(a.gain - b.gain) < 0.05) &&
    (isCut(a.type) || Math.abs(a.q - b.q) < 0.05) &&
    (!isCut(a.type) || (a.slope ?? 12) === (b.slope ?? 12))
  )
}

/** The preset the nodes match (order does not matter), else null (= custom). */
export function matchEqPreset(nodes: readonly EqNode[]): EqPresetId | null {
  const x = nodes.slice().sort((p, q) => p.freq - q.freq)
  for (const id of EQ_PRESET_IDS) {
    const p = EQ_PRESETS[id]
    if (p.length !== x.length) continue
    const y = p.slice().sort((a, b) => a.freq - b.freq)
    if (x.every((n, i) => sameNode(n, y[i]))) return id
  }
  return null
}

// ── Web Audio chain ──────────────────────────────────────────────────

type PlanItem =
  | { kind: 'biq'; type: BiquadFilterType; freq: number; gain: number; q: number; sig: string }
  | { kind: 'iir'; ff: number[]; fb: number[]; sig: string }

/** Shelves at this Q are the Biquad shelf's own fixed slope. */
const BIQUAD_SHELF_Q = Math.SQRT1_2

function plan(nodes: readonly EqNode[], fs: number): PlanItem[] {
  const items: PlanItem[] = []
  for (const n of nodes) {
    for (const s of sectionsOf(n, fs)) {
      if ((s.kind === 'lowshelf' || s.kind === 'highshelf') && Math.abs(s.q - BIQUAD_SHELF_Q) > 0.02) {
        const [b0, b1, b2, a1, a2] = rbj(s, fs)
        items.push({ kind: 'iir', ff: [b0, b1, b2], fb: [1, a1, a2], sig: `iir:${s.kind}:${[b0, b1, b2, a1, a2].join(',')}` })
      } else if (s.kind === 'lowpass' || s.kind === 'highpass') {
        // Biquad low / high-pass Q is in dB.
        items.push({ kind: 'biq', type: s.kind, freq: s.freq, gain: 0, q: 20 * Math.log10(s.q), sig: `biq:${s.kind}` })
      } else {
        items.push({ kind: 'biq', type: s.kind === 'peaking' ? 'peaking' : s.kind, freq: s.freq, gain: s.gain, q: s.q, sig: `biq:${s.kind}` })
      }
    }
  }
  return items
}

interface Chain {
  fader: GainNode
  nodes: AudioNode[]
  sig: string
}

const XFADE = 0.02
const REBUILD_MIN_MS = 50
const AUTOMATE_TC = 0.01

export interface EqChain {
  input: AudioNode
  output: AudioNode
  /** Empty list = bypass. Safe to call at any rate while playing. */
  setNodes(nodes: readonly EqNode[]): void
  dispose(): void
}

export function createEqChain(context: BaseAudioContext): EqChain {
  const input = context.createGain()
  const output = context.createGain()
  const fs = context.sampleRate
  let current: Chain | null = null
  let lastBuild = -Infinity
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: readonly EqNode[] | null = null
  let disposed = false
  // An offline render is set up before it runs: swap in place, nothing to crossfade.
  const hard = typeof OfflineAudioContext !== 'undefined' && context instanceof OfflineAudioContext

  const build = (items: PlanItem[], sig: string, initial: boolean): Chain => {
    const fader = context.createGain()
    fader.gain.value = initial ? 1 : 0
    const nodes: AudioNode[] = items.map((it) => {
      if (it.kind === 'iir') return context.createIIRFilter(it.ff, it.fb)
      const b = context.createBiquadFilter()
      b.type = it.type
      b.frequency.value = it.freq
      b.gain.value = it.gain
      b.Q.value = it.q
      return b
    })
    input.connect(fader)
    let prev: AudioNode = fader
    for (const n of nodes) {
      prev.connect(n)
      prev = n
    }
    prev.connect(output)
    return { fader, nodes, sig }
  }

  const teardown = (c: Chain) => {
    try {
      input.disconnect(c.fader)
    } catch {
      /* already gone */
    }
    for (const n of [c.fader, ...c.nodes]) {
      try {
        n.disconnect()
      } catch {
        /* already disconnected */
      }
    }
  }

  const automate = (c: Chain, items: PlanItem[]) => {
    const now = context.currentTime
    items.forEach((it, i) => {
      if (it.kind !== 'biq') return
      const b = c.nodes[i] as BiquadFilterNode
      for (const [p, v] of [
        [b.frequency, it.freq],
        [b.gain, it.gain],
        [b.Q, it.q],
      ] as const) {
        p.cancelScheduledValues(now)
        p.setTargetAtTime(v, now, AUTOMATE_TC)
      }
    })
  }

  const apply = (nodes: readonly EqNode[]) => {
    if (disposed) return
    const items = plan(nodes, fs)
    const sig = items.map((i) => i.sig).join('|')
    if (current && current.sig === sig) {
      automate(current, items)
      return
    }
    const old = current
    current = build(items, sig, hard)
    lastBuild = performance.now()
    if (old && hard) {
      teardown(old)
    } else if (old) {
      const now = context.currentTime
      current.fader.gain.setValueAtTime(0, now)
      current.fader.gain.linearRampToValueAtTime(1, now + XFADE)
      old.fader.gain.cancelScheduledValues(now)
      old.fader.gain.setValueAtTime(1, now)
      old.fader.gain.linearRampToValueAtTime(0, now + XFADE)
      setTimeout(() => teardown(old), XFADE * 1000 + 80)
    }
  }

  current = build([], '', true)

  return {
    input,
    output,
    setNodes(nodes) {
      if (disposed) return
      const sig = plan(nodes, fs)
        .map((i) => i.sig)
        .join('|')
      const structural = !current || current.sig !== sig
      const wait = REBUILD_MIN_MS - (performance.now() - lastBuild)
      if (!structural || wait <= 0) {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        pending = null
        apply(nodes)
        return
      }
      // A rebuild right after another one (a drag that changes the structure): keep the latest, apply once it is due.
      pending = nodes
      if (!timer) {
        timer = setTimeout(() => {
          timer = null
          const p = pending
          pending = null
          if (p) apply(p)
        }, wait)
      }
    },
    dispose() {
      disposed = true
      if (timer) clearTimeout(timer)
      for (const n of [input, output]) {
        try {
          n.disconnect()
        } catch {
          /* ignore */
        }
      }
      if (current) teardown(current)
    },
  }
}
