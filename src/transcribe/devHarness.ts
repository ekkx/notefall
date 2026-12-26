// Dev builds only (`window.__nfTranscribe`, set up in dev/boot.ts): transcribes an audio or video file by URL and
// reports the song with timings and the main thread's longest gap.
import { transcribeAudio, type TranscribeOptions, type TranscribeProgress } from './client'
import type { TranscribeTimings } from './protocol'

export type HarnessOptions = Pick<TranscribeOptions, 'backend' | 'signal' | 'onProgress' | 'failSelfCheck'> & {
  /** Decode to an AudioBuffer at this rate first and pass that, instead of the file. */
  sampleRate?: number
}

export async function run(url: string, options: HarnessOptions = {}) {
  const file = new File([await (await fetch(url)).blob()], url.split('/').pop()!)
  const input = options.sampleRate ? await new OfflineAudioContext(2, 1, options.sampleRate).decodeAudioData(await file.arrayBuffer()) : file
  const progress: (TranscribeProgress & { ms: number })[] = []
  let stats: { backend: string; timings: TranscribeTimings } | null = null
  const t0 = performance.now()
  let last = t0
  let longestGap = 0
  const tick = window.setInterval(() => {
    const t = performance.now()
    longestGap = Math.max(longestGap, t - last)
    last = t
  }, 10)
  try {
    const song = await transcribeAudio(input, {
      backend: options.backend,
      failSelfCheck: options.failSelfCheck,
      signal: options.signal,
      onProgress: (p) => {
        progress.push({ ...p, ms: Math.round(performance.now() - t0) })
        options.onProgress?.(p)
      },
      onStats: (s) => (stats = s),
    })
    const seconds = (performance.now() - t0) / 1000
    return { song, seconds, longestGapMs: longestGap, stats: stats as { backend: string; timings: TranscribeTimings } | null, progress }
  } finally {
    window.clearInterval(tick)
  }
}
