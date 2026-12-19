import type { SoundfontFile } from './soundfont/types'

export type PianoSource =
  | { kind: 'builtin' }
  | { kind: 'sf2'; file: SoundfontFile; presetKey: string }

export const BUILTIN_PIANO_SOURCE: PianoSource = { kind: 'builtin' }
