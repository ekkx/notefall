import type * as THREE from 'three'
import type { PianoSource } from '../audio/pianoSource'
import type { ParsedSong } from '../midi/types'
import type { Settings } from '../store'
import { VirtualClock, resetActiveClock, setActiveClock } from '../audio/clock'
import { audioEngine } from '../audio/engine'
import { getR3FState, setExportFps } from '../scene/exportBridge'
import { wallSettled } from '../scene/wallMade'
import { lookToDraw, settleKeyboardLook } from '../scene/keyboardLook'
import { pictureStops } from '../scene/canvasLife'
import { contextEpoch, contextLost } from '../scene/glEpoch'
import i18n from '../i18n'
import { AudioRenderAborted, EncoderFailed, UserError, VideoRenderAborted, inStep } from './errors'
import { renderSongAudio } from './renderAudio'
import { raceWithAbort, yieldToEventLoop } from './async'
import { encodeAudioBuffer } from './codec/audio'
import { computeExportTimeline } from './timeline'
import type { UserAudioTrack } from './synth/types'
import { VIDEO_CODECS } from './codec/codecs'
import { isVideoExportSupported, probeVideoCodecs, videoEncoderConfig } from './codec/video'
import { createMuxer } from './codec/muxer'
import { measureAacPriming } from './codec/aacPriming'
import type { AacTiming } from './codec/mp4AudioPriming'
import type { ExportSink } from './codec/sink'
import { assertEncodersSupported } from './codec/preflight'
import { encoderSetting, workingVideoConfig } from './codec/encoderChoice'
import { watchEncoder } from './codec/encoderWatch'
import type { AudioTrackConfig, VideoCodec } from './codec/types'
import { createAvRenderProgress } from './progress'
import { enterSceneExportMode } from './sceneExportMode'
import { useHandVideo } from '../video/handVideo'
import type { EncoderSetting } from '../usage/events'
import {
  assertStageBackgroundFrame,
  beginStageBackgroundExport,
  endStageBackgroundExport,
  prepareStageBackgroundFrame,
  useStageBackgroundVideo,
} from '../scene/stageBackgroundVideo'
import { assertHandVideoFrame, beginHandVideoExport, endHandVideoExport, prepareHandVideoFrame } from '../video/exportFrames'
import { getHandsStatus, handsSettled } from '../hands/handsStatus'
import { modelKeysSettled } from '../keyboard/modelKeys'

export { VIDEO_CODECS, isVideoExportSupported, probeVideoCodecs }
export type { AudioTrackConfig }

/** The offline audio render is stereo. */
const AUDIO_CHANNELS = 2

/** 1 keyframe per second is a comfortable seeking interval. */
const KEYFRAME_INTERVAL_SECONDS = 1

export type VideoRenderProgress =
  | { phase: 'preparing' }
  | { phase: 'rendering'; progress: number }
  | { phase: 'finalizing' }
  | { phase: 'done' }

/** Filled in as the render goes, for the usage event. */
export type VideoRenderStats = {
  /** Seconds of the video whose frames are done. */
  made: number
  encoder: EncoderSetting
}

export type VideoRenderOptions = {
  codec: VideoCodec
  width: number
  height: number
  fps: number
  videoBitrateKbps: number
  /** `null` to omit the audio track entirely. */
  audio: AudioTrackConfig
  /**
   * Optional user-provided accompaniment buffer to mix alongside the
   * sampled piano. Routed through `renderSongAudio` only — the video
   * pass doesn't see the audio buffer directly. Ignored when
   * `audio === null` (no audio track wanted).
   */
  userAudio?: UserAudioTrack | null
  pianoSource?: PianoSource
  /** Where the muxer writes the file (`sink.ts`); `null` keeps it in memory. */
  sink?: ExportSink | null
  signal?: AbortSignal
  /** Asked when virtual hands are wanted and could not be made: true = go on without them. */
  withoutHands?: () => Promise<boolean>
  onProgress?: (p: VideoRenderProgress) => void
  stats?: VideoRenderStats
}

/**
 * Offline-render the loaded song's visualizer + sampled audio into a
 * single video file — MP4 (H.264 + AAC) or WebM (VP9 / AV1 + Opus),
 * per `VIDEO_CODECS[codec]`. Audio and video render in
 * parallel — the offline AudioContext processes off the main thread
 * while the video frame loop steps R3F on the main thread — so total
 * wall-clock time ≈ max(audio_time, video_time) instead of the sum.
 *
 * Pipeline:
 *   1. Put the R3F scene into export mode (`enterSceneExportMode`:
 *      export resolution, `frameloop="never"`, disarmed `THREE.Clock`).
 *   2. Install a `VirtualClock` and put the audio engine into silent
 *      export mode.
 *   3. Kick off `renderSongAudio` — runs in its own
 *      `OfflineAudioContext`, doesn't touch the realtime engine.
 *   4. Configure VideoEncoder and step `(totalDuration * fps)` frames
 *      in parallel with (3).
 *   5. After the video loop finishes, await the audio buffer (likely
 *      already done by then), encode it as AAC chunks into the same
 *      muxer.
 *   6. Flush both encoders, finalize the muxer, restore R3F state.
 */
