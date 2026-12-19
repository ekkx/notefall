export type LoadProgress = { loaded: number; total: number }

/** Volume in dB. */
export type PresetRegion = {
  /** File name under `samples.baseUrl`, also the buffer lookup key. */
  sample: string
  /** MIDI note the sample was recorded at; keys in `keyRange` are pitch-shifted from it. */
  pitch?: number
  keyRange?: [number, number]
  velRange?: [number, number]
  volume?: number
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
  samples: { baseUrl: string; formats: string[] }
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
}

export type SampleVoiceEngine = {
  start(note: VoiceStart): VoiceStop
  stopAll(): void
  /** Index-aligned with the preset's groups; reaches only notes started afterwards. */
  setGroupVolumesDb(volumesDb: readonly number[]): void
  dispose(): void
}

export type VoiceEngineOptions = {
  preset: InstrumentPreset
  destination: AudioNode
  storage: SampleStorage
  offline?: boolean
  onProgress?: (p: LoadProgress) => void
}
