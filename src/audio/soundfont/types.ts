export type SoundfontGenerators = {
  startOffsetFrames?: number
  loopStartOffsetFrames?: number
  loopEndOffsetFrames?: number
  /** -500 (left) .. 500 (right). */
  panPermille?: number
  attackTimecents?: number
  holdTimecents?: number
  decayTimecents?: number
  sustainCb?: number
  attenuationCb?: number
  coarseTuneSemitones?: number
  fineTuneCents?: number
  /** 0 = no loop, 1 = loop, 3 = loop while held. */
  sampleModes?: number
  rootKey?: number
}

export type SoundfontZone = {
  keyRange?: [number, number]
  velRange?: [number, number]
  gens: SoundfontGenerators
}

export type SoundfontSample = {
  name: string
  rate: number
  originalPitch: number
  pitchCorrectionCents: number
  loopStartFrame: number
  loopEndFrame: number
  data: Int16Array
}

export type SoundfontInstrument = {
  name: string
  globalZone?: SoundfontZone
  zones: Array<SoundfontZone & { sample: number }>
}

export type SoundfontPreset = {
  /** `bank:program`, unique inside a file. */
  key: string
  bank: number
  program: number
  name: string
  globalZone?: SoundfontZone
  zones: Array<SoundfontZone & { instrument: number }>
}

export type SoundfontFile = {
  samples: SoundfontSample[]
  instruments: SoundfontInstrument[]
  presets: SoundfontPreset[]
}

export class SoundfontError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SoundfontError'
  }
}
