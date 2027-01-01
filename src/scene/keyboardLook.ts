import { useSyncExternalStore } from 'react'
import { useStore, type Settings } from '../store'
import { REAL, setRealLook } from './contactShading'
import { judgeGpu, probeGpu, FULL_SLOTS, type GpuVerdict, type UnsupportedReason } from './gpuCaps'
import { isExporting, onExportingChange } from './previewQuality'
import { NEW_CANVAS_MOST_MS, coverLookChange, newCanvasDrawn, removeLookCover } from './lookCover'
import { loadPhotoreal, photorealLoaded } from './photorealHost'
import { reportPhase } from './lookProgress'

/**
 * The keyboard look: `keyboardLook` ('standard' | 'photoreal', a saved setting) decides which of the two ways the keyboard and the virtual hands are
 * drawn is on. This module is the one place that turns the setting into the render state (`REAL` in `contactShading.ts`, a live binding every
 * shader builder reads) and holds the rules around it:
 *
 *  - the GPU gate: photoreal needs a capable GPU (`gpuCaps.ts`). Where it is missing, the picture is the standard look and the saved setting is NOT
 *    rewritten (saving the project keeps the user's choice, another machine may show it). `photorealSupport()` is what the UI step reads.
 *  - a switch remounts the whole canvas (`Scene.tsx` keys it by `useRealLook()`): one WebGL context cannot change its `antialias` and every
 *    material, pass and target of the other look is made fresh, so nothing of the old look stays compiled, mounted or allocated.
 *  - every route that changes what is drawn (the chips, Reset, undo / redo, opening a project, a shader failure) goes through `apply()`, which first
 *    puts the last frame over the page as a still (`lookCover.ts`), so a remade canvas never shows a black frame.
 *  - the photoreal look's code is a chunk of its own (`photorealHost.ts`): asking for the look fetches it behind the still of the last frame and the look
 *    turns on when it is in, so a session that never leaves the standard look never loads it. `settleKeyboardLook()` is what an export waits for.
 *  - an export owns the renderer: the look cannot change while it runs (the dialogs block the UI; a settings load meanwhile is applied afterwards).
 *  - dev builds: `?real=1` / `?real=0` (persisted in localStorage `nf:dev:real`; `?real=auto` forgets it) OVERRIDES the setting for that browser profile
 *    and shows in `window.__nfKeyboardLook`; the setting itself is untouched, so a saved project never carries the override.
 */

export type KeyboardLook = Settings['keyboardLook']

/** The GPU's verdict as the UI needs it. */
export type PhotorealSupport =
  | { ok: true; slotBudget: number }
  | { ok: false; reason: UnsupportedReason | 'few_slots' | 'interrupted'; detail: string }

/**
 * TODO(packed emitters): the lit keys' emitters are 88 slots of two vec4 uniforms in every key / hand fragment program (`keyboard/slotUniforms.ts`). A
 * GPU whose fragment uniform budget holds fewer slots (the WebGL2 minimum 224 vectors fits ~30) is treated as unsupported for now: the owner's rule is that
 * no lit key is ever dropped, so a smaller budget needs the emitters packed into a data texture (one fetch per lit slot) instead of fewer slots.
 */
export function supportOf(v: GpuVerdict): PhotorealSupport {
  if (v.kind === 'unsupported') return { ok: false, reason: v.reason, detail: v.detail }
  if (v.slotBudget < FULL_SLOTS) return { ok: false, reason: 'few_slots', detail: `fragment uniforms hold ${v.slotBudget} of ${FULL_SLOTS} lit-key slots` }
  return { ok: true, slotBudget: v.slotBudget }
}

/** What is drawn: the dev override when there is one, else the setting where the GPU allows it. Pure. */
export function resolveLook(setting: unknown, support: PhotorealSupport, devOverride: KeyboardLook | null = null): KeyboardLook {
  if (devOverride) return devOverride
  return setting === 'photoreal' && support.ok ? 'photoreal' : 'standard'
}

