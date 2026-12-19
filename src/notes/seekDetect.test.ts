import { describe, expect, it } from 'vitest'
import { clockJumped } from './seekDetect'

describe('clockJumped', () => {
  it('playing: small steps are not a seek, a jump forward or a step back is', () => {
    expect(clockJumped(10.016, 10, true, true, 0.75)).toBe(false)
    expect(clockJumped(11, 10, true, true, 0.75)).toBe(true)
    expect(clockJumped(9.9, 10, true, true, 0.75)).toBe(true)
    expect(clockJumped(9.99, 10, true, true, 0.75)).toBe(false) // within the 20 ms tolerance
  })
  it('the frame a pause stops the clock a little AFTER the last reading is a settle, not a seek', () => {
    expect(clockJumped(10.03, 10, false, true, 0.75)).toBe(false)
  })
  it('paused: a short step right after a pause, either way, is the settle (as before the helper was shared)', () => {
    expect(clockJumped(9.95, 10, false, true, 0.75)).toBe(false)
  })
  it('paused: any change after a frame that was already paused is a seek, no change is not', () => {
    expect(clockJumped(10.03, 10, false, false, 0.75)).toBe(true)
    expect(clockJumped(10, 10, false, false, 0.75)).toBe(false)
  })
  it('paused: a big step forward after playing is a seek', () => {
    expect(clockJumped(10.2, 10, false, true, 0.75)).toBe(true)
  })
})
