import { describe, expect, it, vi } from 'vitest'

// the store pulls in the audio engine, whose sampler patches the Web Audio prototypes when it loads (no Web Audio here)
vi.mock('../audio/smoothRelease', () => ({ holdRelease: () => null }))

import { defaultSettings } from '../store'
import { ANIMATABLE_KEYS } from '../midi/settingsKeyframes'
import { SKIN_FAIR } from '../hands/skinLook'
import { HAND_BRIGHTNESS_MAX, HAND_BRIGHTNESS_MIN, SKIN_CHROMA_ANCHOR, SKIN_GREY_LINEAR, SKIN_DATA_MAX_TONE, SKIN_DATA_MIN_TONE, SKIN_TONE, carryHandBrightness, skinAlbedoOf, skinToneOf } from './skinAlbedo'
import { PHOTO_KEYS, isDefaultPhoto, lobeExponent, roomTintOf, spreadOfExponent } from './photoLook'
import { isStoredQuality, levelsForMode, modeOfLevels, parseDeviceQuality, defaultDeviceQuality } from './previewQualityDevice'
import { levelsOf } from './qualityTier'

describe('photoreal settings', () => {
  it('the defaults are the look as it was (every row at its default = no change)', () => {
    expect(isDefaultPhoto(defaultSettings)).toBe(true)
    expect(lobeExponent(defaultSettings.photoLightSpread)).toBeCloseTo(20, 9) // the look's own cos^20 lobe
    expect(defaultSettings.photoLightSizeMm * 0.01 / 2).toBeCloseTo(0.14, 9) // half width 0.14 wu
    expect(defaultSettings.photoLightDistanceMm * 0.01).toBeCloseTo(0.4, 9) // 0.4 wu behind
    expect(defaultSettings.photoLightFade).toBe(0.04)
  })
  it('a project saved before the rows existed opens with the defaults (lenient merge)', () => {
    const saved: Record<string, unknown> = { keyboardBrightness: 0.6 }
    const merged = { ...defaultSettings, ...saved }
    for (const k of PHOTO_KEYS) expect(merged[k]).toBe(defaultSettings[k])
  })
  it('spread maps to the lobe exponent and back', () => {
    for (const s of [0, 0.25, 0.5, 0.8, 1]) expect(spreadOfExponent(lobeExponent(s))).toBeCloseTo(s, 9)
    expect(lobeExponent(1)).toBeCloseTo(1, 9)
    expect(lobeExponent(0)).toBeCloseTo(400, 6)
    expect(lobeExponent(0.3)).toBeGreaterThan(lobeExponent(0.6)) // more spread = a lower exponent
  })
  it('the room colour keeps the look\'s tint brightness; the default #8aaaff is bluer-grey than the earlier #668cf7', () => {
    const base: [number, number, number] = [0.4, 0.55, 0.97]
    expect(defaultSettings.photoRoomColor).toBe('#8aaaff')
    const sat = (c: number[]) => Math.max(...c) / Math.min(...c)
    const earlier = roomTintOf('#668cf7', base)
    const now = roomTintOf(defaultSettings.photoRoomColor, base)
    expect(sat(now)).toBeLessThan(sat(earlier))
    for (let i = 0; i < 3; i++) expect(earlier[i]).toBeCloseTo(base[i], 2) // #668cf7 was the tint itself
    const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
    for (const hex of ['#ffc48c', '#ffffff', '#808080']) expect(lum(roomTintOf(hex, base))).toBeCloseTo(lum(base), 6)
    for (const c of roomTintOf('#0000ff', base)) expect(c).toBeLessThanOrEqual(2.5 + 1e-9)
    expect(roomTintOf('nonsense', base)).toEqual(base)
  })
  it('animatable per the spec: levels, colours, tone and the sideways spread, not the re-baked sheet or the fade', () => {
    for (const k of ['photoRoomLevel', 'photoRoomColor', 'photoHandBrightness', 'photoLightSpread', 'cameraGrain', 'cameraGrainSize', 'cameraBlur', 'cameraFringe', 'cameraVignette'] as const) expect(ANIMATABLE_KEYS).toContain(k)
    for (const k of ['photoLightFade', 'photoLightSizeMm', 'photoLightDistanceMm', 'cameraLookEnabled', 'keyboardLook'] as const) expect(ANIMATABLE_KEYS).not.toContain(k)
  })
  it('each look has its own light settings: photoreal strength 0.8 / whiten 0.1, standard 2 / 0 (animatable where the standard one is)', () => {
    expect(defaultSettings.photoLightIntensity).toBe(0.8)
    expect(defaultSettings.photoLightWhiten).toBe(0.1)
    expect(defaultSettings.hitLight).toBe(2)
    expect(defaultSettings.hitLightWhiten).toBe(0)
    for (const k of ['photoLightColor', 'photoLightWhiten', 'photoWhiteKeyColor', 'photoBlackKeyColor'] as const) expect(ANIMATABLE_KEYS).toContain(k)
    expect(defaultSettings.photoWhiteKeyColor).toBe(defaultSettings.whiteKeyColor)
    expect(defaultSettings.photoBlackKeyColor).toBe(defaultSettings.blackKeyColor)
    expect(defaultSettings.photoLightColor).toBe(defaultSettings.hitLightColor)
    expect(ANIMATABLE_KEYS).toContain('photoLightIntensity')
    expect(ANIMATABLE_KEYS).toContain('hitLight')
  })
  it('the grading rows are animatable and their defaults are contrast 1.1 / shadows -0.1', () => {
    for (const k of ['photoContrast', 'photoSaturation', 'photoShadows', 'photoHighlights'] as const) {
      expect(ANIMATABLE_KEYS).toContain(k)
      expect(PHOTO_KEYS).toContain(k)
    }
    expect([defaultSettings.photoContrast, defaultSettings.photoSaturation, defaultSettings.photoShadows, defaultSettings.photoHighlights]).toEqual([1.1, 1, -0.1, 0])
  })
  it('hand brightness 1 is the look\'s own skin, and every place on the slider changes it', () => {
    expect(defaultSettings.photoHandBrightness).toBe(1)
    expect(skinToneOf(1)).toBe(SKIN_TONE)
    expect(skinToneOf(HAND_BRIGHTNESS_MIN)).toBeCloseTo(SKIN_TONE * HAND_BRIGHTNESS_MIN, 12)
    expect(skinToneOf(HAND_BRIGHTNESS_MAX)).toBeCloseTo(SKIN_TONE * HAND_BRIGHTNESS_MAX, 12)
  })
  it('settings from before `photoHandBrightness`: a row never moved takes the new default, a moved one stays as many times lighter or darker, in keyframes too', () => {
    const old = (photoSkinTone: number, more: object = {}) => carryHandBrightness({ photoSkinTone, ...more } as object)
    expect(old(0.9).photoHandBrightness).toBe(1)
    expect(old(1.35).photoHandBrightness).toBe(1.5)
    expect(old(0.45).photoHandBrightness).toBe(0.5)
    expect(old(0.3).photoHandBrightness).toBe(0.33)
    expect(defaultSettings.handsBrightness).toBe(1)
    expect(old(1.9).photoHandBrightness).toBe(HAND_BRIGHTNESS_MAX)
    expect(old(1.35, { photoHandBrightness: 0.8 }).photoHandBrightness).toBe(0.8)
    expect(carryHandBrightness({})).toEqual({})
    // the standard look's row: the old default becomes the new one, but not in what was saved since
    expect({ ...defaultSettings, ...old(0.9, { handsBrightness: 0.7 }) }.handsBrightness).toBe(1)
    expect({ ...defaultSettings, ...carryHandBrightness({ handsBrightness: 0.7 }) }.handsBrightness).toBe(1)
    expect(old(0.9, { handsBrightness: 0.75 }).handsBrightness).toBe(0.75)
    expect(carryHandBrightness({ photoHandBrightness: 1, handsBrightness: 0.7 }).handsBrightness).toBe(0.7)
    const frames = [{ time: 1, settings: { photoSkinTone: 1.8, photoRoomLevel: 0.5 } }, { time: 2, settings: { photoRoomLevel: 1 } }]
    expect(old(0.9, { settingsKeyframes: frames }).settingsKeyframes?.map((k) => k.settings.photoHandBrightness)).toEqual([2, undefined])
  })
  it('the grading defaults are contrast 1.1 and shadows -0.1, saturation and highlights untouched', () => {
    expect([defaultSettings.photoContrast, defaultSettings.photoShadows, defaultSettings.photoSaturation, defaultSettings.photoHighlights]).toEqual([1.1, -0.1, 1, 0])
  })
  it('the skin albedo at the chroma anchor is the plain multiplier; lighter skin is less red and more blue per unit of luminance, darker the reverse', () => {
    const g = 1 / SKIN_GREY_LINEAR
    const d = skinAlbedoOf(SKIN_CHROMA_ANCHOR)
    d.forEach((c, i) => expect(c).toBeCloseTo(g * SKIN_CHROMA_ANCHOR * SKIN_FAIR.photoreal[i], 12))
    const lum = (a: number[]) => [0.2126 * 0.573, 0.7152 * 0.295, 0.0722 * 0.187].reduce((y, w, i) => y + (w * a[i]) / SKIN_FAIR.photoreal[i], 0)
    const light = skinAlbedoOf(1.85), dark = skinAlbedoOf(0.8)
    expect(light[0] / light[2]).toBeLessThan(d[0] / d[2])
    expect(dark[0] / dark[2]).toBeGreaterThan(d[0] / d[2])
    // luminance follows the tone exactly (the chroma shift is luminance-neutral)
    expect(lum(light) / lum(d)).toBeCloseTo(1.85 / SKIN_CHROMA_ANCHOR, 6)
    expect(lum(dark) / lum(d)).toBeCloseTo(0.8 / SKIN_CHROMA_ANCHOR, 6)
    // the lightest subject of the NIST set is at about the anchor
    expect(SKIN_DATA_MAX_TONE).toBeGreaterThan(1.3)
    expect(SKIN_DATA_MAX_TONE).toBeLessThan(1.45)
  })
  it('the chroma shift stops at the measured span: beyond it a tone only scales the three channels together', () => {
    const hue = (a: number[]) => [a[0] / a[1], a[2] / a[1]]
    for (const [inside, outside] of [[SKIN_DATA_MAX_TONE, 1.9], [SKIN_DATA_MAX_TONE, 1.6], [SKIN_DATA_MIN_TONE, 0.3]] as const) {
      const a = skinAlbedoOf(inside), b = skinAlbedoOf(outside)
      expect(hue(b)[0]).toBeCloseTo(hue(a)[0], 10)
      expect(hue(b)[1]).toBeCloseTo(hue(a)[1], 10)
      expect(b[1] / a[1]).toBeCloseTo(outside / inside, 10)
    }
  })
})

