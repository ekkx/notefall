import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from '../store'
import { audioEngine } from '../audio/engine'
import { rowMatchesQuery, useSearchQuery } from './controls'
import { MenuRow } from './EqPanel'
import { showToast } from './kit/Toast'
import {
  DEFAULT_VELOCITY_CURVE,
  MIN_DX,
  clampVelocityCurve,
  evaluateVelocityCurve,
  parseVelocityCurve,
  serializeVelocityCurve,
  velocityCurvesEqual,
  type VelocityCurve,
  type VelocityCurvePoint,
} from '../audio/velocityCurve'

const MENU_W = 176
const MENU_ROW = 26
const MENU_H = 8 + 4 * MENU_ROW
const NUM_W = 236

const W = 248
const H = 120
const PAD_X = 8
const PAD_Y = 6
const PLOT_W = W - PAD_X * 2
const PLOT_H = H - PAD_Y * 2

const TICK_XS: number[] = (() => {
  const xs: number[] = []
  for (let i = 0; i < 88; i++) xs.push(i / 87)
  return xs
})()

const SAMPLE_STEPS = 64

type HandleKey = 'p0' | 'p1' | 'p2' | 'p3' | 'p4'
const ALL_HANDLES: readonly HandleKey[] = ['p0', 'p1', 'p2', 'p3', 'p4'] as const

function buildPathD(sample: number[]): string {
  let d = ''
  for (let i = 0; i < sample.length; i++) {
    const x = PAD_X + (i / (sample.length - 1)) * PLOT_W
    const y = PAD_Y + (1 - sample[i]) * PLOT_H
    d += i === 0 ? `M${x.toFixed(2)} ${y.toFixed(2)}` : ` L${x.toFixed(2)} ${y.toFixed(2)}`
  }
  return d
}

// Hits shown on the curve: the last few live notes, each for HIT_LIFE_MS.
const MAX_HITS = 8
const HIT_LIFE_MS = 3000
type Hit = { id: number; velocity: number }

type DragState = {
  pointerId: number
  handle: HandleKey
  moved: boolean
}

// Endpoints are pinned on the X axis — only their Y is movable. Interior
// points are free in both axes (clamped by `clampVelocityCurve`).
function applyHandleDrag(
  curve: VelocityCurve,
  handle: HandleKey,
  pos: VelocityCurvePoint,
): VelocityCurve {
  // A point stays between its neighbours' heights (the curve never falls),
  // so dragging one never pushes the others.
  const i = ALL_HANDLES.indexOf(handle)
  const lo = i > 0 ? curve[ALL_HANDLES[i - 1]].y : 0
  const hi = i < 4 ? curve[ALL_HANDLES[i + 1]].y : 1
  const y = Math.max(lo, Math.min(hi, pos.y))
  switch (handle) {
    case 'p0':
      return { ...curve, p0: { x: 0, y } }
    case 'p1':
      return { ...curve, p1: { x: pos.x, y } }
    case 'p2':
      return { ...curve, p2: { x: pos.x, y } }
    case 'p3':
      return { ...curve, p3: { x: pos.x, y } }
    case 'p4':
      return { ...curve, p4: { x: 1, y } }
  }
}

