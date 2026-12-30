/**
 * The settings an H.264 export runs with in Safari. Its encoder can say that it supports a setting, take a few frames and
 * never give one back: Safari 27.0 on macOS 27 does so with the Main and High profiles (WebKit bug 324827, mended in 27.2).
 * No API tells, so the encoder is tried with a few frames of the export's size first, and a setting that gives nothing back
 * is passed over for one that does. All of them make the same kind of file.
 */
import type { EncoderSetting } from '../../usage/events'
import { isSafari } from '../safari'

/** More frames than Safari hands to a busy encoder at once (4, later 16): with fewer, a stalled one looks like a patient one. */
const FRAMES = 20
/** Without any sign of life for this long the setting is passed over. One that is only slow gives its frames one by one. */
const LIMIT_MS = 6000

const chosen = new Map<string, VideoEncoderConfig>()

/** The same picture with other means, best first. */
export function h264Settings(config: VideoEncoderConfig): VideoEncoderConfig[] {
  return [config, { ...config, codec: config.codec.replace(/^avc1\.6400/, 'avc1.42E0') }, { ...config, latencyMode: 'realtime' }]
}

/** Which of them `config` is, for the usage event. */
export function encoderSetting(config: VideoEncoderConfig): EncoderSetting {
  if (config.latencyMode === 'realtime') return 'realtime'
  return config.codec.startsWith('avc1.42') ? 'baseline' : 'usual'
}

/** `config`, or the first of its stand-ins that gives frames back. When none does it is `config`: the export itself then says so. */
export async function workingVideoConfig(config: VideoEncoderConfig, signal?: AbortSignal): Promise<VideoEncoderConfig> {
  if (!isSafari() || !config.codec.startsWith('avc1.')) return config
  const key = `${config.codec}/${config.width}x${config.height}/${config.framerate}`
  const known = chosen.get(key)
  if (known) return { ...known, bitrate: config.bitrate }
  for (const candidate of h264Settings(config)) {
    if (signal?.aborted) break
    if (!(await givesFrames(candidate, signal))) continue
    if (candidate !== config) console.warn('export: the encoder gives nothing back with', config.codec, '- going on with', candidate.codec, candidate.latencyMode ?? '')
    chosen.set(key, candidate)
    return candidate
  }
  return config
}

/** Whether an encoder with these settings gives every frame back. Never rejects. */
export async function givesFrames(config: VideoEncoderConfig, signal?: AbortSignal, limitMs = LIMIT_MS): Promise<boolean> {
  let encoder: VideoEncoder | null = null
  let picture: VideoFrame | null = null
  let timer: ReturnType<typeof setInterval> | undefined
  try {
    const { supported } = await VideoEncoder.isConfigSupported(config)
    if (!supported) return false
    return await new Promise<boolean>((resolve) => {
      let given = 0
      let quiet = 0
      encoder = new VideoEncoder({
        output: () => {
          given++
          quiet = 0
        },
        error: () => resolve(false),
      })
      encoder.configure(config)
      const canvas = new OffscreenCanvas(config.width, config.height)
      // (a canvas without a context has no picture to give)
      canvas.getContext('2d')!.fillRect(0, 0, config.width, config.height)
      picture = new VideoFrame(canvas, { timestamp: 0 })
      const length = Math.round(1_000_000 / (config.framerate ?? 60))
      for (let n = 0; n < FRAMES; n++) {
        const frame = new VideoFrame(picture, { timestamp: n * length, duration: length }) // (shares the pixels)
        encoder.encode(frame, { keyFrame: n === 0 })
        frame.close()
      }
      encoder.flush().then(() => resolve(given === FRAMES), () => resolve(false))
      // counted in steps, so that time in which the page itself stood still does not count
      const step = 100
      timer = setInterval(() => {
        quiet += step
        if (quiet >= limitMs || signal?.aborted) resolve(false)
      }, step)
    })
  } catch {
    return false
  } finally {
    clearInterval(timer)
    ;(picture as VideoFrame | null)?.close()
    try {
      ;(encoder as VideoEncoder | null)?.close()
    } catch {
      /* closed by its error */
    }
  }
}
