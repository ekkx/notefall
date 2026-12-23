import { referenceSize } from './referenceSize'
import type { PerfKnobs } from './perfKnobs'
import type { GpuCaps, GpuVerdict } from './gpuCaps'
import { FULL_SLOTS } from './gpuCaps'

/**
 * Quality levels of the photoreal preview and the short benchmark that picks one. Pure data + pure functions: nothing here touches WebGL, the store or
 * the knobs object (`previewQualityDevice.ts` writes the result into `knobs` / `setPreviewQuality`).
 *
 * ## Levels -> existing knobs (`perfKnobs.ts` `PerfKnobs`, `previewQuality.ts` `PreviewQuality`)
 * Five items (what Customize shows), each at one of four levels `low | medium | high | ultra` (high = today's shipped default = `KNOB_DEFAULTS` + `REAL_DEFAULT`).
 * A level of every item at once is a tier (`TIER_SETTINGS`, what the benchmark picks from). **No level reduces the number of lit keys that give light**
 * (`handSlots`, `keySlots` stay at 88 for keys and hands) and none shortens how far a light reaches (`keyReach`): a level trades precision and resolution only.
 * "export" = what `KNOB_EXPORT` gives an export (an export never reads these: it always uses the top quality).
 *
 * | item (knobs)                                  | low      | medium  | high (today) | ultra       |
 * |-----------------------------------------------|----------|---------|--------------|-------------|
 * | detail: preview dprCap / adaptive             | 1.25 / on| 1.5 / on| 2 / on       | 2 / off     |
 * | smooth: msaa                                  | 2        | 4       | 8            | 8           |
 * | shadow: aoScale / aoSamples                   | 0.35 / 6 | 0.5 / 10| 0.5 / 14     | 1 / 14      |
 * |         shadowScale / pcssSearch / pcssFilter | 0.5 / 8 / 12 | 0.67 / 12 / 20 | 1 / 20 / 32 | 1 / 20 / 32 |
 * |         shadowQuality (cluster sharing)       | 1        | 2       | 3            | 4 (exact)   |
 * | skin: skinRays / March / Chord / Bounce taps  | 1/6/3/3 | 2/10/5/4 | 3/16/7/6     | 5/16/7/10   |
 * |       sssDiv, bounceOne / bounceAnalytic / transDepth | 3, on/on/on | 2, on/off/off | 2, off/off/off | 1, off/off/off |
 * | camera: camTaps                               | 12       | 27      | 27           | 27          |
 * | relative frame cost (MEASURED, see below)     | 0.84     | 0.93    | 1            | 1.3         |
 *
 * The relative frame cost (`COST`, `high` = 1) is what `chooseTier` multiplies the benchmark by, and the benchmark runs every tier at the SAME pixel ratio (`MIN_RATIO`, the
 * adaptive floor), so the cost is the work the knobs and the multisampling change, not the resolution (the resolution follows the frame time while playing,
 * `PreviewRatioController`). It was measured on ONE machine (Apple M4, Metal through ANGLE in headless Chrome, 1600 x 900 canvas at device pixel ratio 2, hands on,
 * Bloom on, a frozen frame of the Clouds demo with 1 / 6 / 10 / 30 keys held, `window.__nfForce` so the contact passes redraw every frame; whole frame = `advance` + a 1 x 1
 * read-back, the four tiers interleaved 8 rounds x 8 frames with the order reversed every round, the 25th percentile of each tier; the machine was shared with other jobs,
 * load average 3-8, so read the numbers to about +-0.05):
 *
 * | lit keys held | low  | medium | high | ultra |
 * |---------------|------|--------|------|-------|
 * | 1             | 0.81 | 0.89   | 1    | 1.12  |
 * | 6             | 0.85 | 0.95   | 1    | 1.25  |
 * | 10            | 0.84 | 0.92   | 1    | 1.34  |
 * | 30            | 0.85 | 0.94   | 1    | 1.45  |
 *
 * `COST` takes the 6-10 key rows (a dense passage). The spread between the levels is much narrower than first estimated (0.35 / 0.6 / 1 / 1.7, from the handoff's
 * resolution measurements): at one pixel ratio the passes are most of a frame and the lower levels trim a minor share of them; ultra grows with the number of lit keys (its
 * full-size ambient occlusion and 5 skin rays). Where each tier draws at its OWN ratio (the picture a paused preview ends on: low 1.25, medium 1.5, high / ultra 2) the same run gives
 * 0.67-0.81 / 0.77-0.93 / 1 / 1.35-1.62, which is what the Detail item adds on top. Re-measure on other GPUs (an Intel iGPU in particular) before trusting the thresholds there.
 *
 * The GPU's uniform budget is not a level matter: a GPU that cannot hold every lit key's slot is refused photoreal by the gate (`keyboardLook.ts` `supportOf`).
 *
 * ## The benchmark
 * `runBenchmark` renders frames through a `renderOnce()` callback the caller supplies and times the wall clock of each frame including the GPU wait
 * (the callback must not return before the GPU is done). ~0.8 s: 5 warm-up frames (not timed) + up to 40 timed frames, stopped early at `maxMs`. The result is
 * the median and the 90th percentile. `chooseTier` scales the median by the real canvas's pixel count (cost ~ pixels^0.8), predicts each tier's frame time as
 * `median x cost[tier] / cost[benchTier]` and takes the highest tier within the frame budget (`budgetMs`: the display's refresh capped at 60 Hz, x 0.9). A compile
 * time over `MAX_COMPILE_MS`, or the lowest tier predicting over `GIVE_UP_X` x budget, says `standard`. It never upgrades past `ultra`, and `ultra` needs `median <= 0.5 budget`.
 */