export function VelocityCurveEditor() {
  const { t } = useTranslation('timeline')
  const curve = useStore((s) => s.settings.velocityCurve)
  const update = useStore((s) => s.updateSettings)
  const begin = useStore((s) => s.beginSettingsEdit)
  const end = useStore((s) => s.endSettingsEdit)

  const svgRef = useRef<SVGSVGElement | null>(null)
  const [drag, setDrag] = useState<DragState | null>(null)
  // Drag state ref so window listeners always see the latest curve+drag
  // (avoids re-binding on every move).
  const curveRef = useRef(curve)
  curveRef.current = curve
  const labelId = useId()
  // True from a drag's `begin()` to its `end()`; unmounting in between must still end it.
  const dragOpen = useRef(false)
  useEffect(
    () => () => {
      if (dragOpen.current) {
        dragOpen.current = false
        useStore.getState().endSettingsEdit()
      }
    },
    [],
  )

  // Live notes only (the user's own playing). Local state, no store writes;
  // the fade is CSS, a timeout drops each hit when it is gone.
  const [hits, setHits] = useState<Hit[]>([])
  useEffect(() => {
    let nextId = 0
    const timers = new Set<number>()
    const off = audioEngine.addLiveListener((ev) => {
      if (ev.type !== 'noteOn') return
      const hit = { id: nextId++, velocity: ev.velocity }
      setHits((h) => [...h.slice(-(MAX_HITS - 1)), hit])
      const timer = window.setTimeout(() => {
        timers.delete(timer)
        setHits((h) => h.filter((x) => x.id !== hit.id))
      }, HIT_LIFE_MS)
      timers.add(timer)
    })
    return () => {
      off()
      timers.forEach((id) => window.clearTimeout(id))
    }
  }, [])
  const lastHit = hits.length > 0 ? hits[hits.length - 1] : null

  const sampled = useMemo(() => {
    const out: number[] = new Array(SAMPLE_STEPS + 1)
    for (let i = 0; i <= SAMPLE_STEPS; i++) {
      out[i] = evaluateVelocityCurve(curve, i / SAMPLE_STEPS)
    }
    return out
  }, [curve])

  const pathD = useMemo(() => buildPathD(sampled), [sampled])

  const clientToCurve = (clientX: number, clientY: number): VelocityCurvePoint | null => {
    const svg = svgRef.current
    if (!svg) return null
    const pt = svg.createSVGPoint()
    pt.x = clientX
    pt.y = clientY
    const ctm = svg.getScreenCTM()
    if (!ctm) return null
    const local = pt.matrixTransform(ctm.inverse())
    return {
      x: (local.x - PAD_X) / PLOT_W,
      y: 1 - (local.y - PAD_Y) / PLOT_H,
    }
  }

  const onPointerDown = (handle: HandleKey) => (e: React.PointerEvent) => {
    // Right button: the context menu handles it (and may pre-focus this point).
    if (e.button !== 0) return
    // A second pointer while a drag is open would orphan its undo bracket.
    if (dragOpen.current) return
    lastHandle.current = handle
    e.stopPropagation()
    // Cmd/Ctrl + click resets just this handle to its default position
    // (the same value the identity curve has for that index). No drag
    // is started — release behaves like a normal click.
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault()
      const def = DEFAULT_VELOCITY_CURVE[handle]
      if (curveRef.current[handle].x === def.x && curveRef.current[handle].y === def.y) return
      begin()
      update({ velocityCurve: clampVelocityCurve({ ...curveRef.current, [handle]: def }) })
      end()
      return
    }
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
    begin()
    dragOpen.current = true
    setDrag({ pointerId: e.pointerId, handle, moved: false })
  }

  useEffect(() => {
    if (!drag) return
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== drag.pointerId) return
      const pos = clientToCurve(e.clientX, e.clientY)
      if (!pos) return
      if (!drag.moved) drag.moved = true
      const next = applyHandleDrag(curveRef.current, drag.handle, pos)
      update({ velocityCurve: clampVelocityCurve(next) })
    }
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== drag.pointerId) return
      setDrag(null)
      dragOpen.current = false
      end()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [drag, update, end])

  // Double-click on the empty plot resets the whole curve to identity.
  const onDoubleClick = (e: React.MouseEvent) => {
    if ((e.target as Element).hasAttribute('data-handle')) return
    if (velocityCurvesEqual(curve, DEFAULT_VELOCITY_CURVE)) return
    begin()
    update({ velocityCurve: DEFAULT_VELOCITY_CURVE })
    end()
  }

  // One undo entry per applied change (same bracket the drags use).
  const apply = (next: VelocityCurve) => {
    const c = clampVelocityCurve(next)
    if (velocityCurvesEqual(c, curveRef.current)) return
    begin()
    update({ velocityCurve: c })
    end()
  }
  const reset = () => apply(DEFAULT_VELOCITY_CURVE)

  // Clipboard text: see `serializeVelocityCurve` (five [x, y] pairs, MIDI units).
  const copy = () => {
    const text = serializeVelocityCurve(curveRef.current)
    navigator.clipboard?.writeText(text).catch(() => {})
  }
  const applyText = (text: string): boolean => {
    const c = parseVelocityCurve(text)
    if (!c) {
      showToast({ message: t('velocityCurve.pasteInvalid') })
      return false
    }
    apply(c)
    return true
  }

  type Pop =
    | { kind: 'menu'; x: number; y: number; focus: HandleKey | null }
    | { kind: 'numbers'; focus: HandleKey | null }
    | { kind: 'paste' }
  const [pop, setPop] = useState<Pop | null>(null)
  const boxRef = useRef<HTMLDivElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)
  const lastHandle = useRef<HandleKey>('p2')
  const closePop = (refocus = true) => {
    setPop(null)
    if (refocus) boxRef.current?.focus({ preventScroll: true })
  }

  const openMenuAt = (clientX: number, clientY: number, focus: HandleKey | null) => {
    const r = boxRef.current?.getBoundingClientRect()
    if (!r) return
    setPop({
      kind: 'menu',
      focus,
      x: Math.max(0, Math.min(r.width - MENU_W, clientX - r.left)),
      y: Math.max(0, Math.min(Math.max(0, r.height - MENU_H), clientY - r.top)),
    })
  }
  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    const handle = (e.target as Element).getAttribute?.('data-handle') as HandleKey | null
    // Only a point opens the menu; empty space shows nothing (and no browser menu either).
    if (!handle) return
    lastHandle.current = handle
    // macOS fires contextmenu for Ctrl+click, which resets that point.
    if (e.ctrlKey) return
    openMenuAt(e.clientX, e.clientY, handle)
  }

  useEffect(() => {
    if (!pop) return
    const onDown = (e: PointerEvent) => {
      if (popRef.current?.contains(e.target as Node)) return
      // after the blur, so an open field still commits
      window.setTimeout(() => setPop(null), 0)
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [pop])
  useEffect(() => {
    if (pop?.kind === 'menu')
      requestAnimationFrame(() => popRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true }))
  }, [pop?.kind])

  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText()
      applyText(text)
      closePop()
    } catch {
      setPop({ kind: 'paste' })
    }
  }

  // Cmd/Ctrl+C and +V with the editor focused use the browser's own copy / paste events (no permission prompt).
  const onCopyEvent = (e: React.ClipboardEvent) => {
    if ((e.target as Element).tagName === 'INPUT') return
    e.preventDefault()
    e.clipboardData.setData('text/plain', serializeVelocityCurve(curveRef.current))
  }
  const onPasteEvent = (e: React.ClipboardEvent) => {
    if ((e.target as Element).tagName === 'INPUT') return
    e.preventDefault()
    applyText(e.clipboardData.getData('text/plain'))
  }
  const onBoxKeyDown = (e: ReactKeyboardEvent) => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault()
      const key = lastHandle.current
      const hr = boxRef.current?.querySelector(`[data-handle=${key}]`)?.getBoundingClientRect()
      if (hr) openMenuAt(hr.left + hr.width / 2, hr.top + hr.height / 2, key)
    }
  }

  const handlePx: Record<HandleKey, { x: number; y: number }> = {
    p0: { x: PAD_X + curve.p0.x * PLOT_W, y: PAD_Y + (1 - curve.p0.y) * PLOT_H },
    p1: { x: PAD_X + curve.p1.x * PLOT_W, y: PAD_Y + (1 - curve.p1.y) * PLOT_H },
    p2: { x: PAD_X + curve.p2.x * PLOT_W, y: PAD_Y + (1 - curve.p2.y) * PLOT_H },
    p3: { x: PAD_X + curve.p3.x * PLOT_W, y: PAD_Y + (1 - curve.p3.y) * PLOT_H },
    p4: { x: PAD_X + curve.p4.x * PLOT_W, y: PAD_Y + (1 - curve.p4.y) * PLOT_H },
  }

  const q = useSearchQuery()
  if (!rowMatchesQuery('Velocity Curve', q)) return null
  return (
    <div data-search-label="Velocity Curve" className="grid gap-2">
      <div className="flex items-center select-none">
        <span id={labelId} className="text-ink-muted">{t('velocityCurve.label')}</span>
      </div>
      <div
        ref={boxRef}
        className="nf-focus relative rounded-field outline-none"
        tabIndex={0}
        role="group"
        aria-label={t('velocityCurve.menuLabel')}
        onContextMenu={onContextMenu}
        onCopy={onCopyEvent}
        onPaste={onPasteEvent}
        onKeyDown={onBoxKeyDown}
      >
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        aria-labelledby={labelId}
        className="w-full select-none rounded-field bg-fill-well"
        style={{ aspectRatio: `${W} / ${H}`, touchAction: 'none' }}
        onDoubleClick={onDoubleClick}
      >
        {TICK_XS.map((tx, i) => {
          const idx = Math.round(tx * SAMPLE_STEPS)
          const v = sampled[idx]
          const x = PAD_X + tx * PLOT_W
          const h = v * PLOT_H
          return (
            <rect
              key={i}
              x={x - 1}
              y={PAD_Y + (PLOT_H - h)}
              width={2}
              height={h}
              className="fill-fill-track"
            />
          )
        })}
        <path
          d={pathD}
          fill="none"
          className="stroke-ink"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {ALL_HANDLES.map((key) => {
          const px = handlePx[key]
          return (
            <g key={key}>
              <circle
                data-handle={key}
                cx={px.x}
                cy={px.y}
                r={12}
                fill="transparent"
                style={{
                  cursor: drag?.handle === key
                    ? 'grabbing'
                    : key === 'p0' || key === 'p4'
                      ? 'ns-resize'
                      : 'grab',
                }}
                onPointerDown={onPointerDown(key)}
              />
              <circle
                cx={px.x}
                cy={px.y}
                r={5}
                className="fill-ink"
                stroke="rgba(0,0,0,0.4)"
                strokeWidth={1}
                pointerEvents="none"
              />
            </g>
          )
        })}
        {hits.map((h) => {
          const cx = PAD_X + h.velocity * PLOT_W
          const cy = PAD_Y + (1 - evaluateVelocityCurve(curve, h.velocity)) * PLOT_H
          return (
            <circle
              key={h.id}
              cx={cx}
              cy={cy}
              r={4}
              className="nf-vel-dot fill-ink"
              pointerEvents="none"
            />
          )
        })}
      </svg>
      {pop?.kind === 'menu' && (
        <div
          ref={popRef}
          role="menu"
          aria-label={t('velocityCurve.menuLabel')}
          className="nf-pop absolute z-20 box-border rounded-[14px] border border-glass-edge bg-glass-solid p-1 shadow-glass"
          style={{ left: pop.x, top: pop.y, width: MENU_W }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Escape') closePop()
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'))
              const at = items.indexOf(document.activeElement as HTMLElement)
              items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
            }
          }}
        >
          <MenuRow label={t('velocityCurve.reset')} onPick={() => { reset(); closePop() }} />
          <MenuRow label={t('velocityCurve.copy')} hint="⌘C" onPick={() => { copy(); closePop() }} />
          <MenuRow label={t('velocityCurve.paste')} hint="⌘V" onPick={() => { void pasteFromClipboard() }} />
          <MenuRow label={t('velocityCurve.enter')} onPick={() => setPop({ kind: 'numbers', focus: pop.focus })} />
        </div>
      )}
      {pop?.kind === 'numbers' && (
        <NumberFields popRef={popRef} focus={pop.focus} curve={curve} onApply={apply} onClose={() => closePop()} />
      )}
      {pop?.kind === 'paste' && (
        <div
          ref={popRef}
          className="nf-pop absolute left-0 top-0 z-20 box-border flex w-full flex-col gap-2 rounded-[14px] border border-glass-edge bg-glass-solid p-3 shadow-glass"
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Escape') closePop()
          }}
        >
          <input
            type="text"
            autoFocus
            aria-label={t('velocityCurve.pasteLabel')}
            placeholder={t('velocityCurve.pasteHint')}
            onPaste={(e) => {
              e.preventDefault()
              if (applyText(e.clipboardData.getData('text/plain'))) closePop()
            }}
            className="nf-focus h-control-sm w-full rounded-field bg-fill-field px-2 outline-none"
          />
        </div>
      )}
      </div>
      <div className="min-h-5 select-none text-ink-muted tabular-nums" aria-live="off">
        {lastHit
          ? t('velocityCurve.played', {
              input: Math.round(lastHit.velocity * 127),
              output: Math.round(evaluateVelocityCurve(curve, lastHit.velocity) * 127),
            })
          : null}
      </div>
    </div>
  )
}

