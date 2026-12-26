import type { ModelEvent } from './decode'

export type Backend = 'webgpu' | 'wasm'
export type Stage = 'download' | 'load' | 'transcribe'

export type TranscribeRequest = {
  channels: Float32Array[]
  sampleRate: number
  /** Skip the other one (for testing); by default WebGPU with WebAssembly as the fallback. */
  backend?: Backend
}

/** Milliseconds spent in the worker. */
export type TranscribeTimings = { files: number; load: number; transcribe: number; network: number }

export type TranscribeReply =
  | { type: 'progress'; stage: Stage; fraction: number; backend?: Backend }
  | { type: 'done'; events: ModelEvent[]; backend: Backend; timings: TranscribeTimings }
  | { type: 'error'; message: string }
