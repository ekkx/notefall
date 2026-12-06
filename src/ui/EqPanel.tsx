import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import clsx from 'clsx'
import { useStore } from '../store'
import {
  EQ_FREQ_MAX,
  EQ_FREQ_MIN,
  EQ_GAIN_MAX,
  EQ_MAX_NODES,
  EQ_PRESET_IDS,
  EQ_SLOPES,
  EQ_TYPES,
  clampFreq,
  clampGain,
  clampQ,
  cloneEqPreset,
  eqResponseDb,
  hasGain,
  isCut,
  isShelf,
  makeNode,
  matchEqPreset,
  retypeNode,
  type EqNode,
  type EqSlope,
  type EqType,
} from '../audio/eq'
import { Button } from './kit'

/** Parametric EQ: preset chips, the response graph with draggable nodes, a hint line. Audio: `audio/eq.ts`. */

const GRAPH_H = 236
const AXIS_H = 20
const PLOT_H = GRAPH_H - AXIS_H
const K = PLOT_H / (2 * EQ_GAIN_MAX)
const LOG_SPAN = Math.log(EQ_FREQ_MAX / EQ_FREQ_MIN)
const HIT = 15
const MENU_W = 176
const MENU_ROW = 26
const MENU_H = 4 + 6 * MENU_ROW + 9 + 2 * MENU_ROW + 4
const EDIT_W = 196
const EDIT_H = 148

const ICON: Record<EqType, string> = {
  lowcut: 'M3 19C9 19 10 6 14 6H21',
  highcut: 'M3 6H10C14 6 15 19 21 19',
  lowshelf: 'M3 7H9C12 7 12 16 15 16H21',
  highshelf: 'M3 16H9C12 16 12 7 15 7H21',
  bell: 'M3 15H8C10 15 10 6 12 6C14 6 14 15 16 15H21',
  notch: 'M3 7H8C10 7 10 17 12 17C14 17 14 7 16 7H21',
}

const fmtHz = (f: number): string =>
  f < 1000 ? `${+f.toFixed(f < 100 ? 1 : 0)} Hz` : `${+(f / 1000).toFixed(f < 10000 ? 2 : 1)} kHz`
const fmtDb = (g: number): string => {
  const r = Math.round(g * 10) / 10
  return r === 0 ? '0.0 dB' : `${r > 0 ? '+' : '−'}${Math.abs(r).toFixed(1)} dB`
}
const round3 = (f: number): number => clampFreq(+f.toPrecision(3))
const round1 = (v: number): number => Math.round(v * 10) / 10

function parseHz(s: string): number | null {
  let v = s.trim().toLowerCase().replace(/hz$/, '').trim()
  let m = 1
  if (v.endsWith('k')) {
    m = 1000
    v = v.slice(0, -1)
  }
  const n = parseFloat(v.replace(',', '.'))
  return Number.isFinite(n) ? clampFreq(n * m) : null
}
function parseDb(s: string): number | null {
  const n = parseFloat(s.toLowerCase().replace('−', '-').replace('db', '').trim())
  return Number.isFinite(n) ? clampGain(n) : null
}
function parseQ(s: string, t: EqType): number | null {
  const n = parseFloat(s.toLowerCase().replace('q', '').trim())
  return Number.isFinite(n) ? clampQ(t, n) : null
}

// ── Store access: every gesture is one undo entry ────────────────────

const getNodes = (): EqNode[] => useStore.getState().settings.eqNodes
const setNodes = (next: EqNode[]): void => useStore.getState().updateSettings({ eqNodes: next })
const beginEdit = (): void => useStore.getState().beginSettingsEdit()
const endEdit = (): void => useStore.getState().endSettingsEdit()
function atomic(next: EqNode[]): void {
  beginEdit()
  setNodes(next)
  endEdit()
}
const patchNode = (i: number, patch: Partial<EqNode>): void =>
  setNodes(getNodes().map((n, j) => (j === i ? { ...n, ...patch } : n)))

/** Several changes in a row (wheel ticks, arrow presses) that form one undo entry: it closes after a quiet moment. */
function useBurst(ms: number): () => void {
  const open = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
      if (open.current) endEdit()
      open.current = false
    },
    [],
  )
  return useCallback(() => {
    if (!open.current) {
      open.current = true
      beginEdit()
    }
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      open.current = false
      endEdit()
    }, ms)
  }, [ms])
}