const toMidi = (v: number) => Math.round(v * 127 * 10) / 10

/** The five points as MIDI-unit fields. Each commit rebuilds the curve with one value changed. */
function NumberFields({
  popRef,
  focus,
  curve,
  onApply,
  onClose,
}: {
  popRef: React.MutableRefObject<HTMLDivElement | null>
  focus: HandleKey | null
  curve: VelocityCurve
  onApply: (c: VelocityCurve) => void
  onClose: () => void
}) {
  const { t } = useTranslation('timeline')
  const commit = (key: HandleKey, axis: 'x' | 'y', text: string) => {
    const v = Number(text.replace(',', '.'))
    if (text.trim() === '' || !Number.isFinite(v)) return
    const idx = ALL_HANDLES.indexOf(key)
    const pts = ALL_HANDLES.map((k) => ({ ...curve[k] }))
    const n = Math.max(0, Math.min(1, v / 127))
    if (axis === 'x') {
      // stay between the neighbours, a minimum gap apart
      pts[idx].x = Math.max(pts[idx - 1].x + MIN_DX, Math.min(pts[idx + 1].x - MIN_DX, n))
    } else {
      // stay non-decreasing
      pts[idx].y = Math.max(idx > 0 ? pts[idx - 1].y : 0, Math.min(idx < 4 ? pts[idx + 1].y : 1, n))
    }
    onApply({ p0: pts[0], p1: pts[1], p2: pts[2], p3: pts[3], p4: pts[4] })
  }
  return (
    <div
      ref={popRef}
      className="nf-pop absolute left-1/2 top-0 z-20 box-border flex -translate-x-1/2 flex-col gap-1.5 rounded-[14px] border border-glass-edge bg-glass-solid p-3 shadow-glass"
      style={{ width: NUM_W }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') onClose()
      }}
    >
      <div className="grid grid-cols-[1fr_64px_64px] items-center gap-2 text-ink-muted">
        <span />
        <span className="text-right">{t('velocityCurve.in')}</span>
        <span className="text-right">{t('velocityCurve.out')}</span>
      </div>
      {ALL_HANDLES.map((key, i) => {
        const fixedX = key === 'p0' || key === 'p4'
        return (
          <div key={key} className="grid grid-cols-[1fr_64px_64px] items-center gap-2">
            <span className="text-ink-muted">{t('velocityCurve.point', { n: i + 1 })}</span>
            <NumField
              value={toMidi(curve[key].x)}
              disabled={fixedX}
              autoFocus={focus === key && !fixedX}
              onCommit={(s) => commit(key, 'x', s)}
            />
            <NumField
              value={toMidi(curve[key].y)}
              autoFocus={focus === key && fixedX}
              onCommit={(s) => commit(key, 'y', s)}
            />
          </div>
        )
      })}
    </div>
  )
}

function NumField({
  value,
  disabled,
  autoFocus,
  onCommit,
}: {
  value: number
  disabled?: boolean
  autoFocus?: boolean
  onCommit: (s: string) => void
}) {
  const [text, setText] = useState<string | null>(null)
  const cancelled = useRef(false)
  const done = () => {
    if (text !== null && !cancelled.current && text !== String(value)) onCommit(text)
    cancelled.current = false
    setText(null)
  }
  return (
    <input
      type="text"
      inputMode="decimal"
      disabled={disabled}
      autoFocus={autoFocus}
      value={text ?? String(value)}
      onFocus={(e) => {
        setText(String(value))
        e.currentTarget.select()
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={done}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          e.currentTarget.blur()
        } else if (e.key === 'Escape') {
          cancelled.current = true
          setText(null)
        }
      }}
      className="nf-focus h-control-sm w-full rounded-field bg-fill-field px-2 text-right tabular-nums outline-none disabled:opacity-40"
    />
  )
}
