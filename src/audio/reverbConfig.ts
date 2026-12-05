import type { Settings } from '../store'

/** Everything the piano's reverb chain takes, in the units of the settings. */
export type ReverbConfig = {
  enabled: boolean
  /** Linear gain of the reverb (the "amount"). */
  amount: number
  /** Listening position 0..1 (see `listening.ts`). */
  distance: number
  size: number
  decayTime: number
  /** Seconds before the reverb starts. */
  preDelay: number
  bassRatio: number
  damping: number
  earlyLevel: number
  width: number
  hiCut: number
  lowCut: number
}

export const reverbConfigOf = (s: Settings): ReverbConfig => ({
  enabled: s.reverbEnabled,
  amount: s.reverbWet,
  distance: s.reverbDistance,
  size: s.reverbSize,
  decayTime: s.reverbDecayTime,
  preDelay: s.reverbPreDelay,
  bassRatio: s.reverbBassRatio,
  damping: s.reverbDamping,
  earlyLevel: s.reverbEarly,
  width: s.reverbWidth,
  hiCut: s.reverbHiCut,
  lowCut: s.reverbLowCut,
})

/** Settings keys a room type sets (and the Custom row compares). */
export type RoomValues = Pick<
  Settings,
  | 'reverbWet'
  | 'reverbDistance'
  | 'reverbSize'
  | 'reverbDecayTime'
  | 'reverbPreDelay'
  | 'reverbBassRatio'
  | 'reverbDamping'
  | 'reverbEarly'
  | 'reverbWidth'
  | 'reverbHiCut'
  | 'reverbLowCut'
>

export const ROOM_KEYS = [
  'reverbWet',
  'reverbDistance',
  'reverbSize',
  'reverbDecayTime',
  'reverbPreDelay',
  'reverbBassRatio',
  'reverbDamping',
  'reverbEarly',
  'reverbWidth',
  'reverbHiCut',
  'reverbLowCut',
] as const satisfies readonly (keyof RoomValues)[]

/** Every settings key the reverb reads (the audio engine re-sends the config when one changes). */
export const REVERB_SETTING_KEYS = ['reverbEnabled', ...ROOM_KEYS] as const

export type RoomId = 'smallRoom' | 'studio' | 'smallHall' | 'concertHall' | 'cathedral'

/**
 * Room types: every one takes the measured shape of the reverb (bass / treble
 * decay and early build-up as measured: bass ratio 1, damping 0, filters open,
 * amount 1 = the measured direct-to-reverberant ratio at the measured seat);
 * they differ in decay time, size and listening position.
 */
export const ROOM_PRESETS: Record<RoomId, RoomValues> = {
  smallRoom: {
    reverbWet: 1, reverbDistance: 0.3, reverbSize: 0.3, reverbDecayTime: 0.55, reverbPreDelay: 0,
    reverbBassRatio: 1, reverbDamping: 0, reverbEarly: 1, reverbWidth: 0.9, reverbHiCut: 20000, reverbLowCut: 20,
  },
  studio: {
    reverbWet: 1, reverbDistance: 0.3, reverbSize: 0.5, reverbDecayTime: 0.9, reverbPreDelay: 0,
    reverbBassRatio: 1, reverbDamping: 0, reverbEarly: 1, reverbWidth: 1, reverbHiCut: 20000, reverbLowCut: 20,
  },
  smallHall: {
    reverbWet: 1, reverbDistance: 0.42, reverbSize: 0.65, reverbDecayTime: 1.35, reverbPreDelay: 0,
    reverbBassRatio: 1, reverbDamping: 0, reverbEarly: 1, reverbWidth: 1, reverbHiCut: 20000, reverbLowCut: 20,
  },
  concertHall: {
    reverbWet: 1, reverbDistance: 0.5, reverbSize: 1, reverbDecayTime: 1.9, reverbPreDelay: 0,
    reverbBassRatio: 1, reverbDamping: 0, reverbEarly: 1, reverbWidth: 1, reverbHiCut: 20000, reverbLowCut: 20,
  },
  cathedral: {
    reverbWet: 1, reverbDistance: 0.72, reverbSize: 2.6, reverbDecayTime: 5, reverbPreDelay: 0,
    reverbBassRatio: 1, reverbDamping: 0, reverbEarly: 1, reverbWidth: 1.1, reverbHiCut: 20000, reverbLowCut: 20,
  },
}

export const ROOM_ORDER: RoomId[] = ['smallRoom', 'studio', 'smallHall', 'concertHall', 'cathedral']

/** The room type the settings match, or null (shown as Custom). */
export function matchingRoom(s: RoomValues): RoomId | null {
  for (const id of ROOM_ORDER) {
    const p = ROOM_PRESETS[id]
    if (ROOM_KEYS.every((k) => Math.abs(p[k] - s[k]) < 1e-6)) return id
  }
  return null
}
