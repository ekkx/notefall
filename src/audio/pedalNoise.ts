/**
 * Damper-pedal noises: the swish of the dampers lifting off the strings and
 * falling back onto them. Four recordings of the same piano and microphones as
 * the notes (`pedalD1` / `pedalD2` = pedal down, a soft and a full press;
 * `pedalU1` / `pedalU2` = pedal up), played as samples at fixed pseudo-notes
 * outside the keyboard's range.
 *
 * What triggers them is decided here, once, for every source: the realtime
 * engine (song pedal events, live MIDI pedal) and the offline export walk the
 * same `PedalNoiseTracker`, so a rendered file has the same noises as the
 * live view.
 */
export type PedalNoiseKind = 'down' | 'up'

/** Sample names and the pseudo-note each is played at (below A0, never a key). */
export const PEDAL_NOISE_SAMPLES = [
  { name: 'pedalD1', note: 0 },
  { name: 'pedalD2', note: 1 },
  { name: 'pedalU1', note: 2 },
  { name: 'pedalU2', note: 3 },
] as const

/**
 * The pedal counts as pressed above this and as released below `RELEASE_AT`
 * (a band around the dampers' touch point, `pedalDepth.DAMPER_TOUCH` = 0.15:
 * where the dampers first leave the strings), so a pedal resting near the touch
 * point does not chatter.
 */
const PRESS_AT = 0.2
const RELEASE_AT = 0.1
/** No second noise within this many seconds of the last (a fluttering pedal). */
const MIN_GAP = 0.05
/** Speed (full strokes per second) at which a move counts as a full-strength one. */
const FULL_SPEED = 3
/** A gap between two pedal events longer than this means the move was one jump. */
const RAMP_GAP = 0.25

export type PedalNoiseEvent = { kind: PedalNoiseKind; strength: number }

/** Follows one pedal's CC64 (0..1) and says when a noise is due. */
export class PedalNoiseTracker {
  private down = false
  private value = 0
  private time = Number.NEGATIVE_INFINITY
  private lastNoise = Number.NEGATIVE_INFINITY

  /** Take the pedal's state as it is (seek, restart, muted pedal): no noise. The next move may lie before the last noise's time. */
  sync(value: number, time = Number.NEGATIVE_INFINITY): void {
    this.value = value
    this.time = time
    this.lastNoise = Number.NEGATIVE_INFINITY
    this.down = value > PRESS_AT || (this.down && value > RELEASE_AT)
  }

  /** A CC64 event at `time` (seconds, any clock, only differences matter). */
  feed(value: number, time: number): PedalNoiseEvent | null {
    const dv = Math.abs(value - this.value)
    const dt = time - this.time
    // One jump (a switch pedal, or the first event after a pause) is as fast as
    // a pedal gets; events close together describe a ramp and give its speed.
    const speed = dt > 0 && dt <= RAMP_GAP ? dv / Math.max(dt, 0.005) : dv / 0.02
    this.value = value
    this.time = time
    let kind: PedalNoiseKind | null = null
    if (!this.down && value > PRESS_AT) kind = 'down'
    else if (this.down && value < RELEASE_AT) kind = 'up'
    else return null
    this.down = kind === 'down'
    if (time - this.lastNoise < MIN_GAP) return null
    this.lastNoise = time
    return { kind, strength: Math.min(1, speed / FULL_SPEED) }
  }
}

/** The sample and the 0..127 velocity to play a noise with. */
export function pedalNoiseVoice(
  kind: PedalNoiseKind,
  strength: number,
  volume: number,
): { note: number; velocity: number } {
  const s = Math.min(1, Math.max(0, strength))
  // Below half strength the soft recording, above it the full one; each is
  // scaled so the step between them is small (the recordings' peaks are 13.5 dB
  // apart for the press, 4.3 dB for the release).
  let sample: number
  let factor: number
  if (kind === 'down') {
    sample = s < 0.5 ? 0 : 1
    factor = s < 0.5 ? 0.6 + 0.8 * s : 0.5 + (s - 0.5)
  } else {
    sample = s < 0.5 ? 2 : 3
    factor = s < 0.5 ? 0.7 + 0.6 * s : 0.6 + 0.8 * (s - 0.5)
  }
  // The group's `volume` carries +6 dB of headroom (`PEDAL_NOISE_HEADROOM_DB`
  // in pianoDescriptor), smplr's gain is (v/127)^2 in amplitude: volume 1 =
  // the recording at the notes' level.
  const amp = Math.max(0, volume) * factor
  const velocity = Math.max(1, Math.min(127, Math.round(127 * Math.sqrt(amp / 2))))
  return { note: PEDAL_NOISE_SAMPLES[sample].note, velocity }
}
