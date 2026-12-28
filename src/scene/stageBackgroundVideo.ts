import { create } from 'zustand'
import * as THREE from 'three'
import type { Input, VideoSample, VideoSampleSink } from 'mediabunny'
import { audioEngine } from '../audio/engine'
import { useStore } from '../store'
import { UserError } from '../export/errors'
import i18n from '../i18n'
import { HandVideoError, openInput } from '../video/handVideo'

/**
 * The stage background as a looping video (the video flavour of `stageBackground.ts`; one source at a time).
 *
 * It is not a clip of the timeline: no lane, offset or trim. It plays from the start for as long as the song,
 * looping, so its position is `loopTime(currentSongTime())`. Its sound is never used. The picture is drawn by
 * `StageBackgroundLayer` with the same fit / scale / offset / rotation / opacity settings as the still image.
 *
 * Live, a muted <video> follows the engine's clock (`syncStageBackgroundVideo`); the offline export decodes the file
 * itself, frame-exactly, with mediabunny (`begin/prepare/endStageBackgroundExport`), like the hand video does
 * (`video/exportFrames.ts`). The file is held as a Blob so the browser can page it from disk.
 */

export const STAGE_BACKGROUND_VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v'] as const

export function isBackgroundVideoMime(mime: string | null | undefined): boolean {
  return !!mime && mime.startsWith('video/')
}

export function guessBackgroundVideoMime(name: string): string {
  if (/\.webm$/i.test(name)) return 'video/webm'
  if (/\.mov$/i.test(name)) return 'video/quicktime'
  return 'video/mp4'
}

/** A load that was overtaken (another selection, `clear()`) before it finished: its result is dropped. */
export class StageBackgroundVideoSuperseded extends Error {
  constructor() {
    super('The background video load was superseded')
  }
}

type StageBackgroundVideoStore = {
  blob: Blob | null
  fileName: string | null
  mime: string | null
  /** Display size (rotation applied, as the <video> shows it). */
  width: number
  height: number
  duration: number
  /** Live playback source for the scene texture. Null for a kept file this browser cannot play. */
  element: HTMLVideoElement | null
  /** False when this browser cannot decode the file for the offline export (checked when it is loaded). */
  exportable: boolean
  /** Load a file. Throws `HandVideoError` (no video / cannot play) or `StageBackgroundVideoSuperseded`. */
  load: (blob: Blob, fileName: string, mime?: string) => Promise<void>
  /** Keep the file of a project's video that could not be played here (no element), so Save writes it back unchanged. */
  keepUndecodable: (blob: Blob, fileName: string, mime: string) => void
  clear: () => void
}

function waitForFirstFrame(el: HTMLVideoElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      el.removeEventListener('loadeddata', onOk)
      el.removeEventListener('error', onErr)
    }
    const onOk = () => {
      done()
      resolve()
    }
    const onErr = () => {
      done()
      reject(new Error(el.error?.message || 'The browser cannot play this video'))
    }
    el.addEventListener('loadeddata', onOk)
    el.addEventListener('error', onErr)
  })
}

const EMPTY = {
  blob: null,
  fileName: null,
  mime: null,
  width: 0,
  height: 0,
  duration: 0,
  element: null,
  exportable: true,
}

async function canDecodeForExport(input: Input): Promise<boolean> {
  if (typeof VideoDecoder === 'undefined' || typeof VideoFrame === 'undefined') return false
  try {
    const track = await input.getPrimaryVideoTrack()
    return !!track && (await track.canDecode())
  } catch {
    return false
  }
}

