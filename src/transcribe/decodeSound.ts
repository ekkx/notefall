// Any audio or video file -> its sound at the model's rate, on the clock the app plays that file with:
// - audio files go to decodeAudioData, which is what the accompaniment plays (it cuts encoder priming as it does there);
// - video files go to mediabunny (in a Worker), whose timestamps are the <video> element's; it streams, so a large file
//   is never in memory whole. So do long audio files, and AIFF / CAF through pcmFiles.ts.
// Each takes over when the other cannot decode a file.
import { FS } from './consts'
import type { DecodeJob, DecodeReply } from './decodeWorker'
import { SoundError, STEREO_SECONDS, soundFromPlanes, type Sound } from './sound'

export { SoundError } from './sound'
export type { Sound, SoundErrorCode } from './sound'

/** decodeAudioData gets no larger files. */
const FALLBACK_MAX_BYTES = 300 * 1024 * 1024

export type DecodeOptions = {
  signal?: AbortSignal
  onProgress?: (fraction: number) => void
  /** Use one path only (for testing). */
  only?: 'mediabunny' | 'webaudio'
}

const abortError = () => new DOMException('Transcription cancelled', 'AbortError')

/** null: the worker leaves this file to decodeAudioData. */
function inWorker(file: Blob, mayUseWebAudio: boolean, { signal, onProgress }: DecodeOptions): Promise<Sound | null> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./decodeWorker.ts', import.meta.url), { type: 'module' })
    const finish = () => {
      worker.terminate()
      signal?.removeEventListener('abort', abort)
    }
    const abort = () => {
      finish()
      reject(abortError())
    }
    signal?.addEventListener('abort', abort)
    worker.onerror = (e) => {
      finish()
      reject(new SoundError('corrupt', e.message || 'The decoding worker failed'))
    }
    worker.onmessage = (e: MessageEvent<DecodeReply>) => {
      const reply = e.data
      if (reply.type === 'progress') return onProgress?.(reply.fraction)
      finish()
      if (reply.type === 'use-webaudio') resolve(null)
      else if (reply.type === 'done') resolve(reply.sound)
      else reject(new SoundError(reply.code, reply.message))
    }
    worker.postMessage({ file, mayUseWebAudio } satisfies DecodeJob)
  })
}

async function withWebAudio(file: Blob): Promise<Sound> {
  if (file.size > FALLBACK_MAX_BYTES) throw new SoundError('too-large')
  // The context's rate is the rate decodeAudioData resamples to.
  const buffer = await new OfflineAudioContext(2, 1, FS).decodeAudioData(await file.arrayBuffer())
  return soundFromPlanes(Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c)), FS, buffer.duration > STEREO_SECONDS ? 1 : 2)
}

/** Errors are SoundError (its `code` says which) or an AbortError. */
export async function decodeSound(file: Blob, options: DecodeOptions = {}): Promise<Sound> {
  const { signal, only } = options
  if (signal?.aborted) throw abortError()
  // decodeAudioData cannot be stopped; its result is dropped instead of waited for.
  const webAudio = () =>
    new Promise<Sound>((resolve, reject) => {
      const abort = () => reject(abortError())
      signal?.addEventListener('abort', abort)
      withWebAudio(file)
        .then(resolve, reject)
        .finally(() => signal?.removeEventListener('abort', abort))
    })
  if (only === 'webaudio') return webAudio()
  const fits = !only && file.size <= FALLBACK_MAX_BYTES
  let failure: unknown
  try {
    const sound = await inWorker(file, fits, options)
    if (sound) return sound
  } catch (error) {
    const retry = error instanceof SoundError && ['unsupported-format', 'unsupported-codec', 'corrupt'].includes(error.code)
    if (!retry || only) throw error
    failure = error
  }
  if (signal?.aborted) throw abortError()
  try {
    return await webAudio()
  } catch (error) {
    if (error instanceof SoundError || (error as Error).name === 'AbortError') throw error
    if (failure) throw failure
  }
  // decodeAudioData refused an audio file that was left to it.
  return (await inWorker(file, false, options))!
}
