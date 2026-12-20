import type { InstrumentPreset, PresetRegion } from '../instrument/types'
import type {
  SoundfontFile,
  SoundfontGenerators,
  SoundfontPreset,
  SoundfontZone,
} from './types'
import { SoundfontError } from './types'

/** The file's first piano: bank 0 with the lowest program among 0-7, else the lowest non-drum bank:program, else the first. */
export function defaultPresetKey(presets: readonly SoundfontPreset[]): string {
  const byOrder = (a: SoundfontPreset, b: SoundfontPreset) => a.bank - b.bank || a.program - b.program
  const piano = presets.filter((p) => p.bank === 0 && p.program <= 7).sort(byOrder)[0]
  if (piano) return piano.key
  const melodic = presets.filter((p) => p.bank !== DRUM_BANK).sort(byOrder)[0]
  return (melodic ?? presets[0]).key
}

/** By convention bank 128 holds drum kits. */
export const DRUM_BANK = 128

// A sample that doesn't start at zero would click on attack.
const FADE_IN_SEC = 0.0015
const SPEC_DEFAULT_TIMECENTS = -12000
const INSTANT_TIMECENTS = -11000
const MAX_SUSTAIN_CB = 1440
const PAN_PERMILLE_LIMIT = 500
const INT16_SCALE = 32768
const FULL_RANGE: [number, number] = [0, 127]

type Gen = keyof SoundfontGenerators

function timecentsToSec(tc: number): number {
  return Math.pow(2, tc / 1200)
}

function overlap(...ranges: Array<[number, number] | undefined>): [number, number] | null {
  let lo = 0
  let hi = 127
  for (const r of ranges) {
    if (!r) continue
    lo = Math.max(lo, r[0])
    hi = Math.min(hi, r[1])
  }
  return lo <= hi ? [lo, hi] : null
}

function isFull(r: [number, number]): boolean {
  return r[0] <= FULL_RANGE[0] && r[1] >= FULL_RANGE[1]
}

function instrumentGen(zone: SoundfontZone, global: SoundfontZone | undefined, gen: Gen): number | undefined {
  return zone.gens[gen] ?? global?.gens[gen]
}

function presetGenOffset(zone: SoundfontZone, global: SoundfontZone | undefined, gen: Gen): number {
  return zone.gens[gen] ?? global?.gens[gen] ?? 0
}

function summedGen(
  iz: SoundfontZone,
  ig: SoundfontZone | undefined,
  pz: SoundfontZone,
  pg: SoundfontZone | undefined,
  gen: Gen,
  specDefault: number,
): number {
  return (instrumentGen(iz, ig, gen) ?? specDefault) + presetGenOffset(pz, pg, gen)
}

/** The most Float32 sample memory one preset may take once decoded; a bigger one is refused before any decoding. */
export const MAX_DECODED_BYTES = 1024 ** 3

/** Float32 bytes of the samples the preset's zones point at (each distinct sample once). */
export function presetDecodedBytes(file: SoundfontFile, presetKey: string): number {
  const sfPreset = file.presets.find((p) => p.key === presetKey)
  if (!sfPreset) throw new SoundfontError(`No such preset: ${presetKey}`)
  const used = new Set<number>()
  for (const pz of sfPreset.zones) {
    for (const iz of file.instruments[pz.instrument]?.zones ?? []) used.add(iz.sample)
  }
  let bytes = 0
  for (const i of used) {
    const length = file.samples[i]?.data.length ?? 0
    if (length >= 2) bytes += length * Float32Array.BYTES_PER_ELEMENT
  }
  return bytes
}

/**
 * `reuse` holds the buffers an earlier call made for this same file and preset (the realtime piano's, for the
 * export): they are shared, never changed, and nothing is decoded again.
 */
