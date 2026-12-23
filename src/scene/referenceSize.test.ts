import { describe, expect, it } from 'vitest'
import { REFERENCE_PICTURE_HEIGHT, aoBlur, lodShift, pictureHeight, pictureScale, referenceSize } from './referenceSize'

describe('referenceSize', () => {
  it('is the reference height at the picture shape', () => {
    expect(referenceSize(2890, 1626)).toEqual({ width: 2890, height: 1626 })
    expect(referenceSize(3840, 2160)).toEqual(referenceSize(1920, 1080))
    expect(referenceSize(1920, 1080)).toEqual({ width: 2891, height: 1626 })
    expect(referenceSize(1080, 1920)).toEqual({ width: 915, height: 1626 })
    expect(referenceSize(500, 500)).toEqual({ width: 1626, height: 1626 })
  })
  it('keeps its own size', () => {
    const r = referenceSize(1244, 700)
    expect(referenceSize(r.width, r.height)).toEqual(r)
  })
})

describe('the mip bias of a blur control', () => {
  const effective = (bias: number, height: number) => Math.max(0, bias + lodShift(height))
  it('is the bias itself at the reference', () => {
    expect(pictureScale(REFERENCE_PICTURE_HEIGHT)).toBe(1)
    expect(effective(2.5, REFERENCE_PICTURE_HEIGHT)).toBe(2.5)
  })
  it('selects the same level of the texture at any height', () => {
    // a picture half as high has a footprint one level up: the absolute level is the footprint's plus the bias
    const level = (bias: number, height: number) => -lodShift(height) + effective(bias, height)
    for (const h of [813, 1080, 2160, 3252]) expect(level(2, h)).toBeCloseTo(2)
  })
  it('never goes below the picture own level', () => {
    expect(effective(0, 813)).toBe(0)
    expect(effective(0.5, 813)).toBe(0)
  })
})

describe('pictureHeight', () => {
  const renderer = (target: object | null) =>
    ({
      getRenderTarget: () => target,
      getDrawingBufferSize: (v: { set(x: number, y: number): unknown }) => (v.set(1920, 1080), v),
    }) as unknown as Parameters<typeof pictureHeight>[0]
  it('is the target own picture, else the drawing buffer', () => {
    expect(pictureHeight(renderer(null))).toBe(1080)
    expect(pictureHeight(renderer({}))).toBe(1080)
    expect(pictureHeight(renderer({ nfPictureHeight: 1626 }))).toBe(1626)
  })
})

describe('the occlusion blur', () => {
  it('is 5 texels and 11 taps at the reference picture with the occlusion at half size', () => {
    expect(aoBlur(813)).toEqual({ radius: 5, taps: 5 })
  })
  it('reaches the same part of the picture at any target size', () => {
    for (const rows of [405, 620, 1080, 2160]) expect(aoBlur(rows).radius / rows).toBeCloseTo(5 / 813)
  })
  it('keeps its taps bounded', () => {
    expect(aoBlur(100).taps).toBe(2)
    expect(aoBlur(10000).taps).toBe(16)
  })
})
