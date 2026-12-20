import type { SampleLoader, SmplrGroup, SmplrPreset, SmplrRegion } from 'smplr'
import type {
  InstrumentPreset,
  PresetGroup,
  PresetRegion,
  SampleBufferLookup,
  SampleLoad,
  SampleVoiceEngine,
  VoiceEngineOptions,
} from './types'
// Must load before the first voice: reroutes smplr's linear release into an exponential decay.
import '../smoothRelease'

function toSmplrRegion(r: PresetRegion): SmplrRegion {
  const out: SmplrRegion = { sample: r.sample }
  if (r.pitch !== undefined) out.pitch = r.pitch
  if (r.key !== undefined) out.key = r.key
  if (r.keyRange) out.keyRange = r.keyRange
  if (r.velRange) out.velRange = r.velRange
  if (r.volume !== undefined) out.volume = r.volume
  if (r.detuneCents !== undefined) out.detune = r.detuneCents
  if (r.pan !== undefined) out.pan = r.pan
  if (r.offsetSeconds !== undefined) out.offset = r.offsetSeconds
  if (r.loop !== undefined) out.loop = r.loop
  if (r.loopStartSeconds !== undefined) out.loopStart = r.loopStartSeconds
  if (r.loopEndSeconds !== undefined) out.loopEnd = r.loopEndSeconds
  if (r.ampAttackSeconds !== undefined) out.ampAttack = r.ampAttackSeconds
  if (r.ampHoldSeconds !== undefined) out.ampHold = r.ampHoldSeconds
  if (r.ampDecaySeconds !== undefined) out.ampDecay = r.ampDecaySeconds
  if (r.ampSustainLevel !== undefined) out.ampSustain = r.ampSustainLevel
  return out
}

function toSmplrGroup(g: PresetGroup): SmplrGroup {
  const out: SmplrGroup = { regions: g.regions.map(toSmplrRegion) }
  if (g.velRange) out.velRange = g.velRange
  if (g.volume !== undefined) out.volume = g.volume
  return out
}

const NO_SAMPLE_FILES = { baseUrl: '', formats: [] }

function toSmplrPreset(p: InstrumentPreset): SmplrPreset {
  return {
    meta: { name: p.name, license: p.license, source: p.source },
    samples: p.samples ?? NO_SAMPLE_FILES,
    groups: p.groups.map(toSmplrGroup),
  }
}

/** smplr calls `get` each time a voice starts, so the lookup may change after loading. */
class LookupBufferMap extends Map<string, AudioBuffer> {
  constructor(private readonly lookup: SampleBufferLookup) {
    super()
  }
  override get(sample: string): AudioBuffer | undefined {
    return this.lookup.get(sample)
  }
}

function appSampleLoader(preset: InstrumentPreset, loadSamples: SampleLoad): SampleLoader {
  return {
    async load(_json, options) {
      const report = typeof options === 'function' ? options : options?.onProgress
      const lookup = await loadSamples(preset, report && ((p) => report(p.loaded, p.total)))
      return new LookupBufferMap(lookup)
    },
  } as SampleLoader
}

export async function createVoiceEngine(
  ctx: BaseAudioContext,
  { preset, buffers, destination, loadSamples, offline, onProgress }: VoiceEngineOptions,
): Promise<SampleVoiceEngine> {
  const { Instrument, Scheduler } = await import('smplr')

  // The stock Sampler takes no pre-decoded buffers next to a preset.
  const PresetInstrument = Instrument<{ preset: SmplrPreset; buffers?: Map<string, AudioBuffer> }>(
    (_ctx, options, smplr) => smplr.loadInstrument(options.preset, { buffers: options.buffers }),
  )

  const presetSharedWithSmplr = toSmplrPreset(preset)
  // smplr's default scheduler defers notes to a setInterval that never fires while an OfflineAudioContext renders.
  const offlineScheduler = offline ? Scheduler(ctx, { lookaheadMs: Number.POSITIVE_INFINITY }) : undefined
  const instrument = PresetInstrument(ctx, {
    preset: presetSharedWithSmplr,
    buffers,
    destination,
    loader: loadSamples && appSampleLoader(preset, loadSamples),
    velocity: 100,
    scheduler: offlineScheduler,
    onLoadProgress: (p) => onProgress?.({ loaded: p.loaded, total: p.total }),
  })
  await instrument.ready

  return {
    start({ midi, velocity127, audioTime, stopId, releaseSeconds, detuneCents, lowPassCutoffHz, onEnded }) {
      return instrument.start({
        note: midi,
        velocity: velocity127,
        time: audioTime,
        stopId,
        ampRelease: releaseSeconds,
        detune: detuneCents,
        lpfCutoffHz: lowPassCutoffHz,
        onEnded: onEnded && (() => onEnded()),
      })
    },
    stopAll() {
      instrument.stop()
    },
    setGroupVolumesDb(volumesDb) {
      const groups = presetSharedWithSmplr.groups
      for (let i = 0; i < groups.length && i < volumesDb.length; i++) groups[i].volume = volumesDb[i]
    },
    dispose() {
      instrument.dispose()
    },
  }
}
