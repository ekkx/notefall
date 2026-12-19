import { describe, expect, it } from 'vitest'
import { idleHeld, markPlayed, playedThisSession, resetPlayed, type IdleFacts } from './idleHolds'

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
