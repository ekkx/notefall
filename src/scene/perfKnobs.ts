/**
 * Performance knobs of the live preview (dev panel: Real light > Performance knobs). Every default is today's value, so nothing changes until a knob is moved.
 * The values are read where the work is done (ContactPasses, SkinSss, Keyboard); an export ignores them (it keeps its own, higher settings).
 * Production never reads the saved values (`import.meta.env.DEV` guard), so the knobs are constants there.
 */
import { devToolsEnabled } from '../dev/mode'

export const KNOB_KEY = 'nf:dev:perfKnobs'

export type PerfKnobs = {
  /** rays across the light sheet in the hand self-shadow march (export: 9) */
  skinRays: number
  /** taps of that march per ray (export: 16) */
  skinMarchTaps: number
  /** taps of the thin-part (transmission) chord march (export: 7) */
  skinChordTaps: number
  /** taps of the key tops' bounce march on the skin (export: 10) */
  skinBounceTaps: number
  /** skin lighting prepass resolution divisor (1 = full size, 2 = half; export: 2) */
  sssDiv: number
  /** the full-size silhouette ring on the skin (export: on) */
  ringOn: boolean
  /** ring width in half-size texels (export: 1) */
  ringR: number
  /** ring lit with the cheap terms only (export: cheap) */
  ringCheap: boolean
  /** most lit keys that light the hands (every lit key under `?real=1`: 88; the normal app has six slots) */
  handSlots: number
  /** most lit keys that light the keys (every lit key under `?real=1`: 88) */
  keySlots: number
  /** how far along the keyboard a lit key's light reaches the keys and the hands, white-key widths of world units (export: 2) */
  keyReach: number
  /** ambient occlusion map size as a share of the picture (export: 1) */
  aoScale: number
  /** ambient occlusion samples per pixel (export: 14) */
  aoSamples: number
  /** hand shadow / depth map size as a share of 3072 x 1024 (export: 1) */
  shadowScale: number
  /** hand shadow blocker search taps (export: 20) */
  pcssSearch: number
  /** hand shadow filter taps (export: 32) */
  pcssFilter: number
  /** lens blur taps: 27 or 12 (export: 27) */
  camTaps: number
  /** the hand-shadow march stops when every ray is blocked: the same pixels, less work (on in an export too) */
  earlyOut: boolean
  /** a lit key's light under this level of the display's step skips the hand's marches (export: 0.0008) */
  skinGate: number
  /** the key tops' bounce shadow on the hands along one path instead of two (export: two) */
  bounceOne: boolean
  /** the key-top strips' sheet weights worked out once per frame instead of per pixel (the same result; also used in an export) */
  bounceStrips: boolean
  /** the key tops' bounce visibility without the two marches (live preview only) */
  bounceAnalytic: boolean
  /** the light through thin parts from the hands' depth difference instead of the chord marches (live preview only) */
  transDepth: boolean
  /** precision under many lit keys: an index into `SHADOW_QUALITY` (4 = exact: every lit key marches on its own and no light is skipped; lower = runs of adjacent lit keys share one hand-shadow march and a key's far, lobe-faint light is skipped; an export is always exact) */
  shadowQuality: number
}

/**
 * Precision levels for many lit keys, lowest first (no level drops a light: every lit key emits, a level only trades precision).
 * `span` = the widest cluster of adjacent lit keys that shares one hand-shadow march (white-key widths between its outermost keys; 0 = no sharing = exact),
 * `gap` = the most between two neighbouring lit keys that still joins them. Each key keeps its own exact unshadowed light; only the hand's shadow visibility is shared (Keyboard.tsx fills `uLightC`).
 * `lobeMin` = a lit key's light on a key pixel (white and black keys) is skipped where the sheet's sideways lobe, an upper bound of that light, is under it (`uLobeMin`; 0 = exact).
 * Measured at the default 30-lit-key frame: 2e-3 changes at most 3 / 255 on a few pixels, 1e-2 up to 26 / 255 on a few edge pixels.
 */
