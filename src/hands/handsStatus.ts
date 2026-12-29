// How far the hands are, for the panel and the loading island, and the work an export has to wait for.
import type { HandsRefusal } from './requestHands'

export type HandsStatus =
  | { state: 'idle' }
  /** making them for the song; `update` = after an edit, while the ones before play on */
  | { state: 'working'; fraction: number; update?: boolean }
  | { state: 'ready' }
  /** `why`: the server's word */
  | { state: 'error'; why: HandsRefusal; until?: string; of?: string }

let status: HandsStatus = { state: 'idle' }
/** how far they are made .. */
let making: HandsStatus = status
/** .. and why they could not be drawn, made or not: their models did not load. With the way to load them again */
let undrawn: { said: HandsStatus; again: () => void } | null = null
const listeners = new Set<() => void>()
function tell(): void {
  // (without a song nobody misses them, and a reason of the making comes first)
  status = undrawn && (making.state === 'working' || making.state === 'ready') ? undrawn.said : making
  for (const l of listeners) l()
}
export function setHandsStatus(s: HandsStatus): void {
  making = s
  tell()
}
/** The hands' models did not load; null = they are being loaded, or nobody wants them. */
export function setHandsUndrawn(why: 'failed' | 'offline' | null, again: () => void = () => {}): void {
  undrawn = why && { said: { state: 'error', why }, again }
  tell()
}
/** Loads the models once more if they did not load. */
export const drawHandsAgain = (): void => undrawn?.again()
export const getHandsStatus = (): HandsStatus => status
export function subscribeHandsStatus(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** While a video is being made nothing changes the hands by itself: they would appear or go in the middle of it. */
let exports = 0
const after = new Set<() => void>()
/** An export has begun; the returned call says it has ended. */
export function holdHands(): () => void {
  exports++
  let held = true
  return () => {
    if (!held) return
    held = false
    if (--exports) return
    const due = [...after]
    after.clear()
    // (one that throws neither keeps the others back nor makes a finished export a failed one)
    for (const f of due) {
      try { f() } catch (e) { console.error('hands: after the export', e) }
    }
  }
}
/** Runs `f` now, or once the export under way has ended. */
export function unlessExporting(f: () => void): void {
  if (exports) after.add(f)
  else f()
}

/** Work the export must wait for: motion being made, the hand meshes loading. */
const pending = new Set<Promise<unknown>>()
/** Registers `p` as work `handsSettled` waits for. */
export function trackHandsWork(p: Promise<unknown>): void {
  const q = p.catch(() => {}).finally(() => pending.delete(q))
  pending.add(q)
}

/** Resolves once no hand work is in flight (the export waits for it, so the video has the current song's hands). */
export async function handsSettled(): Promise<void> {
  while (pending.size) await Promise.all(pending)
}
