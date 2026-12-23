import { useSyncExternalStore } from 'react'
import { REAL, onRealLookChange } from './contactShading'
import { KNOB_DEFAULTS, knobs, saveKnobs } from './perfKnobs'
import { MIN_RATIO, getEffectiveRatio, setEffectiveRatio, setPreviewQuality } from './previewQuality'
import {
  pixelsForMeasurement,
  QUALITY_ITEMS,
  chooseTier,
  clampPreview,
  estimateRefreshHz,
  levelsOf,
  presetOfLevels,
  runBenchmark,
  settingsOfLevels,
  type QualityItem,
  type Tier,
} from './qualityTier'
import { getR3FState } from './exportBridge'
import { useStore } from '../store'

/**
 * The photoreal preview's quality as a DEVICE setting (Customize > Keyboard > Preview quality): kept in localStorage, never in the project, not undoable,
 * not keyframed. A mode is `auto` (the level the last measurement on this machine chose) or one level for every item, or `custom` (items differ).
 * Items and levels: `qualityTier.ts` (`ITEM_LEVELS`). An export ignores all of it and always uses the top quality (`KNOB_EXPORT`, `previewQuality` export branch).
 */

export type QualityMode = 'auto' | Tier | 'custom'
export type DeviceQuality = {
  mode: QualityMode
  /** the item levels in force when `mode` is custom (and the levels last shown otherwise) */
  levels: Record<QualityItem, Tier>
  /** what the measurement on this machine chose; null = not measured yet (high, the shipped look, until then) */
  autoTier: Tier | null
}

const KEY = 'nf:previewQuality'
const TIER_SET = new Set<string>(['low', 'medium', 'high', 'ultra'])
const MODE_SET = new Set<string>(['auto', 'low', 'medium', 'high', 'ultra', 'custom'])

export const defaultDeviceQuality = (): DeviceQuality => ({ mode: 'auto', levels: levelsOf('high'), autoTier: null })

/** A stored value counts as "measured or chosen on this machine" only when it holds a tier or a mode other than the untouched auto (an empty or garbage object is nothing). Pure (tested). */
export const isStoredQuality = (q: DeviceQuality): boolean => q.autoTier !== null || q.mode !== 'auto'

/** Reads a stored value leniently: anything unknown falls back to the default for that field. Pure (tested). */
export function parseDeviceQuality(raw: unknown): DeviceQuality {
  const d = defaultDeviceQuality()
  if (!raw || typeof raw !== 'object') return d
  const r = raw as Record<string, unknown>
  const mode = typeof r.mode === 'string' && MODE_SET.has(r.mode) ? (r.mode as QualityMode) : d.mode
  const autoTier = typeof r.autoTier === 'string' && TIER_SET.has(r.autoTier) ? (r.autoTier as Tier) : null
  const levels = { ...d.levels }
  if (r.levels && typeof r.levels === 'object') {
    for (const i of QUALITY_ITEMS) {
      const v = (r.levels as Record<string, unknown>)[i]
      if (typeof v === 'string' && TIER_SET.has(v)) levels[i] = v as Tier
    }
  }
  return { mode, levels, autoTier }
}

/** The item levels a mode stands for. */
export function levelsForMode(q: DeviceQuality): Record<QualityItem, Tier> {
  if (q.mode === 'auto') return levelsOf(q.autoTier ?? 'high')
  if (q.mode === 'custom') return q.levels
  return levelsOf(q.mode)
}

/** The mode a set of item levels is (a preset when they agree). */
export function modeOfLevels(levels: Record<QualityItem, Tier>): QualityMode {
  return presetOfLevels(levels) ?? 'custom'
}

let state: DeviceQuality = defaultDeviceQuality()
let detectedBefore = false
try {
  if (typeof localStorage !== 'undefined') {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      state = parseDeviceQuality(JSON.parse(raw))
      detectedBefore = isStoredQuality(state)
    }
  }
} catch {
  /* private mode / bad JSON: defaults */
}
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((f) => f())
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
const persist = () => {
  detectedBefore = true
  try { localStorage.setItem(KEY, JSON.stringify(state)) } catch { /* private mode */ }
}

export const getDeviceQuality = (): DeviceQuality => state
export const useDeviceQuality = (): DeviceQuality => useSyncExternalStore(subscribe, getDeviceQuality)
/** True once a measurement or a choice was stored on this machine (the first switch to photoreal measures when false). */
export const hasDeviceQuality = (): boolean => detectedBefore

/** Writes the levels into the preview's knobs and options (the real look only; an export never reads them). */
export function applyDeviceQuality(): void {
  if (!REAL) return
  // dev builds keep the dev panel's own saved knobs until a quality was chosen or measured here
  if (import.meta.env.DEV && !detectedBefore) return
  const { knobs: k, preview } = settingsOfLevels(levelsForMode(state))
  Object.assign(knobs, KNOB_DEFAULTS, k)
  saveKnobs()
  setPreviewQuality(clampPreview(preview, 8))
}
onRealLookChange(() => applyDeviceQuality())
applyDeviceQuality()

export function setQualityMode(mode: QualityMode): void {
  if (mode === state.mode) return
  const levels = mode === 'custom' ? state.levels : levelsForMode({ ...state, mode })
  state = { ...state, mode, levels }
  persist()
  applyDeviceQuality()
  emit()
}

