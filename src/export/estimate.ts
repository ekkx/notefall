import type { VideoCodec } from './codec/types'

/**
 * File-size estimate for the export dialog.
 *
 * `VideoEncoder` only gets a TARGET bitrate (variable mode), so the real
 * file is some share of `target × duration`. Measured 2026-12-04 in Chrome
 * 158 on macOS (hardware H.264, 1080p / 720p / 4K, 30 / 60 fps, Standard /
 * High, dense and sparse songs, light / default / heavy looks), real / target was
 *   H.264  0.75 - 0.91   (no visible dependence on density, look, fps or quality)
 *   VP9    0.63 - 0.66,  AV1 0.71
 *   audio  AAC 0.67, Opus 0.81 of the 192 kbps target
 * Other encoders (software, other OSes) vary, so the ranges are widened
 * a little instead of quoting the measured spread.
 */
const VIDEO_RATIO: Record<VideoCodec, readonly [low: number, high: number]> = {
  h264: [0.7, 1.0],
  vp9: [0.55, 0.85],
  av1: [0.55, 0.85],
}
const AUDIO_RATIO = [0.65, 1.0] as const

/** Two significant figures: 31.9 -> 32, 487 -> 490, 1234 -> 1200. */
function round2(n: number): number {
  if (n < 10) return Math.max(1, Math.round(n))
  const mag = 10 ** (Math.floor(Math.log10(n)) - 1)
  return Math.round(n / mag) * mag
}

const bytesToMb = (bytes: number) => bytes / (1024 * 1024)

/** WAV is 32-bit float stereo PCM: the size is exact. */
export function estimateWavMb(seconds: number, sampleRate: number): number {
  return Math.max(1, Math.round(bytesToMb(sampleRate * 4 * 2 * seconds)))
}

/** Low / high size in MB for a video export of `seconds` (the rendered window, tail included). */
export function estimateVideoMb(
  codec: VideoCodec,
  videoKbps: number,
  audioKbps: number,
  seconds: number,
): { min: number; max: number } {
  const [vLo, vHi] = VIDEO_RATIO[codec]
  const kbpsToMb = (kbps: number) => bytesToMb((kbps * 1000 * seconds) / 8)
  return {
    min: round2(kbpsToMb(videoKbps) * vLo + kbpsToMb(audioKbps) * (audioKbps ? AUDIO_RATIO[0] : 0)),
    max: round2(kbpsToMb(videoKbps) * vHi + kbpsToMb(audioKbps) * (audioKbps ? AUDIO_RATIO[1] : 0)),
  }
}
