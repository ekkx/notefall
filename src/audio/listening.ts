/**
 * Where the listener sits (`reverbDistance`, 0 = at the piano, 1 = far back)
 * and what that does to the DIRECT sound. The reverb's late field is the same
 * from every seat (only its early reflections move with the geometry, see
 * `reverbIr.ts`), so moving away changes the balance between direct sound and
 * room, as in a real hall:
 *
 * - ONE seat is calibrated from a measured hall (`PROFILE_SEAT_METRES`, about
 *   6.4 m): there the direct sound has gain 1 and the spectrum measured at that
 *   seat (a gentle high-frequency roll-off), and a reverb amount of 1 gives the
 *   measured direct-to-reverberant ratio in every band.
 * - The direct sound's level follows the free-field law (1/r) from that seat,
 * - past the seat air absorption takes more of the highs (the usual ~f^2 law,
 *   about 0.1 dB/m at 8 kHz); nearer than the seat the spectrum stays as
 *   measured,
 * - its stereo image narrows (a far listener hears the instrument as a point),
 * - a trim brings the overall loudness most of the way back, so a seat further
 *   away is not simply a quieter piano.
 *
 * Pure functions; the sampler turns them into node settings, in the realtime
 * engine and the offline export alike.
 */
import { PROFILE_DIRECT_CUTOFF, PROFILE_DIRECT_Q_DB, PROFILE_SEAT_METRES } from './reverbProfile'

/** Closest and farthest listening distance, metres. */
const MIN_METRES = 1.5
const MAX_METRES = 30
/** How much of the loudness change from the distance the trim takes back (0..1). */
const LOUDNESS_COMPENSATION = 0.8
/** Air absorption: dB per metre per kHz squared (about 0.1 dB/m at 8 kHz). */
const AIR_DB_PER_M_KHZ2 = 0.0016

export const listeningMetres = (position: number): number =>
  MIN_METRES * Math.pow(MAX_METRES / MIN_METRES, Math.max(0, Math.min(1, position)))

export type DryMix = {
  /** Linear gain of the direct sound. */
  gain: number
  /** Low-pass cutoff (Hz) of the direct sound. */
  cutoff: number
  /** Q of that low-pass, in dB (the Web Audio biquad's unit). */
  q: number
  /** Stereo width of the direct sound: 1 = as recorded, 0 = mono. */
  width: number
}

export function dryMix(position: number): DryMix {
  const p = Math.max(0, Math.min(1, position))
  const r = listeningMetres(p)
  // Past the measured seat, the extra air path: the frequency where it alone
  // costs 3 dB, combined with the measured roll-off as two cascaded losses.
  let cutoff = PROFILE_DIRECT_CUTOFF
  if (r > PROFILE_SEAT_METRES) {
    const fAirKhz = Math.sqrt(3 / (AIR_DB_PER_M_KHZ2 * (r - PROFILE_SEAT_METRES)))
    const fAir = fAirKhz * 1000
    cutoff = 1 / Math.sqrt(1 / (cutoff * cutoff) + 1 / (fAir * fAir))
  }
  return {
    gain: PROFILE_SEAT_METRES / r,
    cutoff,
    q: PROFILE_DIRECT_Q_DB,
    width: 1 - 0.5 * p * p,
  }
}

/**
 * Loudness the trim aims for: the total power (direct + reverb, for a
 * piano-like spectrum, see `pianoEnergy` in `reverbIr.ts`) it normalises to.
 * Calibrated so the default concert-hall seat is as loud as it was before the
 * reverb took its shape from a measured hall (which is much wetter: the
 * measured balance would otherwise be 8 dB louder).
 */
const LOUDNESS_TARGET = 1.83

/**
 * Output trim that keeps the overall loudness about steady across seats and
 * rooms. `wetPower` = amount² x the IR's energy (what the reverb adds to a
 * steady signal); the direct sound's power is its gain squared. 80 % of the
 * loudness change is taken back (the measured loudness follows total power
 * to about the power 0.75).
 */
export function loudnessTrim(position: number, wetPower: number): number {
  const g = dryMix(position).gain
  return Math.pow(LOUDNESS_TARGET / (g * g + wetPower), 0.5 * LOUDNESS_COMPENSATION)
}
