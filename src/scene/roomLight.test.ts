import { describe, expect, it, vi } from 'vitest'

// the store pulls in the audio engine, whose sampler patches the Web Audio prototypes when it loads (no Web Audio here)
vi.mock('../audio/smoothRelease', () => ({ holdRelease: () => null }))

import { defaultSettings } from '../store'
import { ANIMATABLE_KEYS } from '../midi/settingsKeyframes'
import { backgroundGlowsFrom, surfacesGlowFrom } from './GlowMarks'
import { curve, roomOf, roomTint } from './roomLight'

const at = (roomBrightness: number, more: object = {}, real = false) => roomOf({ ...defaultSettings, roomBrightness, ...more }, real)
const steps = Array.from({ length: 21 }, (_, i) => i / 20)

describe('the light of the room', () => {
  it('is out by default, and then nothing in the picture is different, whatever an old project says about its keyboard', () => {
    expect(defaultSettings.roomBrightness).toBe(0)
    for (const real of [false, true]) for (const more of [{}, { keyboardBrightness: 2, photoRoomLevel: 2 }, { photoRoomLevel: 0, keyboardBrightness: 0 }])
      expect(at(0, more, real)).toEqual({ stage: 1, onKeys: real ? ({ photoRoomLevel: 1, ...more }).photoRoomLevel : 1, lit: 0, added: 0, share: 0, mirrored: 1, exposure: 1, tint: [1, 1, 1], white: 0, on: 0, whiteAtEnd: 0, glow: 1, noGlow: 0 })
  })
  it('makes a white key brighter all the way in both looks, and never lets it reach the top of the range', () => {
    for (const real of [false, true]) {
      const white = steps.slice(1).map((r) => at(r, {}, real).white)
      for (let i = 1; i < white.length; i++) expect(white[i]).toBeGreaterThan(white[i - 1])
      expect(white.at(-1)).toBeGreaterThan(0.65)
      expect(white.at(-1)).toBeLessThan(0.85)
    }
  })
  it('has the camera close with it: a note gives the keys less and less against the room', () => {
    for (const real of [false, true]) {
      const e = steps.map((r) => at(r, {}, real).exposure)
      for (let i = 1; i < e.length; i++) expect(e[i]).toBeLessThan(e[i - 1])
    }
  })
  it('does not let a keyboard that was made brighter run over: the camera is set for its white', () => {
    expect(at(1, { keyboardBrightness: 2 }).white).toBeCloseTo(at(1).white, 5)
    expect(at(1, { photoRoomLevel: 2 }, true).white).toBeCloseTo(at(1, {}, true).white, 5)
  })
  it('begins softly: no step at the lower end of the slider, for old settings too', () => {
    for (const real of [false, true]) for (const more of [{}, { keyboardBrightness: 2, photoRoomLevel: 2 }, { photoRoomLevel: 0 }]) {
      const r = at(0.001, more, real)
      expect(r.exposure).toBeGreaterThan(0.99)
      expect(r.glow).toBeGreaterThan(0.99)
      expect(r.added).toBeLessThan(0.01)
      expect(r.noGlow).toBeLessThan(0.02)
    }
  })
  it('takes the light down under 0, to nothing at the lower end, without a step', () => {
    for (const real of [false, true]) {
      expect([at(-1, {}, real).stage, at(-0.4, {}, real).stage, at(0, {}, real).stage]).toEqual([0, 0.6, 1])
      expect(at(-0.4, {}, real)).toMatchObject({ added: 0, exposure: 1, glow: 1, noGlow: 0 })
    }
    expect(at(-0.5, { photoRoomLevel: 2 }, true).onKeys).toBe(1)
  })
  it('is white as long as the light has the color it has at first, and has the user’s own once there is one', () => {
    const [r, , b] = roomTint(defaultSettings.photoRoomColor)
    expect(r / b).toBeGreaterThan(1)
    expect(r / b).toBeLessThan(1.25)
    const [r2, g2, b2] = roomTint('#ffd0a0')
    expect(r2 / b2).toBeGreaterThan(2)
    expect(0.2126 * r2 + 0.7152 * g2 + 0.0722 * b2).toBeCloseTo(1, 9)
    expect(roomTint('nonsense')).toEqual(roomTint(defaultSettings.photoRoomColor))
  })
  it('the curve is the one the pictures go through', () => {
    expect(curve(0)).toBe(0)
    expect(curve(1.6)).toBeCloseTo(0.75, 1)
    expect(curve(100)).toBeCloseTo(1, 1)
  })
  it('can be moved by a keyframe', () => {
    expect(ANIMATABLE_KEYS).toContain('roomBrightness')
  })
})

describe('what a surface needs to glow', () => {
  it('goes up evenly with the slider, from the threshold of the glow to a white key in the bright room', () => {
    const start = defaultSettings.bloomStart
    for (const real of [false, true]) {
      const from = steps.map((r) => surfacesGlowFrom(at(r, {}, real), start)), all = from.at(-1)! - start
      expect(from[0]).toBe(start)
      expect(from.at(-1)).toBeCloseTo(1.08 * at(1, {}, real).white, 9)
      for (let i = 1; i < from.length; i++) {
        expect(from[i] - from[i - 1]).toBeGreaterThan(0)
        expect(from[i] - from[i - 1]).toBeLessThan((3 * all) / (from.length - 1))
      }
    }
  })
  it('takes a light background out of the glow evenly too, and leaves a dark one alone', () => {
    const start = defaultSettings.bloomStart, from = steps.map((r) => backgroundGlowsFrom(at(r), 0.9, start))
    expect(from[0]).toBe(start)
    expect(from.at(-1)).toBeGreaterThan(0.9)
    for (let i = 1; i < from.length; i++) expect(from[i] - from[i - 1]).toBeCloseTo((from.at(-1)! - start) / 20, 9)
    for (const r of steps) expect(backgroundGlowsFrom(at(r), 0.02, start)).toBe(start)
  })
  it('is never less than what a white key shows', () => {
    for (const real of [false, true]) for (const r of steps) for (const start of [0.1, 0.6, 1]) expect(surfacesGlowFrom(at(r, {}, real), start)).toBeGreaterThanOrEqual(at(r, {}, real).white)
  })
})
