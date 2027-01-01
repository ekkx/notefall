import { describe, expect, it, vi } from 'vitest'

// the store pulls in the audio engine, whose sampler patches the Web Audio prototypes when it loads (no Web Audio here)
vi.mock('../audio/smoothRelease', () => ({ holdRelease: () => null }))

import { KEYBOARD_LAYOUT, WHITE_KEY_WIDTH } from '../keyboard/layout'
import { isAnimatableKey } from '../midi/settingsKeyframes'
import { defaultSettings, type Settings } from '../store'
import { lightAlong, lightOfNotes } from './HitBar'
import { floatLightsColoring, hitBarColoring, hitLineColoring } from './noteColor'

const bar = (s: Partial<Settings> = {}): Settings => ({ ...defaultSettings, hitLineStyle: 'bar', ...s })

describe('the settings of the bar', () => {
  it('leave the line what it is unless the bar is chosen', () => {
    expect(defaultSettings.hitLineStyle).toBe('line')
    expect(floatLightsColoring(defaultSettings)).toBe(hitLineColoring(defaultSettings))
  })
  it('can be held by a keyframe where there is something between two values', () => {
    for (const k of ['hitBarBrightness', 'hitBarHeight', 'hitBarReach', 'hitBarFalloff', 'hitBarColor', 'hitBarBlur', 'hitBarDistance', 'hitBarBleed'] as const) expect(isAnimatableKey(k)).toBe(true)
    for (const k of ['hitLineStyle', 'hitBarColorMode'] as const) expect(isAnimatableKey(k)).toBe(false)
  })
  it('color it by its own color, the notes or the gradient', () => {
    expect(hitBarColoring(bar())).toEqual({ gradient: null, hex: defaultSettings.hitBarColor })
    expect(hitBarColoring(bar({ hitBarColorMode: 'note', noteColorMode: 'solid', noteColor: '#123456' })).hex).toBe('#123456')
    expect(hitBarColoring(bar({ hitBarColorMode: 'note', noteColorMode: 'random' })).hex).toBe(defaultSettings.hitBarColor)
    expect(hitBarColoring(bar({ hitBarColorMode: 'gradient' })).gradient).not.toBeNull()
  })
  it('give floating lights the color of the notes, not its own', () => {
    expect(floatLightsColoring(bar({ noteColorMode: 'solid', noteColor: '#123456', hitLineColorMode: 'solid' })).hex).toBe('#123456')
  })
})

describe('the light along the bar', () => {
  const tenth = KEYBOARD_LAYOUT.totalWidth / 10, reach = 0.35, falloff = 0.5
  const ALL = [0, 0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95, 1]
  /** How far from the middle half of it is left. */
  const half = (r: number, f: number) => { let d = 0; while (lightAlong(d, r, f) > 0.5) d += tenth / 200; return d }
  it('is full in the middle, falls off to both sides, and is nearly gone at the ends', () => {
    expect([lightAlong(0, reach, falloff), lightAlong(-2 * tenth, reach, falloff)]).toEqual([1, lightAlong(2 * tenth, reach, falloff)])
    for (const [n, share] of [[1, 0.87], [2, 0.48], [3, 0.22], [5, 0.06]]) expect(lightAlong(n * tenth, reach, falloff)).toBeCloseTo(share, 2)
  })
  it('reaches from the middle alone to the whole width, whatever the falloff', () => {
    for (const f of ALL) {
      expect(lightAlong(tenth, 0, f)).toBeCloseTo(0.1, 6)
      expect(lightAlong(5 * tenth, 1, f)).toBe(1)
      for (let r = 0; r < 0.9; r += 0.1) expect(lightAlong(3 * tenth, r + 0.1, f)).toBeGreaterThan(lightAlong(3 * tenth, r, f))
    }
  })
  it('goes evenly from wide to a peak with the falloff, and has the same small share at its reach all the while', () => {
    const at = (1 + (5.68 * reach) / (1 - reach)) * tenth
    for (const f of ALL) expect(lightAlong(at, reach, f)).toBeCloseTo(0.1, 6)
    const halves = Array.from({ length: 11 }, (_, i) => half(reach, i / 10)), steps = halves.slice(1).map((h, i) => halves[i] - h)
    expect(Math.min(...steps)).toBeGreaterThan(0.9 * Math.max(...steps))
    // (past its reach a peak runs out longer than what is wide)
    expect(lightAlong(1.3 * at, reach, 1)).toBeGreaterThan(5 * lightAlong(1.3 * at, reach, 0))
  })
  it('has no kink and no edge for any pair of both', () => {
    for (const r of ALL) for (const f of ALL) {
      const step = tenth / 100, at = (i: number) => lightAlong(i * step, r, f)
      for (let i = 0; i < 500; i++) {
        expect(at(i + 1)).toBeLessThanOrEqual(at(i))
        expect(Math.abs(at(i + 1) - 2 * at(i) + at(Math.abs(i - 1)))).toBeLessThan(0.03)
        expect(at(i) - at(i + 1)).toBeLessThan(0.1)
      }
    }
  })
})

describe('the light of the notes on the bar', () => {
  const light = (...keys: [key: number, much: number][]) => {
    const now = new Float32Array(4 * KEYBOARD_LAYOUT.keys.length), out = new Float32Array(8 * 512)
    for (const [key, much] of keys) now.set([0, 1, 0, much], 4 * key)
    lightOfNotes(now, (x) => x, out)
    const at = (x: number) => Math.round((x / KEYBOARD_LAYOUT.totalWidth + 0.5) * 511)
    return { share: (x: number) => out[4 * at(x) + 3], white: (x: number) => out[4 * (512 + at(x))] }
  }
  const { x } = KEYBOARD_LAYOUT.keys[39], key = WHITE_KEY_WIDTH
  it('falls off over three to four white keys to each side, and is white only in the middle', () => {
    const { share, white } = light([39, 1])
    expect(share(x)).toBeCloseTo(1, 2)
    expect(share(x + 2 * key)).toBeGreaterThan(0.3)
    expect(share(x - 3 * key)).toBeLessThan(0.2)
    expect(share(x + 5 * key)).toBe(0)
    expect([white(x) > 0.95, white(x + key) < 0.1]).toEqual([true, true])
  })
  it('adds up, goes with the note, and leaves nothing behind', () => {
    expect(light([39, 1], [43, 1]).share(x + key)).toBeGreaterThan(light([39, 1]).share(x + key))
    expect(light([39, 0.5]).share(x)).toBeCloseTo(0.5, 2)
    expect(light().share(x)).toBe(0)
  })
})
