import type {
  SoundfontFile,
  SoundfontGenerators,
  SoundfontInstrument,
  SoundfontPreset,
  SoundfontZone,
} from './types'
import { SoundfontError } from './types'

// SF2 spec, section 8.1.2.
const SF2_GENERATOR_ID = {
  startAddrsOffset: 0,
  endAddrsOffset: 1,
  startLoopAddrsOffset: 2,
  endLoopAddrsOffset: 3,
  startAddrsCoarseOffset: 4,
  pan: 17,
  attackVolEnv: 34,
  holdVolEnv: 35,
  decayVolEnv: 36,
  sustainVolEnv: 37,
  keyRange: 43,
  velRange: 44,
  startLoopAddrsCoarseOffset: 45,
  initialAttenuation: 48,
  endLoopAddrsCoarseOffset: 50,
  coarseTune: 51,
  fineTune: 52,
  sampleModes: 54,
  overridingRootKey: 58,
} as const

const FRAMES_PER_COARSE_UNIT = 32768

type RawGen = { value?: number; range?: { lo: number; hi: number } }
type RawZone = {
  keyRange?: { lo: number; hi: number }
  generators: Record<number, RawGen | undefined>
}

function num(z: RawZone, id: number): number | undefined {
  return z.generators[id]?.value
}

function sumAddress(z: RawZone, fine: number, coarse: number): number | undefined {
  const f = num(z, fine)
  const c = num(z, coarse)
  if (f === undefined && c === undefined) return undefined
  return (f ?? 0) + (c ?? 0) * FRAMES_PER_COARSE_UNIT
}

function range(r: { lo: number; hi: number } | undefined): [number, number] | undefined {
  return r ? [r.lo, r.hi] : undefined
}

function convertZone(z: RawZone): SoundfontZone {
  const gens: SoundfontGenerators = {}
  const set = <K extends keyof SoundfontGenerators>(k: K, v: number | undefined) => {
    if (v !== undefined) gens[k] = v
  }
  const id = SF2_GENERATOR_ID
  set('startOffsetFrames', sumAddress(z, id.startAddrsOffset, id.startAddrsCoarseOffset))
  set('loopStartOffsetFrames', sumAddress(z, id.startLoopAddrsOffset, id.startLoopAddrsCoarseOffset))
  set('loopEndOffsetFrames', sumAddress(z, id.endLoopAddrsOffset, id.endLoopAddrsCoarseOffset))
  set('panPermille', num(z, id.pan))
  set('attackTimecents', num(z, id.attackVolEnv))
  set('holdTimecents', num(z, id.holdVolEnv))
  set('decayTimecents', num(z, id.decayVolEnv))
  set('sustainCb', num(z, id.sustainVolEnv))
  set('attenuationCb', num(z, id.initialAttenuation))
  set('coarseTuneSemitones', num(z, id.coarseTune))
  set('fineTuneCents', num(z, id.fineTune))
  set('sampleModes', num(z, id.sampleModes))
  set('rootKey', num(z, id.overridingRootKey))
  return {
    keyRange: range(z.keyRange ?? z.generators[id.keyRange]?.range),
    velRange: range(z.generators[id.velRange]?.range),
    gens,
  }
}

export async function parseSoundfont(bytes: Uint8Array): Promise<SoundfontFile> {
  const { SoundFont2 } = await import('soundfont2')
  let sf: InstanceType<typeof SoundFont2>
  try {
    sf = new SoundFont2(bytes)
  } catch (e) {
    throw new SoundfontError(e instanceof Error ? e.message : 'Not a valid SoundFont file')
  }

  const samples = sf.samples.map((s) => ({
    name: s.header.name,
    rate: s.header.sampleRate,
    originalPitch: s.header.originalPitch,
    pitchCorrectionCents: s.header.pitchCorrection,
    // Already relative to the sample's own data.
    loopStartFrame: s.header.startLoop,
    loopEndFrame: s.header.endLoop,
    data: s.data,
  }))
  const sampleIndex = new Map(sf.samples.map((s, i) => [s, i]))

  // `globalZone` is on the parsed objects but missing from the typings.
  type WithGlobal = { globalZone?: RawZone }
  const instruments: SoundfontInstrument[] = sf.instruments.map((inst) => {
    const g = (inst as unknown as WithGlobal).globalZone
    return {
      name: inst.header.name,
      globalZone: g ? convertZone(g) : undefined,
      zones: inst.zones.map((z) => ({
        ...convertZone(z as unknown as RawZone),
        sample: sampleIndex.get(z.sample) ?? -1,
      })),
    }
  })
  const instrumentIndex = new Map(sf.instruments.map((inst, i) => [inst, i]))

  const presets: SoundfontPreset[] = sf.presets.map((p) => {
    const g = (p as unknown as WithGlobal).globalZone
    return {
      key: `${p.header.bank}:${p.header.preset}`,
      bank: p.header.bank,
      program: p.header.preset,
      name: p.header.name,
      globalZone: g ? convertZone(g) : undefined,
      zones: p.zones.map((z) => ({
        ...convertZone(z as unknown as RawZone),
        instrument: instrumentIndex.get(z.instrument) ?? -1,
      })),
    }
  })

  if (presets.length === 0) throw new SoundfontError('The SoundFont has no presets')
  return { samples, instruments, presets }
}
