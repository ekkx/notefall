import { describe, expect, it, vi } from 'vitest'
import { KEYBOARD_LAYOUT, WHITE_KEY_WIDTH } from '../keyboard/layout'
import { BLACKS } from './behindHands'

vi.mock('../audio/engine', () => ({ audioEngine: { currentSongTime: () => 0 } }))

describe('where the shader that hides light behind hands expects the black keys', () => {
  it('is where they are, all along the keyboard, and nowhere else', () => {
    const { keys, totalWidth, whiteCount } = KEYBOARD_LAYOUT, black = keys.filter((k) => k.isBlack), seen: number[] = []
    for (let border = 1; border < whiteCount; border++) {
      const off = BLACKS[(border - 1) % 7]
      if (off < 9) seen.push(-totalWidth / 2 + border * WHITE_KEY_WIDTH + off)
    }
    expect(seen.length).toBe(black.length)
    seen.forEach((x, i) => expect(x).toBeCloseTo(black[i].x, 6))
  })
})