// ── The panel ────────────────────────────────────────────────────────

export function EqPanel() {
  const { t } = useTranslation('inspector')
  const nodes = useStore((s) => s.settings.eqNodes)
  const enabled = useStore((s) => s.settings.eqEnabled)
  const preset = useMemo(() => matchEqPreset(nodes), [nodes])
  const [sel, setSel] = useState<number | null>(null)
  if (sel !== null && sel >= nodes.length) setSel(null)

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between">
          <span className="select-none text-ink-muted">{t('eq.preset')}</span>
          <span className="select-none">{preset ? t(`eq.presets.${preset}`) : t('eq.custom')}</span>
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('eq.preset')}>
          {EQ_PRESET_IDS.map((id) => (
            <Button
              key={id}
              variant="field"
              size="sm"
              aria-pressed={preset === id}
              className={clsx('flex-1 basis-[84px] justify-center rounded-field', preset === id && 'bg-fill-selected')}
              onPress={() => {
                atomic(cloneEqPreset(id))
                setSel(null)
              }}
            >
              {t(`eq.presets.${id}`)}
            </Button>
          ))}
        </div>
      </div>
      <EqGraph nodes={nodes} enabled={enabled} sel={sel} setSel={setSel} />
      <p className="flex select-none flex-wrap gap-x-2 text-caption text-ink-muted">
        {t('eq.hint')
          .split(/(?<=\S)\s[／/]\s/)
          .map((part, i, all) => (
            <span key={i} className="whitespace-nowrap">
              {part}
              {i < all.length - 1 ? ' ／' : ''}
            </span>
          ))}
      </p>
    </div>
  )
}

/** Leave a numeric field in `box` (if one has focus) so its blur commits the typed value before the fields unmount. */
function commitOpenField(box: HTMLElement | null): void {
  const a = document.activeElement
  if (box && a instanceof HTMLInputElement && box.contains(a)) a.blur()
}

interface DragState {
  pointerId: number
  index: number
  ox: number
  oy: number
  sx: number
  sy: number
  moved: boolean
  open: boolean
}

