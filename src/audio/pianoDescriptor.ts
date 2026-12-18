import type { SmplrGroup, SmplrJson, SmplrRegion } from 'smplr'
import { PEDAL_NOISE_SAMPLES } from './pedalNoise'

/**
 * Builds a `SmplrJson` descriptor for The bitKlavier Grand, Piano Bar mic
 * image (Steinway D, Princeton University, CC BY 4.0), 44.1 kHz / 16-bit
 * package: 30 sampled keys (every minor third from A0 to C8) x 16 velocity
 * layers. The files are trimmed, faded and re-encoded by
 * `scripts/prepare-bitklavier.mjs` (the recorded level is kept; the noise floor above ~1 kHz is gated out) and served as
 * `<note>v<layer>.ogg` plus an AAC `.m4a` twin for browsers that cannot decode
 * Ogg; `s` stands for a sharp (`Ds3` = D#3) because `#` would be read as a URL
 * fragment. Intermediate pitches are made by smplr's pitch-shifting of the
 * nearest sample. The set also holds the four damper-pedal noises
 * (`pedalD1` / `pedalD2` / `pedalU1` / `pedalU2`, see `pedalNoise.ts`).
 *
 * Sample-side prep (NOT done in this file): `scripts/prepare-bitklavier.mjs`
 * (fetch + build) and `scripts/upload-r2.sh`. Production fetches come from
 * `samples.notefall.app`; Cache Storage (`sampleCache.ts`) makes the one-time
 * download invisible afterwards.
 *
 * Levels (loudness over velocity). The recording's own layers carry the
 * dynamics: soft to loud spans 26 dB over the 16 layers (`LAYER_LEVEL_DB`).
 * smplr applies `(v/127)^2` gain to every voice (`midiVelToGain`) AND uses the
 * same velocity to pick the layer, so left alone the quadratic would stack a
 * second, steeper dynamic curve on top of the recorded one. It cannot be
 * switched off (smplr ignores SFZ `ampVelCurve`; the only lever is a per-group
 * `volume`, dB), so each layer's `volume` cancels the quadratic at the layer's
 * centre velocity (`velocityCompensation` 1 = fully; 0 = leave smplr's curve)
 * and the quadratic only interpolates inside the layer's 8-velocity range. One
 * uniform trim (`TRIM_DB`) sets the overall level (the loudest layer peaks
 * about 6.5 dB above its file; the loudest chords with the pedal pass 0 dBFS before the limiter, which holds them). The cancel alone is not monotone at
 * the soft end (layer 1 spans 1..8, so the quadratic climbs 36 dB inside it and
 * ends louder than layer 2's start), so a layer is lowered just enough to end
 * `MONOTONE_STEP_DB` below the next layer's start; checked from the loudest layer down, so the loud layers (11 up
 * at full compensation) are exactly the recording's levels and only layers 1-10
 * are pulled down (26.6 / 13.0 / 7.9 / 4.8 / 3.4 / 1.8 / 0.9 / 0.9 / 0.3 /
 * 0.1 dB at full compensation). The result rises strictly with velocity 1..127
 * at every compensation value (`velocityGainDb` is the whole curve).
 */

// 30 sampled root keys — every minor third from A0 (MIDI 21) to C8
// (MIDI 108). File names use "s" for sharp (e.g. `Ds1` = D♯1): URLs with `#` would be parsed
// as fragments by fetch, so the "s" convention is mandatory rather
// than cosmetic.
const SAMPLED_KEYS: ReadonlyArray<readonly [string, number]> = [
  ['A0', 21],
  ['C1', 24],
  ['Ds1', 27],
  ['Fs1', 30],
  ['A1', 33],
  ['C2', 36],
  ['Ds2', 39],
  ['Fs2', 42],
  ['A2', 45],
  ['C3', 48],
  ['Ds3', 51],
  ['Fs3', 54],
  ['A3', 57],
  ['C4', 60],
  ['Ds4', 63],
  ['Fs4', 66],
  ['A4', 69],
  ['C5', 72],
  ['Ds5', 75],
  ['Fs5', 78],
  ['A5', 81],
  ['C6', 84],
  ['Ds6', 87],
  ['Fs6', 90],
  ['A6', 93],
  ['C7', 96],
  ['Ds7', 99],
  ['Fs7', 102],
  ['A7', 105],
  ['C8', 108],
]

const VELOCITY_LAYERS = 16

/** The piano's keys (A0..C8). Only these sound; the pedal noises sit below them as pseudo-notes. */
export const PIANO_LOW_MIDI = 21
export const PIANO_HIGH_MIDI = 108

/**
 * For each sampled root, compute the [low, high] MIDI range it covers
 * by splitting the gap to its neighbours roughly in half. Low end
 * extends to 21 (A0); high end extends to 108 (C8) so the topmost
 * sample owns any keys above it.
 */