export type Tier = 'low' | 'medium' | 'high' | 'ultra'
export const TIERS: readonly Tier[] = ['low', 'medium', 'high', 'ultra']

/** The five rows of the preview quality panel. */
export type QualityItem = 'detail' | 'smooth' | 'shadow' | 'skin' | 'camera'
export const QUALITY_ITEMS: readonly QualityItem[] = ['detail', 'smooth', 'shadow', 'skin', 'camera']

export type PreviewTierSettings = { msaa: number; dprCap: number; adaptive: boolean; filmed: boolean }
export type TierSettings = { knobs: Partial<PerfKnobs>; preview: PreviewTierSettings; /** relative frame cost at one pixel ratio, `high` = 1 (measured, see the table above) */ cost: number }

type ItemLevel = { knobs?: Partial<PerfKnobs>; preview?: Partial<PreviewTierSettings> }
export const ITEM_LEVELS: Record<QualityItem, Record<Tier, ItemLevel>> = {
  detail: {
    low: { preview: { dprCap: 1.25, adaptive: true } },
    medium: { preview: { dprCap: 1.5, adaptive: true } },
    high: { preview: { dprCap: 2, adaptive: true } },
    ultra: { preview: { dprCap: 2, adaptive: false } },
  },
  smooth: {
    low: { preview: { msaa: 2 } },
    medium: { preview: { msaa: 4 } },
    high: { preview: { msaa: 8 } },
    ultra: { preview: { msaa: 8 } },
  },
  shadow: {
    low: { knobs: { aoScale: 0.35, aoSamples: 6, shadowScale: 0.5, pcssSearch: 8, pcssFilter: 12, shadowQuality: 1 } },
    medium: { knobs: { aoScale: 0.5, aoSamples: 10, shadowScale: 0.67, pcssSearch: 12, pcssFilter: 20, shadowQuality: 2 } },
    high: { knobs: { aoScale: 0.5, aoSamples: 14, shadowScale: 1, pcssSearch: 20, pcssFilter: 32, shadowQuality: 3 } },
    ultra: { knobs: { aoScale: 1, aoSamples: 14, shadowScale: 1, pcssSearch: 20, pcssFilter: 32, shadowQuality: 4 } },
  },
  skin: {
    low: { knobs: { skinRays: 1, skinMarchTaps: 6, skinChordTaps: 3, skinBounceTaps: 3, sssDiv: 3, ringOn: true, ringCheap: true, bounceOne: true, bounceAnalytic: true, transDepth: true } },
    medium: { knobs: { skinRays: 2, skinMarchTaps: 10, skinChordTaps: 5, skinBounceTaps: 4, sssDiv: 2, ringOn: true, ringCheap: true, bounceOne: true, bounceAnalytic: false, transDepth: false } },
    high: { knobs: { skinRays: 3, skinMarchTaps: 16, skinChordTaps: 7, skinBounceTaps: 6, sssDiv: 2, ringOn: true, ringCheap: true, bounceOne: false, bounceAnalytic: false, transDepth: false } },
    ultra: { knobs: { skinRays: 5, skinMarchTaps: 16, skinChordTaps: 7, skinBounceTaps: 10, sssDiv: 1, ringOn: true, ringCheap: true, bounceOne: false, bounceAnalytic: false, transDepth: false } },
  },
  camera: {
    low: { knobs: { camTaps: 12 } },
    medium: { knobs: { camTaps: 27 } },
    high: { knobs: { camTaps: 27 } },
    ultra: { knobs: { camTaps: 27 } },
  },
}

