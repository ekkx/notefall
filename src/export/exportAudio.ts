import { audioBufferToWav } from './wav'
import type { PianoSource } from '../audio/pianoSource'
import type { ParsedSong } from '../midi/types'
import type { Settings } from '../store'
import i18n from '../i18n'
import { exportCause } from './cause'
import { AudioRenderAborted, UserError } from './errors'
import { renderSongAudio, type AudioRenderProgress, type UserAudioTrack } from './renderAudio'
import { exportSampleRate } from './sampleRate'
import { defaultExportFileName, triggerDownload } from './download'
import type { ExportCause } from '../usage/events'

export type AudioExportResult =
  | { kind: 'ok' }
  | { kind: 'cancelled' }
  | { kind: 'error'; message: string; cause: ExportCause }

/**
 * Render the loaded song to a WAV blob and trigger a browser download.
 * Phase 2 of the video-export feature: validates that the offline audio
 * pipeline (smplr + OfflineAudioContext + the engine's effect chain)
 * produces audible output that matches live playback. The eventual
 * video-export pipeline will reuse `renderSongAudio` and feed the
 * resulting `AudioBuffer` into the muxer instead of writing a WAV.
 */
export async function exportSongToWav(
  song: ParsedSong,
  settings: Settings,
  options?: {
    sampleRate?: number
    fileName?: string
    onProgress?: (p: AudioRenderProgress) => void
    signal?: AbortSignal
    userAudio?: UserAudioTrack | null
    pianoSource?: PianoSource
  },
): Promise<AudioExportResult> {
  try {
    const buffer = await renderSongAudio(
      song,
      settings,
      options?.sampleRate ?? (await exportSampleRate('wav')),
      options?.onProgress,
      options?.signal,
      options?.userAudio ?? null,
      options?.pianoSource,
    )
    if (options?.signal?.aborted) return { kind: 'cancelled' }
    const blob = audioBufferToWav(buffer)
    const fileName = options?.fileName ?? defaultExportFileName(song.name, 'wav')
    triggerDownload(blob, fileName)
    return { kind: 'ok' }
  } catch (e) {
    if (e instanceof AudioRenderAborted) return { kind: 'cancelled' }
    console.error(e)
    const message = e instanceof UserError ? e.message : i18n.t('dialogs:actions.tryAgain')
    return { kind: 'error', message, cause: exportCause(e) }
  }
}