/** One item to one level: the mode follows (a preset when all items agree, else custom). */
export function setItemLevel(item: QualityItem, level: Tier): void {
  const cur = levelsForMode(state)
  if (cur[item] === level) return
  const levels = { ...cur, [item]: level }
  state = { ...state, levels, mode: modeOfLevels(levels) }
  persist()
  applyDeviceQuality()
  emit()
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// measurement

/**
 * What the benchmark aims at: 30 frames a second at the lowest resolution step of the adaptive preview (`MIN_RATIO`). The shipped look at the full ratio
 * is ~55-70 ms on a laptop GPU (Update 52 / 39), so "60 fps at full resolution" would put every machine on the lowest level; the resolution follows
 * the frame time while playing (`PreviewRatioController`), so the level is chosen for the work that does not scale with the picture's size.
 */
export const BENCH_TARGET_HZ = 30
/** The last measurement's numbers (dev console / bug reports). */
export let lastDetection: (DetectResult & { at: number; decision: string }) | null = null

export type DetectProgress = { phase: 'compile' | 'refresh' | 'bench'; fraction: number }
export type DetectResult = { tier: Tier; tooSlow: boolean; medianMs: number; compileMs: number; refreshHz: number }

const frame = () => new Promise<number>((r) => requestAnimationFrame(r))

/**
 * Picks a level for this machine from the scene as it is drawn now (the song's held keys and the hands when they are on; an empty keyboard measures lighter): the shaders compile in the first frame (timed), the display's refresh is read from
 * a few frames, then `runBenchmark` steps the real scene synchronously (`advance`) with the top quality in force, each frame ending on a 1 x 1 read-back so
 * the GPU is done. `chooseTier` does the rest. Returns null when there is no scene, or it was cancelled. The previous settings come back afterwards;
 * the caller stores the result with `setAutoTier`.
 */
export async function detectTier(opts: { signal?: AbortSignal; onProgress?: (p: DetectProgress) => void } = {}): Promise<DetectResult | null> {
  const st0 = getR3FState()
  if (!st0 || !REAL) return null
  // the measurement steps the scene at the lowest resolution on its own clock: not while the song plays (the caller tries again when it stops)
  if (useStore.getState().transport === 'playing') return null
  const prev = { ...state }
  const savedKnobs = { ...knobs }
  const top = settingsOfLevels(levelsOf('high'))
  Object.assign(knobs, KNOB_DEFAULTS, top.knobs)
  setPreviewQuality(clampPreview(top.preview, 8))
  const aborted = () => opts.signal?.aborted === true
  const prevRatio = getEffectiveRatio()
  try {
    opts.onProgress?.({ phase: 'compile', fraction: 0 })
    // measured at the lowest resolution step; the canvas follows after a couple of frames (React sets the pixel ratio)
    setEffectiveRatio(MIN_RATIO)
    await frame()
    await frame()
    const gl = st0.gl.getContext() as WebGL2RenderingContext
    const px = new Uint8Array(4)
    let t = performance.now() / 1000
    const renderOnce = () => {
      const st = getR3FState()
      if (!st) return
      t += 1 / 60
      st.advance(t, true)
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
    }
    const c0 = performance.now()
    renderOnce()
    const compileMs = performance.now() - c0
    if (aborted()) return null
    opts.onProgress?.({ phase: 'refresh', fraction: 0.2 })
    const intervals: number[] = []
    let last = await frame()
    for (let i = 0; i < 12; i++) {
      const now = await frame()
      intervals.push(now - last)
      last = now
    }
    const refreshHz = estimateRefreshHz(intervals)
    if (aborted()) return null
    opts.onProgress?.({ phase: 'bench', fraction: 0.4 })
    const bench = await runBenchmark({ renderOnce })
    if (aborted()) return null
    const d = chooseTier({
      verdict: { kind: 'supported', slotBudget: 88, warnings: [] },
      bench: { medianMs: bench.medianMs },
      pixels: pixelsForMeasurement(gl.drawingBufferWidth, gl.drawingBufferHeight),
      refreshHz: Math.min(refreshHz, BENCH_TARGET_HZ),
      compileMs,
    })
    opts.onProgress?.({ phase: 'bench', fraction: 1 })
    // a machine too slow even for the lowest level still gets it (the adaptive resolution covers the rest of the gap)
    const result: DetectResult = d.kind === 'tier'
      ? { tier: d.tier, tooSlow: false, medianMs: bench.medianMs, compileMs, refreshHz }
      : { tier: 'low', tooSlow: true, medianMs: bench.medianMs, compileMs, refreshHz }
    lastDetection = { ...result, at: Date.now(), decision: d.kind === 'tier' ? d.reason : d.reason }
    if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfQuality = lastDetection
    return result
  } finally {
    setEffectiveRatio(prevRatio)
    Object.assign(knobs, savedKnobs)
    state = prev
    applyDeviceQuality()
  }
}

/** Stores what a measurement chose and makes `auto` the mode. */
export function setAutoTier(tier: Tier): void {
  state = { ...state, mode: 'auto', autoTier: tier, levels: levelsOf(tier) }
  persist()
  applyDeviceQuality()
  emit()
}