const COST: Record<Tier, number> = { low: 0.84, medium: 0.93, high: 1, ultra: 1.3 }
/** Every item at one level. The lit-key slots and the light's reach are the same in every tier. */
export function levelsOf(tier: Tier): Record<QualityItem, Tier> {
  return { detail: tier, smooth: tier, shadow: tier, skin: tier, camera: tier }
}
/** The knob and preview values of a set of item levels. */
export function settingsOfLevels(levels: Record<QualityItem, Tier>): { knobs: Partial<PerfKnobs>; preview: PreviewTierSettings } {
  const knobs: Partial<PerfKnobs> = { handSlots: FULL_SLOTS, keySlots: FULL_SLOTS, keyReach: 2, earlyOut: true }
  const preview: PreviewTierSettings = { msaa: 8, dprCap: 2, adaptive: true, filmed: true }
  for (const item of QUALITY_ITEMS) {
    const l = ITEM_LEVELS[item][levels[item]]
    Object.assign(knobs, l.knobs)
    Object.assign(preview, l.preview)
  }
  return { knobs, preview }
}

export const TIER_SETTINGS: Record<Tier, TierSettings> = Object.fromEntries(
  TIERS.map((t) => [t, { ...settingsOfLevels(levelsOf(t)), cost: COST[t] }]),
) as Record<Tier, TierSettings>

/** The knob values of a tier. Every lit key emits at every tier (88 slots). */
export function tierKnobs(tier: Tier): Partial<PerfKnobs> {
  return { ...TIER_SETTINGS[tier].knobs }
}

/** The preset the item levels amount to (`null` = they differ: "custom"). */
export function presetOfLevels(levels: Record<QualityItem, Tier>): Tier | null {
  const first = levels[QUALITY_ITEMS[0]]
  return QUALITY_ITEMS.every((i) => levels[i] === first) ? first : null
}

/** A tier's preview options on a GPU: the multisampling never exceeds `MAX_SAMPLES` (three clamps too; this keeps the stored value honest). */
export function tierPreview(tier: Tier, maxSamples: number): PreviewTierSettings {
  return clampPreview(TIER_SETTINGS[tier].preview, maxSamples)
}
export function clampPreview(preview: PreviewTierSettings, maxSamples: number): PreviewTierSettings {
  const p = { ...preview }
  const allowed = [0, 2, 4, 8].filter((m) => m <= Math.max(0, maxSamples))
  p.msaa = Math.max(...allowed.filter((m) => m <= p.msaa))
  return p
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// benchmark

export type BenchOptions = {
  /** draws one frame of the fixed dense scene and returns after the GPU finished it */
  renderOnce: () => void | Promise<void>
  /** ms clock (default performance.now) */
  now?: () => number
  warmup?: number
  frames?: number
  /** stop timing after this many ms in total (the benchmark must stay sub-second) */
  maxMs?: number
}
export type BenchResult = { medianMs: number; p90Ms: number; frames: number; totalMs: number; truncated: boolean }

export const BENCH_DEFAULTS = { warmup: 5, frames: 40, maxMs: 900 } as const

/** Median and percentile of a list (ms). */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0
  const s = [...values].sort((a, b) => a - b)
  const i = Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))
  return s[i]
}

export async function runBenchmark(o: BenchOptions): Promise<BenchResult> {
  const now = o.now ?? (() => performance.now())
  const warmup = o.warmup ?? BENCH_DEFAULTS.warmup
  const frames = o.frames ?? BENCH_DEFAULTS.frames
  const maxMs = o.maxMs ?? BENCH_DEFAULTS.maxMs
  for (let i = 0; i < warmup; i++) await o.renderOnce()
  const t0 = now()
  const times: number[] = []
  let truncated = false
  for (let i = 0; i < frames; i++) {
    const a = now()
    await o.renderOnce()
    times.push(now() - a)
    if (now() - t0 > maxMs && times.length >= 5) {
      truncated = i < frames - 1
      break
    }
  }
  return { medianMs: percentile(times, 0.5), p90Ms: percentile(times, 0.9), frames: times.length, totalMs: now() - t0, truncated }
}