export const SHADOW_QUALITY: readonly { name: string; span: number; gap: number; lobeMin: number }[] = [
  { name: 'Lowest', span: 4, gap: 1.8, lobeMin: 2e-2 },
  { name: 'Low', span: 2.5, gap: 1.8, lobeMin: 1e-2 },
  { name: 'Medium', span: 1.5, gap: 1.8, lobeMin: 5e-3 },
  { name: 'High', span: 1.0, gap: 1.8, lobeMin: 2e-3 },
  { name: 'Ultra (exact)', span: 0, gap: 0, lobeMin: 0 },
]

export const KNOB_DEFAULTS: PerfKnobs = {
  skinRays: 3,
  skinMarchTaps: 16,
  skinChordTaps: 7,
  skinBounceTaps: 6,
  sssDiv: 2,
  ringOn: true,
  ringR: 1,
  ringCheap: true,
  // 88 = every lit key (the standard look has 6 slots and caps itself at `MAX_LIGHTS`, Keyboard.tsx)
  handSlots: 88,
  keySlots: 88,
  keyReach: 2,
  aoScale: 0.5,
  aoSamples: 14,
  shadowScale: 1,
  pcssSearch: 20,
  pcssFilter: 32,
  camTaps: 27,
  earlyOut: true,
  skinGate: 0.0008,
  bounceOne: false,
  bounceStrips: true,
  bounceAnalytic: false,
  transDepth: false,
  shadowQuality: 3,
}

/** What an export uses for the knobs that have an export counterpart (the rest of the export values live where the knob is read). */
export const KNOB_EXPORT = { skinMarchTaps: 16, skinChordTaps: 7, skinBounceTaps: 10, sssDiv: 2, ringOn: true, ringR: 1, ringCheap: true, slots: 6, keyReach: 2, aoScale: 1, aoSamples: 14, shadowScale: 1, pcssSearch: 20, pcssFilter: 32, camTaps: 27 }

/** The limits of the current frame: an export (and `exact`) shares nothing and skips nothing. */
export function shadowClusterLimits(exact: boolean): { span: number; gap: number; lobeMin: number } {
  const q = SHADOW_QUALITY[Math.max(0, Math.min(SHADOW_QUALITY.length - 1, Math.round(knobs.shadowQuality)))]
  return exact ? { span: 0, gap: 0, lobeMin: 0 } : q
}

export const knobs: PerfKnobs = { ...KNOB_DEFAULTS }
/** bumped on every change: the contact passes redo their maps once even when paused */
export const knobState = { version: 0 }

if (import.meta.env.DEV && typeof window !== 'undefined') {
  try {
    if (!devToolsEnabled()) throw new Error('dev tools off')
    const saved = JSON.parse(localStorage.getItem(KNOB_KEY) ?? 'null') as Partial<PerfKnobs> | null
    if (saved) for (const k of Object.keys(KNOB_DEFAULTS) as (keyof PerfKnobs)[]) if (typeof saved[k] === typeof KNOB_DEFAULTS[k]) (knobs as Record<string, unknown>)[k] = saved[k]
  } catch {
    /* ignore */
  }
  ;(window as unknown as Record<string, unknown>).__nfKnobs = knobs
}

export function saveKnobs(): void {
  knobState.version++
  if (!import.meta.env.DEV) return
  try {
    const diff: Record<string, unknown> = {}
    for (const k of Object.keys(KNOB_DEFAULTS) as (keyof PerfKnobs)[]) if (knobs[k] !== KNOB_DEFAULTS[k]) diff[k] = knobs[k]
    if (Object.keys(diff).length) localStorage.setItem(KNOB_KEY, JSON.stringify(diff))
    else localStorage.removeItem(KNOB_KEY)
  } catch {
    /* ignore */
  }
}
