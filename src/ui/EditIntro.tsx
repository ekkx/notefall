import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from '../store'
import { recorder } from '../audio/recorder'
import { useCameraBar } from './shell/cameraWay'
import { useHandVideo } from '../video/handVideo'
import { notesScreenRect, visibleNoteRects, type ScreenRect } from '../scene/selectionBounds'
import { Button, Icon, Panel } from './kit'
import { freeArea, placeBeside } from './placeBeside'

/** Set once the intro has been shown, in any project: it never comes back. */
const SEEN_KEY = 'nf:intro:noteEdit'
/** Space between the note and the lit hole around it. */
const HOLE_PAD = 4
const HOLE_RADIUS = 8
/** A note shorter than this on screen is too small to point at (the demo drags its end 30 px). */
const MIN_NOTE_PX = 40
/** The double-click rings' box (they grow from 0.4× to 1.5× of it). */
const RIPPLE = 72
/** Card width: the gesture rows need more than the selection card's. */
const CARD_W = 320

const wasSeen = () => {
  try {
    return localStorage.getItem(SEEN_KEY) === '1'
  } catch {
    return true // no storage: never nag on every pause
  }
}
const markSeen = () => {
  try {
    localStorage.setItem(SEEN_KEY, '1')
  } catch {
    /* shown once this session at most */
  }
}

/**
 * The visible note to point at: whole on screen inside the area a card may use, tall enough, nearest that area's
 * middle. Null when no note qualifies (the intro then waits for a later pause).
 */
function pickNote(wrapEl: HTMLElement): number | null {
  const wrap = wrapEl.getBoundingClientRect()
  const area = freeArea(wrap)
  const midX = (area.minX + area.maxX) / 2
  let best: number | null = null
  let bestDist = Infinity
  for (const { id, rect } of visibleNoteRects()) {
    const l = rect.left - wrap.left
    const r = rect.right - wrap.left
    const top = rect.top - wrap.top
    const bottom = rect.bottom - wrap.top
    if (l < area.minX || r > area.maxX || top < area.minY || bottom > area.maxY) continue
    if (bottom - top < MIN_NOTE_PX) continue
    const d = Math.abs((l + r) / 2 - midX)
    if (d < bestDist) {
      bestDist = d
      best = id
    }
  }
  return best
}

/** Clip path covering the wrapper except a rounded hole (even-odd), so clicks in the hole reach the canvas. */
function holePath(w: number, h: number, r: ScreenRect): string {
  const { left: x0, top: y0, right: x1, bottom: y1 } = r
  const k = Math.min(HOLE_RADIUS, (x1 - x0) / 2, (y1 - y0) / 2)
  return (
    `path(evenodd, 'M0 0H${w}V${h}H0Z` +
    `M${x0 + k} ${y0}H${x1 - k}A${k} ${k} 0 0 1 ${x1} ${y0 + k}V${y1 - k}A${k} ${k} 0 0 1 ${x1 - k} ${y1}` +
    `H${x0 + k}A${k} ${k} 0 0 1 ${x0} ${y1 - k}V${y0 + k}A${k} ${k} 0 0 1 ${x0 + k} ${y0}Z')`
  )
}

/**
 * One card, once ever: the first time playback is paused with a note on screen (any project, the first-visit demo
 * included), the whole window dims except one note, a pointer acts out
 * drag / drag an end / double-click on it in a loop, and a card beside it lists the three
 * gestures, lighting the one being shown. Closes on its button, Esc, any press elsewhere (a press on the lit note goes on to the note) or
 * when playback / the song changes.
 */
