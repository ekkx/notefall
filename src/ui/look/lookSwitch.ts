import { useSyncExternalStore } from 'react'
import { handsSettled } from '../../hands/handsStatus'
import { getR3FState } from '../../scene/exportBridge'
import { setKeyboardLook, photorealSupport } from '../../scene/keyboardLook'
import { NEW_CANVAS_MOST_MS, newCanvasDrawn } from '../../scene/lookCover'
import { detectTier, hasDeviceQuality, setAutoTier, type DetectProgress } from '../../scene/photorealHost'
import { REAL } from '../../scene/contactShading'
import { useStore } from '../../store'

/**
 * The user-facing switch between the standard and photoreal look (Customize > Keyboard > chips). `setKeyboardLook` only changes the setting; the
 * canvas is remade by it (~0.2-0.4 s black), so this wraps it:
 *  - the last frame stays on screen as a still until the new canvas has drawn a few frames (`scene/lookCover.ts`, shared with every other route that
 *    changes the look, so the chips are not special);
 *  - the first time on a machine (nothing stored for the preview quality) the quality is measured once the new canvas runs (no notice).
 */

export type SwitchState = { busy: 'none' | 'switching' | 'measuring'; progress: number }
let sw: SwitchState = { busy: 'none', progress: 0 }
const listeners = new Set<() => void>()
const set = (next: SwitchState) => {
  sw = next
  listeners.forEach((f) => f())
}
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
/** The switch's state without a hook (tests, imperative callers). */
export const getLookSwitch = (): SwitchState => sw
export const useLookSwitch = (): SwitchState => useSyncExternalStore(subscribe, () => sw)

/** The hands are a large part of what a frame costs, so they are waited for; hands that do not come leave the measurement to another time. */
async function readyToMeasure(): Promise<boolean> {
  const wanted = () => REAL && !hasDeviceQuality()
  if (!wanted()) return false
  const there = await Promise.race([handsSettled().then(() => true), new Promise<boolean>((go) => setTimeout(go, NEW_CANVAS_MOST_MS, false))])
  return there && wanted()
}

let running = false
/** The chips' action. Returns false when the switch is refused (an export is running, the GPU cannot do photoreal). */
export async function switchKeyboardLook(look: 'standard' | 'photoreal'): Promise<boolean> {
  if (running) return false
  if (useStore.getState().settings.keyboardLook === look && (REAL === (look === 'photoreal'))) return true
  if (look === 'photoreal' && !photorealSupport().ok) return false
  running = true
  set({ busy: 'switching', progress: 0 })
  const oldGl = getR3FState()?.gl
  try {
    if (!setKeyboardLook(look)) return false
    // the setting is saved at once; the picture follows when the new canvas has drawn
    // (never measured before: a frame of a canvas whose programs are not finished stops the page until they are)
    const drawn = await newCanvasDrawn(oldGl, 2, look === 'photoreal' ? NEW_CANVAS_MOST_MS : 3000)
    if (drawn && (await readyToMeasure())) {
      try {
        await measureDevice()
      } catch (e) {
        // a measurement that fails must not make the switch fail
        console.error('preview quality measurement failed', e)
      }
    }
    return true
  } finally {
    set({ busy: 'none', progress: 0 })
    running = false
  }
}

let autoMeasuring = false
/**
 * A project saved as photoreal opened on a machine that has not measured itself yet: measure once the canvas runs (no look switch happened, so
 * `switchKeyboardLook` did not). Production only; dev builds measure on the chip switch alone, so their knobs stay the dev panel's.
 */
export async function ensureMeasured(): Promise<void> {
  if (import.meta.env.DEV || running || autoMeasuring || hasDeviceQuality() || !REAL) return
  autoMeasuring = true
  try {
    const drawn = await newCanvasDrawn(undefined, 4, NEW_CANVAS_MOST_MS)
    // (a song that was started meanwhile is not disturbed: the next pause asks again)
    if (drawn && (await readyToMeasure()) && !running && useStore.getState().transport !== 'playing') await measureDevice()
  } catch (e) {
    console.error('preview quality measurement failed', e)
  } finally {
    autoMeasuring = false
  }
}

/** Measures this machine (the scene as it is now) and stores the level. */
export async function measureDevice(signal?: AbortSignal): Promise<void> {
  set({ busy: 'measuring', progress: 0 })
  try {
    const onProgress = (p: DetectProgress) => set({ busy: 'measuring', progress: p.fraction })
    const r = await detectTier({ signal, onProgress })
    if (!r) return
    setAutoTier(r.tier)
  } finally {
    // the chips are disabled while measuring: whatever happened, give them back
    set({ busy: 'none', progress: 0 })
  }
}
