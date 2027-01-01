import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import {
  ANIMATABLE_COLOR_KEYS,
  ANIMATABLE_KEYS,
  ANIMATABLE_NUMBER_KEYS,
  isAnimatableKey,
  pickAnimatable,
  resolveNoteTintAt,
  resolveSettingsAt,
  type SettingsKeyframe,
} from './settingsKeyframes'
import { defaultSettings, type Settings } from '../store'

// The engine needs Web Audio.
vi.mock('../audio/engine', () => ({ audioEngine: {} }))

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

describe('every key is blended as what it is', () => {
  const HEX = /^#[0-9a-f]{6}$/
  it('all colors are colors at every time, the light of the keys among them', () => {
    const [red, blue] = ['#ff0000', '#0000ff'].map((c) => Object.fromEntries(ANIMATABLE_KEYS.filter((k) => /^#[0-9a-f]{6}$/i.test(String(defaultSettings[k]))).map((k) => [k, c])))
    const kfs = [kf(2, red), kf(6, blue)]
    const half = '#' + new THREE.Color('#ff0000').lerp(new THREE.Color('#0000ff'), 0.5).getHexString()
    expect(Object.keys(red)).toEqual(expect.arrayContaining(['photoLightColor', 'hitLightColor']))
    for (const k of Object.keys(red)) {
      expect([k, ...[0, 1, 2, 4, 6, 9].map((t) => str(resolveSettingsAt(defaultSettings, kfs, t), k))]).toEqual([k, expect.stringMatching(HEX), expect.stringMatching(HEX), '#ff0000', half, '#0000ff', '#0000ff'])
    }
  })
  it('a list of a kind holds nothing else', () => {
    expect(ANIMATABLE_NUMBER_KEYS.filter((k) => typeof defaultSettings[k] !== 'number')).toEqual([])
    expect(ANIMATABLE_COLOR_KEYS.filter((k) => !HEX.test(defaultSettings[k].toLowerCase()))).toEqual([])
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

describe('the camera between two keyframes', () => {
  const base = mk({ cameraLookAt: [0, 0, 0], cameraUp: [0, 1, 0] })
  const cam = (s: Settings) => ({ pos: s.cameraPos, look: s.cameraLookAt, up: s.cameraUp })

  it('goes straight between cameras from before, whatever up the base has by now', () => {
    const kfs = [kf(0, { cameraPos: [0, 0, 12], cameraLookAt: [0, 0, 0] }), kf(2, { cameraPos: [6, 2, 4], cameraLookAt: [1, 0, 0] })]
    for (const b of [base, mk({ cameraUp: [0, -0.5, 0.8] })]) expect(cam(resolveSettingsAt(b, kfs, 1))).toEqual({ pos: [3, 1, 8], look: [0.5, 0, 0], up: [0, 1, 0] })
  })

  it('gives a camera from before no shift and all of the framing, whatever the base has by now', () => {
    const moved = mk({ cameraFraming: 0, cameraShiftX: 0.2, cameraShiftY: 0.5 }), of = (s: Settings) => [s.cameraFraming, s.cameraShiftX, s.cameraShiftY]
    const kfs = [kf(0, { cameraPos: [0, 0, 12] }), kf(2, { cameraPos: [0, 0, 6], cameraFraming: 1, cameraShiftX: 0, cameraShiftY: 0.4 })]
    expect(of(resolveSettingsAt(moved, kfs, 0))).toEqual([1, 0, 0])
    expect(of(resolveSettingsAt(moved, kfs, 1))).toEqual([1, 0, 0.2])
    // (one that holds no camera at all leaves the base's alone)
    expect(of(resolveSettingsAt(moved, [kf(0, { noteOpacity: 1 })], 0))).toEqual([0, 0.2, 0.5])
  })

  it('goes around the piano to a place behind it, and is exact at both ends', () => {
    const behind = { cameraPos: [0, 9, 6], cameraLookAt: [0, 0, 0], cameraUp: [0, -0.5547, 0.83205] }
    const kfs = [kf(0, { cameraPos: [0, -9, 6], cameraLookAt: [0, 0, 0], cameraUp: [0, 0.5547, 0.83205] }), kf(2, behind)]
    expect(cam(resolveSettingsAt(base, kfs, 2))).toEqual({ pos: behind.cameraPos, look: behind.cameraLookAt, up: behind.cameraUp })
    const { pos, up } = cam(resolveSettingsAt(base, kfs, 1))
    expect(Math.hypot(...pos)).toBeCloseTo(Math.hypot(9, 6), 6) // not nearer than either
    expect(pos[2]).toBeCloseTo(6, 3)
    expect(up[2]).toBeGreaterThan(0.8)
  })
})

describe('a keyframe that begins with a cut', () => {
  const base = mk({ cameraView: 'above' })
  const cut = (k: SettingsKeyframe): SettingsKeyframe => ({ ...k, cut: true })
  const a = kf(2, { noteOpacity: 0.2, noteColor: '#ff0000', cameraPos: [0, 0, 10] }, 0.8)
  const b = kf(6, { noteOpacity: 0.8, noteColor: '#0000ff', cameraPos: [5, 0, 10] })
  const c = kf(8, { noteOpacity: 0, noteColor: '#00ff00', cameraPos: [0, 0, 20] })

  it('is held off to its time and is there at once, as a whole; the ways before and after it stay as they are', () => {
    const kfs = [a, cut(b), c]
    const held = resolveSettingsAt(base, kfs, 2)
    for (const t of [2.1, 4, 5.99, 6 - 1e-5]) expect(resolveSettingsAt(base, kfs, t)).toEqual(held)
    expect([num(held, 'noteOpacity'), str(held, 'noteColor'), held.cameraPos]).toEqual([0.2, '#ff0000', [0, 0, 10]])
    const there = resolveSettingsAt(base, kfs, 6)
    expect([num(there, 'noteOpacity'), str(there, 'noteColor'), there.cameraPos]).toEqual([0.8, '#0000ff', [5, 0, 10]])
    // (a frame that comes short of it by a rounding is its first one)
    expect(resolveSettingsAt(base, kfs, 6 - 1e-9)).toEqual(there)
    for (const t of [0, 1, 1.9, 6.5, 7, 8, 9]) expect(resolveSettingsAt(base, kfs, t)).toEqual(resolveSettingsAt(base, [a, b, c], t))
  })
  it('every frame of an export shows one of the two looks, at any frame rate', () => {
    for (const fps of [24, 30, 60]) for (const time of [6, 6.0137, 1 / 3 + 5]) {
      const kfs = [a, cut({ ...b, time })]
      for (let n = Math.ceil(time * fps) - 3; n < time * fps + 3; n++) expect(num(resolveSettingsAt(base, kfs, n / fps), 'noteOpacity')).toBe(n / fps > time - 1e-6 ? 0.8 : 0.2)
    }
  })
  it('as the first one it holds the base, the very same object', () => {
    expect(resolveSettingsAt(base, [cut(a), b], 1.9)).toBe(base)
    expect(num(resolveSettingsAt(base, [cut(a), b], 2), 'noteOpacity')).toBe(0.2)
    expect(num(resolveSettingsAt(base, [cut({ ...a, time: 0 }), b], 0), 'noteOpacity')).toBe(0.2)
  })
  it('colors the notes on the timeline by the same step', () => {
    for (const t of [1, 3, 5.999, 6, 7]) expect(resolveNoteTintAt(base, [a, cut(b), c], t).noteColor).toBe(str(resolveSettingsAt(base, [a, cut(b), c], t), 'noteColor'))
  })
})

describe('which camera is on', () => {
  const base = mk({ cameraView: 'above', playerFov: 68, cameraUp: [0, 1, 0], cameraLookAt: [0, 0, 0] })
  const free = kf(2, { cameraView: 'above', cameraPos: [1, 0, 9], playerFov: 40 })
  const eyes = kf(6, { cameraView: 'player', cameraPos: [2, 0, 5], playerFov: 80 })

  it('belongs to a keyframe; one from before has the base’s', () => {
    expect(isAnimatableKey('cameraView')).toBe(true)
    for (const [t, view] of [[2, 'above'], [6, 'player'], [60, 'player']] as const) expect(resolveSettingsAt(base, [free, eyes], t).cameraView).toBe(view)
    const old = kf(3, { noteOpacity: 0 })
    for (const cameraView of ['above', 'player'] as const) for (const t of [0, 1, 3, 9]) {
      const r = resolveSettingsAt({ ...base, cameraView } as Settings, [old], t)
      expect([r.cameraView, r.flight]).toEqual([cameraView, undefined])
    }
  })
  it('changes at once with a cut', () => {
    for (const [t, view] of [[2, 'above'], [5.99, 'above'], [6, 'player']] as const) {
      const r = resolveSettingsAt(base, [free, { ...eyes, cut: true }], t)
      expect([r.cameraView, r.flight]).toEqual([view, undefined])
    }
  })
  it.each([['to the eyes', [free, eyes]], ['and back', [{ ...eyes, time: 2 }, { ...free, time: 6 }]]] as const)('is a flight without one, %s: soft at both ends, each camera as it is at its own end', (way, kfs) => {
    const at = (t: number) => resolveSettingsAt(base, [...kfs], t).flight
    const part = (t: number) => (way === 'and back' ? 1 - at(t)!.part : at(t)!.part)
    expect([at(2), at(6), at(60)]).toEqual([undefined, undefined, undefined])
    expect(part(4)).toBeCloseTo(0.5, 9)
    expect([part(2.1), 1 - part(5.9)].map((v) => v < 0.001)).toEqual([true, true])
    for (let t = 2.1; t < 5.9; t += 0.1) expect(part(t + 0.1)).toBeGreaterThan(part(t))
    const f = at(3)!
    expect([f.free.cameraPos, f.free.playerFov, f.eyes.playerFov]).toEqual([[1, 0, 9], 40, 80])
  })
})
