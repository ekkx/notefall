// Dev builds only: how the hands come in and leave (the runtime's `EntranceTune`), set from the dev panel or the address (`?curlAmp=2`, `?curlTiming=`, `?exitDuration=`,
// `?entryDuration=`, `?backFirst=`) and kept in localStorage `nf:dev:entrance`. Production builds always use the runtime's own values (curlAmp 2.5, the rest 1).
import type { EntranceTune } from './runtime/hands'

export const ENTRANCE_DEFAULT: EntranceTune = { curlAmp: 2.5, curlTiming: 1, exitDuration: 1, entryDuration: 1, backFirst: 1 }
export const ENTRANCE_RANGE: Record<keyof EntranceTune, [number, number]> = {
  curlAmp: [0, 3.5], curlTiming: [0.25, 4], exitDuration: [0.25, 4], entryDuration: [0.25, 4], backFirst: [0, 3],
}
const KEY = 'nf:dev:entrance'

function load(): EntranceTune {
  const t = { ...ENTRANCE_DEFAULT }
  if (!import.meta.env.DEV) return t
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    const q = new URLSearchParams(location.search)
    for (const k of Object.keys(t) as (keyof EntranceTune)[]) {
      const raw = q.get(k)
      const v = raw !== null ? Number(raw) : saved && typeof saved[k] === 'number' ? saved[k] : NaN
      if (Number.isFinite(v)) t[k] = Math.min(ENTRANCE_RANGE[k][1], Math.max(ENTRANCE_RANGE[k][0], v))
    }
  } catch {
    /* ignore */
  }
  return t
}

/** The values in use (mutated by the dev panel). */
export const entranceTune: EntranceTune = load()

export function saveEntranceTune(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(entranceTune))
  } catch {
    /* ignore */
  }
}
