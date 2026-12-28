// Piano sound (a file, an AudioBuffer or decoded channels) -> the app's song, with Transkun V2 in a Worker. Load this module with a dynamic import: it, the worker
// and onnxruntime then cost nothing until someone transcribes.
import type { ParsedSong } from '../midi/types'
import { decodeSound, type Sound } from './decodeSound'
import type { Backend, Stage, TranscribeReply, TranscribeRequest, TranscribeTimings } from './protocol'
import { eventsToSong } from './song'

export type TranscribeProgress = {
  stage: Stage | 'decode'
  /** The whole job, 0..1, never going back. */
  fraction: number
  backend?: Backend
}

export type TranscribeOptions = {
  signal?: AbortSignal
  onProgress?: (p: TranscribeProgress) => void
  /** The song's name. */
  name?: string
  backend?: Backend
  /** For testing the fallback to WebAssembly. */
  failSelfCheck?: boolean
  onStats?: (stats: { backend: Backend; timings: TranscribeTimings }) => void
  /** The sound was read: its length in seconds. */
  onSound?: (seconds: number) => void
}

const abortError = () => new DOMException('Transcription cancelled', 'AbortError')

/** A file's share of the progress bar taken by decoding it. */
const DECODE_SHARE = 0.1

/**
 * `input`: an audio or video file, an AudioBuffer (copied, stays usable) or decoded channels (handed over to the worker).
 * Rejects with an AbortError when `signal` aborts (the workers are terminated, so the work stops), with a SoundError when
 * the file's sound cannot be had.
 */
export async function transcribeAudio(input: Blob | AudioBuffer | Sound, options: TranscribeOptions = {}): Promise<ParsedSong> {
  const { signal, onProgress } = options
  if (signal?.aborted) throw abortError()
  let sound: Sound
  let from = 0
  if (input instanceof Blob) {
    from = DECODE_SHARE
    sound = await decodeSound(input, { signal, onProgress: (f) => onProgress?.({ stage: 'decode', fraction: f * DECODE_SHARE }) })
  } else if ('getChannelData' in input) {
    const channels = Array.from({ length: Math.min(2, input.numberOfChannels) }, (_, c) => input.getChannelData(c).slice())
    sound = { channels, sampleRate: input.sampleRate }
  } else sound = input
  options.onSound?.(sound.channels[0].length / sound.sampleRate)
  const name = options.name ?? (input instanceof File ? input.name.replace(/\.[^.]+$/, '') : 'Transcription')
  let shown = 0
  const report = (p: TranscribeProgress) => {
    shown = Math.max(shown, from + (1 - from) * p.fraction)
    onProgress?.({ ...p, fraction: shown })
  }
  let request: TranscribeRequest = { ...sound, backend: options.backend, failSelfCheck: options.failSelfCheck }
  for (;;) {
    const reply = await runWorker(request, signal, report)
    if (reply.type === 'done') {
      options.onStats?.({ backend: reply.backend, timings: reply.timings })
      return eventsToSong(reply.events, name)
    }
    request = { channels: reply.channels, sampleRate: request.sampleRate, backend: 'wasm' }
  }
}

type Outcome = Extract<TranscribeReply, { type: 'done' | 'fallback' }>

/** One worker for one attempt; terminated when it answers or `signal` aborts, which frees all it holds. */
function runWorker(request: TranscribeRequest, signal: AbortSignal | undefined, onProgress: (p: TranscribeProgress) => void): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    const finish = () => {
      worker.terminate()
      signal?.removeEventListener('abort', abort)
    }
    const abort = () => {
      finish()
      reject(abortError())
    }
    if (signal?.aborted) return abort()
    signal?.addEventListener('abort', abort)
    worker.onerror = (e) => {
      finish()
      reject(new Error(e.message || 'The transcription worker failed'))
    }
    worker.onmessage = (e: MessageEvent<TranscribeReply>) => {
      const reply = e.data
      if (reply.type === 'progress') return onProgress({ stage: reply.stage, fraction: reply.fraction, backend: reply.backend })
      finish()
      if (reply.type === 'error') reject(Object.assign(new Error(reply.message), { code: reply.code }))
      else resolve(reply)
    }
    worker.postMessage(request, request.channels.map((c) => c.buffer as ArrayBuffer))
  })
}