let support: PhotorealSupport | null = null
const supportListeners = new Set<() => void>()
const setSupport = (v: PhotorealSupport) => {
  support = v
  supportListeners.forEach((f) => f())
}
/** Probed once (two throwaway contexts, a few ms) and kept; an environment with no document counts as unsupported. Only called where photoreal is asked for. */
export function photorealSupport(): PhotorealSupport {
  if (support) return support
  let v: PhotorealSupport
  try {
    v = typeof document === 'undefined' ? { ok: false, reason: 'no_webgl2', detail: 'no document' } : supportOf(judgeGpu(probeGpu()))
  } catch (e) {
    v = { ok: false, reason: 'no_webgl2', detail: String(e) }
  }
  setSupport(v)
  return v
}
/** The verdict if it is already known, else null (no probe). */
export const knownPhotorealSupport = (): PhotorealSupport | null => support

/**
 * The photoreal canvas found a program the driver could not build (`PhotoWarmup`): photoreal is unsupported on this machine from now on, the picture
 * falls back to the standard look (the saved setting is kept, as with the GPU gate).
 */
export function reportPhotorealFailure(detail: string): void {
  setSupport({ ok: false, reason: 'shader_failed', detail })
  apply()
}

/** The canvas of the photoreal look was lost: the standard look is drawn until photoreal is chosen again, or asked for anew. */
let interrupted = false
let interruptions = 0
/** The photoreal canvas stopped drawing (`canvasLife.ts`). The first time in a page's life it may be tried again; the second time it stays off, so that nothing goes round in circles. */
export function photorealInterrupted(): void {
  interrupted = true
  if (++interruptions > 1) setSupport({ ok: false, reason: 'interrupted', detail: 'the canvas stopped drawing twice' })
  apply()
}

function readDevOverride(): KeyboardLook | null {
  if (!import.meta.env.DEV || typeof location === 'undefined') return null
  try {
    const q = new URLSearchParams(location.search).get('real')
    if (q === 'auto') localStorage.removeItem('nf:dev:real')
    else if (q !== null) localStorage.setItem('nf:dev:real', q)
    const v = localStorage.getItem('nf:dev:real')
    return v === '1' ? 'photoreal' : v === '0' ? 'standard' : null
  } catch {
    return null
  }
}
let devOverride = readDevOverride()

const listeners = new Set<() => void>()
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}

/** The photoreal chunk is on its way (asked for by `apply`) */
let fetching = false
/** The canvas there is now gives way to the photoreal one as soon as that code is in: programs begun for it would only hold up its end. */
export const lookComing = (): boolean => fetching
/** the still of the last frame was put up when the fetch started (a cover was really made), so the turn-on does not take a second one */
let coveredByFetch = false
/** how many times the chunk could not be fetched (the UI says so once per failure; the verdict on the GPU is not touched, a later switch tries again) */
let loadFailures = 0
const failureListeners = new Set<() => void>()

/** The fetch's cover ends (fading) because the drawn look will not change: nothing new is coming to replace the canvas. */
function endFetchCover(): void {
  if (!coveredByFetch) return
  coveredByFetch = false
  removeLookCover(true)
}

/** The look that is drawn, or will be once its code and its canvas are there. */
export function lookToDraw(): KeyboardLook {
  const setting = useStore.getState().settings.keyboardLook
  if (interrupted && devOverride === null) return 'standard'
  // the probe only runs when photoreal is asked for: a standard-only session never makes a throwaway context
  return resolveLook(setting, setting === 'photoreal' && devOverride === null ? photorealSupport() : { ok: true, slotBudget: FULL_SLOTS }, devOverride)
}

/** Makes the render state match the setting. Called on every settings change (cheap: compares one value). */
function apply(): void {
  if (isExporting()) return // reapplied when the export ends
  const real = lookToDraw() === 'photoreal'
  if (real && !photorealLoaded()) {
    // the code of the look comes first (behind the still of the standard picture); `REAL` is never true without it
    if (real !== REAL && !coveredByFetch) coveredByFetch = coverLookChange(true)
    if (!fetching) {
      fetching = true
      loadPhotoreal().then(
        () => {
          fetching = false
          reportPhase('chunk', 1)
          apply()
        },
        (e: unknown) => {
          fetching = false
          // a failed fetch is not the GPU's verdict: the standard look stays and the next switch to photoreal fetches again
          console.error('Photoreal look: its code could not be loaded, drawing the standard look.', e)
          endFetchCover()
          loadFailures++
          failureListeners.forEach((f) => f())
        },
      )
    }
    return
  }
  // the look asked for is the one drawn (it was changed back while the code was on its way, or the setting no longer asks for photoreal): no canvas is coming
  if (coveredByFetch && real === REAL) return endFetchCover()
  if (real !== REAL && !coveredByFetch) coverLookChange(real)
  coveredByFetch = false
  if (setRealLook(real)) listeners.forEach((f) => f())
}

