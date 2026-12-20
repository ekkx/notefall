import { describe, expect, it } from 'vitest'
import { idleHeld, markPlayed, overPanelAfterMove, pointerHeldAfter, playedThisSession, resetPlayed, type IdleFacts } from './idleHolds'

const base: IdleFacts = {
  playing: false,
  hasPlayed: true,
  hasContent: true,
  overlayOpen: false,
  selectionCardOpen: false,
  setupOpen: false,
  textFocused: false,
  pointerDown: false,
}

describe('idleHeld', () => {
  it('paused and idle with a song: may fade', () => expect(idleHeld(base)).toBe(false))
  it('overlay holds in both modes', () => {
    expect(idleHeld({ ...base, overlayOpen: true })).toBe(true)
    expect(idleHeld({ ...base, overlayOpen: true, playing: true })).toBe(true)
  })
  it.each(['selectionCardOpen', 'setupOpen', 'textFocused', 'pointerDown'] as const)('paused %s holds', (k) => {
    expect(idleHeld({ ...base, [k]: true })).toBe(true)
    expect(idleHeld({ ...base, [k]: true, playing: true })).toBe(false)
  })
  it('empty page keeps the chrome while paused only', () => {
    expect(idleHeld({ ...base, hasContent: false })).toBe(true)
    expect(idleHeld({ ...base, hasContent: false, playing: true })).toBe(false)
  })
})

describe('first visit', () => {
  it('paused before the first play never hides; playing is unaffected', () => {
    expect(idleHeld({ ...base, hasPlayed: false })).toBe(true)
    expect(idleHeld({ ...base, hasPlayed: false, playing: true })).toBe(false)
  })
  it('the session flag starts false and sticks once set', () => {
    resetPlayed()
    expect(playedThisSession()).toBe(false)
    markPlayed()
    expect(playedThisSession()).toBe(true)
    resetPlayed()
  })
})

describe('pointerHeldAfter', () => {
  it('down / up decide for themselves', () => {
    expect(pointerHeldAfter(false, 'pointerdown', 1)).toBe(true)
    expect(pointerHeldAfter(true, 'pointerup', 0)).toBe(false)
    expect(pointerHeldAfter(true, 'pointercancel', 0)).toBe(false)
  })
  it('a move with a button down keeps the drag', () => expect(pointerHeldAfter(true, 'pointermove', 1)).toBe(true))
  it('a move with no buttons means the release was missed', () => expect(pointerHeldAfter(true, 'pointermove', 0)).toBe(false))
  it('a move never starts a drag', () => expect(pointerHeldAfter(false, 'pointermove', 1)).toBe(false))
})

describe('overPanelAfterMove', () => {
  const on = { mouse: true, inPanel: false, inOverlay: false }
  it('inside the panel', () => expect(overPanelAfterMove(false, { ...on, inPanel: true })).toBe(true))
  it('a missed leave is corrected by the next move elsewhere', () => expect(overPanelAfterMove(true, on)).toBe(false))
  it('a popover opened from the panel keeps the answer', () => {
    expect(overPanelAfterMove(true, { ...on, inOverlay: true })).toBe(true)
    expect(overPanelAfterMove(false, { ...on, inOverlay: true })).toBe(false)
  })
  it('touch and pen never count', () => expect(overPanelAfterMove(true, { ...on, mouse: false, inPanel: true })).toBe(false))
})