function computeKeyRanges(): Array<{
  name: string
  midi: number
  range: [number, number]
}> {
  const sorted = [...SAMPLED_KEYS].sort((a, b) => a[1] - b[1])
  const out: Array<{ name: string; midi: number; range: [number, number] }> = []
  for (let i = 0; i < sorted.length; i++) {
    const [name, midi] = sorted[i]
    const prev = sorted[i - 1]?.[1] ?? 21
    const next = sorted[i + 1]?.[1] ?? 108
    const low = i === 0 ? 21 : Math.floor((prev + midi) / 2) + 1
    const high = i === sorted.length - 1 ? 108 : Math.floor((midi + next) / 2)
    out.push({ name, midi, range: [low, high] })
  }
  return out
}

/**
 * Default value used to seed a new piano build. Changes at runtime go
 * through `setGroupVolumeCompensation` which mutates the live
 * descriptor (smplr re-reads `group.volume` on every `start()`).
 * 1 = the recorded dynamics only (see "Levels" above).
 */
export const DEFAULT_VELOCITY_COMPENSATION = 1

/** Level of each recorded layer (dBFS): loudest 250 ms RMS in the first 2 s, median over the 30 keys. */
const LAYER_LEVEL_DB = [
  -43.7, -41.5, -38.9, -36.9, -34.5, -32.9, -31.2, -29.0, -27.7, -26.2, -24.7, -23.1, -21.5,
  -19.9, -18.6, -17.3,
]
/** Gain (dB) added to every layer: overall level only (and, through the pedal noises' groups, theirs). */
const TRIM_DB = 6.5
/**
 * The pedal noises (`pedalNoise.ts`) are groups of their own after the 16 note
 * layers: one region each at a pseudo-note below A0, every velocity, so
 * smplr's `(v/127)^2` is the only level control. Their `volume` is the notes'
 * uniform trim (the recordings share the notes' session, microphones and gain,
 * so the relative level is the recorded one) plus this headroom, which lets the
 * volume setting (0..0.5 in the app) be scaled without clipping the velocity range.
 */
export const PEDAL_NOISE_HEADROOM_DB = 6.02

/** Smallest rise (dB) from one layer's last velocity to the next layer's first. */
const MONOTONE_STEP_DB = 0.1

/** smplr's per-voice gain at velocity v, dB. */
const smplrDb = (v: number): number => 40 * Math.log10(v / 127)

function layerRange(layer: number): [number, number] {
  return [
    Math.max(1, Math.round(((layer - 1) * 127) / VELOCITY_LAYERS) + 1),
    Math.round((layer * 127) / VELOCITY_LAYERS),
  ]
}

/** Per-group `volume` (dB), index 0 = layer 1, at compensation level `c`. */
function computeLayerVolumes(compensation: number): number[] {
  const volume: number[] = new Array(VELOCITY_LAYERS)
  for (let i = VELOCITY_LAYERS - 1; i >= 0; i--) {
    const [lo, hi] = layerRange(i + 1)
    volume[i] = TRIM_DB - compensation * smplrDb((lo + hi) / 2)
    if (i < VELOCITY_LAYERS - 1) {
      // Never end above where the next layer starts.
      const nextStart =
        LAYER_LEVEL_DB[i + 1] + volume[i + 1] + smplrDb(layerRange(i + 2)[0])
      volume[i] = Math.min(volume[i], nextStart - MONOTONE_STEP_DB - LAYER_LEVEL_DB[i] - smplrDb(hi))
    }
  }
  return volume
}

/**
 * Playback level (dB, relative to full scale files) at MIDI velocity `v`
 * (1..127) for a compensation level: the recorded layer level + the layer's
 * `volume` + smplr's `(v/127)^2`. Strictly increasing in `v`.
 */
export function velocityGainDb(velocity: number, compensation: number = DEFAULT_VELOCITY_COMPENSATION): number {
  const volumes = computeLayerVolumes(compensation)
  for (let layer = 1; layer <= VELOCITY_LAYERS; layer++) {
    const [lo, hi] = layerRange(layer)
    if (velocity >= lo && velocity <= hi) return LAYER_LEVEL_DB[layer - 1] + volumes[layer - 1] + smplrDb(velocity)
  }
  return -Infinity
}

