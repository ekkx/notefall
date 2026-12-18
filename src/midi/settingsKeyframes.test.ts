import { describe, expect, it } from 'vitest'
import {
  ANIMATABLE_KEYS,
  ANIMATABLE_NUMBER_KEYS,
  isAnimatableKey,
  pickAnimatable,
  resolveNoteTintAt,
  resolveSettingsAt,
  type SettingsKeyframe,
} from './settingsKeyframes'
import type { Settings } from '../store'

const mk = (o: Record<string, unknown> = {}) =>
  ({
    cameraFov: 32,
    noteOpacity: 1,
    keyboardScreenY: 0.2,
    noteColor: '#000000',
    backgroundColor: '#000000',
    cameraPos: [0, 0, 12],
    trackColors: { '0': '#000000' },
    noteColorMode: 'solid',
    ...o,
  }) as unknown as Settings
const kf = (time: number, settings: Record<string, unknown>, curvature?: number): SettingsKeyframe => ({
  time,
  settings: settings as Partial<Settings>,
  curvature,
})
const num = (s: Settings, k: string) => (s as unknown as Record<string, number>)[k]
const str = (s: Settings, k: string) => (s as unknown as Record<string, string>)[k]

describe('resolveSettingsAt', () => {
  const base = mk()

  it('returns base by reference with no pins', () => {
    expect(resolveSettingsAt(base, [], 5)).toBe(base)
    expect(resolveSettingsAt(base, undefined, 5)).toBe(base)
  })

  it('before the first pin ramps from base into it', () => {
    const kfs = [kf(10, { noteOpacity: 0 })]
    expect(num(resolveSettingsAt(base, kfs, 0), 'noteOpacity')).toBe(1)
    expect(num(resolveSettingsAt(base, kfs, 5), 'noteOpacity')).toBeCloseTo(0.5, 9)
    expect(num(resolveSettingsAt(base, kfs, 10), 'noteOpacity')).toBe(0)
  })

  it('a pin at 0 has no ramp region', () => {
    const kfs = [kf(0, { noteOpacity: 0.25 })]
    expect(num(resolveSettingsAt(base, kfs, 0), 'noteOpacity')).toBe(0.25)
  })

  it('after the last pin holds it', () => {
    const kfs = [kf(2, { noteOpacity: 0.5 }), kf(4, { noteOpacity: 0.1 })]
    expect(num(resolveSettingsAt(base, kfs, 4), 'noteOpacity')).toBe(0.1)
    expect(num(resolveSettingsAt(base, kfs, 400), 'noteOpacity')).toBe(0.1)
  })

  it('between pins interpolates numbers linearly', () => {
    const kfs = [kf(2, { cameraFov: 20 }), kf(6, { cameraFov: 60 })]
    expect(num(resolveSettingsAt(base, kfs, 3), 'cameraFov')).toBeCloseTo(30, 9)
    expect(num(resolveSettingsAt(base, kfs, 5), 'cameraFov')).toBeCloseTo(50, 9)
  })

  it('interpolates colours, vec3 and per-track colour maps', () => {
    const kfs = [
      kf(0, { noteColor: '#000000', cameraPos: [0, 0, 10], trackColors: { '0': '#000000', '1': '#101010' } }),
      kf(10, { noteColor: '#ffffff', cameraPos: [10, 20, 30], trackColors: { '0': '#ffffff' } }),
    ]
    const r = resolveSettingsAt(base, kfs, 5)
    expect(str(r, 'noteColor')).toBe('#bcbcbc') // linear-light halfway, as THREE.Color lerps
    expect(r.cameraPos).toEqual([5, 10, 20])
    expect(r.trackColors['0']).toBe('#bcbcbc')
    expect(r.trackColors['1']).toBe('#101010') // present on one side only: held
  })

  it('keeps keys a pin does not carry at the base value, and non-animatable ones untouched', () => {
    const r = resolveSettingsAt(base, [kf(1, { cameraFov: 50 }), kf(3, { cameraFov: 10 })], 2)
    expect(num(r, 'noteOpacity')).toBe(1)
    expect(r.noteColorMode).toBe('solid')
  })

  it('does not mutate base or the pins', () => {
    const b = mk()
    const kfs = [kf(0, { cameraFov: 10 }), kf(4, { cameraFov: 50 })]
    const snapshot = JSON.stringify([b, kfs])
    resolveSettingsAt(b, kfs, 2)
    expect(JSON.stringify([b, kfs])).toBe(snapshot)
  })

  it('curvature eases from the left pin: > 0 slow start, < 0 fast start, 0 linear', () => {
    const at = (c: number) => num(resolveSettingsAt(base, [kf(0, { cameraFov: 0 }, c), kf(10, { cameraFov: 100 })], 5), 'cameraFov')
    expect(at(0)).toBeCloseTo(50, 9)
    expect(at(0.8)).toBeLessThan(50)
    expect(at(-0.8)).toBeGreaterThan(50)
    expect(at(1)).toBeCloseTo(100 * Math.pow(0.5, 4), 9)
  })

  it('sorts unsorted pins', () => {
    const kfs = [kf(6, { cameraFov: 60 }), kf(2, { cameraFov: 20 })]
    expect(num(resolveSettingsAt(base, kfs, 4), 'cameraFov')).toBeCloseTo(40, 9)
  })

  it('pins at the same time make a step', () => {
    const kfs = [kf(2, { cameraFov: 20 }), kf(2, { cameraFov: 80 }), kf(4, { cameraFov: 80 })]
    expect(num(resolveSettingsAt(base, kfs, 3), 'cameraFov')).toBeCloseTo(80, 9)
  })

  it('the memoised result equals a fresh computation across a sequence of times (any order, repeats, base swaps)', () => {
    const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T
    const kfs = [
      kf(1, { cameraFov: 10, noteColor: '#ff0000', cameraPos: [1, 2, 3] }, 0.3),
      kf(5, { cameraFov: 90, noteColor: '#0000ff', cameraPos: [4, 5, 6] }, -0.4),
      kf(9, { cameraFov: 40, noteColor: '#00ff00', trackColors: { '0': '#123456' } }),
    ]
    const b1 = mk()
    const b2 = mk({ cameraFov: 99, noteColor: '#777777' })
    const times = [0, 0, 0.5, 1, 1, 2.5, 2.5, 4.99, 5, 7, 7, 9, 12, 12, 3, 0.5, 8.8, 8.8, 100, 0]
    times.forEach((t, i) => {
      const base = i % 7 === 6 ? b2 : b1
      const memo = resolveSettingsAt(base, kfs, t)
      const fresh = resolveSettingsAt(clone(base), clone(kfs), t) // other identities: no memo hit
      expect(memo).toEqual(fresh)
    })
  })

  it('the memo does not return a stale result when a pin value changes under a new list', () => {
    const a = [kf(0, { cameraFov: 10 }), kf(10, { cameraFov: 20 })]
    const b = [kf(0, { cameraFov: 10 }), kf(10, { cameraFov: 30 })]
    const base = mk()
    expect(num(resolveSettingsAt(base, a, 5), 'cameraFov')).toBe(15)
    expect(num(resolveSettingsAt(base, b, 5), 'cameraFov')).toBe(20)
    expect(num(resolveSettingsAt(base, a, 5), 'cameraFov')).toBe(15)
  })

  it('a changed base at the same time is not served from the memo (the held region before the first pin)', () => {
    const kfs = [kf(10, { cameraFov: 100 })]
    expect(num(resolveSettingsAt(mk({ cameraFov: 0 }), kfs, 5), 'cameraFov')).toBe(50)
    expect(num(resolveSettingsAt(mk({ cameraFov: 20 }), kfs, 5), 'cameraFov')).toBe(60)
  })
})

