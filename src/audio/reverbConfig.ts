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
  amount: s.reverbAmount,
  distance: s.reverbDistance,
  size: s.reverbRoomSize,
  decayTime: s.reverbDecayTime,
  preDelay: s.reverbPreDelaySec,
  bassRatio: s.reverbBassRatio,
  damping: s.reverbTrebleDecay,
  earlyLevel: s.reverbEarly,
  width: s.reverbWidth,
  hiCut: s.reverbHiCutHz,
  lowCut: s.reverbLowCutHz,
})

/** Settings keys a room type sets (and the Custom row compares). */
export type RoomValues = Pick<
  Settings,
  | 'reverbAmount'
  | 'reverbDistance'
  | 'reverbRoomSize'
  | 'reverbDecayTime'
  | 'reverbPreDelaySec'
  | 'reverbBassRatio'
  | 'reverbTrebleDecay'
  | 'reverbEarly'
  | 'reverbWidth'
  | 'reverbHiCutHz'
  | 'reverbLowCutHz'
>

export const ROOM_KEYS = [
  'reverbAmount',
  'reverbDistance',
  'reverbRoomSize',
  'reverbDecayTime',
  'reverbPreDelaySec',
  'reverbBassRatio',
  'reverbTrebleDecay',
  'reverbEarly',
  'reverbWidth',
  'reverbHiCutHz',
  'reverbLowCutHz',
] as const satisfies readonly (keyof RoomValues)[]

/** Every settings key the reverb reads (the audio engine re-sends the config when one changes). */
export const REVERB_SETTING_KEYS = ['reverbEnabled', ...ROOM_KEYS] as const

export type RoomId = 'standard' | 'smallRoom' | 'studio' | 'smallHall' | 'concertHall' | 'cathedral'

/**
 * Room types: every one takes the measured shape of the reverb (bass / treble
 * decay and early build-up as measured: bass ratio 1, damping 0, filters open,
 * amount 1 = the measured direct-to-reverberant ratio at the measured seat);
 * they differ in decay time, size and listening position.
 */
export const ROOM_PRESETS: Record<RoomId, RoomValues> = {
  // The default: the studio room heard from a fairly near seat, with a longer decay and half the amount.
  standard: {
    reverbAmount: 0.5, reverbDistance: 0.35, reverbRoomSize: 0.5, reverbDecayTime: 2, reverbPreDelaySec: 0,
    reverbBassRatio: 1, reverbTrebleDecay: 0, reverbEarly: 1, reverbWidth: 1, reverbHiCutHz: 20000, reverbLowCutHz: 20,
  },
  smallRoom: {
    reverbAmount: 1, reverbDistance: 0.3, reverbRoomSize: 0.3, reverbDecayTime: 0.55, reverbPreDelaySec: 0,
    reverbBassRatio: 1, reverbTrebleDecay: 0, reverbEarly: 1, reverbWidth: 0.9, reverbHiCutHz: 20000, reverbLowCutHz: 20,
  },
  studio: {
    reverbAmount: 1, reverbDistance: 0.3, reverbRoomSize: 0.5, reverbDecayTime: 0.9, reverbPreDelaySec: 0,
    reverbBassRatio: 1, reverbTrebleDecay: 0, reverbEarly: 1, reverbWidth: 1, reverbHiCutHz: 20000, reverbLowCutHz: 20,
  },
  smallHall: {
    reverbAmount: 1, reverbDistance: 0.42, reverbRoomSize: 0.65, reverbDecayTime: 1.35, reverbPreDelaySec: 0,
    reverbBassRatio: 1, reverbTrebleDecay: 0, reverbEarly: 1, reverbWidth: 1, reverbHiCutHz: 20000, reverbLowCutHz: 20,
  },
  concertHall: {
    reverbAmount: 1, reverbDistance: 0.5, reverbRoomSize: 1, reverbDecayTime: 1.9, reverbPreDelaySec: 0,
    reverbBassRatio: 1, reverbTrebleDecay: 0, reverbEarly: 1, reverbWidth: 1, reverbHiCutHz: 20000, reverbLowCutHz: 20,
  },
  cathedral: {
    reverbAmount: 0.55, reverbDistance: 0.55, reverbRoomSize: 1.8, reverbDecayTime: 3.2, reverbPreDelaySec: 0,
    reverbBassRatio: 1, reverbTrebleDecay: 0, reverbEarly: 1, reverbWidth: 1.1, reverbHiCutHz: 20000, reverbLowCutHz: 20,
  },
}

export const ROOM_ORDER: RoomId[] = ['standard', 'smallRoom', 'studio', 'smallHall', 'concertHall', 'cathedral']

/** The room type the settings match, or null (shown as Custom). */
export function matchingRoom(s: RoomValues): RoomId | null {
  for (const id of ROOM_ORDER) {
    const p = ROOM_PRESETS[id]
    if (ROOM_KEYS.every((k) => Math.abs(p[k] - s[k]) < 1e-6)) return id
  }
  return null
}