/**
 * For an export that starts while the look the project asks for is still on its way (its code loading, the canvas being remade): resolves when the
 * picture is the look's own. Cheap when nothing is pending. A failed load resolves too (the standard look is then drawn, as everywhere else).
 */
export async function settleKeyboardLook(): Promise<void> {
  if (useStore.getState().settings.keyboardLook !== 'photoreal' && devOverride === null) return
  try {
    await loadPhotoreal()
  } catch {
    return
  }
  apply()
  if (REAL) await newCanvasDrawn(undefined, 2, NEW_CANVAS_MOST_MS)
}

let lastSetting: unknown = undefined
useStore.subscribe((st) => {
  if (st.settings.keyboardLook === lastSetting) return
  lastSetting = st.settings.keyboardLook
  interrupted = false
  apply()
})
onExportingChange((on) => { if (!on) apply() })
lastSetting = useStore.getState().settings.keyboardLook
apply()
if (import.meta.env.DEV && typeof window !== 'undefined') {
  Object.defineProperty(window, '__nfKeyboardLook', {
    configurable: true,
    value: {
      /** the dev override ('photoreal' | 'standard' | null = follow the setting) */
      get override() { return devOverride },
      set(v: KeyboardLook | null) {
        devOverride = v
        try { v ? localStorage.setItem('nf:dev:real', v === 'photoreal' ? '1' : '0') : localStorage.removeItem('nf:dev:real') } catch { /* private mode */ }
        apply()
      },
      get effective() { return REAL ? 'photoreal' : 'standard' },
      get support() { return photorealSupport() },
    },
  })
}

/** True while the photoreal look is drawn (settings + GPU gate + dev override). `Scene` keys its canvas by it. */
export const useRealLook = (): boolean => useSyncExternalStore(subscribe, () => REAL)
/** Why the standard look is drawn although the user's setting asks for photoreal (for a note in the UI); null = it is not so. */
export function useRealLookDowngraded(): 'unsupported' | 'interrupted' | null {
  const setting = useStore((s) => s.settings.keyboardLook)
  const real = useRealLook()
  // (not while the look's code is still on its way: the GPU said yes and the look turns on when it is in)
  const support = usePhotorealSupport()
  const lost = useSyncExternalStore(subscribe, () => interrupted)
  if (setting !== 'photoreal' || real || devOverride !== null) return null
  return lost ? 'interrupted' : support !== null && !support.ok ? 'unsupported' : null
}
/** How many times the photoreal code failed to load this session (a toast follows each rise). */
export const useLookLoadFailures = (): number =>
  useSyncExternalStore((f) => { failureListeners.add(f); return () => void failureListeners.delete(f) }, () => loadFailures)
/** The GPU gate for a row's disabled state / tooltip: null until the probe has run (it runs when photoreal is asked for, or `photorealSupport()` is called). */
export const usePhotorealSupport = (): PhotorealSupport | null =>
  useSyncExternalStore((f) => { supportListeners.add(f); return () => void supportListeners.delete(f) }, knownPhotorealSupport)

/** The only way to change the look from the UI: one undo entry. Each look keeps its own values (photoreal's light has its own rows), nothing is rewritten with the switch. Refuses during an export. */
export function setKeyboardLook(look: KeyboardLook): boolean {
  if (isExporting()) return false
  const s = useStore.getState()
  if (s.settings.keyboardLook === look && !interrupted) return true
  if (look === 'photoreal' && !photorealSupport().ok && devOverride === null) return false
  if (s.settings.keyboardLook === look) {
    // (chosen again after an interruption: the setting still asks for it)
    interrupted = false
    apply()
    return true
  }
  s.beginSettingsEdit()
  try {
    s.updateSettings({ keyboardLook: look })
  } finally {
    s.endSettingsEdit()
  }
  return true
}
