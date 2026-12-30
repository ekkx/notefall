import { exportSampleRate } from './sampleRate'
import { holdHands } from '../hands/handsStatus'
import type { PianoSource } from '../audio/pianoSource'
import type { ParsedSong } from '../midi/types'
import type { Settings, VideoAspect } from '../store'
import {
  VIDEO_CODECS,
  isVideoExportSupported,
  renderSongVideo,
  type AudioTrackConfig,
  type VideoRenderOptions,
  type VideoRenderProgress,
} from './renderVideo'
import i18n from '../i18n'
import { exportCause } from './cause'
import { MuxerEmptyOutput, VideoRenderAborted, UserError } from './errors'
import type { VideoCodec } from './codec/types'
import { defaultExportFileName, triggerDownload } from './download'
import { TEMP_RELEASE_DELAY_MS, type ExportSink } from './codec/sink'
import type { UserAudioTrack } from './synth/types'
import type { ExportCause } from '../usage/events'

// ──────────────────────────────────────────────────────────────────────
// Composable export settings — the export-settings dialog picks a value
// from each axis (resolution, fps, quality) and the bitrate ladder
// looks up the right number. Splitting "preset" into independent axes
// instead of a flat `1080p · 60fps · High` list keeps the UI readable
// and lets each axis evolve independently.
// ──────────────────────────────────────────────────────────────────────

export type VideoResolutionId = '720p' | '1080p' | '4k'
export type VideoFps = 30 | 60
export type VideoQualityId = 'standard' | 'high'

export const VIDEO_RESOLUTIONS: Record<
  VideoResolutionId,
  { width: number; height: number; label: string }
> = {
  '720p': { width: 1280, height: 720, label: '720p' },
  '1080p': { width: 1920, height: 1080, label: '1080p' },
  '4k': { width: 3840, height: 2160, label: '4K' },
}

const ASPECT_RATIOS: Record<VideoAspect, number> = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1 }

export const VIDEO_ASPECTS = Object.keys(ASPECT_RATIOS) as VideoAspect[]

/** Width over height. */
export const aspectRatio = (aspect: VideoAspect): number => ASPECT_RATIOS[aspect] ?? ASPECT_RATIOS['16:9']

/** Pixel size of a video: the resolution's short side stays the short side whatever the shape. */
export function videoSize(resolution: VideoResolutionId, aspect: VideoAspect): { width: number; height: number } {
  const { width, height } = VIDEO_RESOLUTIONS[resolution]
  if (aspect === '9:16') return { width: height, height: width }
  if (aspect === '1:1') return { width: height, height }
  return { width, height }
}

export const VIDEO_QUALITIES: Record<
  VideoQualityId,
  { label: string; bitrateMul: number }
> = {
  // Numbers chosen so "High" is visibly cleaner than "Standard" without
  // doubling file size — bitrate scales ~1.5×, perceived quality scales
  // less than that for typical piano-viz content.
  standard: { label: 'Standard', bitrateMul: 1.0 },
  high: { label: 'High', bitrateMul: 1.5 },
}

/**
 * Base video bitrate (kbps) per resolution × fps combo. "Standard"
 * quality maps directly to these numbers; "High" applies the
 * `bitrateMul` from `VIDEO_QUALITIES`. Tuned for piano-visualization
 * content (dark backgrounds, sharp edges, occasional bright bloom);
 * a videographer-aimed app might pick higher numbers but these
 * produce clean files in the 30–200 MB range for typical song lengths.
 */
const BASE_VIDEO_BITRATES_KBPS: Record<`${VideoResolutionId}_${VideoFps}`, number> = {
  '720p_30': 4_000,
  '720p_60': 6_000,
  '1080p_30': 8_000,
  '1080p_60': 12_000,
  '4k_30': 25_000,
  '4k_60': 40_000,
}