function EqGraph({
  nodes,
  enabled,
  sel,
  setSel,
}: {
  nodes: EqNode[]
  enabled: boolean
  sel: number | null
  setSel: (i: number | null) => void
}) {
  const { t } = useTranslation('inspector')
  const boxRef = useRef<HTMLDivElement>(null)
  const nodeEls = useRef<(HTMLDivElement | null)[]>([])
  const [W, setW] = useState(312)
  const [hover, setHover] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const [menu, setMenu] = useState<{ index: number; x: number; y: number } | null>(null)
  const [edit, setEdit] = useState<{ index: number; x: number; y: number } | null>(null)
  const drag = useRef<DragState | null>(null)
  const wheelAcc = useRef(0)
  const wheelBurst = useBurst(500)
  const keyBurst = useBurst(700)
  const latest = useRef({ nodes, W, sel })
  latest.current = { nodes, W, sel }

  // Unmounting mid-drag must still close the undo bracket it opened.
  useEffect(
    () => () => {
      const d = drag.current
      drag.current = null
      if (d?.open) endEdit()
    },
    [],
  )

  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(Math.max(120, el.clientWidth)))
    ro.observe(el)
    setW(Math.max(120, el.clientWidth))
    return () => ro.disconnect()
  }, [])

  const xOf = useCallback((f: number) => (Math.log(f / EQ_FREQ_MIN) / LOG_SPAN) * W, [W])
  const fOf = (x: number) => EQ_FREQ_MIN * Math.exp(Math.max(0, Math.min(1, x / W)) * LOG_SPAN)
  const yOf = (n: EqNode) => (hasGain(n.type) ? PLOT_H / 2 - clampGain(n.gain) * K : PLOT_H / 2)
  const gOf = (y: number) => round1(clampGain((PLOT_H / 2 - y) / K))

  const nodeNear = (p: [number, number], rad: number): number | null => {
    let best: number | null = null
    let bd = rad
    const { nodes: ns } = latest.current
    ns.forEach((n, i) => {
      const d = Math.hypot(xOf(n.freq) - p[0], yOf(n) - p[1])
      if (d <= bd) {
        bd = d
        best = i
      }
    })
    return best
  }
  const pointOf = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = boxRef.current!.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }

  // Outside press deselects (and closes the menu / fields). Esc does too.
  useEffect(() => {
    if (sel === null && !menu && !edit) return
    const onDown = (e: globalThis.PointerEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        commitOpenField(boxRef.current)
        setSel(null)
        setMenu(null)
        setEdit(null)
      }
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [sel, menu, edit, setSel])

  // Wheel over a node = Q (cut slope); anywhere else the panel scrolls as usual, so the listener is not passive.
  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      const r = el.getBoundingClientRect()
      const i = nodeNear([e.clientX - r.left, e.clientY - r.top], HIT + 1)
      if (i === null) return
      e.preventDefault()
      const n = latest.current.nodes[i]
      const dy = e.deltaY * (e.deltaMode === 1 ? 33 : 1)
      if (latest.current.sel !== i) setSel(i)
      if (isCut(n.type)) {
        wheelAcc.current += dy
        if (Math.abs(wheelAcc.current) < 40) return
        const cur = EQ_SLOPES.indexOf(n.slope ?? 12)
        const next = Math.max(0, Math.min(EQ_SLOPES.length - 1, cur + (wheelAcc.current < 0 ? 1 : -1)))
        wheelAcc.current = 0
        if (next !== cur) {
          wheelBurst()
          patchNode(i, { slope: EQ_SLOPES[next] })
        }
        return
      }
      wheelBurst()
      patchNode(i, { q: clampQ(n.type, n.q * Math.exp(-dy * 0.002)) })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [W])

  const focusNode = (i: number) => requestAnimationFrame(() => nodeEls.current[i]?.focus({ preventScroll: true }))

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.ctrlKey) return
    // A second pointer while a gesture is open would overwrite it and leave its undo bracket open.
    if (drag.current) return
    if (menu || edit) {
      commitOpenField(boxRef.current)
      setMenu(null)
      setEdit(null)
      return
    }
    const p = pointOf(e)
    const hit = nodeNear(p, HIT)
    boxRef.current?.setPointerCapture(e.pointerId)
    if (hit !== null) {
      const n = nodes[hit]
      drag.current = { pointerId: e.pointerId, index: hit, ox: xOf(n.freq) - p[0], oy: yOf(n) - p[1], sx: p[0], sy: p[1], moved: false, open: false }
      setSel(hit)
      focusNode(hit)
      return
    }
    if (nodes.length >= EQ_MAX_NODES) {
      setSel(null)
      return
    }
    // A press on empty space adds a bell there and goes on dragging it: one undo entry.
    beginEdit()
    setNodes([...nodes, makeNode('bell', round3(fOf(p[0])), gOf(p[1]))])
    drag.current = { pointerId: e.pointerId, index: nodes.length, ox: 0, oy: 0, sx: p[0], sy: p[1], moved: true, open: true }
    setSel(nodes.length)
    setDragging(true)
    focusNode(nodes.length)
  }
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const p = pointOf(e)
    const d = drag.current
    if (d && e.pointerId !== d.pointerId) return
    if (!d || !(e.buttons & 1)) {
      const h = nodeNear(p, HIT)
      if (h !== hover) setHover(h)
      return
    }
    if (!d.moved) {
      if (Math.hypot(p[0] - d.sx, p[1] - d.sy) < 3) return
      d.moved = true
    }
    if (!d.open) {
      d.open = true
      beginEdit()
      setDragging(true)
    }
    const n = getNodes()[d.index]
    if (!n) return
    const patch: Partial<EqNode> = { freq: round3(fOf(p[0] + d.ox)) }
    if (hasGain(n.type)) patch.gain = gOf(p[1] + d.oy)
    patchNode(d.index, patch)
  }
  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (d && e.pointerId !== d.pointerId) return
    drag.current = null
    if (d?.open) endEdit()
    if (dragging) setDragging(false)
  }

  const openMenu = (i: number, x: number, y: number) => {
    setSel(i)
    setEdit(null)
    setMenu({ index: i, x: Math.max(0, Math.min(W - MENU_W, x)), y: Math.max(0, Math.min(GRAPH_H - MENU_H, y)) })
  }
  const onContext = (e: PointerEvent<HTMLDivElement> | React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    const p = pointOf(e)
    const hit = nodeNear(p, HIT)
    if (hit !== null) openMenu(hit, p[0] - 4, p[1] + 4)
  }
  useEffect(() => {
    if (menu)
      requestAnimationFrame(() =>
        boxRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true }),
      )
  }, [menu])

  const remove = (i: number) => {
    atomic(nodes.filter((_, j) => j !== i))
    setSel(null)
    setMenu(null)
    setEdit(null)
    boxRef.current?.focus()
  }
  const setType = (i: number, type: EqType) => {
    if (nodes[i].type !== type) atomic(nodes.map((n, j) => (j === i ? retypeNode(n, type) : n)))
    setMenu(null)
    focusNode(i)
  }

  const onNodeKey = (i: number, e: KeyboardEvent<HTMLDivElement>) => {
    const n = nodes[i]
    if (!n) return
    if (e.key === 'Escape') {
      e.stopPropagation()
      setSel(null)
      setMenu(null)
      ;(e.currentTarget as HTMLElement).blur()
      return
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      e.stopPropagation()
      remove(i)
      return
    }
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault()
      e.stopPropagation()
      openMenu(i, xOf(n.freq) + 10, yOf(n))
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      setMenu(null)
      setEdit({ index: i, x: Math.max(0, Math.min(W - EDIT_W, xOf(n.freq) + 12)), y: Math.max(0, Math.min(GRAPH_H - EDIT_H, yOf(n))) })
      return
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    keyBurst()
    const fine = e.shiftKey
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const s = (e.key === 'ArrowRight' ? 1 : -1) * (fine ? 1 / 48 : 1 / 6)
      patchNode(i, { freq: round3(n.freq * Math.pow(2, s)) })
    } else if (hasGain(n.type)) {
      const s = (e.key === 'ArrowUp' ? 1 : -1) * (fine ? 0.1 : 0.5)
      patchNode(i, { gain: round1(clampGain(n.gain + s)) })
    }
  }

  // The drawn curve is the real response: the same sections the chain builds.
  const curve = useMemo(() => {
    const N = Math.max(60, Math.round(W / 2))
    const fs = Array.from({ length: N + 1 }, (_, i) => EQ_FREQ_MIN * Math.exp((i / N) * LOG_SPAN))
    const path = (ns: EqNode[]) => {
      const db = eqResponseDb(ns, fs)
      return 'M' + Array.from(db, (v, i) => `${((i / N) * W).toFixed(1)} ${(PLOT_H / 2 - Math.max(-EQ_GAIN_MAX, Math.min(EQ_GAIN_MAX, v)) * K).toFixed(1)}`).join('L')
    }
    const line = path(nodes)
    return {
      line,
      area: `${line}L${W} ${PLOT_H / 2}L0 ${PLOT_H / 2}Z`,
      one: sel !== null && nodes[sel] ? path([nodes[sel]]) : '',
    }
  }, [nodes, sel, W])

  const selNode = sel !== null ? nodes[sel] : undefined
  const bubble = (() => {
    if (!selNode || edit || menu) return null
    const bw = 148
    const bh = 46
    const x = xOf(selNode.freq)
    const y = yOf(selNode)
    let bx = x + 14
    if (bx + bw > W - 2) bx = x - 14 - bw
    bx = Math.max(2, bx)
    let by = y - bh - 10
    if (by < 2) by = y + 14
    const l2 = isCut(selNode.type)
      ? t('eq.bubbleCut', { v: selNode.slope ?? 12 })
      : isShelf(selNode.type)
        ? t('eq.bubbleSlope', { v: selNode.q.toFixed(2) })
        : t('eq.bubbleQ', { v: selNode.q.toFixed(1) })
    return {
      x: bx,
      y: by,
      l1: fmtHz(selNode.freq) + (hasGain(selNode.type) ? `  ${fmtDb(selNode.gain)}` : ''),
      l2: `${t(`eq.type.${selNode.type}`)}・${l2}`,
    }
  })()

  const grid = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]
  const labels: [number, string][] = [[100, '100'], [1000, '1k'], [10000, '10k']]

  return (
    <div
      ref={boxRef}
      className="relative select-none touch-none outline-none"
      style={{ height: GRAPH_H, cursor: dragging ? 'grabbing' : hover !== null ? 'grab' : 'default' }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onLostPointerCapture={onUp}
      onPointerLeave={() => hover !== null && setHover(null)}
      onContextMenu={onContext}
      tabIndex={-1}
      role="group"
      aria-label={t('eq.graphLabel')}
    >
      <svg width={W} height={GRAPH_H} className="pointer-events-none absolute left-0 top-0" role="img" aria-label={t('eq.graphDesc')}>
        <rect x="0" y="0" width={W} height={PLOT_H} rx="8" className="fill-fill-well" />
        {grid.slice(1, -1).map((f) => (
          <line key={f} x1={xOf(f)} x2={xOf(f)} y1="0" y2={PLOT_H} className={clsx('stroke-glass-edge', [100, 1000, 10000].includes(f) ? 'opacity-100' : 'opacity-40')} />
        ))}
        {[-12, -6, 6, 12].map((g) => (
          <line key={g} x1="0" x2={W} y1={PLOT_H / 2 - g * K} y2={PLOT_H / 2 - g * K} className="stroke-glass-edge opacity-50" />
        ))}
        <line x1="0" x2={W} y1={PLOT_H / 2} y2={PLOT_H / 2} className="stroke-ink-faint" />
        <g className={clsx('transition-opacity', enabled ? 'opacity-100' : 'opacity-35')}>
          <path d={curve.area} className="fill-fill-hover" />
          {curve.one && <path d={curve.one} fill="none" className="stroke-ink-muted" strokeWidth="1.5" strokeDasharray="3 3" />}
          <path d={curve.line} fill="none" className="stroke-ink" strokeWidth="2" strokeLinejoin="round" />
        </g>
        <text x="6" y={PLOT_H / 2 - 12 * K - 4} className="fill-ink-faint text-caption">+12</text>
        <text x="6" y={PLOT_H / 2 + 12 * K + 14} className="fill-ink-faint text-caption">−12</text>
        {labels.map(([f, s]) => (
          <text key={f} x={xOf(f)} y={GRAPH_H - 4} textAnchor="middle" className="fill-ink-muted text-caption">
            {s}
          </text>
        ))}
      </svg>

      {nodes.map((n, i) => {
        const s = i === sel
        const z = s ? 16 : hover === i ? 15 : 14
        return (
          <div
            key={i}
            ref={(el) => {
              nodeEls.current[i] = el
            }}
            role="slider"
            tabIndex={0}
            aria-label={`${t(`eq.type.${n.type}`)} ${i + 1}`}
            aria-valuemin={EQ_FREQ_MIN}
            aria-valuemax={EQ_FREQ_MAX}
            aria-valuenow={Math.round(n.freq)}
            aria-valuetext={fmtHz(n.freq) + (hasGain(n.type) ? `, ${fmtDb(n.gain)}` : '')}
            onFocus={() => setSel(i)}
            onKeyDown={(e) => onNodeKey(i, e)}
            className={clsx(
              'nf-focus pointer-events-none absolute box-border border-2 border-ink outline-none',
              isCut(n.type) ? 'rounded-[4px]' : 'rounded-full',
              s ? 'bg-ink shadow-knob' : 'bg-glass-solid',
            )}
            style={{ width: z, height: z, left: xOf(n.freq) - z / 2, top: yOf(n) - z / 2 }}
          />
        )
      })}

      {bubble && (
        <div
          className="pointer-events-none absolute z-[5] box-border w-[148px] rounded-field border border-glass-edge bg-glass-solid px-2 py-1.5 shadow-glass"
          style={{ left: bubble.x, top: bubble.y }}
        >
          <div className="font-medium">{bubble.l1}</div>
          <div className="text-caption text-ink-muted">{bubble.l2}</div>
        </div>
      )}

      {menu && nodes[menu.index] && (
        <div
          role="menu"
          aria-label={t('eq.menuLabel')}
          className="nf-pop absolute z-20 box-border rounded-[14px] border border-glass-edge bg-glass-solid p-1 shadow-glass"
          style={{ left: menu.x, top: menu.y, width: MENU_W }}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Escape') {
              setMenu(null)
              focusNode(menu.index)
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'))
              const at = items.indexOf(document.activeElement as HTMLElement)
              items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
            }
          }}
        >
          {EQ_TYPES.map((ty) => (
            <MenuRow key={ty} icon={ICON[ty]} label={t(`eq.type.${ty}`)} checked={nodes[menu.index].type === ty} onPick={() => setType(menu.index, ty)} />
          ))}
          <div className="mx-1 my-1 h-px bg-glass-edge" />
          <MenuRow
            label={t('eq.enter')}
            onPick={() => {
              const n = nodes[menu.index]
              setEdit({
                index: menu.index,
                x: Math.max(0, Math.min(W - EDIT_W, xOf(n.freq) + 12)),
                y: Math.max(0, Math.min(GRAPH_H - EDIT_H, yOf(n))),
              })
              setMenu(null)
            }}
          />
          <MenuRow label={t('eq.delete')} hint="Delete" danger onPick={() => remove(menu.index)} />
        </div>
      )}

      {edit && nodes[edit.index] && (
        <EditFields
          key={edit.index}
          node={nodes[edit.index]}
          index={edit.index}
          x={edit.x}
          y={edit.y}
          onClose={() => {
            setEdit(null)
            focusNode(edit.index)
          }}
        />
      )}
    </div>
  )
}