export function buildPianoDescriptor(
  baseUrl: string,
  compensation: number = DEFAULT_VELOCITY_COMPENSATION,
): SmplrJson {
  const keyRanges = computeKeyRanges()
  const volumes = computeLayerVolumes(compensation)
  const groups: SmplrGroup[] = []
  for (let layer = 1; layer <= VELOCITY_LAYERS; layer++) {
    // Evenly partition velocity 1..127 across the 16 layers.
    // smplr's velRange is inclusive at both ends.
    const [vLow, vHigh] = layerRange(layer)
    // NOTE: use `pitch` + `keyRange`, NOT `key`. smplr's
    // processRegion collapses keyRange to `[key, key]` when `key` is
    // set, which would make the region match only the sampled root
    // and leave the in-between semitones silent. `pitch` tells smplr
    // what native pitch the buffer was recorded at so the pitch-
    // shift for keys inside `keyRange` is computed correctly.
    const regions: SmplrRegion[] = keyRanges.map((k) => ({
      sample: `${k.name}v${layer}`,
      pitch: k.midi,
      keyRange: k.range,
    }))
    groups.push({
      velRange: [vLow, vHigh],
      volume: volumes[layer - 1],
      regions,
    })
  }
  for (const { name, note } of PEDAL_NOISE_SAMPLES) {
    groups.push({
      velRange: [1, 127],
      volume: TRIM_DB + PEDAL_NOISE_HEADROOM_DB,
      regions: [{ sample: name, key: note }],
    })
  }
  return {
    meta: {
      name: 'The bitKlavier Grand (Piano Bar)',
      license: 'CC BY 4.0',
      source: 'https://doi.org/10.34770/r75s-9j74',
    },
    samples: {
      baseUrl,
      // smplr takes the first the browser can play; Safari builds without
      // Ogg decoding get the AAC twins.
      formats: ['ogg', 'm4a'],
    },
    groups,
  }
}

/**
 * Mutate the per-group `volume` of an already-built descriptor.
 * smplr's `RegionMatcher` keeps each group by reference (`groupRef`),
 * and `Smplr.start()` calls `resolveParams` which re-reads
 * `group.volume` on every voice, so subsequent notes pick up the new
 * value without reloading samples or reconstructing the instrument.
 * Currently-sounding voices keep their previously-set gain.
 */
export function applyVelocityCompensation(
  descriptor: SmplrJson,
  compensation: number,
): void {
  const volumes = computeLayerVolumes(compensation)
  for (let i = 0; i < volumes.length; i++) {
    descriptor.groups[i].volume = volumes[i]
  }
}

/** Sample names of the four pedal noises: small, always resident. */
export const PEDAL_SAMPLE_NAMES: readonly string[] = PEDAL_NOISE_SAMPLES.map((p) => p.name)

/** Every note sample (30 roots x 16 layers = 480), roots ascending, layer 1 first within a root. */
export const NOTE_SAMPLE_NAMES: readonly string[] = (() => {
  const out: string[] = []
  for (const k of computeKeyRanges()) for (let layer = 1; layer <= VELOCITY_LAYERS; layer++) out.push(`${k.name}v${layer}`)
  return out
})()

const KEY_RANGES = computeKeyRanges()

/** Index of the sampled root that owns `midi` (A0..C8), or -1. */
function rootIndexOf(midi: number): number {
  for (let i = 0; i < KEY_RANGES.length; i++) {
    const [lo, hi] = KEY_RANGES[i].range
    if (midi >= lo && midi <= hi) return i
  }
  return -1
}

/** The velocity layer (1..16) that owns MIDI velocity `v` (1..127), or 0. */
function layerOf(v: number): number {
  for (let layer = 1; layer <= VELOCITY_LAYERS; layer++) {
    const [lo, hi] = layerRange(layer)
    if (v >= lo && v <= hi) return layer
  }
  return 0
}

/**
 * The sample that sounds for note `midi` at MIDI velocity `v127` (1..127): the same choice smplr's region matcher
 * makes from this descriptor (checked in dev by `audioEngine.verifySampleMapping()`). Empty outside A0..C8.
 */
export function pianoSampleNames(midi: number, v127: number): string[] {
  const root = rootIndexOf(midi)
  const layer = layerOf(v127)
  if (root < 0 || layer === 0) return []
  return [`${KEY_RANGES[root].name}v${layer}`]
}

/**
 * What a player is likely to hit next after `midi` / `v127`: the adjacent sampled roots and the adjacent velocity
 * layers (up to 3 x 3 samples, the played one included).
 */
export function neighbourSampleNames(midi: number, v127: number): string[] {
  const root = rootIndexOf(midi)
  const layer = layerOf(v127)
  if (root < 0 || layer === 0) return []
  const out: string[] = []
  for (let dr = -1; dr <= 1; dr++) {
    const r = root + dr
    if (r < 0 || r >= KEY_RANGES.length) continue
    for (let dl = -1; dl <= 1; dl++) {
      const l = layer + dl
      if (l < 1 || l > VELOCITY_LAYERS) continue
      out.push(`${KEY_RANGES[r].name}v${l}`)
    }
  }
  return out
}
