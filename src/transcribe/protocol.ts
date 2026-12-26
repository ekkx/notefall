import type { ModelEvent } from './decode'

export type Backend = 'webgpu' | 'wasm'
export type Stage = 'download' | 'load' | 'transcribe'

export type TranscribeRequest = {
  channels: Float32Array[]
  sampleRate: number
  /** Skip the other one (for testing); by default WebGPU with WebAssembly as the fallback. */
  backend?: Backend
  /** For testing the fallback: treat WebGPU's self-check as failed. */
  failSelfCheck?: boolean
}

/** Milliseconds spent in the worker. */
export type TranscribeTimings = { files: number; load: number; transcribe: number; network: number }

export type TranscribeReply =
  | { type: 'progress'; stage: Stage; fraction: number; backend?: Backend }
  | { type: 'done'; events: ModelEvent[]; backend: Backend; timings: TranscribeTimings }
  | { type: 'error'; message: string; code?: 'download' }
  /** WebGPU cannot be used here; the request's sound comes back for a WebAssembly run. */
  | { type: 'fallback'; channels: Float32Array[] }
