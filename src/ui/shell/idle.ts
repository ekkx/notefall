import { useEffect } from 'react'
import { create } from 'zustand'
import { useStore } from '../../store'
import { audioEngine } from '../../audio/engine'
import { useHandVideo } from '../../video/handVideo'
import { idleHeld, isTextEntry, markPlayed, overPanelAfterMove, playedThisSession, pointerHeldAfter } from './idleHolds'

// Idle auto-hide of the floating chrome (playing or paused). `hidden` flips true after
// IDLE_HIDE_MS without pointer movement (the cursor over the canvas is hidden with it) and
// back to false on any pointer movement, Tab, pause or when something holds it open.
// Surfaces read it with `useChromeHidden()`; the transport pill is the first consumer.

const IDLE_HIDE_MS = 2000

type IdleState = {
  hidden: boolean
  /** Reasons to stay visible (an open popover, a menu). Set/clear by key. */
  holds: ReadonlySet<string>
  /** The pointer is over the Customize panel: the chrome steps aside so the picture can be judged. */
  overPanel: boolean
  setOverPanel: (v: boolean) => void
  setHidden: (v: boolean) => void
  hold: (key: string, on: boolean) => void
}

export const useIdle = create<IdleState>((set, get) => ({
  hidden: false,
  holds: new Set(),
  overPanel: false,
  setOverPanel: (overPanel) => {
    if (get().overPanel !== overPanel) set({ overPanel })
  },
  setHidden: (hidden) => {
    if (get().hidden !== hidden) set({ hidden })
  },
  hold: (key, on) => {
    const holds = new Set(get().holds)
    if (on) holds.add(key)
    else holds.delete(key)
    if (holds.size !== get().holds.size) set({ holds })
  },
}))

/**
 * True while the chrome (islands, pill) should be faded out: idle (playing or paused) with nothing holding it
 * open, or the pointer is over the Customize panel (playing or paused; it comes back on leaving).
 * Only the idle case hides the cursor (Viewport).
 */
export const useChromeHidden = (): boolean => useIdle((s) => (s.hidden && s.holds.size === 0) || s.overPanel)

/** Mounted once (Layout): runs the idle timer. */
export function IdleDriver() {
  const playing = useStore((s) => s.transport === 'playing')
  useEffect(() => {
    const { setHidden } = useIdle.getState()
    if (playing) markPlayed()
    let timer = 0
    let pointerDown = false
    let parked = false
    const held = () => {
      const st = useStore.getState()
      return idleHeld({
        playing,
        hasPlayed: playedThisSession(),
        hasContent: st.song !== null || audioEngine.hasTimeline(),
        // Never fade under an open menu, popover or dialog (it may be driven by the keyboard,
        // which produces no pointer moves); look again later.
        overlayOpen: !!document.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]'),
        selectionCardOpen: st.selectionCardFor !== null && st.selectionCardFor === st.selection && st.selection.size > 0,
        setupOpen: useHandVideo.getState().editing !== null,
        textFocused: isTextEntry(document.activeElement),
        pointerDown,
      })
    }
    const arm = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (held()) arm()
        else setHidden(true)
      }, IDLE_HIDE_MS)
    }
    const onMove = (e: PointerEvent) => {
      pointerDown = pointerHeldAfter(pointerDown, e.type, e.buttons)
      setHidden(false)
      const target = e.target as HTMLElement | null
      const { overPanel, setOverPanel } = useIdle.getState()
      setOverPanel(
        overPanelAfterMove(overPanel, {
          mouse: e.pointerType === 'mouse',
          inPanel: !!target?.closest?.('[data-look-panel]'),
          inOverlay: !!target?.closest?.('[role="listbox"], [role="menu"], [role="dialog"], [role="alertdialog"]'),
        }),
      )
      // A cursor parked on a control or a glass surface produces no further moves: keep
      // the chrome up instead of arming the timer under the user's hand.
      if (target?.closest('button, [role="slider"], .nf-glass, .nf-glass-strong')) {
        parked = true
        window.clearTimeout(timer)
        return
      }
      parked = false
      arm()
    }
    const onUp = () => {
      pointerDown = false
      if (!parked) arm()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        setHidden(false)
        arm()
      }
    }
    // Scrolling or zooming with the wheel / trackpad is activity too (the pointer stays still).
    const onWheel = () => {
      setHidden(false)
      if (!parked) arm()
    }
    // The window lost the pointer (left it, or focus moved on): nothing is held or hovered any more.
    const onLeave = () => {
      pointerDown = false
      useIdle.getState().setOverPanel(false)
    }
    arm()
    // Capture phase: a handler lower down that stops a pointer event (the timeline's drags do) must not
    // hide the chrome while the pointer is moving.
    const cap = { capture: true } as const
    window.addEventListener('pointermove', onMove, cap)
    // a tap on a touch screen produces no move
    window.addEventListener('pointerdown', onMove, cap)
    window.addEventListener('pointerup', onUp, cap)
    window.addEventListener('pointercancel', onUp, cap)
    window.addEventListener('wheel', onWheel, { capture: true, passive: true })
    window.addEventListener('keydown', onKey, cap)
    window.addEventListener('blur', onLeave)
    document.documentElement.addEventListener('pointerleave', onLeave)
    return () => {
      window.removeEventListener('pointermove', onMove, cap)
      window.removeEventListener('pointerdown', onMove, cap)
      window.removeEventListener('pointerup', onUp, cap)
      window.removeEventListener('pointercancel', onUp, cap)
      window.removeEventListener('wheel', onWheel, cap)
      window.removeEventListener('keydown', onKey, cap)
      window.removeEventListener('blur', onLeave)
      document.documentElement.removeEventListener('pointerleave', onLeave)
      window.clearTimeout(timer)
      setHidden(false)
    }
  }, [playing])
  return null
}
