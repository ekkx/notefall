import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { useFocusRing } from 'react-aria'
import clsx from 'clsx'

/** Degrees the knob turns from its minimum to its maximum, centred on the top. */
const SWEEP = 270
/** Vertical pointer travel (px) for the whole range; Shift drags five times finer. */
const DRAG_PX = 160
const FINE = 0.2
/** Wheel distance (px) per step for a trackpad's small deltas; a mouse notch is one step. */
const WHEEL_PX = 40
const WHEEL_IDLE_MS = 400

const point = (angle: number, r: number) => {
  const a = ((angle - 90) * Math.PI) / 180
  return [28 + r * Math.cos(a), 28 + r * Math.sin(a)] as const
}
const arc = (from: number, to: number, r: number) => {
  const [x0, y0] = point(from, r)
  const [x1, y1] = point(to, r)
  return `M ${x0} ${y0} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1} ${y1}`
}

/**
 * Rotary control for a single value. Drag up / down (Shift = fine), wheel, arrow keys (Page Up / Down
 * = six steps, Home / End), double-click returns to `defaultValue` (marked by a tick). A `slider` to
 * assistive tech. One gesture is bracketed by `onChangeStart` / `onChangeEnd`.
 */
export const Knob = forwardRef<
  HTMLDivElement,
  {
    value: number
    min: number
    max: number
    step: number
    defaultValue: number
    onChange: (v: number) => void
    onChangeStart?: () => void
    onChangeEnd?: () => void
    /** What a screen reader says for the value ("+3.0 dB"). */
    valueText: string
    'aria-label': string
    className?: string
  }
>(function Knob(
  { value, min, max, step, defaultValue, onChange, onChangeStart, onChangeEnd, valueText, className, 'aria-label': label },
  ref,
) {
  const el = useRef<HTMLDivElement>(null)
  useImperativeHandle(ref, () => el.current as HTMLDivElement, [])
  const { focusProps, isFocusVisible } = useFocusRing()
  const [dragging, setDragging] = useState(false)

  const latest = useRef({ value, min, max, step, onChange, onChangeStart, onChangeEnd })
  latest.current = { value, min, max, step, onChange, onChangeStart, onChangeEnd }
  const open = useRef(false)
  const end = () => {
    if (!open.current) return
    open.current = false
    latest.current.onChangeEnd?.()
  }
  /** Snap, clamp and report; opens the gesture on the first actual change. */
  const set = (next: number) => {
    const l = latest.current
    const v = Math.max(l.min, Math.min(l.max, Math.round(next / l.step) * l.step))
    if (v === l.value) return
    if (!open.current) {
      open.current = true
      l.onChangeStart?.()
    }
    latest.current = { ...l, value: v }
    l.onChange(v)
  }
  const once = (next: number) => {
    set(next)
    end()
  }

  // The unsnapped value while dragging, so slow drags add up.
  const drag = useRef<{ id: number; y: number; raw: number } | null>(null)
  const stopDrag = () => {
    if (!drag.current) return
    drag.current = null
    setDragging(false)
    end()
  }

  // Native and non-passive: the panel under the knob must not scroll.
  useEffect(() => {
    const node = el.current
    if (!node) return
    let rest = 0
    let timer = 0
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || drag.current) return
      e.preventDefault()
      const px = e.deltaY * (e.deltaMode === 1 ? WHEEL_PX : 1)
      let steps: number
      if (Math.abs(px) >= WHEEL_PX) {
        steps = -Math.sign(px)
        rest = 0
      } else {
        rest -= px
        steps = Math.trunc(rest / WHEEL_PX)
        rest -= steps * WHEEL_PX
      }
      if (!steps) return
      set(latest.current.value + steps * latest.current.step)
      window.clearTimeout(timer)
      timer = window.setTimeout(end, WHEEL_IDLE_MS)
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      node.removeEventListener('wheel', onWheel)
      window.clearTimeout(timer)
      end()
    }
  }, [])

  const angleOf = (v: number) => -SWEEP / 2 + ((v - min) / (max - min)) * SWEEP
  const angle = angleOf(Math.max(min, Math.min(max, value)))
  const [tick0, tick1] = [point(angleOf(defaultValue), 26), point(angleOf(defaultValue), 28)]
  const [hand0, hand1] = [point(angle, 8), point(angle, 15)]

  return (
    <div
      {...focusProps}
      ref={el}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={valueText}
      data-rac=""
      data-focus-visible={isFocusVisible || undefined}
      data-dragging={dragging || undefined}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.focus({ preventScroll: true })
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { id: e.pointerId, y: e.clientY, raw: value }
        setDragging(true)
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d || d.id !== e.pointerId) return
        const dy = d.y - e.clientY
        d.y = e.clientY
        d.raw = Math.max(min, Math.min(max, d.raw + (dy / DRAG_PX) * (max - min) * (e.shiftKey ? FINE : 1)))
        set(d.raw)
      }}
      onPointerUp={stopDrag}
      onPointerCancel={stopDrag}
      onLostPointerCapture={stopDrag}
      onDoubleClick={() => once(defaultValue)}
      onKeyDown={(e) => {
        if (e.metaKey || e.ctrlKey || e.altKey) return
        const next = {
          ArrowUp: value + step,
          ArrowRight: value + step,
          ArrowDown: value - step,
          ArrowLeft: value - step,
          PageUp: value + step * 6,
          PageDown: value - step * 6,
          Home: min,
          End: max,
        }[e.key]
        if (next === undefined) return
        // Arrows are note nudges elsewhere.
        e.preventDefault()
        e.stopPropagation()
        once(next)
      }}
      className={clsx(
        'nf-focus group/knob h-14 w-14 flex-none cursor-ns-resize touch-none select-none rounded-full outline-none',
        className,
      )}
    >
      <svg viewBox="0 0 56 56" fill="none" strokeLinecap="round" className="block h-full w-full" aria-hidden>
        <path d={arc(-SWEEP / 2, SWEEP / 2, 23)} strokeWidth={3} className="stroke-fill-track" />
        {angle > -SWEEP / 2 && <path d={arc(-SWEEP / 2, angle, 23)} strokeWidth={3} className="stroke-ink" />}
        <line x1={tick0[0]} y1={tick0[1]} x2={tick1[0]} y2={tick1[1]} strokeWidth={1.5} className="stroke-ink-muted" />
        <circle
          cx={28}
          cy={28}
          r={18}
          className="fill-fill-field group-hover/knob:fill-fill-selected group-data-[dragging]/knob:fill-fill-selected"
        />
        <line x1={hand0[0]} y1={hand0[1]} x2={hand1[0]} y2={hand1[1]} strokeWidth={2.5} className="stroke-ink" />
      </svg>
    </div>
  )
})
