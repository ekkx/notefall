/**
 * How far a keyboard look switch has come: the one progress source the still cover's ring reads (`lookCover.ts`). Work reports from where it is done
 * (`PhotoWarmup` for the program builds and the key-visibility bake, `newCanvasDrawn` for the first frames); nothing here runs on a timer of its own
 * except the honest wait of a phase whose length is not known (a code fetch has no byte count): it moves toward, never to, the end of its share.
 * The value never goes backwards and reaches 1 only when the switch is over (`finishSwitch`).
 */
export type SwitchPhase = 'chunk' | 'models' | 'bake' | 'programs' | 'frames'

/** Each phase's share of the whole, from measured wall time; only the phases a switch really has are counted. */
const WEIGHT: Record<SwitchPhase, number> = { chunk: 0.1, models: 0.15, bake: 0.1, programs: 0.55, frames: 0.1 }
/** A phase with no known length moves toward (never to) its end with this time constant, in ms (about its typical length). */
const UNKNOWN_TAU_MS: Partial<Record<SwitchPhase, number>> = { chunk: 400, models: 400 }
/** The most an unknown phase claims before its work says it is done. */
const UNKNOWN_CAP = 0.9

type Run = { phases: SwitchPhase[]; frac: Partial<Record<SwitchPhase, number>>; since: Partial<Record<SwitchPhase, number>>; shown: number; over: boolean }
let run: Run | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((f) => f())

/** Dev: `window.__nfSwitchLog` = [ms since the switch began, phase, fraction] for each report, to weigh the phases. */
function devLog(phase: string, f: number): void {
  if (typeof window === 'undefined') return
  const w = window as unknown as { __nfSwitchLog?: [number, string, number][] }
  w.__nfSwitchLog ??= []
  w.__nfSwitchLog.push([Math.round(performance.now() - t0), phase, +f.toFixed(3)])
}
let t0 = 0

/** A switch starts: the phases it will pass through, in order. The first one starts now. */
export function beginSwitch(phases: SwitchPhase[]): void {
  t0 = performance.now()
  if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as { __nfSwitchLog?: unknown }).__nfSwitchLog = []
  run = { phases, frac: {}, since: { [phases[0]]: performance.now() }, shown: 0, over: false }
  emit()
}

/** A phase's progress, 0..1 (only forward). Reporting it also starts the next phases' clocks where they were still waiting. */
export function reportPhase(phase: SwitchPhase, fraction: number): void {
  const r = run
  if (!r || r.over || !r.phases.includes(phase)) return
  const f = Math.max(r.frac[phase] ?? 0, Math.min(1, fraction))
  if (import.meta.env.DEV && f > (r.frac[phase] ?? 0) + 0.2) devLog(phase, f)
  r.frac[phase] = f
  r.since[phase] ??= performance.now()
  // a phase that reports has begun, so the ones before it are done
  const i = r.phases.indexOf(phase)
  for (let k = 0; k < i; k++) r.frac[r.phases[k]] = 1
  if (f >= 1 && r.phases[i + 1]) r.since[r.phases[i + 1]] ??= performance.now()
}

/** The switch is over: the ring is full. */
export function finishSwitch(): void {
  if (!run) return
  if (import.meta.env.DEV) devLog('finish', 1)
  run.over = true
  run.shown = 1
  emit()
}

/** Forgets the run (the cover is gone). */
export function clearSwitch(): void {
  run = null
  emit()
}

/** The phase the work is in (the first not done), for tests and the dev log. */
export const currentPhase = (): SwitchPhase | null => run?.phases.find((p) => (run!.frac[p] ?? 0) < 1) ?? null

/** 0..1, never smaller than a value already returned for this run. */
export function switchProgress(): number {
  const r = run
  if (!r) return 0
  if (r.over) return 1
  const now = performance.now()
  let total = 0
  let sum = 0
  for (const p of r.phases) {
    const w = WEIGHT[p]
    total += w
    let f = r.frac[p] ?? 0
    const tau = UNKNOWN_TAU_MS[p]
    const t0 = r.since[p]
    if (f < 1 && tau !== undefined && t0 !== undefined) f = Math.max(f, UNKNOWN_CAP * (1 - Math.exp(-(now - t0) / tau)))
    sum += w * f
  }
  // (below 1 until `finishSwitch`: the last frames are not done before the cover says so)
  r.shown = Math.max(r.shown, Math.min(0.995, total > 0 ? sum / total : 0))
  return r.shown
}

export const switchActive = (): boolean => run !== null && !run.over
export function subscribeSwitch(f: () => void): () => void {
  listeners.add(f)
  return () => void listeners.delete(f)
}
