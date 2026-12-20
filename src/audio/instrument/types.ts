export type LoadProgress = { loaded: number; total: number }

/** Volume in dB. */
export type PresetRegion = {
  /** File name under `samples.baseUrl`, also the buffer lookup key. */
  sample: string
  /** MIDI note the sample was recorded at; keys in `keyRange` are pitch-shifted from it. */
  pitch?: number
  /** The only key this region plays, unshifted. */
  key?: number
  keyRange?: [number, number]
  velRange?: [number, number]
  volume?: number
  detuneCents?: number
  /** -1 (left) .. 1 (right). */
  pan?: number
  offsetSeconds?: number
  loop?: boolean
  loopStartSeconds?: number
  loopEndSeconds?: number
  ampAttackSeconds?: number
  ampHoldSeconds?: number
  ampDecaySeconds?: number
  /** 0..1 of the peak. */
  ampSustainLevel?: number
}

export type PresetGroup = {
  velRange?: [number, number]
  volume?: number
  regions: PresetRegion[]
}

export type InstrumentPreset = {
  name?: string
  license?: string
  source?: string
  samples?: { baseUrl: string; formats: string[] }
  groups: PresetGroup[]
}

export type SampleResponse = {
  readonly status: number
  arrayBuffer(): Promise<ArrayBuffer>
}

export type SampleStorage = {
  fetch(url: string): Promise<SampleResponse>
}

export type VoiceStop = (audioTime?: number) => void

export type VoiceStart = {
  midi: number
  velocity127: number
  audioTime?: number
  /** Unique per voice, so the returned stop ends only this one. */
  stopId?: string
  releaseSeconds?: number
  detuneCents?: number
  lowPassCutoffHz?: number
  onEnded?: () => void
}

export type SampleVoiceEngine = {
  start(note: VoiceStart): VoiceStop
  stopAll(): void
  /** Index-aligned with the preset's groups; reaches only notes started afterwards. */
  setGroupVolumesDb(volumesDb: readonly number[]): void
  dispose(): void
}

export type SampleBufferLookup = {
  get(sample: string): AudioBuffer | undefined
}

/** Takes the place of smplr's own fetch + decode. */
export type SampleLoad = (
  preset: InstrumentPreset,
  onProgress?: (p: LoadProgress) => void,
) => Promise<SampleBufferLookup>

export type VoiceEngineOptions = {
  preset: InstrumentPreset
  /** Already decoded, keyed by `PresetRegion.sample`: nothing is fetched for them. */
  buffers?: Map<string, AudioBuffer>
  destination: AudioNode
  loadSamples?: SampleLoad
  offline?: boolean
  onProgress?: (p: LoadProgress) => void
}
