import { useSyncExternalStore } from 'react'
import i18n from 'i18next'
import { showToast } from '../kit'
import { useShell } from '../shell/uiState'
import { getR3FState } from '../../scene/exportBridge'
import { setKeyboardLook, photorealSupport } from '../../scene/keyboardLook'
import { newCanvasDrawn } from '../../scene/lookCover'
import { detectTier, hasDeviceQuality, setAutoTier, type DetectProgress } from '../../scene/previewQualityDevice'
import { REAL } from '../../scene/contactShading'
import { useStore } from '../../store'

/**
 * The user-facing switch between the standard and photoreal look (Customize > Keyboard > chips). `setKeyboardLook` only changes the setting; the
 * canvas is remade by it (~0.2-0.4 s black), so this wraps it:
 *  - the last frame stays on screen as a still until the new canvas has drawn a few frames (`scene/lookCover.ts`, shared with every other route that
 *    changes the look, so the chips are not special);
 *  - the first time on a machine (nothing stored for the preview quality) the quality is measured once the new canvas runs, and one toast says what was chosen.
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

/** Customize's "Preview quality" panel is asked to open (the toast's Change button). Read by the Keyboard tab. */
let qualityRequest = 0
const reqListeners = new Set<() => void>()
export const requestQualityPanel = () => {
  qualityRequest++
  useShell.getState().setLookOpen(true)
  reqListeners.forEach((f) => f())
}
export const useQualityRequest = (): number => useSyncExternalStore((f) => { reqListeners.add(f); return () => void reqListeners.delete(f) }, () => qualityRequest)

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
    await newCanvasDrawn(oldGl, 2, 3000)
    if (look === 'photoreal' && !hasDeviceQuality()) {
      try {
        await measureAndAnnounce()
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

const LEVEL_KEYS = { low: 'photo.level.low', medium: 'photo.level.medium', high: 'photo.level.high', ultra: 'photo.level.ultra' } as const

let autoMeasuring = false
/**
 * A project saved as photoreal opened on a machine that has not measured itself yet: measure once the canvas runs (no look switch happened, so
 * `switchKeyboardLook` did not). Production only; dev builds measure on the chip switch alone, so their knobs stay the dev panel's.
 */
export async function ensureMeasured(): Promise<void> {
  if (import.meta.env.DEV || running || autoMeasuring || hasDeviceQuality() || !REAL) return
  autoMeasuring = true
  try {
    await newCanvasDrawn(undefined, 4, 8000)
    if (REAL && !running && !hasDeviceQuality()) await measureAndAnnounce()
  } catch (e) {
    console.error('preview quality measurement failed', e)
  } finally {
    autoMeasuring = false
  }
}

/** Measures this machine (the scene as it is now), stores the level, and says so once. */
export async function measureAndAnnounce(signal?: AbortSignal): Promise<void> {
  set({ busy: 'measuring', progress: 0 })
  try {
    const onProgress = (p: DetectProgress) => set({ busy: 'measuring', progress: p.fraction })
    const r = await detectTier({ signal, onProgress })
    if (!r) return
    setAutoTier(r.tier)
    const level = i18n.t(LEVEL_KEYS[r.tier], { ns: 'inspector' })
    showToast({
      message: i18n.t('photo.autoToast', { ns: 'inspector', level }),
      action: { label: i18n.t('photo.change', { ns: 'inspector' }), onAction: requestQualityPanel },
      durationMs: 9000,
    })
  } finally {
    // the chips are disabled while measuring: whatever happened, give them back
    set({ busy: 'none', progress: 0 })
  }
}

/** Re-measure from the quality panel: same measurement, progress shown there, no toast. */
export async function remeasure(signal: AbortSignal, onProgress: (f: number) => void): Promise<void> {
  try {
    const r = await detectTier({ signal, onProgress: (p) => onProgress(p.fraction) })
    if (r && !signal.aborted) setAutoTier(r.tier)
  } catch (e) {
    console.error('preview quality measurement failed', e)
  }
}
