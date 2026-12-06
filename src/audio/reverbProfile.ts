/**
 * Per-band shape of the reverb, as numbers measured once from a real hall's
 * impulse response (nine bands, the same split as the tail model). Only these
 * derived values are stored; nothing of the recording itself.
 *
 * Levels are mean power per sample of the band's late-field signal, in dB
 * relative to the energy of an ideal (flat) direct sound in the same band, at
 * the measured seat (~6.4 m from the source). The direct sound is the first
 * millisecond; the table starts right after it (the first stage-floor
 * reflection is already in the 3 ms knot). Bands are sharp (8th order), so
 * each band has its own decay.
 */

/** Times (ms after the direct sound) the level table is sampled at. */
export const PROFILE_KNOTS_MS = [3, 5, 8, 12, 18, 25, 35, 50, 70, 100, 140, 200, 260]

/** Level per band (rows, lowest first) at each knot, dB. Past the last knot the level falls at the band's decay. */
export const PROFILE_LEVEL_DB: number[][] = [
  [-24.8, -24.8, -25.3, -24.8, -24.8, -34.0, -27.8, -24.1, -28.9, -28.8, -28.1, -27.5, -32.4],
  [-22.0, -21.8, -21.8, -29.6, -23.5, -26.3, -24.8, -32.1, -26.6, -35.1, -33.9, -32.7, -30.6],
  [-25.3, -25.3, -26.9, -25.3, -25.3, -26.5, -28.3, -31.2, -31.7, -34.2, -29.8, -33.0, -34.5],
  [-29.9, -29.9, -29.9, -29.9, -29.9, -29.9, -32.9, -38.8, -34.9, -32.0, -31.7, -33.0, -32.7],
  [-18.5, -40.0, -30.8, -22.8, -31.3, -34.3, -33.7, -39.1, -36.8, -31.7, -31.4, -33.0, -34.8],
  [-21.8, -41.7, -39.4, -33.6, -31.7, -36.1, -34.3, -39.1, -39.9, -31.5, -33.9, -36.7, -36.5],
  [-25.2, -41.5, -37.5, -32.7, -38.1, -37.5, -40.2, -39.4, -40.2, -31.9, -34.6, -37.9, -39.0],
  [-32.6, -49.8, -39.5, -43.4, -41.0, -43.0, -47.4, -48.7, -47.4, -40.4, -44.1, -49.0, -50.1],
  [-45.1, -63.3, -50.8, -53.3, -53.9, -53.6, -63.1, -63.6, -65.7, -58.4, -63.5, -70.7, -76.2],
]

/** Late decay (RT60, seconds, measured after 260 ms) per band; the lowest band takes the next one's value. */
export const PROFILE_TAIL_T = [2.67, 2.67, 2.57, 2.89, 3.48, 2.90, 2.31, 1.43, 0.59]

/**
 * `reverbDecayTime` is relative to this (seconds): the measured late decay of
 * the mid bands (about 3.2 s) raised until a setting of x s reads as an RT of
 * x s in the mid octaves (the early part of a real decay is faster than its
 * late slope).
 */
export const PROFILE_MID_T = 3.45

/** Source-to-listener distance of the measurement, metres (the anchor seat of `listening.ts`). */
export const PROFILE_SEAT_METRES = 6.4

/** The direct sound's spectrum at that seat: a low-pass fitted to the measured direct (cutoff Hz, Q in dB as the Web Audio biquad takes it). */
export const PROFILE_DIRECT_CUTOFF = 11172
export const PROFILE_DIRECT_Q_DB = -13.2

/**
 * The discrete early arrivals of the measured hall (after the direct sound):
 * time (ms), polarity relative to the direct sound, group, and energy in three
 * coarse bands (below 800 Hz, 0.8-3.2 kHz, above 3.2 kHz) in dB relative to
 * the energy an ideal direct sound has there (the same reference as the level
 * table). `cluster` = the first reflections within 4 ms, which fuse with the
 * direct sound and colour it; `doubling` = the group about 10 ms behind, which
 * stands 7-13 dB above the diffuse energy around it and reads as a second copy
 * of the sound when played at the measured level; `extra` = the three near
 * 16 ms, which do not stand out. Times scale with the room size.
 */
export type ProfileArrival = { ms: number; sign: 1 | -1; group: 'cluster' | 'doubling' | 'extra'; levelDb: [number, number, number] }
export const PROFILE_ARRIVALS: ProfileArrival[] = [
  { ms: 0.66, sign: 1, group: 'cluster', levelDb: [-1.4, -2.3, -24.9] },
  { ms: 2.24, sign: 1, group: 'cluster', levelDb: [-5.6, -6.8, -11.0] },
  { ms: 2.95, sign: 1, group: 'cluster', levelDb: [-3.4, -4.8, -28.6] },
  { ms: 3.61, sign: -1, group: 'cluster', levelDb: [-5.9, -14.3, -40.9] },
  { ms: 9.25, sign: 1, group: 'doubling', levelDb: [-8.6, -17.2, -30.0] },
  { ms: 10.14, sign: -1, group: 'doubling', levelDb: [-6.8, -13.0, -19.7] },
  { ms: 10.61, sign: 1, group: 'doubling', levelDb: [-5.0, -12.8, -25.0] },
  { ms: 11.07, sign: 1, group: 'doubling', levelDb: [-5.5, -13.2, -21.2] },
  { ms: 15.31, sign: 1, group: 'extra', levelDb: [-12.9, -20.2, -30.2] },
  { ms: 15.76, sign: -1, group: 'extra', levelDb: [-12.3, -18.2, -31.7] },
  { ms: 16.80, sign: -1, group: 'extra', levelDb: [-7.4, -16.8, -30.2] },
]

/** Correction (dB) of the late tail (after ~80 ms, full from 260 ms) per band so the tail's energy over 0.26-2 s equals the measured one. */
export const PROFILE_LATE_TRIM_DB = [-3.7, -5, -3.5, -3.3, -3.3, -2.3, -2.2, -7.9, -12]

/** Modal density (resonances per 100 Hz) of the two lowest bands (20-100 Hz, 100-200 Hz): matches the measured peakiness of the low-frequency spectrum. */
export const PROFILE_MODAL_PER_100HZ = [6, 6]

/** Share of the power of those two bands that is resonances rather than noise. */
export const PROFILE_MODAL_SHARE = [0.5, 0.5]

/**
 * Level correction (dB) of the whole reverb (noise, resonances, arrivals, reflections) per band below 800 Hz. The measured
 * hall has its bass reverb 5-6 dB hotter against the direct sound than its mids (13 against 8 dB wet-to-dry at 125 Hz
 * for a close-mic piano); heard from a seat the bass of a hall's reverb is no louder than its mids, and a piano's own
 * bass is already strong, so the wet-to-dry ratio is brought to the mids' (same at 63 Hz to 1 kHz) and the mids and
 * highs stay exactly as measured.
 */
export const PROFILE_LF_TRIM_DB = [-8, -6, -7, -2, 0, 0, 0, 0, 0]