export const useStageBackgroundVideo = create<StageBackgroundVideoStore>((set, get) => {
  let objectUrl: string | null = null
  // Bumped by every load and every clear: a load that finds it changed has been overtaken.
  let generation = 0

  const release = () => {
    const el = get().element
    if (el) {
      el.pause()
      el.removeAttribute('src')
      el.load()
    }
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    objectUrl = null
  }

  return {
    ...EMPTY,

    keepUndecodable: (blob, fileName, mime) => {
      generation++
      release()
      set({ ...EMPTY, blob, fileName, mime: mime || blob.type || guessBackgroundVideoMime(fileName), exportable: false })
    },

    load: async (blob, fileName, mime) => {
      const mine = ++generation
      const input = await openInput(blob)
      try {
        if (mine !== generation) throw new StageBackgroundVideoSuperseded()
        let track = null
        try {
          track = await input.getPrimaryVideoTrack()
        } catch {
          track = null
        }
        if (!track) throw new HandVideoError('noVideoTrack', 'This file has no video')

        const el = document.createElement('video')
        el.muted = true // the video's sound is never used
        el.playsInline = true
        el.preload = 'auto'
        el.disablePictureInPicture = true
        const url = URL.createObjectURL(blob)
        el.src = url
        try {
          await waitForFirstFrame(el)
        } catch (e) {
          URL.revokeObjectURL(url)
          throw new HandVideoError('cannotPlay', e instanceof Error ? e.message : String(e))
        }
        if (mine !== generation) {
          URL.revokeObjectURL(url)
          throw new StageBackgroundVideoSuperseded()
        }
        const exportable = await canDecodeForExport(input)
        if (mine !== generation) {
          URL.revokeObjectURL(url)
          throw new StageBackgroundVideoSuperseded()
        }

        release()
        objectUrl = url
        set({
          blob,
          fileName,
          mime: mime || blob.type || guessBackgroundVideoMime(fileName),
          width: el.videoWidth,
          height: el.videoHeight,
          duration: Number.isFinite(el.duration) ? el.duration : 0,
          element: el,
          exportable,
        })
      } finally {
        input.dispose()
      }
    },

    clear: () => {
      generation++
      release()
      set({ ...EMPTY })
    },
  }
})

// ── Loop mapping and live sync ───────────────────────────────────────

/** Timeline seconds → position in the looping video (a hair before the end: a seek to `duration` shows nothing in some browsers). */
export function loopTime(t: number, duration: number): number {
  if (!(duration > 0)) return 0
  const v = ((t % duration) + duration) % duration
  return Math.min(v, Math.max(0, duration - 0.001))
}

// Same thresholds as the hand video's sync (`video/sync.ts`).
const SEEK_DRIFT_SEC = 0.15
const NUDGE_DRIFT_SEC = 0.02
const PAUSED_EPS_SEC = 1 / 120

let pendingSeek: number | null = null

function seekTo(el: HTMLVideoElement, t: number): void {
  // One seek in flight at a time: scrubbing would otherwise queue dozens and the picture would trail the playhead.
  if (el.seeking) {
    pendingSeek = t
    return
  }
  pendingSeek = null
  el.currentTime = t
}

const wired = new WeakSet<HTMLVideoElement>()

/**
 * Keep the live <video> on the engine's clock. Called once per rendered frame by the layer (never during an
 * export). Playing, the element loops by itself (no seek at the seam) and is only corrected when it drifts; the
 * drift is wrap-aware, so the seam itself never counts as a jump. Paused or scrubbing, it seeks to the position.
 */
export function syncStageBackgroundVideo(el: HTMLVideoElement, duration: number): void {
  if (!wired.has(el)) {
    el.addEventListener('seeked', () => {
      if (pendingSeek !== null) seekTo(el, pendingSeek)
    })
    wired.add(el)
  }
  if (!(duration > 0)) return
  const rate = Math.max(0.25, Math.min(4, useStore.getState().settings.playbackRate))
  const v = loopTime(audioEngine.currentSongTime(), duration)

  if (audioEngine.isPlaying()) {
    el.loop = true
    if (el.paused) {
      seekTo(el, v)
      el.playbackRate = rate
      void el.play().catch(() => {
        /* autoplay of a muted element is allowed; a refusal just leaves the frame still */
      })
      return
    }
    if (el.seeking) return
    const half = duration / 2
    const drift = ((((el.currentTime - v + half) % duration) + duration) % duration) - half
    if (Math.abs(drift) > SEEK_DRIFT_SEC) {
      seekTo(el, v)
      el.playbackRate = rate
    } else if (Math.abs(drift) > NUDGE_DRIFT_SEC) {
      // Ahead → slow down a little, behind → speed up; at most ±10 %.
      el.playbackRate = rate * (1 - Math.max(-0.1, Math.min(0.1, drift * 2)))
    } else if (el.playbackRate !== rate) {
      el.playbackRate = rate
    }
    return
  }

  if (!el.paused) el.pause()
  if (Math.abs(el.currentTime - v) > PAUSED_EPS_SEC || pendingSeek !== null) seekTo(el, v)
}

