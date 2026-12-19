import { describe, expect, it } from 'vitest'
import { keepBrightnessLe, meanKeyIrradiance } from './keepBrightness'

const sheet = { wallDy: 0.3, wallW: 0.12, wallH: 0.2, wallZ0: 0.05, wallDir: 0 }

describe('meanKeyIrradiance', () => {
  it('is positive and finite for a sheet in front of the keys', () => {
    const e = meanKeyIrradiance(sheet.wallDy, sheet.wallW, sheet.wallH, sheet.wallZ0, sheet.wallDir)
    expect(e).toBeGreaterThan(0)
    expect(Number.isFinite(e)).toBe(true)
  })
  it('is deterministic', () => {
    const a = meanKeyIrradiance(0.3, 0.12, 0.2, 0.05, 0), b = meanKeyIrradiance(0.3, 0.12, 0.2, 0.05, 0)
    expect(a).toBe(b)
  })
  it('a nearer sheet lights the keys more than a farther one', () => {
    expect(meanKeyIrradiance(0.15, 0.12, 0.2, 0.05, 0)).toBeGreaterThan(meanKeyIrradiance(0.6, 0.12, 0.2, 0.05, 0))
  })
  it('a taller sheet (more emitting area) lights the keys more', () => {
    expect(meanKeyIrradiance(0.3, 0.12, 0.4, 0.05, 0)).toBeGreaterThan(meanKeyIrradiance(0.3, 0.12, 0.1, 0.05, 0))
  })
  it('a directional lobe (sheet beaming away sideways) lowers the mean', () => {
    expect(meanKeyIrradiance(0.3, 0.12, 0.2, 0.05, 6)).toBeLessThanOrEqual(meanKeyIrradiance(0.3, 0.12, 0.2, 0.05, 0))
  })
})

describe('keepBrightnessLe', () => {
  const ref = { ...sheet, wallLe: 2.5 }
  it('the same geometry keeps the radiance', () => {
    expect(keepBrightnessLe(ref, sheet)).toBeCloseTo(2.5, 9)
  })
  it('a sheet that delivers less light per radiance gets proportionally more radiance (irradiance x radiance stays equal)', () => {
    const farther = { ...sheet, wallDy: 0.6 }
    const le = keepBrightnessLe(ref, farther)
    expect(le).toBeGreaterThan(2.5)
    const e0 = meanKeyIrradiance(sheet.wallDy, sheet.wallW, sheet.wallH, sheet.wallZ0, sheet.wallDir)
    const e1 = meanKeyIrradiance(farther.wallDy, farther.wallW, farther.wallH, farther.wallZ0, farther.wallDir)
    expect(e1 * le).toBeCloseTo(e0 * 2.5, 6)
  })
  it('a nearer sheet needs less radiance', () => {
    expect(keepBrightnessLe(ref, { ...sheet, wallDy: 0.15 })).toBeLessThan(2.5)
  })
})
