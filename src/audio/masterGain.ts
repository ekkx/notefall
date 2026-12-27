// The master gain (`Settings.masterGainDb`): everything that sounds in the song (piano and
// accompaniment) passes it, before the output limiter (`masterBus.ts`), the same live and in an
// export. 0 dB = unity.

export const MASTER_GAIN_MIN_DB = -12
export const MASTER_GAIN_MAX_DB = 6
export const MASTER_GAIN_STEP_DB = 0.5

/** Into range (a project file can hold anything); not a number = 0 dB. */
export function clampMasterGainDb(db: number): number {
  if (!Number.isFinite(db)) return 0
  return Math.max(MASTER_GAIN_MIN_DB, Math.min(MASTER_GAIN_MAX_DB, db))
}

/** `clampMasterGainDb` on the control's step grid. */
export function snapMasterGainDb(db: number): number {
  return clampMasterGainDb(Math.round(db / MASTER_GAIN_STEP_DB) * MASTER_GAIN_STEP_DB)
}

export const dbToGain = (db: number): number => Math.pow(10, db / 20)

/**
 * Saved settings from before the gain covered the whole mix hold it as `pianoGainDb`: read it as
 * `masterGainDb`, so the level is kept. A `masterGainDb` that is already there wins.
 */
export function carryMasterGain<T extends object>(saved: T): T & { masterGainDb?: number } {
  const old = saved as T & { pianoGainDb?: unknown; masterGainDb?: number }
  if (old.masterGainDb !== undefined || typeof old.pianoGainDb !== 'number') return old
  return { ...old, masterGainDb: old.pianoGainDb }
}