// ── Offline export frames ────────────────────────────────────────────

type ExportState = {
  input: Input
  sink: VideoSampleSink
  iter: AsyncGenerator<VideoSample, void, unknown> | null
  cur: VideoSample | null
  next: VideoSample | null
  done: boolean
  frame: VideoFrame | null
  texture: THREE.Texture
  rotation: number
  duration: number
  /** Timestamp of the file's first frame. */
  firstTime: number
}

let state: ExportState | null = null

export function stageBackgroundExportTexture(): THREE.Texture | null {
  return state?.frame ? state.texture : null
}

/** True from `beginStageBackgroundExport` to `endStageBackgroundExport`: the layer must draw export frames, never the live element. */
export function stageBackgroundExportActive(): boolean {
  return state !== null
}

/** Clockwise quarter turns the layer must apply to the export frames (0..3). */
export function stageBackgroundExportRotation(): number {
  return state ? Math.round(state.rotation / 90) % 4 : 0
}

/** The refusal shown when the export can't decode the background video (translated when it is thrown). */
const cannotExport = () => i18n.t('inspector:backgroundImage.cannotExportError')

/** Open the decoder. Throws a readable error when this browser can't decode the video (the export is refused, never rendered without it). */
export async function beginStageBackgroundExport(): Promise<void> {
  await endStageBackgroundExport()
  const v = useStageBackgroundVideo.getState()
  if (!v.blob) return
  v.element?.pause()
  if (typeof VideoDecoder === 'undefined' || typeof VideoFrame === 'undefined') throw new UserError(cannotExport(), 'background_video')
  const input = await openInput(v.blob)
  const { VideoSampleSink } = await import('mediabunny')
  let track
  try {
    track = await input.getPrimaryVideoTrack()
  } catch {
    track = null
  }
  if (!track || !(await track.canDecode())) {
    input.dispose()
    throw new UserError(cannotExport(), 'background_video')
  }
  const texture = new THREE.Texture()
  texture.colorSpace = THREE.SRGBColorSpace
  texture.minFilter = THREE.LinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.generateMipmaps = false
  state = {
    input,
    sink: new VideoSampleSink(track),
    iter: null,
    cur: null,
    next: null,
    done: false,
    frame: null,
    texture,
    rotation: await track.getRotation(),
    duration: v.duration,
    firstTime: await track.getFirstTimestamp(),
  }
}

async function pull(s: ExportState): Promise<VideoSample | null> {
  if (!s.iter || s.done) return null
  const r = await s.iter.next()
  if (r.done) {
    s.done = true
    return null
  }
  return r.value
}

/** Put the frame for timeline time `t` into the export texture. */
export async function prepareStageBackgroundFrame(t: number): Promise<void> {
  const s = state
  if (!s) return
  const eps = 1e-4
  // A file whose first frame comes after 0 would otherwise look "backwards" at every frame that holds the start
  // picture and restart the decode each time: hold the first frame's own time instead.
  const time = Math.max(s.firstTime, loopTime(t, s.duration))
  let changed = false
  // (Re)start the forward decode when nothing is open yet or time went back (every loop wrap does).
  if (!s.iter || (s.cur && time < s.cur.timestamp - eps)) {
    await s.iter?.return()
    s.cur?.close()
    s.next?.close()
    s.iter = s.sink.samples(time)
    s.done = false
    s.cur = await pull(s)
    s.next = await pull(s)
    changed = true
  }
  while (s.next && s.next.timestamp <= time + eps) {
    s.cur?.close()
    s.cur = s.next
    s.next = await pull(s)
    changed = true
  }
  if (changed && s.cur) {
    s.frame?.close()
    s.frame = s.cur.toVideoFrame()
    s.texture.image = s.frame
    s.texture.needsUpdate = true
  }
}

export async function endStageBackgroundExport(): Promise<void> {
  const s = state
  state = null
  if (!s) return
  try {
    await s.iter?.return()
  } catch {
    /* ignore */
  }
  s.cur?.close()
  s.next?.close()
  s.frame?.close()
  s.texture.dispose()
  s.input.dispose()
}

/** Throws when the export has no decoded frame to draw (the scene would otherwise leave the background out of the render). */
export function assertStageBackgroundFrame(): void {
  if (!stageBackgroundExportTexture()) throw new UserError(cannotExport(), 'background_video')
}