export function computeVideoBitrateKbps(
  resolution: VideoResolutionId,
  fps: VideoFps,
  quality: VideoQualityId,
  aspect: VideoAspect,
): number {
  const base = BASE_VIDEO_BITRATES_KBPS[`${resolution}_${fps}`]
  const full = VIDEO_RESOLUTIONS[resolution]
  const { width, height } = videoSize(resolution, aspect)
  const pixels = (width * height) / (full.width * full.height)
  return Math.round(base * VIDEO_QUALITIES[quality].bitrateMul * pixels)
}

/** AAC / Opus bitrate; 192 kbps is transparent for piano material. */
export const AUDIO_BITRATE_KBPS = 192

/**
 * Audio config for a codec preset: the export's rate (`sampleRate.ts`: the
 * realtime rate when the encoder takes it, else 48 kHz; Opus 48 kHz) at 192 kbps.
 */
export async function audioConfigFor(codec: VideoCodec): Promise<AudioTrackConfig> {
  const isOpus = VIDEO_CODECS[codec].config.audioCodec === 'opus'
  const sampleRate = await exportSampleRate(isOpus ? 'opus' : 'mp4a.40.2')
  return { sampleRate, bitrateKbps: AUDIO_BITRATE_KBPS }
}

export type VideoExportResult =
  /** `savedAs` = the file was written where the user chose (nothing was downloaded). */
  | { kind: 'ok'; savedAs?: string }
  | { kind: 'cancelled' }
  | { kind: 'unsupported' }
  | { kind: 'error'; message: string; cause: ExportCause }

export type VideoExportOptions = {
  codec: VideoCodec
  width: number
  height: number
  fps: number
  videoBitrateKbps: number
  /** `null` to produce a silent video (no audio track). */
  audio: AudioTrackConfig
  /** Optional accompaniment buffer mixed into the audio track. */
  userAudio?: UserAudioTrack | null
  pianoSource?: PianoSource
  fileName?: string
  /** Disk-backed destination chosen at the Export press (`openExportSink`); `null` = in memory. */
  sink?: ExportSink | null
  signal?: AbortSignal
  withoutHands?: VideoRenderOptions['withoutHands']
  onProgress?: (p: VideoRenderProgress) => void
  stats?: VideoRenderOptions['stats']
}

export async function exportSongToVideo(
  song: ParsedSong,
  settings: Settings,
  options: VideoExportOptions,
): Promise<VideoExportResult> {
  if (!isVideoExportSupported()) {
    await options.sink?.discard()
    return { kind: 'unsupported' }
  }

  const renderOptions: VideoRenderOptions = {
    codec: options.codec,
    width: options.width,
    height: options.height,
    fps: options.fps,
    videoBitrateKbps: options.videoBitrateKbps,
    audio: options.audio,
    userAudio: options.userAudio ?? null,
    pianoSource: options.pianoSource,
    sink: options.sink ?? null,
    signal: options.signal,
    withoutHands: options.withoutHands,
    onProgress: options.onProgress,
    stats: options.stats,
  }

  // (until the file is written, the hands stay as they are when it begins)
  const release = holdHands()
  try {
    const blob = await renderSongVideo(song, settings, renderOptions)
    if (options.signal?.aborted) {
      await options.sink?.discard()
      return { kind: 'cancelled' }
    }
    if (blob === null && options.sink) return { kind: 'ok', savedAs: options.sink.fileName }
    if (blob === null) throw new MuxerEmptyOutput()
    const fileName = options.fileName ?? defaultExportFileName(song.name, VIDEO_CODECS[options.codec].config.ext)
    if (options.sink) {
      triggerDownload(blob, fileName, TEMP_RELEASE_DELAY_MS)
      options.sink.release()
    } else {
      triggerDownload(blob, fileName)
    }
    return { kind: 'ok' }
  } catch (e) {
    // Idempotent: the muxer already discarded it when the render got that far (a failure in the preflight did not).
    await options.sink?.discard()
    if (e instanceof VideoRenderAborted) return { kind: 'cancelled' }
    console.error(e)
    const message = e instanceof UserError ? e.message : i18n.t('dialogs:actions.tryAgain')
    return { kind: 'error', message, cause: exportCause(e) }
  } finally {
    release()
  }
}
