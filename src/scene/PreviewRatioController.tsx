import { useEffect, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { isSceneRunning } from './FrameDriver'
import { RATIO_STEPS, getEffectiveRatio, getPreviewQuality, setEffectiveRatio, subscribePreviewQuality } from './previewQuality'
import { decideRatio, previewTargetMs } from './ratioStep'
import { useStore } from '../store'

/**
 * Adaptive preview resolution (dynamic resolution, as games do it). Only acts while `adaptive` is on in the preview options:
 * - playing: the drawing buffer's pixel ratio steps over `RATIO_STEPS` (never above `dprCap`, never under 1) by the measured
 *   frame time against the preview's own pace (30 fps, or 60 with high fps). Frame cost follows the pixel count, so a slow frame rate jumps straight to the step predicted to hold the target
 *   (time x (step / current)^2). A frame rate pinned at the display's rate says nothing about spare time, so going up is a probe:
 *   after a dwell at the target rate one step up is tried and, if the rate falls, undone and that step is left alone for a while
 *   (15 s, doubling with every failed probe up to 2 min), so it never flips back and forth. The step that held last time is
 *   remembered and applied when playback starts again, so a play does not have to measure its way down from full.
 * - paused (after 0.5 s): the ratio goes to `dprCap`, so a still, an edit or a seek is drawn sharp.
 * Never acts during an offline export (`frameloop` is "never").
 */
// (the decision itself, its dwell / ban constants and the filmed share are `ratioStep.ts`, tested on their own)
const MIN_SAMPLES = 24
const PAUSE_SHARP_MS = 500

export function PreviewRatioController() {
  const st = useRef({
    last: 0,
    ema: 0,
    n: 0,
    changed: 0,
    stoppedAt: 0,
    playing: false,
    remembered: 0,
    ban: new Map<number, number>(),
    fails: new Map<number, number>(),
    hist: [] as [number, number, number, number][],
  })
  const frameloop = useRef('demand')
  if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__nfRatioCtl = st.current
  useFrame((state) => {
    frameloop.current = state.frameloop
    const s = st.current
    const t = performance.now()
    const dt = t - s.last
    s.last = t
    if (state.frameloop === 'never' || !getPreviewQuality().adaptive || !s.playing) return
    if (s.n < 0) {
      s.n++ // the first frames after a resize rebuild the render targets
      return
    }
    if (dt <= 0 || dt > 250) return // a stall (hidden tab, seek, resize): not a measure of the steady cost
    s.ema = s.n === 0 ? dt : s.ema + (dt - s.ema) * 0.08
    s.n++
  })
  useEffect(() => {
    const s = st.current
    const tick = () => {
      const q = getPreviewQuality()
      if (!q.adaptive) return
      if (frameloop.current === 'never') return
      const now = performance.now()
      const cur = getEffectiveRatio()
      const running = isSceneRunning()
      if (!running) {
        if (s.playing) {
          s.playing = false
          s.stoppedAt = now
        }
        if (cur !== q.dprCap && now - s.stoppedAt > PAUSE_SHARP_MS) {
          s.remembered = cur
          setEffectiveRatio(q.dprCap)
        }
        return
      }
      if (!s.playing) {
        s.playing = true
        s.n = 0
        s.changed = now
        s.last = 0
        const start = s.remembered > 0 ? Math.min(q.dprCap, s.remembered) : cur
        if (start !== cur) setEffectiveRatio(start)
        return
      }
      if (s.n < MIN_SAMPLES) return
      const d = decideRatio({ now, cur, dprCap: q.dprCap, allSteps: RATIO_STEPS, ema: s.ema, since: now - s.changed, filmed: q.filmed, ban: s.ban, fails: s.fails, targetMs: previewTargetMs(useStore.getState().settings.previewHighFps) })
      const next = d.next
      if (d.ban) {
        s.fails.set(d.ban.ratio, d.ban.fails)
        s.ban.set(d.ban.ratio, d.ban.until)
      }
      if (next !== cur) {
        if (import.meta.env.DEV) s.hist.push([Math.round(now), cur, next, Math.round(s.ema * 10) / 10])
        s.remembered = next
        s.changed = now
        s.ema = 0
        setEffectiveRatio(next)
        s.n = -5
      }
    }
    const id = window.setInterval(tick, 150)
    const off = subscribePreviewQuality(() => {
      s.n = Math.min(s.n, -5)
    })
    return () => {
      window.clearInterval(id)
      off()
    }
  }, [])
  return null
}