describe('device quality', () => {
  it('reads a stored value leniently', () => {
    expect(parseDeviceQuality(null)).toEqual(defaultDeviceQuality())
    expect(parseDeviceQuality({ mode: 'nope', autoTier: 'x', levels: { skin: 'low', shadow: 'huge' } }).levels).toEqual({ ...levelsOf('high'), skin: 'low' })
    expect(parseDeviceQuality({ mode: 'medium', autoTier: 'low' })).toMatchObject({ mode: 'medium', autoTier: 'low' })
  })
  it('auto uses the measured level (high until measured); a preset uses its own; custom uses the items', () => {
    expect(levelsForMode({ ...defaultDeviceQuality() })).toEqual(levelsOf('high'))
    expect(levelsForMode({ ...defaultDeviceQuality(), autoTier: 'low' })).toEqual(levelsOf('low'))
    expect(levelsForMode({ ...defaultDeviceQuality(), mode: 'ultra' })).toEqual(levelsOf('ultra'))
    const lv = { ...levelsOf('medium'), camera: 'low' as const }
    expect(levelsForMode({ ...defaultDeviceQuality(), mode: 'custom', levels: lv })).toEqual(lv)
  })
  it('items that agree are a preset, otherwise custom', () => {
    expect(modeOfLevels(levelsOf('low'))).toBe('low')
    expect(modeOfLevels({ ...levelsOf('low'), skin: 'high' })).toBe('custom')
  })
})

describe('stored device quality', () => {
  it('an empty or garbage stored value is not a measurement (the first switch still measures); a tier or a chosen mode is', () => {
    for (const raw of [{}, [], 'x', 3, { mode: 'nope' }]) expect(isStoredQuality(parseDeviceQuality(raw))).toBe(false)
    expect(isStoredQuality(parseDeviceQuality({ mode: 'auto', autoTier: 'medium' }))).toBe(true)
    expect(isStoredQuality(parseDeviceQuality({ mode: 'low' }))).toBe(true)
  })
})
