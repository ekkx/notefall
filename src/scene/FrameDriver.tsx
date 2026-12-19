import { useEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { audioEngine } from '../audio/engine'
import { recorder } from '../audio/recorder'
import { useStore } from '../store'
import { useHandVideo } from '../video/handVideo'
import { frameDemandInternals as fd, requestFrames } from './frameDemand'

/** The preview pace without `previewHighFps` (the rendered export has its own fps). */
const PREVIEW_FRAME_INTERVAL_MS = 1000 / 30
/** Frames after a key event: covers the landing flash's minimum hold (80 ms) with room. */
const KEY_GRACE_MS = 400
/** How often a paused scene looks for a seek (the playhead moved with no store change). */
const SEEK_POLL_MS = 50

// The song load (`songLoadId`) the user last played. A pause only counts once the current song has been played:
// no song, the first-visit demo, a freshly opened song / project / demo or a take that just loaded all keep the
// scene running as it always did.
let playedLoadId = -1
useStore.subscribe((s) => {
  if (s.transport === 'playing' && s.song) playedLoadId = s.songLoadId
})

/**
 * The scene runs by itself unless it is really paused: a song is loaded, it has been played since it was loaded, and
 * it is stopped now (not playing, not recording, hand video setup closed). Only then do ambient animations freeze
 * and frames come on demand.
 */
export function isSceneRunning(): boolean {
  const s = useStore.getState()
  if (s.transport === 'playing' || recorder.getState() === 'recording' || useHandVideo.getState().editing !== null) return true
  return !s.song || playedLoadId !== s.songLoadId
}

/**
 * Owns the frame loop (the Canvas is always `frameloop="demand"`): invalidates at the preview pace while the scene
 * runs or something still asks for frames (see `frameDemand.ts`), then stops, so a paused scene with nothing going on
 * renders nothing. Mount it after every other priority-0 subscriber: its useFrame reads what they flagged this frame.
 */
export function FrameDriver() {
  const get = useThree((s) => s.get)
  const invalidate = useThree((s) => s.invalidate)
  const gl = useThree((s) => s.gl)
  const highFps = useStore((s) => s.settings.previewHighFps)
  const lastBusy = useRef(false)
  const ensure = useRef<() => void>(() => undefined)

  useFrame(() => {
    if (get().frameloop === 'never') return
    lastBusy.current = fd.endFrame() || (import.meta.env.DEV && !!(window as unknown as Record<string, unknown>).__nfForce)
    if (lastBusy.current) ensure.current()
  })

  useEffect(() => {
    let handle: number | null = null
    const wantMore = () => isSceneRunning() || lastBusy.current || fd.graceActive()
    const tick = () => {
      if (get().frameloop === 'never') return
      if (!wantMore()) {
        stop()
        return
      }
      invalidate()
    }
    const stop = () => {
      if (handle === null) return
      if (highFps) cancelAnimationFrame(handle)
      else clearInterval(handle)
      handle = null
    }
    const start = () => {
      if (handle !== null) return
      if (highFps) {
        const loop = () => {
          tick()
          if (handle !== null) handle = requestAnimationFrame(loop)
        }
        handle = requestAnimationFrame(loop)
      } else {
        handle = window.setInterval(tick, PREVIEW_FRAME_INTERVAL_MS)
      }
    }
    ensure.current = start
    const wake = () => {
      const st = get()
      if (st.frameloop === 'never') return
      if (handle === null) {
        // R3F's delta is the time since the last frame; after an idle gap that would be seconds (the keys' glow and
        // press would jump to their targets). Restart it so the first frame steps like any other.
        if (st.frameloop === 'demand' && st.clock.running) st.clock.getDelta()
        start()
      }
      invalidate()
    }
    fd.setWake(wake)

    const el = gl.domElement
    const onInput = () => requestFrames()
    const elEvents = ['pointermove', 'pointerdown', 'pointerup', 'pointercancel', 'wheel'] as const
    const winEvents = ['pointerup', 'pointercancel', 'keydown', 'keyup', 'resize', 'blur'] as const
    for (const n of elEvents) el.addEventListener(n, onInput, { passive: true })
    for (const n of winEvents) window.addEventListener(n, onInput, { passive: true })
    // A hand video / stage background frame arriving (a seek landing, a load) is a new picture.
    const mediaEvents = ['seeked', 'loadeddata', 'canplay'] as const
    for (const n of mediaEvents) document.addEventListener(n, onInput, true)
    document.fonts?.addEventListener?.('loadingdone', onInput)
    const offStore = useStore.subscribe(onInput)
    const offVideo = useHandVideo.subscribe(onInput)
    const offKeys = audioEngine.addKeyListener(() => requestFrames(KEY_GRACE_MS))
    // Seeking (timeline, wheel, scrub) moves the playhead without touching the store.
    let lastT = audioEngine.currentSongTime()
    const seekPoll = window.setInterval(() => {
      if (isSceneRunning()) return
      const t = audioEngine.currentSongTime()
      if (t !== lastT) {
        lastT = t
        requestFrames()
      }
    }, SEEK_POLL_MS)

    // First frame, and whatever the scene needs to settle after (re)mounting.
    requestFrames()
    return () => {
      stop()
      fd.setWake(null)
      ensure.current = () => undefined
      for (const n of elEvents) el.removeEventListener(n, onInput)
      for (const n of winEvents) window.removeEventListener(n, onInput)
      for (const n of mediaEvents) document.removeEventListener(n, onInput, true)
      document.fonts?.removeEventListener?.('loadingdone', onInput)
      offStore()
      offVideo()
      offKeys()
      clearInterval(seekPoll)
    }
  }, [get, invalidate, gl, highFps])

  return null
}
