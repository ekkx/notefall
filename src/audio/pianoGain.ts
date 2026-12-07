// The piano's own gain (`Settings.pianoGainDb`): applied to the sampled piano only, after the reverb
// and before the output limiter (`sampler.ts`), the same live and in an export. 0 dB = unity.

export const PIANO_GAIN_MIN_DB = -12
export const PIANO_GAIN_MAX_DB = 6
export const PIANO_GAIN_STEP_DB = 0.5

/** Into range (a project file can hold anything); not a number = 0 dB. */
export function clampPianoGainDb(db: number): number {
  if (!Number.isFinite(db)) return 0
  return Math.max(PIANO_GAIN_MIN_DB, Math.min(PIANO_GAIN_MAX_DB, db))
}

/** `clampPianoGainDb` on the control's step grid. */
export function snapPianoGainDb(db: number): number {
  return clampPianoGainDb(Math.round(db / PIANO_GAIN_STEP_DB) * PIANO_GAIN_STEP_DB)
}

export const dbToGain = (db: number): number => Math.pow(10, db / 20)