export async function renderSongVideo(
  song: ParsedSong,
  settings: Settings,
  options: VideoRenderOptions,
): Promise<Blob | null> {
  const { codec, width, height, fps, videoBitrateKbps, audio, userAudio, pianoSource, sink, signal, withoutHands, onProgress, stats } = options
  if (signal?.aborted) throw new VideoRenderAborted()
  const onAbort = () => new VideoRenderAborted()
  const asked = { look: lookToDraw(), stops: pictureStops() }
  // While the export is prepared the picture can go, or its look fall to the standard one: the video is never made quietly in the other look.
  const samePicture = () => {
    if (pictureStops() !== asked.stops) throw pictureLost()
    if (asked.look === 'photoreal' && lookToDraw() !== 'photoreal') throw new UserError(i18n.t('inspector:photo.downgraded'), 'not_supported')
  }

  await assertEncodersSupported(
    { codec, width, height, fps, bitrateKbps: videoBitrateKbps },
    audio,
  )

  onProgress?.({ phase: 'preparing' })
  const encoderConfig = await raceWithAbort(
    workingVideoConfig(videoEncoderConfig(codec, width, height, fps, videoBitrateKbps), signal),
    signal,
    onAbort,
  )
  if (stats) stats.encoder = encoderSetting(encoderConfig)

  const codecInfo = VIDEO_CODECS[codec].config
  const audioEncoderConfig: AudioEncoderConfig | null = audio && {
    codec: codecInfo.audioCodec,
    sampleRate: audio.sampleRate,
    numberOfChannels: AUDIO_CHANNELS,
    bitrate: audio.bitrateKbps * 1000,
  }
  // AAC starts its sound late by the encoder's priming, and the muxer has to say by how much (Opus says so itself).
  // Measured here, before the scene goes into export mode, so that it neither delays nor interrupts the frames.
  const aacPriming =
    audioEncoderConfig && codecInfo.audioCodec === 'mp4a.40.2'
      ? await raceWithAbort(measureAacPriming(audioEncoderConfig), signal, onAbort)
      : null
  // Built before any R3F / clock state is touched: the WebM muxer
  // lazy-loads its library, and a failed load must not leave the
  // scene in export mode.
  // Same window as the audio render (MIDI offset / trim / speed
  // automation / accompaniment tail + TAIL_SECONDS) so the final
  // visual matches the audio tail instead of freezing on the last
  // MIDI frame while the audio keeps playing.
  const { totalDuration } = computeExportTimeline(song, settings, userAudio ?? null)
  const totalFrames = Math.max(1, Math.ceil(totalDuration * fps))
  const muxer = await createMuxer({
    config: codecInfo,
    fps,
    audio,
    sink: sink ?? null,
    maxVideoPackets: totalFrames,
    audioSeconds: totalDuration,
  })

  // The hands (when on) must have the current song's motion and their meshes before frame 0.
  try {
    // a project saved as photoreal whose look is still on its way (code loading, canvas being remade)
    await raceWithAbort(settleKeyboardLook(), signal, onAbort)
    await raceWithAbort(handsSettled(), signal, onAbort)
    samePicture()
    const handsShow = settings.handsEnabled && !(settings.handVideoEnabled && useHandVideo.getState().element)
    if (handsShow && getHandsStatus().state === 'error' && withoutHands && !(await raceWithAbort(withoutHands(), signal, onAbort))) throw onAbort()
    // The model keys must be loaded and drawn before frame 0.
    await raceWithAbort(modelKeysSettled(), signal, onAbort)
    await raceWithAbort(wallSettled(), signal, onAbort)
    samePicture()
  } catch (e) {
    await muxer.abort()
    throw e
  }

  // (read after the look settled: a look switch remakes the canvas)
  const r3f = getR3FState()
  if (!r3f) {
    await muxer.abort()
    throw new Error('The 3D scene is not mounted yet. Try again in a moment.')
  }

  // The hand video is decoded frame-exactly for the render (exportFrames.ts).
  // Its decoder is opened and the first frame decoded BEFORE the scene is
  // resized: the main thread must not sit idle between the resize and the
  // first rendered frame, or Chrome can hand back a blank (or partly drawn)
  // canvas for the whole render. Waits after the first frame are harmless.
  const handVideo = settings.handVideoEnabled && useHandVideo.getState().element !== null

  // One try covers everything from here: every resource below is acquired step by step and released in the
  // finally only if it was acquired, so an early throw leaves no decoder, export mode or clock behind.
  // A background video is never silently left out: when it can't be decoded the export is refused.
  const backgroundVideo = useStageBackgroundVideo.getState().blob !== null
  let sceneMode: ReturnType<typeof enterSceneExportMode> | null = null
  let clockInstalled = false
  let exportPlayback = false
  let videoEncoder: VideoEncoder | null = null
  let audioEncoder: AudioEncoder | null = null
  let muxerDone = false
  let aacTiming: AacTiming | undefined
  try {
    if (handVideo) {
      await beginHandVideoExport()
      await prepareHandVideoFrame(0, settings)
      assertHandVideoFrame()
    }

    if (backgroundVideo) {
      await beginStageBackgroundExport()
      await prepareStageBackgroundFrame(0)
      assertStageBackgroundFrame()
    }

    sceneMode = enterSceneExportMode(r3f, width, height)
    setExportFps(fps) // nominal frame duration for the hands' motion blur
    const clock = new VirtualClock()
    setActiveClock(clock)
    clockInstalled = true
    audioEngine.beginExportPlayback()
    exportPlayback = true

    let videoEncoderError: Error | null = null
    videoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        videoWatch.alive()
        muxer.addVideoChunk(chunk, meta)
      },
      error: (e) => {
        videoEncoderError = new EncoderFailed(e)
      },
    })
    const videoWatch = watchEncoder(() => videoEncoder!)

    // The audio encoder is only constructed when an audio track is
    // wanted. Lazy-construction lets the no-audio path skip
    // `new AudioEncoder({...})` and `audioEncoder.close()` entirely so
    // there's no chance of an unused encoder leaking warnings.
    let audioEncoderError: Error | null = null
    audioEncoder = audio
      ? new AudioEncoder({
          output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
          error: (e) => {
            audioEncoderError = new EncoderFailed(e)
          },
        })
      : null

    const progress = createAvRenderProgress(audio !== null, (overall) =>
      onProgress?.({ phase: 'rendering', progress: overall }),
    )

    // Kick off the audio render IN PARALLEL with the video pass when
    // audio is wanted. Skipped entirely otherwise — saves ~60 MB
    // sample fetch + offline render time.
    const audioRenderPromise: Promise<AudioBuffer> | null = audio
      ? renderSongAudio(
          song,
          settings,
          audio.sampleRate,
          (p) => {
            if (p.phase === 'loading') {
              progress.audioLoading(p.total > 0 ? p.loaded / p.total : 0)
            } else if (p.phase === 'rendering') {
              progress.audioRender(p.progress)
            }
          },
          signal,
          userAudio ?? null,
          pianoSource,
        )
      : null
    // Attach a no-op rejection handler so an early abort doesn't
    // surface as an unhandled rejection before we await it.
    audioRenderPromise?.catch(() => undefined)

    // The audio is encoded as soon as its render is done, alongside the frame loop (not after it): the muxer
    // holds back one track's packets until the other track has delivered its first, so with the audio last
    // the whole encoded video would wait in memory for it.
    const audioTask: { error: Error | null } = { error: null }
    const audioEncodeTask: Promise<void> | null =
      audioEncoder && audioRenderPromise && audio
        ? (async () => {
            const encoder = audioEncoder
            // Now await the audio buffer. The race makes Cancel responsive even if the
            // audio side is still inside `startRendering()`.
            const audioBuffer = await raceWithAbort(
              audioRenderPromise.catch((e) => {
                if (e instanceof AudioRenderAborted) throw new VideoRenderAborted()
                throw e
              }),
              signal,
              onAbort,
            )
            encoder!.configure({
              ...audioEncoderConfig!,
              sampleRate: audioBuffer.sampleRate,
              numberOfChannels: audioBuffer.numberOfChannels,
            })
            // the measurement holds for the config it was made with
            if (aacPriming !== null && audioBuffer.sampleRate === audio.sampleRate && audioBuffer.numberOfChannels === AUDIO_CHANNELS) {
              aacTiming = { priming: aacPriming, samples: audioBuffer.length, sampleRate: audio.sampleRate }
            }
            await encodeAudioBuffer({
              encoder: encoder!,
              buffer: audioBuffer,
              assertAlive: () => {
                if (signal?.aborted) throw new VideoRenderAborted()
                if (audioEncoderError) throw audioEncoderError
              },
              signal,
              onAbort,
              onProgress: progress.audioEncode,
            })
          })().catch((e) => {
            audioTask.error = inStep('sound', e) as Error
          })
        : null

    videoEncoder.configure(encoderConfig)

    const usPerFrame = Math.round(1_000_000 / fps)
    const keyframeInterval = Math.max(1, Math.round(KEYFRAME_INTERVAL_SECONDS * fps))

    const goOn = () => {
      if (signal?.aborted) throw new VideoRenderAborted()
      // (first: with the drawing the encoder often goes as well)
      if (isLost(r3f.gl)) throw pictureLost()
      if (videoEncoderError) throw videoEncoderError
    }

    for (let n = 0; n < totalFrames; n++) {
      goOn()
      if (audioTask.error) throw audioTask.error
      try {
        muxer.check()
      } catch (e) {
        throw inStep('file_write', e)
      }

      const t = n / fps
      if (handVideo) {
        await prepareHandVideoFrame(t, settings)
        assertHandVideoFrame()
      }
      if (backgroundVideo) {
        await prepareStageBackgroundFrame(t)
        assertStageBackgroundFrame()
      }
      clock.setTime(t)
      sceneMode.ensureSize()
      // Pass SECONDS to advance — see `enterSceneExportMode`'s clock
      // disarm. delta in useFrame becomes 1/fps in seconds.
      try {
        r3f.advance(t, true)
      } catch (e) {
        throw drawingError(r3f.gl, e)
      }
      sceneMode.previewFrame()

      const frame = takeFrame(r3f.gl, { timestamp: n * usPerFrame, duration: usPerFrame })

      try {
        await videoWatch.room(goOn)
        videoEncoder.encode(frame, { keyFrame: n % keyframeInterval === 0 })
      } finally {
        frame.close()
      }

      // Yield once per frame so DOM events (Cancel click) get
      // processed and the video encoder's output handler can run
      // between our encode calls. MessageChannel-postMessage is
      // ~zero-overhead; setTimeout(0) would compound to many seconds
      // across an 18 000-frame render due to the spec's nested-
      // timeout clamp.
      await yieldToEventLoop()

      if (stats) stats.made = (n + 1) / fps
      progress.video((n + 1) / totalFrames)
    }

    await raceWithAbort(videoWatch.flush(), signal, onAbort)
    if (videoEncoderError) throw videoEncoderError

    // The audio was encoded while the frames rendered (`encodeAudio` above); wait for the rest of it.
    if (audioEncodeTask) await audioEncodeTask
    if (audioTask.error) throw audioTask.error

    onProgress?.({ phase: 'finalizing' })
    const blob = await muxer.finalize(aacTiming).catch((e) => {
      throw inStep('file_write', e)
    })
    muxerDone = true
    onProgress?.({ phase: 'done' })
    return blob
  } finally {
    // An export that did not finish leaves no partial file behind.
    if (!muxerDone) await muxer.abort()
    try {
      if (videoEncoder && videoEncoder.state !== 'closed') videoEncoder.close()
    } catch {
      /* ignore */
    }
    try {
      if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close()
    } catch {
      /* ignore */
    }
    try {
      if (exportPlayback) audioEngine.endExportPlayback()
    } catch {
      /* ignore */
    }
    if (clockInstalled) resetActiveClock()
    setExportFps(null)
    sceneMode?.restore()
    await endHandVideoExport()
    await endStageBackgroundExport()
  }
}

/** Lost, or lost and given back a moment later: then it is empty, and only its count says so. */
const isLost = (gl: THREE.WebGLRenderer) => contextLost(gl) || contextEpoch(gl) > 0

const pictureLost = () => new UserError(i18n.t('dialogs:export.pictureLost'), 'picture_lost')

/** What ended the drawing: a browser that threw it away, which can surface as any error, or a fault in the scene. */
function drawingError(gl: THREE.WebGLRenderer, e: unknown, lost = isLost(gl)): unknown {
  if (!lost) return inStep('scene', e)
  console.error(e)
  return pictureLost()
}

/**
 * The drawn picture as a frame. A browser can throw the drawing away in the middle of an export (Safari does so with a
 * page that is hidden for long). Safari then has no frame to give; others would go on with black ones.
 */
function takeFrame(gl: THREE.WebGLRenderer, times: { timestamp: number; duration: number }): VideoFrame {
  try {
    if (isLost(gl)) throw new Error('the WebGL context is lost')
    return new VideoFrame(gl.domElement, times)
  } catch (e) {
    // Safari's "Canvas has no frame"
    throw drawingError(gl, e, isLost(gl) || (e as Error | null)?.name === 'InvalidStateError')
  }
}
