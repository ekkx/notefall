import type { Settings } from '../store'

/**
 * The settings whose untouched value depends on the keyboard look: photoreal's lit key is the note's own colour (no lift toward white) and a little
 * weaker. A value the user has not moved follows the look; a moved one stays. Pure, no imports besides types, so the store can use it.
 */
export type LookId = Settings['keyboardLook']
export const LOOK_VALUE_KEYS = ['hitLight', 'hitLightWhiten'] as const
export const LOOK_VALUES: Record<LookId, { hitLight: number; hitLightWhiten: number }> = {
  standard: { hitLight: 1, hitLightWhiten: 0.3 },
  photoreal: { hitLight: 0.8, hitLightWhiten: 0 },
}
const near = (a: unknown, b: number) => typeof a === 'number' && Math.abs(a - b) < 1e-9

/**
 * `settings` with every look-dependent value that still holds `from`'s default (in the base and in every keyframe's snapshot) changed to `to`'s.
 * Returns the same object when nothing holds it.
 */
export function retuneLookValues(settings: Settings, from: LookId, to: LookId): Settings {
  const swap = <T extends Partial<Settings>>(o: T): T => {
    let out = o
    for (const k of LOOK_VALUE_KEYS) {
      if (near(o[k], LOOK_VALUES[from][k])) out = { ...out, [k]: LOOK_VALUES[to][k] }
    }
    return out
  }
  const base = swap(settings)
  let changed = base !== settings
  const kfs = settings.settingsKeyframes.map((kf) => {
    const s = swap(kf.settings)
    if (s === kf.settings) return kf
    changed = true
    return { ...kf, settings: s }
  })
  return changed ? { ...base, settingsKeyframes: kfs } : settings
}

/** The look a settings object switches to: its `keyboardLook` and the values that follow it. */
export const settingsForLook = (settings: Settings, to: LookId): Settings => ({ ...retuneLookValues(settings, settings.keyboardLook, to), keyboardLook: to })

let lastIn: Settings | null = null
let lastOut: Settings | null = null
/** Photoreal is asked for but the standard look is drawn (an unsupported GPU, a failed shader, a dev override): the picture uses the standard values; the saved settings are not touched. Cached on the object. */
export function standardValuesOf(settings: Settings): Settings {
  if (settings === lastIn && lastOut) return lastOut
  lastIn = settings
  lastOut = retuneLookValues(settings, 'photoreal', 'standard')
  return lastOut
}
