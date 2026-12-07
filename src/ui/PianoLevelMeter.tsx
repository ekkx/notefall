import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { audioEngine } from '../audio/engine'
import type { LevelTap } from '../audio/levelTap'

// Level of the piano as heard (after the output limiter): a bar in dBFS, a held peak and one readout.
// While the limiter holds the sound back, a faint shadow continues past the bar by as many dB as are
// being cut. Drawn straight into the DOM (no React renders).

const MIN_DB = -48
/** Right end of the scale: room past the ceiling for the shadow. */
const MAX_DB = 12
const BAR_FALL_DB_S = 40
const HOLD_MS = 1500
const HOLD_FALL_DB_S = 20
const SILENT_DB = -60
/**
 * A cut counts only while the output is this loud: holding a loud sound keeps it near the ceiling, and
 * Chrome reports a large reduction for the first sound after silence, however quiet.
 */
const LIMITER_ACTIVE_DB = -6
/** Smaller gain reductions are not shown. */
const MIN_REDUCTION_DB = 1
/** The shadow keeps its longest recent length this long, then shrinks. */
const SHADOW_HOLD_MS = 600
const SHADOW_FALL_DB_S = 12
/** Frames of silence before reading drops from every frame to ten times a second. */
const IDLE_AFTER = 60
const IDLE_MS = 100

const share = (db: number) => Math.max(0, Math.min(1, (db - MIN_DB) / (MAX_DB - MIN_DB)))
const signed = (db: number) => db.toFixed(1).replace('-', '−')

export function PianoLevelMeter() {
  const { t } = useTranslation('inspector')
  const root = useRef<HTMLDivElement>(null)
  const meter = useRef<HTMLDivElement>(null)
  const fill = useRef<HTMLDivElement>(null)
  const mark = useRef<HTMLDivElement>(null)
  const shadow = useRef<HTMLDivElement>(null)
  const peakText = useRef<HTMLSpanElement>(null)
  const tRef = useRef(t)
  tRef.current = t

  useEffect(() => {
    let tap: LevelTap | null = null
    let visible = false
    let raf = 0
    let timer = 0
    let last = 0
    let bar = -Infinity
    let hold = -Infinity
    let holdAt = 0
    let cut = 0
    let cutAt = 0
    let quiet = 0

    const attr = (node: HTMLElement | null, name: string, value: string) => {
      if (node && node.getAttribute(name) !== value) node.setAttribute(name, value)
    }
    const paint = () => {
      const heard = hold > SILENT_DB
      if (fill.current) fill.current.style.transform = `scaleX(${share(bar)})`
      if (mark.current) {
        mark.current.style.left = `${share(hold) * 100}%`
        mark.current.style.opacity = hold > MIN_DB ? '1' : '0'
      }
      const peak = tRef.current('pianoGain.peak', { value: heard ? signed(hold) : '—' })
      if (peakText.current && peakText.current.textContent !== peak) peakText.current.textContent = peak
      const held = cut >= MIN_REDUCTION_DB && bar > -Infinity
      if (shadow.current) {
        const from = share(bar)
        shadow.current.style.left = `${from * 100}%`
        shadow.current.style.width = `${held ? (share(bar + cut) - from) * 100 : 0}%`
      }
      attr(meter.current, 'aria-valuenow', String(Math.round(Math.max(MIN_DB, Math.min(MAX_DB, heard ? hold : MIN_DB)))))
      attr(meter.current, 'aria-valuetext', held ? `${peak} · ${tRef.current('pianoGain.heldBack')}` : peak)
    }

    const read = () => {
      raf = 0
      timer = 0
      if (!tap) return
      const time = performance.now()
      const dt = Math.min(0.2, (time - last) / 1000)
      last = time
      const { peak, reductionDb } = tap.read()
      const db = peak > 0 ? 20 * Math.log10(peak) : -Infinity
      bar = Math.max(db, bar - BAR_FALL_DB_S * dt)
      if (db >= hold) {
        hold = db
        holdAt = time
      } else if (time - holdAt > HOLD_MS) {
        hold = Math.max(db, hold - HOLD_FALL_DB_S * dt)
      }
      if (bar < SILENT_DB) bar = -Infinity
      if (hold < SILENT_DB) hold = -Infinity
      const reduction = db > LIMITER_ACTIVE_DB ? -reductionDb : 0
      if (reduction >= MIN_REDUCTION_DB && reduction >= cut) {
        cut = reduction
        cutAt = time
      } else if (time - cutAt > SHADOW_HOLD_MS) {
        cut = Math.max(reduction, cut - SHADOW_FALL_DB_S * dt)
      }
      quiet = bar === -Infinity && hold === -Infinity ? quiet + 1 : 0
      paint()
      schedule()
    }
    const schedule = () => {
      if (quiet > IDLE_AFTER) timer = window.setTimeout(read, IDLE_MS)
      else raf = requestAnimationFrame(read)
    }

    const stop = () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
      raf = 0
      timer = 0
      tap?.context.removeEventListener('statechange', sync)
      tap?.close()
      tap = null
      bar = hold = -Infinity
      cut = quiet = 0
      paint()
    }
    // Reads only while the meter is on screen and the audio is running.
    function sync() {
      if (!visible) return stop()
      if (!tap) {
        tap = audioEngine.openLevelTap()
        if (!tap) return
        tap.context.addEventListener('statechange', sync)
      }
      if (tap.context.state !== 'running') {
        cancelAnimationFrame(raf)
        window.clearTimeout(timer)
        raf = timer = 0
        return
      }
      if (!raf && !timer) {
        last = performance.now()
        schedule()
      }
    }

    // Also false while the section is folded or the row is scrolled out of the panel.
    const seen = new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1].isIntersecting
      sync()
    })
    if (root.current) seen.observe(root.current)
    const unready = audioEngine.onPianoReady(sync)
    paint()
    return () => {
      seen.disconnect()
      unready()
      stop()
    }
  }, [])

  return (
    <div ref={root} className="grid min-w-0 gap-1">
      <div
        ref={meter}
        role="meter"
        aria-label={t('pianoGain.level')}
        aria-valuemin={MIN_DB}
        aria-valuemax={MAX_DB}
        title={t('pianoGain.hint')}
        className="relative h-3 min-w-0"
      >
        <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-[3px] bg-fill-track">
          <div ref={fill} className="h-full w-full origin-left bg-ink-muted" style={{ transform: 'scaleX(0)' }} />
          {/* What the limiter is cutting, on the same dB scale. */}
          <div ref={shadow} data-shadow className="absolute inset-y-0 w-0 bg-ink-faint opacity-60" />
        </div>
        <div ref={mark} className="absolute inset-y-0 -ml-px w-0.5 bg-ink opacity-0" />
      </div>
      <span ref={peakText} className="min-h-4 whitespace-nowrap text-caption tabular-nums text-ink-muted" />
    </div>
  )
}
