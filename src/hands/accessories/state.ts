// Which accessories the virtual hands wear. A small store of its own (no React, no settings key yet): the hands' accessory layer reads it
// each frame and rebuilds only when it changes. Prototype: off by default; dev builds set it from `?ring=R4` (hand + finger 1..5, thumb first)
// or the console (`__nfRing.set({ enabled: true, hand: 'R', finger: 4 })`).
import type { Hand } from '../types'

/** 1 = thumb .. 5 = little finger */
export type FingerNo = 1 | 2 | 3 | 4 | 5

export type RingConfig = {
  enabled: boolean
  hand: Hand
  finger: FingerNo
  /** where on the first phalanx the ring sits, 0 = at the knuckle, 1 = at the middle joint */
  along: number
  /** band width along the finger and its thickness, mm */
  widthMm: number
  thicknessMm: number
  /** polish: GGX roughness and its variation over the band */
  roughness: number
  roughnessVar: number
  /** the room's own light (the scene's directional light) on the band, 0 = off, 1 = on */
  roomLamp: number
  /** the lit keys' emitter sheets and key tops as light on the band, 0 = off (a check), 1 = on */
  keyLight: number
  /** check knob: 1 = solid red output (nothing may show through), 2 = world normal as colour */
  debug: number
}

export const RING_DEFAULTS: RingConfig = {
  enabled: false, hand: 'R', finger: 4, along: 0.55, widthMm: 1.8, thicknessMm: 1.4, roughness: 0.2, roughnessVar: 0.06, roomLamp: 1, keyLight: 1, debug: 0,
}

export const ringState: RingConfig = { ...RING_DEFAULTS }
export const accessoryState = { version: 0 }
const listeners = new Set<() => void>()
export const onAccessoriesChange = (fn: () => void): (() => void) => { listeners.add(fn); return () => listeners.delete(fn) }

export function setRing(patch: Partial<RingConfig>): void {
  Object.assign(ringState, patch)
  accessoryState.version++
  listeners.forEach((l) => l())
}

if (import.meta.env.DEV && typeof window !== 'undefined') {
  const q = new URLSearchParams(location.search).get('ring')
  const m = q && /^([LR])([1-5])$/i.exec(q)
  if (m) Object.assign(ringState, { enabled: true, hand: m[1].toUpperCase() as Hand, finger: Number(m[2]) as FingerNo })
  ;(window as unknown as Record<string, unknown>).__nfRing = { state: ringState, set: setRing, defaults: RING_DEFAULTS }
}