describe('animatable keys', () => {
  it('rates and audio are not animatable; pickAnimatable never embeds the pin list', () => {
    expect(isAnimatableKey('noteAnimSpeedX')).toBe(false)
    expect(isAnimatableKey('settingsKeyframes')).toBe(false)
    expect(isAnimatableKey('cameraFov')).toBe(true)
    const picked = pickAnimatable(mk({ settingsKeyframes: [1], noteAnimSpeedX: 3 }))
    expect('settingsKeyframes' in picked).toBe(false)
    expect('noteAnimSpeedX' in picked).toBe(false)
    expect(Object.keys(picked).length).toBe(ANIMATABLE_KEYS.length)
  })

  it('has no duplicate keys', () => {
    expect(new Set(ANIMATABLE_KEYS).size).toBe(ANIMATABLE_KEYS.length)
    expect(new Set(ANIMATABLE_NUMBER_KEYS).size).toBe(ANIMATABLE_NUMBER_KEYS.length)
  })
})

describe('resolveNoteTintAt', () => {
  const base = mk({
    noteGradientAngle: 0,
    noteGradientSoftness: 1,
    noteGradientColor1: '#000000',
    noteHandColorL: '#000000',
    noteHandColorR: '#000000',
  })

  it('without pins is the base colouring', () => {
    expect(resolveNoteTintAt(base, [], 3).noteColor).toBe('#000000')
  })

  it('agrees with resolveSettingsAt on the colours at every time', () => {
    const kfs = [kf(2, { noteColor: '#ff0000', noteGradientColor1: '#00ff00' }, 0.4), kf(8, { noteColor: '#0000ff', noteGradientColor1: '#ffffff' })]
    for (const t of [0, 1, 2, 3.3, 5, 8, 20]) {
      const tint = resolveNoteTintAt(base, kfs, t)
      const full = resolveSettingsAt(base, kfs, t)
      expect(tint.noteColor).toBe(full.noteColor)
      expect(tint.noteGradientColor1).toBe(full.noteGradientColor1)
      expect(tint.trackColors).toEqual(full.trackColors)
    }
  })
})
