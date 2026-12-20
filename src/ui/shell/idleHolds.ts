// What keeps the chrome up while the idle timer runs. Pure, so it can be tested without a DOM.

let hasPlayed = false
/** Playback has started at least once in this page session (not persisted). */
export const markPlayed = (): void => {
  hasPlayed = true
}
export const playedThisSession = (): boolean => hasPlayed
/** Test hook. */
export const resetPlayed = (): void => {
  hasPlayed = false
}

export type IdleFacts = {
  playing: boolean
  /** Playback has started at least once this session: a visitor who has not pressed play keeps the chrome. */
  hasPlayed: boolean
  /** A song or a hand video is loaded: with nothing loaded the chrome is the only way in, so it stays. */
  hasContent: boolean
  /** An open menu, popover, dialog or listbox (also covers the first-pause intro). */
  overlayOpen: boolean
  /** The selection card is open. */
  selectionCardOpen: boolean
  /** The hand video setup is open. */
  setupOpen: boolean
  /** A text field (input, textarea, contenteditable) has focus. */
  textFocused: boolean
  /** A pointer button is down: a drag in progress. */
  pointerDown: boolean
}

/**
 * True when the idle fade must wait. Overlays hold in both modes; the rest are about editing while
 * paused, so playing keeps its exact earlier behaviour.
 */
export function idleHeld(f: IdleFacts): boolean {
  if (f.overlayOpen) return true
  if (f.playing) return false
  return !f.hasPlayed || !f.hasContent || f.selectionCardOpen || f.setupOpen || f.textFocused || f.pointerDown
}

export function isTextEntry(el: Element | null): boolean {
  if (!el) return false
  const h = el as HTMLElement
  if (h.isContentEditable) return true
  const tag = el.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag !== 'INPUT') return false
  const type = (el as HTMLInputElement).type
  return !['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'file', 'color', 'image'].includes(type)
}

/**
 * A button is still down after this pointer event. A `pointermove` that reports no buttons while we think
 * one is down means the release never reached us (released outside the window, over browser UI, swallowed
 * by a context menu): the drag is over. Down / up events decide for themselves.
 */
export function pointerHeldAfter(wasDown: boolean, type: string, buttons: number): boolean {
  if (type === 'pointerdown') return true
  if (type === 'pointerup' || type === 'pointercancel') return false
  return wasDown && buttons !== 0
}

/**
 * Whether the pointer is over the Customize panel after a pointer event, judged from where the event
 * landed instead of trusting enter / leave alone (a missed leave, e.g. leaving the window over the
 * panel's edge, would keep the chrome hidden while the pointer moves elsewhere). `inOverlay` = the target
 * is a popover / menu / dialog, which keeps the previous answer (a dropdown opened from the panel is
 * portalled out of it).
 */
export function overPanelAfterMove(was: boolean, f: { mouse: boolean; inPanel: boolean; inOverlay: boolean }): boolean {
  if (!f.mouse) return false
  if (f.inPanel) return true
  return f.inOverlay ? was : false
}
