import { REAL, onRealLookChange } from './contactShading'

/**
 * Preview-only quality options that trade sharpness for speed (dev panel > Real light > "Preview quality"; production always
 * uses the shipped values). None of them changes an export:
 *  - `msaa`: the composer's multisampling (8 is clamped to the GPU's maximum, 4 on Metal; 2 / 0 are cheaper, coarser edges).
 *  - `dprCap`: the highest pixel ratio the preview canvas takes (2 = full). An export sets its own size.
 *  - `adaptive`: while the scene runs (playing) the ratio steps between `MIN_RATIO` and `dprCap` by the measured frame time
 *    (`PreviewRatioController` in Scene.tsx); paused it returns to `dprCap`, so a still is sharp.
 *  - `filmed` (photoreal only): the ratio above applies to the FILMED part alone (keys, case, hands; `filmedLayer.tsx`), which is drawn
 *    into its own lower-resolution target and upsampled with the camera's softness, while the canvas stays at the full ratio and
 *    everything electronic (notes, hit line, particles, flashes, labels) is drawn crisp on top. Off = the whole canvas takes the ratio.
 * Under photoreal the defaults are the soft preview (`REAL_DEFAULT`); everywhere else they are the full ratio, no adaptation.
 * A lower ratio only draws fewer pixels: the lens blur and the Bloom keep their size relative to the picture (`referenceSize.ts`),
 * and `previewGrainBoost` keeps the grain's strength through the upscale. Values live in localStorage `nf:dev:previewQuality2` (dev only); `?msaa=`, `?dprcap=` and
 * `?adaptive=0|1` on the URL win.
 */
export const FULL_DPR_CAP = 2
export const DEFAULT_MSAA = 8
export const MIN_RATIO = 1
export const RATIO_STEPS = [2, 1.75, 1.5, 1.25, 1]
export type PreviewQuality = { msaa: number; dprCap: number; adaptive: boolean; filmed: boolean }

const KEY = 'nf:dev:previewQuality2'
export const FULL_QUALITY: PreviewQuality = { msaa: DEFAULT_MSAA, dprCap: FULL_DPR_CAP, adaptive: false, filmed: false }
export const REAL_DEFAULT: PreviewQuality = { msaa: DEFAULT_MSAA, dprCap: FULL_DPR_CAP, adaptive: true, filmed: true }
/** What a reset goes back to. */
export const defaultPreviewQuality = (): PreviewQuality => (REAL ? { ...REAL_DEFAULT } : { ...FULL_QUALITY })
let state: PreviewQuality = defaultPreviewQuality()
const listeners = new Set<() => void>()

/** The dev overrides (localStorage / URL) on top of the defaults of the current look; production has none. */
function applyDevOverrides(): void {
  if (!import.meta.env.DEV || typeof location === 'undefined') return
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<PreviewQuality> | null
    if (v && [0, 2, 4, 8].includes(v.msaa as number)) state.msaa = v.msaa as number
    if (v && typeof v.dprCap === 'number' && v.dprCap >= MIN_RATIO && v.dprCap <= FULL_DPR_CAP) state.dprCap = v.dprCap
    if (v && typeof v.adaptive === 'boolean') state.adaptive = v.adaptive
    if (v && typeof v.filmed === 'boolean') state.filmed = v.filmed
    const q = new URLSearchParams(location.search)
    const m = Number(q.get('msaa'))
    if (q.has('msaa') && [0, 2, 4, 8].includes(m)) state.msaa = m
    const d = Number(q.get('dprcap'))
    if (q.has('dprcap') && d >= MIN_RATIO && d <= FULL_DPR_CAP) state.dprCap = d
    if (q.has('adaptive')) state.adaptive = q.get('adaptive') === '1'
    if (q.has('filmed')) state.filmed = q.get('filmed') === '1'
  } catch {
    /* ignore */
  }
}
applyDevOverrides()
// the defaults follow the look (the soft filmed preview under photoreal, the full ratio otherwise): a switch starts from the new look's own
onRealLookChange(() => {
  state = defaultPreviewQuality()
  applyDevOverrides()
  effective = state.dprCap
})

/** The ratio the canvas takes now: `dprCap`, or (adaptive) the controller's current step while the scene runs. */
let effective = state.dprCap
export const getPreviewQuality = () => state
export const getEffectiveRatio = () => effective
export const subscribePreviewQuality = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
const emit = () => listeners.forEach((f) => f())
export function setPreviewQuality(next: Partial<PreviewQuality>): void {
  state = { ...state, ...next }
  effective = Math.min(effective, state.dprCap)
  if (!state.adaptive) effective = state.dprCap
  if (import.meta.env.DEV) {
    try {
      localStorage.setItem(KEY, JSON.stringify(state))
    } catch {
      /* ignore */
    }
  }
  emit()
}
export function setEffectiveRatio(r: number): void {
  const v = Math.min(state.dprCap, Math.max(MIN_RATIO, r))
  if (v === effective) return
  effective = v
  emit()
}

/** True while the offline exporter owns the renderer: the preview softening below never applies then. */
let exporting = false
const exportListeners = new Set<(v: boolean) => void>()
export const onExportingChange = (f: (v: boolean) => void): (() => void) => { exportListeners.add(f); return () => void exportListeners.delete(f) }
export const setExporting = (v: boolean) => {
  if (v === exporting) return
  exporting = v
  exportListeners.forEach((f) => f(v))
}
export const isExporting = () => exporting

/**
 * The grain's amplitude multiplier for a layer drawn below the display's full pixel ratio: the browser's bilinear upscale of the
 * canvas smooths the grain, and a stronger one keeps its energy (measured: sd falls to 0.84 at ratio 1.5 and 0.73 at 1 of what it
 * is at 2). Nothing else is compensated: blur and glow are measured against the picture (`referenceSize.ts`), not the buffer.
 */
export function previewGrainBoost(pixelRatio: number): number {
  if (exporting) return 1
  const full = Math.min(Math.max(1, typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1), FULL_DPR_CAP)
  return 1 + 0.37 * Math.max(0, full - pixelRatio)
}