/** The display's refresh rate from rAF intervals measured while idle (ms); snapped to the common rates. 60 when nothing usable. */
export function estimateRefreshHz(intervalsMs: readonly number[]): number {
  const ok = intervalsMs.filter((v) => v > 2 && v < 100)
  if (ok.length < 5) return 60
  const hz = 1000 / percentile(ok, 0.5)
  const rates = [24, 30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 240]
  let best = rates[0]
  for (const r of rates) if (Math.abs(r - hz) < Math.abs(best - hz)) best = r
  return best
}

/** The frame-time budget: the display's rate capped at 60 Hz (a 120 Hz display does not need 120), with a little slack. */
export function frameBudgetMs(refreshHz: number): number {
  return (1000 / Math.max(24, Math.min(60, refreshHz))) * 0.9
}

export const BENCH_PIXELS = 1280 * 720

/**
 * `chooseTier`'s `pixels` for a benchmark whose frames were `width` x `height`: `chooseTier` scales the median by `pixels / BENCH_PIXELS`,
 * and this makes that the step from the picture really measured to the reference picture at 16:9, so the level a machine gets does not
 * depend on the window (or shape) it was measured in.
 */
export function pixelsForMeasurement(width: number, height: number): number {
  const ref = referenceSize(16, 9)
  return (BENCH_PIXELS * ref.width * ref.height) / Math.max(1, width * height)
}
export const MAX_COMPILE_MS = 8000
/** The lowest tier may predict up to this many budgets before photoreal is refused (below it, the adaptive ratio is expected to cover it). */
export const GIVE_UP_X = 1.6
const PIXEL_EXPONENT = 0.8

export type TierDecision =
  | { kind: 'tier'; tier: Tier; reason: string; predictedMs: Record<Tier, number>; budgetMs: number }
  | { kind: 'standard'; reason: 'unsupported' | 'compile_slow' | 'too_slow'; predictedMs?: Record<Tier, number>; budgetMs?: number }

export type ChooseInput = {
  verdict: GpuVerdict
  caps?: Pick<GpuCaps, 'maxSamples'>
  bench: Pick<BenchResult, 'medianMs'>
  /** the tier whose settings the benchmark ran at (default `high`) */
  benchTier?: Tier
  /** the picture's pixel count in the units the median was measured in: `BENCH_PIXELS` = take the median as it is (`pixelsForMeasurement`) */
  pixels: number
  refreshHz?: number
  /** time the shader compile + key bake took before the benchmark */
  compileMs?: number
}

export function chooseTier(i: ChooseInput): TierDecision {
  if (i.verdict.kind !== 'supported') return { kind: 'standard', reason: 'unsupported' }
  if ((i.compileMs ?? 0) > MAX_COMPILE_MS) return { kind: 'standard', reason: 'compile_slow' }
  const budget = frameBudgetMs(i.refreshHz ?? 60)
  const benchTier = i.benchTier ?? 'high'
  const scale = (Math.max(1, i.pixels) / BENCH_PIXELS) ** PIXEL_EXPONENT
  const base = i.bench.medianMs * scale / TIER_SETTINGS[benchTier].cost
  const predicted = Object.fromEntries(TIERS.map((t) => [t, base * TIER_SETTINGS[t].cost])) as Record<Tier, number>
  let pick: Tier | null = null
  for (const t of [...TIERS].reverse()) {
    if (t === 'ultra' && predicted.ultra > budget * 0.5) continue
    if (predicted[t] <= budget) {
      pick = t
      break
    }
  }
  if (pick === null) {
    if (predicted.low > budget * GIVE_UP_X) return { kind: 'standard', reason: 'too_slow', predictedMs: predicted, budgetMs: budget }
    pick = 'low'
  }
  return { kind: 'tier', tier: pick, reason: `predicted ${predicted[pick].toFixed(1)} ms of ${budget.toFixed(1)} ms`, predictedMs: predicted, budgetMs: budget }
}

/** Where a tier's values go (for the wiring step): `Object.assign(knobs, tierKnobs(t)); setPreviewQuality(tierPreview(t, maxSamples))`. */
export function tierApplication(tier: Tier, maxSamples: number): { knobs: Partial<PerfKnobs>; preview: PreviewTierSettings } {
  return { knobs: tierKnobs(tier), preview: tierPreview(tier, maxSamples) }
}
