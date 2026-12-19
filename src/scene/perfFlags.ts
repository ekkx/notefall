/**
 * Dev-only performance switches for A/B timing (console: `__nfPerf`). All default to the shipped behaviour; production never reads them
 * (`import.meta.env.DEV` guards at every use). Each optimisation that changes pixels keeps its old path behind one of these.
 */
export const perf = {
  /** skip the camera pass (blur / fringing / vignette / grain) */
  noCam: false,
  /** skip every ContactPasses draw (shadow / back / G-buffer / AO): the maps keep their last content */
  noContact: false,
  /** the camera pass in 12 bilinear fetches instead of 27 (mean 0.6 level off, so off by default) */
  cam12: false,
  /** draw the hands' depth alone first, so the lit skin is shaded once per pixel (was: every overlapping surface) */
  zpre: true,
  /** live: the key tops' bounce march takes 6 taps instead of 10 (an export keeps 10) */
  leanBounce: true,
  /** the keys' lit-slot shader savings (bit mask, see `KOPT` in keyboard/keyAreaLight.ts; read when the shader is built, so set `?kopt=n` in the URL): 0 = the earlier code */
  keyOpt: 3,
  /** the white keys' lit-key light takes the black keys' occlusion from a baked table (keyboard/keyVisBake.ts) instead of walking the keys per pixel */
  keyVisBake: true,
  /** timing aid: run a pass this many times per frame, so (t(k) - t(1)) / (k - 1) is its cost whatever else shares the GPU */
  repCam: 1,
  repContact: 1,
  repSss: 1,
  /** the composer (scene pass + Bloom + final pass) this many times per frame */
  repComposer: 1,
  /** stage timer on (every mark waits for the GPU: frames get slower, the per-stage numbers are what matters) */
  sync: false,
}
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfPerf = perf

/**
 * Stage timer (dev, `perf.sync`): `mark(gl, name)` records the CPU time since the previous mark: a stage that costs about a frame here is CPU-bound (CPU time between marks; `gl.finish()` does not wait in Chrome) and adds the time since the previous mark to
 * `stats[name]`. With every stage forced to finish alone, the sums are each stage's own GPU + submit time with no overlap
 * (the only timing that held up on this GPU; the 1x1 readPixels timers did not). `reset()` clears, `frames` counts frames.
 */
export const stageTimer = {
  stats: {} as Record<string, number>,
  frames: 0,
  last: -1,
}
export function mark(gl: { getContext(): WebGLRenderingContext | WebGL2RenderingContext } | null, name: string): void {
  if (!import.meta.env.DEV || !perf.sync || !gl) return
  const t = performance.now()
  if (name === 'start') { stageTimer.frames++; if (stageTimer.last >= 0) stageTimer.stats.frameGap = (stageTimer.stats.frameGap ?? 0) + t - stageTimer.last }
  if (name !== 'start' && stageTimer.last >= 0) stageTimer.stats[name] = (stageTimer.stats[name] ?? 0) + t - stageTimer.last
  stageTimer.last = t
}
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfStages = stageTimer