export function EditIntro({ wrapEl }: { wrapEl: HTMLElement | null }) {
  const { t } = useTranslation('editor')
  const [noteId, setNoteId] = useState<number | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const close = () => setNoteId(null)

  // Trigger: playing → paused, not seen yet. One frame later the paused frame is drawn and anything that paused on
  // its way to its own mode (the hand video setup) has opened.
  useEffect(() => {
    if (!wrapEl) return
    let raf = 0
    const unsub = useStore.subscribe((s, prev) => {
      if (s.transport !== 'paused' || prev.transport !== 'playing' || wasSeen()) return
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const st = useStore.getState()
        if (st.transport !== 'paused' || !st.song || st.song.notes.length === 0) return
        if (useHandVideo.getState().editing || useCameraBar.getState().open || recorder.getState() !== 'idle' || st.countInBeat > 0) return
        const id = pickNote(wrapEl)
        if (id === null) return
        markSeen()
        setNoteId(id)
      })
    })
    return () => {
      unsub()
      cancelAnimationFrame(raf)
    }
  }, [wrapEl])

  // Close on playback / song changes, Esc, and any press outside the card.
  useEffect(() => {
    if (noteId === null) return
    const unsub = useStore.subscribe((s, prev) => {
      if (s.transport !== prev.transport || s.song !== prev.song) close()
    })
    const down = (e: PointerEvent) => {
      if (!cardRef.current?.contains(e.target as Node)) close()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('keydown', key, true)
    return () => {
      unsub()
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [noteId])

  // Follow the note every frame (the window can resize, panels open); gone from the screen = closed. Everything is
  // fixed to the window, so the dimming covers the chrome too.
  useLayoutEffect(() => {
    if (noteId === null || !wrapEl) return
    let raf = 0
    const place = () => {
      raf = requestAnimationFrame(place)
      const root = rootRef.current
      const card = cardRef.current
      if (!root || !card) return
      const rect = notesScreenRect([noteId])
      const wrap = wrapEl.getBoundingClientRect()
      // Far enough out that the double-click rings (1.5 × RIPPLE across the note's middle) clear the card.
      const at = rect && placeBeside(rect, wrap, CARD_W, card.offsetHeight, Math.max(14, Math.ceil(RIPPLE * 0.75 - (rect.right - rect.left) / 2) + 8))
      if (!rect || !at) {
        close()
        return
      }
      const hole: ScreenRect = {
        left: Math.round(rect.left - HOLE_PAD),
        top: Math.round(rect.top - HOLE_PAD),
        right: Math.round(rect.right + HOLE_PAD),
        bottom: Math.round(rect.bottom + HOLE_PAD),
      }
      const scrim = root.querySelector<HTMLElement>('[data-part=scrim]')!
      scrim.style.clipPath = holePath(window.innerWidth, window.innerHeight, hole)
      const box = (el: HTMLElement, l: number, t: number, w: number, h: number) => {
        el.style.transform = `translate(${l}px, ${t}px)`
        el.style.width = `${w}px`
        el.style.height = `${h}px`
      }
      box(root.querySelector<HTMLElement>('[data-part=ring]')!, hole.left, hole.top, hole.right - hole.left, hole.bottom - hole.top)
      // The demo: on the note itself, the pointer starting at its middle.
      const w = Math.round(rect.right - rect.left)
      const h = Math.round(rect.bottom - rect.top)
      const midX = Math.round((rect.left + rect.right) / 2)
      const midY = Math.round((rect.top + rect.bottom) / 2)
      box(root.querySelector<HTMLElement>('[data-part=ghost]')!, Math.round(rect.left), Math.round(rect.top), w, h)
      box(root.querySelector<HTMLElement>('[data-part=end]')!, Math.round(rect.left), Math.round(rect.top), w, 6)
      box(root.querySelector<HTMLElement>('[data-part=ripple]')!, midX - RIPPLE / 2, midY - RIPPLE / 2, RIPPLE, RIPPLE)
      const pointer = root.querySelector<HTMLElement>('[data-part=pointer]')!
      pointer.style.transform = `translate(${midX - 2}px, ${midY - 2}px)`
      pointer.style.setProperty('--nf-end', `${midY - Math.round(rect.top) - 4}px`)
      // The card beside the note.
      const x = at.x + wrap.left
      const y = at.y + wrap.top
      card.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
      card.style.visibility = 'visible'
    }
    place()
    return () => cancelAnimationFrame(raf)
  }, [noteId, wrapEl])

  if (noteId === null) return null
  const row = (cls: string, icon: ReactNode, act: string, does: string) => (
    <li className={`flex items-center gap-2.5 ${cls}`}>
      <span className="flex size-[30px] shrink-0 items-center justify-center rounded-field bg-fill-field">{icon}</span>
      <span>
        <span className="font-semibold">{act}</span>
        <span className="ml-2 text-ink-muted">{does}</span>
      </span>
    </li>
  )
  return (
    // The scrim, the demo and the card fade each on their own: a fade on this parent would switch the card's blur off.
    <div ref={rootRef} className="pointer-events-none fixed inset-0 z-[60]">
      <div data-part="scrim" aria-hidden className="nf-enter-scrim pointer-events-auto absolute inset-0 bg-scrim-strong" />
      <div aria-hidden className="nf-enter-fade absolute inset-0">
        <div data-part="ring" className="nf-intro-pulse pointer-events-none absolute left-0 top-0 rounded-field border-[1.5px] border-ink" />
        <div data-part="ghost" className="nf-intro-ghost pointer-events-none absolute left-0 top-0 rounded-field border-[1.5px] border-dashed border-ink-muted" />
        <div className="pointer-events-none absolute left-0 top-0">
          <div data-part="end" className="nf-intro-end absolute left-0 top-0 rounded-sm bg-ink" />
        </div>
        {/* Placed by the outer box, scaled by the inner one: `scale` also scales a `transform` translate on the same element. */}
        <div data-part="ripple" className="pointer-events-none absolute left-0 top-0">
          <div className="nf-intro-ripple size-full rounded-round border-2 border-ink" />
        </div>
        <div data-part="pointer" className="pointer-events-none absolute left-0 top-0">
          <Icon.PointerIcon className="nf-intro-pointer size-[22px] text-ink" />
        </div>
      </div>
      <Panel
        strong
        ref={cardRef}
        role="dialog"
        aria-labelledby={titleId}
        className="nf-enter-fade pointer-events-auto invisible absolute left-0 top-0 gap-3.5 p-5"
        style={{ width: CARD_W }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <div className="grid gap-1">
          <span className="text-caption text-ink-muted">{t('intro.caption')}</span>
          <h2 id={titleId} className="text-display font-semibold">
            {t('intro.title')}
          </h2>
        </div>
        <ul className="grid gap-2.5">
          {row('nf-intro-row1', <Icon.MoveVerticalIcon className="size-[18px]" />, t('intro.drag'), t('intro.dragDoes'))}
          {row('nf-intro-row2', <Icon.NoteLengthIcon className="size-[18px]" />, t('intro.end'), t('intro.endDoes'))}
          {row('nf-intro-row3', <Icon.DoubleClickIcon className="size-[18px]" />, t('intro.doubleClick'), t('intro.doubleClickDoes'))}
        </ul>
        <Button variant="primary" size="sm" className="self-end" onPress={close}>
          {t('intro.close')}
        </Button>
      </Panel>
    </div>
  )
}