export function MenuRow({
  icon,
  label,
  hint,
  checked,
  danger,
  onPick,
}: {
  icon?: string
  label: string
  hint?: string
  checked?: boolean
  danger?: boolean
  onPick: () => void
}) {
  const { t } = useTranslation('inspector')
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onPick}
      style={{ height: MENU_ROW }}
      className={clsx(
        'nf-focus flex w-full cursor-default items-center gap-2 rounded-field px-2 text-left outline-none hover:bg-fill-hover focus-visible:bg-fill-selected',
        checked && 'bg-fill-selected',
        danger ? 'text-danger' : 'text-ink',
      )}
    >
      {icon ? (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d={icon} />
        </svg>
      ) : (
        <span className="w-4 flex-none" />
      )}
      <span className="flex-1 truncate">{label}</span>
      {checked && <span className="text-caption text-ink-muted">{t('eq.current')}</span>}
      {hint && <span className="text-caption text-ink-faint">{hint}</span>}
    </button>
  )
}

function EditFields({
  node,
  index,
  x,
  y,
  onClose,
}: {
  node: EqNode
  index: number
  x: number
  y: number
  onClose: () => void
}) {
  const { t } = useTranslation('inspector')
  const cut = isCut(node.type)
  const gainOn = hasGain(node.type)
  const commit = (patch: Partial<EqNode>) => atomic(getNodes().map((n, j) => (j === index ? { ...n, ...patch } : n)))
  return (
    <div
      className="nf-pop absolute z-20 box-border flex flex-col gap-2 rounded-[14px] border border-glass-edge bg-glass-solid p-3 shadow-glass"
      style={{ left: x, top: y, width: EDIT_W }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') onClose()
      }}
    >
      <Field label={t('eq.fieldFreq')} value={fmtHz(node.freq)} onCommit={(s) => { const v = parseHz(s); if (v !== null) commit({ freq: round3(v) }) }} autoFocus />
      <Field label={t('eq.fieldGain')} value={gainOn ? fmtDb(node.gain) : '—'} disabled={!gainOn} onCommit={(s) => { const v = parseDb(s); if (v !== null) commit({ gain: round1(v) }) }} />
      {cut ? (
        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-muted">{t('eq.fieldSlope')}</span>
          <div className="flex gap-1">
            {EQ_SLOPES.map((sl: EqSlope) => (
              <Button key={sl} variant="field" size="sm" aria-pressed={(node.slope ?? 12) === sl} className={clsx('rounded-field px-2', (node.slope ?? 12) === sl && 'bg-fill-selected')} onPress={() => commit({ slope: sl })}>
                {sl}
              </Button>
            ))}
          </div>
        </div>
      ) : (
        <Field label={isShelf(node.type) ? t('eq.fieldSlopeQ') : 'Q'} value={node.q.toFixed(isShelf(node.type) ? 2 : 1)} onCommit={(s) => { const v = parseQ(s, node.type); if (v !== null) commit({ q: v }) }} />
      )}
    </div>
  )
}

function Field({
  label,
  value,
  disabled,
  autoFocus,
  onCommit,
}: {
  label: string
  value: string
  disabled?: boolean
  autoFocus?: boolean
  onCommit: (s: string) => void
}) {
  const [text, setText] = useState<string | null>(null)
  const cancelled = useRef(false)
  const done = () => {
    if (text !== null && !cancelled.current) onCommit(text)
    cancelled.current = false
    setText(null)
  }
  return (
    <label className="flex items-center justify-between gap-2">
      <span className="text-ink-muted">{label}</span>
      <input
        type="text"
        inputMode="decimal"
        disabled={disabled}
        autoFocus={autoFocus}
        value={text ?? value}
        onFocus={(e) => {
          setText(value)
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
        className="nf-focus h-control-sm w-[96px] rounded-field bg-fill-field px-2 text-right outline-none disabled:opacity-40"
      />
    </label>
  )
}
