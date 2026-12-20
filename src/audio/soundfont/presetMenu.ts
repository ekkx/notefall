import { DRUM_BANK } from './toPreset'
import type { SoundfontPreset } from './types'

export type PresetEntry = { key: string; label: string }

export type PresetMenu = {
  /** General MIDI pianos (bank 0, programs 0-7) in program order. Empty: everything is in `other`. */
  piano: PresetEntry[]
  /** Everything else listed, by bank then program. Drum kits (bank 128) are never listed. */
  other: PresetEntry[]
  /** The menu's name for a preset key (also one that is not listed), for the trigger. */
  labelOf: (key: string) => string
}

const byOrder = (a: SoundfontPreset, b: SoundfontPreset) => a.bank - b.bank || a.program - b.program

/** How a file's presets are offered in the Instrument menu. */
export function presetMenu(presets: readonly SoundfontPreset[]): PresetMenu {
  const listed = presets.filter((p) => p.bank !== DRUM_BANK)
  const counts = new Map<string, number>()
  for (const p of listed) counts.set(p.name, (counts.get(p.name) ?? 0) + 1)
  const label = (p: SoundfontPreset) =>
    (counts.get(p.name) ?? 0) > 1 ? `${p.name} · ${p.bank}:${p.program}` : p.name
  const entry = (p: SoundfontPreset): PresetEntry => ({ key: p.key, label: label(p) })

  const isPiano = (p: SoundfontPreset) => p.bank === 0 && p.program <= 7
  const piano = listed.filter(isPiano).sort(byOrder).map(entry)
  const other = listed.filter((p) => !isPiano(p)).sort(byOrder).map(entry)
  const byKey = new Map(presets.map((p) => [p.key, p]))
  return {
    piano,
    other,
    labelOf: (key) => {
      const p = byKey.get(key)
      return p ? label(p) : key
    },
  }
}

/** How many presets the Instrument menu lists. */
export function listedCount(menu: PresetMenu): number {
  return menu.piano.length + menu.other.length
}