export function soundfontToPreset(
  file: SoundfontFile,
  presetKey: string,
  ctx: BaseAudioContext,
  reuse?: ReadonlyMap<string, AudioBuffer>,
): { preset: InstrumentPreset; buffers: Map<string, AudioBuffer> } {
  const sfPreset = file.presets.find((p) => p.key === presetKey)
  if (!sfPreset) throw new SoundfontError(`No such preset: ${presetKey}`)
  if (!reuse) {
    const bytes = presetDecodedBytes(file, presetKey)
    if (bytes > MAX_DECODED_BYTES) {
      const mb = (n: number) => Math.round(n / 1024 ** 2)
      throw new SoundfontError(`The preset's samples need ${mb(bytes)} MB decoded (the limit is ${mb(MAX_DECODED_BYTES)} MB)`)
    }
  }

  const regions: PresetRegion[] = []
  const buffers = new Map<string, AudioBuffer>()

  const bufferFor = (index: number): string | null => {
    const name = `s${index}`
    if (buffers.has(name)) return name
    const shared = reuse?.get(name)
    if (shared) {
      buffers.set(name, shared)
      return name
    }
    const sample = file.samples[index]
    if (!sample || sample.data.length < 2) return null
    let buffer: AudioBuffer
    try {
      buffer = ctx.createBuffer(1, sample.data.length, sample.rate)
    } catch {
      return null // a sample rate the browser can't play
    }
    const out = buffer.getChannelData(0)
    for (let i = 0; i < out.length; i++) out[i] = sample.data[i] / INT16_SCALE
    const fade = Math.min(out.length, Math.ceil(FADE_IN_SEC * sample.rate))
    for (let i = 0; i < fade; i++) out[i] *= i / fade
    buffers.set(name, buffer)
    return name
  }

  for (const pz of sfPreset.zones) {
    const inst = file.instruments[pz.instrument]
    if (!inst) continue
    for (const iz of inst.zones) {
      const sample = file.samples[iz.sample]
      if (!sample) continue
      const keyRange = overlap(
        iz.keyRange ?? inst.globalZone?.keyRange,
        pz.keyRange ?? sfPreset.globalZone?.keyRange,
      )
      const velRange = overlap(
        iz.velRange ?? inst.globalZone?.velRange,
        pz.velRange ?? sfPreset.globalZone?.velRange,
      )
      if (!keyRange || !velRange) continue
      const name = bufferFor(iz.sample)
      if (!name) continue

      const ig = inst.globalZone
      const pg = sfPreset.globalZone
      const rate = sample.rate

      const rootGen = instrumentGen(iz, ig, 'rootKey')
      const root = rootGen !== undefined && rootGen >= 0 && rootGen <= 127 ? rootGen : sample.originalPitch
      const region: PresetRegion = { sample: name, pitch: root }
      if (!isFull(keyRange)) region.keyRange = keyRange
      if (!isFull(velRange)) region.velRange = velRange

      const attenuationCb = summedGen(iz, ig, pz, pg, 'attenuationCb', 0)
      if (attenuationCb > 0) region.volume = -attenuationCb / 10

      const cents =
        summedGen(iz, ig, pz, pg, 'coarseTuneSemitones', 0) * 100 +
        summedGen(iz, ig, pz, pg, 'fineTuneCents', 0) +
        sample.pitchCorrectionCents
      if (cents !== 0) region.detuneCents = cents

      const panPermille = summedGen(iz, ig, pz, pg, 'panPermille', 0)
      const pan = Math.max(-PAN_PERMILLE_LIMIT, Math.min(PAN_PERMILLE_LIMIT, panPermille)) / PAN_PERMILLE_LIMIT
      if (pan !== 0) region.pan = pan

      const startOffsetFrames = instrumentGen(iz, ig, 'startOffsetFrames') ?? 0
      if (startOffsetFrames > 0) region.offsetSeconds = startOffsetFrames / rate

      const mode = instrumentGen(iz, ig, 'sampleModes') ?? 0
      if (mode === 1 || mode === 3) {
        const start = sample.loopStartFrame + (instrumentGen(iz, ig, 'loopStartOffsetFrames') ?? 0)
        const end = sample.loopEndFrame + (instrumentGen(iz, ig, 'loopEndOffsetFrames') ?? 0)
        if (start >= 0 && end > start && end <= sample.data.length) {
          region.loop = true
          region.loopStartSeconds = start / rate
          region.loopEndSeconds = end / rate
        }
      }

      // The release stays the app's Release setting.
      const attackTc = summedGen(iz, ig, pz, pg, 'attackTimecents', SPEC_DEFAULT_TIMECENTS)
      const holdTc = summedGen(iz, ig, pz, pg, 'holdTimecents', SPEC_DEFAULT_TIMECENTS)
      const sustainCb = Math.max(0, Math.min(MAX_SUSTAIN_CB, summedGen(iz, ig, pz, pg, 'sustainCb', 0)))
      if (attackTc > INSTANT_TIMECENTS) region.ampAttackSeconds = timecentsToSec(attackTc)
      if (holdTc > INSTANT_TIMECENTS) region.ampHoldSeconds = timecentsToSec(holdTc)
      if (sustainCb > 0) {
        region.ampDecaySeconds = timecentsToSec(summedGen(iz, ig, pz, pg, 'decayTimecents', SPEC_DEFAULT_TIMECENTS))
        region.ampSustainLevel = Math.pow(10, -sustainCb / 200)
      }

      regions.push(region)
    }
  }

  if (regions.length === 0) throw new SoundfontError('The preset has no playable samples')
  return {
    preset: { name: sfPreset.name, groups: [{ regions }] },
    buffers,
  }
}
