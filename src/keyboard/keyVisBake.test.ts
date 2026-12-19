import { describe, expect, it } from 'vitest'
import { KEYBOARD_LAYOUT, WHITE_KEY_WIDTH } from './layout'
import { KEYVIS_GLSL, KV_DXR, KV_NX, KV_NY, KV_NZ, KV_ZMIN } from './keyVisBake'

/**
 * keyVisBake.ts is GPU code, but its table is indexed by pure arithmetic that the sampler (GLSL `nfKeyVisFetch`) and the bake (`bake()`: layer
 * `c * KV_NZ + zi`, press height `KV_ZMIN * zi / (KV_NZ - 1)`) must agree on. These tests mirror both sides and check the GLSL text carries the same numbers.
 */
const LAYERS = 12 * KV_NZ
/** The sampler's third coordinate (mirror of the GLSL, without the clamp of the lit key's pitch class). */
const wCoord = (pc: number, pz: number) => {
  const zf = Math.min(1, Math.max(0, pz / KV_ZMIN))
  return (pc * KV_NZ + zf * (KV_NZ - 1) + 0.5) / LAYERS
}
/** The layer the bake writes for (pc, zi). */
const bakedLayer = (pc: number, zi: number) => pc * KV_NZ + zi
const bakedZ = (zi: number) => KV_ZMIN * (zi / (KV_NZ - 1))

describe('key visibility table indexing', () => {
  it('the table has one slab of KV_NZ press heights per pitch class', () => {
    expect(LAYERS).toBe(12 * KV_NZ)
    expect(KV_NZ).toBeGreaterThanOrEqual(2)
  })
  it('the press height axis runs 0 (up) to KV_ZMIN (down, negative)', () => {
    expect(KV_ZMIN).toBeLessThan(0)
    expect(bakedZ(0)).toBeCloseTo(0, 12)
    expect(bakedZ(KV_NZ - 1)).toBeCloseTo(KV_ZMIN, 12)
  })
  it('sampling at a baked press height hits the centre of exactly that baked layer', () => {
    for (let pc = 0; pc < 12; pc++) {
      for (let zi = 0; zi < KV_NZ; zi++) {
        const w = wCoord(pc, bakedZ(zi))
        expect(w * LAYERS - 0.5).toBeCloseTo(bakedLayer(pc, zi), 9)
      }
    }
  })
  it('every (pitch class, press height) maps to a distinct layer inside the texture', () => {
    const seen = new Set<number>()
    for (let pc = 0; pc < 12; pc++) for (let zi = 0; zi < KV_NZ; zi++) seen.add(bakedLayer(pc, zi))
    expect(seen.size).toBe(LAYERS)
    expect(Math.max(...seen)).toBe(LAYERS - 1)
  })
  it('a press beyond the table is clamped, and the filter never mixes two pitch classes', () => {
    expect(wCoord(3, -1)).toBeCloseTo(wCoord(3, KV_ZMIN), 12)
    expect(wCoord(3, 0.5)).toBeCloseTo(wCoord(3, 0), 12)
    for (let pc = 0; pc < 12; pc++) {
      const lo = wCoord(pc, 0) * LAYERS - 0.5, hi = wCoord(pc, KV_ZMIN) * LAYERS - 0.5
      expect(lo).toBeCloseTo(pc * KV_NZ, 9)
      expect(hi).toBeCloseTo(pc * KV_NZ + KV_NZ - 1, 9)
      expect(hi).toBeLessThan((pc + 1) * KV_NZ) // trilinear between layers hi and hi+1 needs z beyond the clamp: never
    }
  })
  it('the intermediate press is interpolated linearly between its layers', () => {
    const mid = wCoord(5, bakedZ(1) / 2) * LAYERS - 0.5
    expect(mid).toBeCloseTo(bakedLayer(5, 0) + 0.5, 9)
  })
  it('x covers -DXR..DXR in KV_NX texels and the sampler maps dx = 0 to the middle', () => {
    expect((0 + KV_DXR) * (0.5 / KV_DXR)).toBeCloseTo(0.5, 12)
    expect((-KV_DXR + KV_DXR) * (0.5 / KV_DXR)).toBe(0)
    expect((KV_DXR + KV_DXR) * (0.5 / KV_DXR)).toBeCloseTo(1, 12)
    expect(KV_NX).toBeGreaterThan(0)
    expect(KV_NY).toBeGreaterThan(0)
  })
  it('the GLSL carries the same constants as the mirror', () => {
    const f5 = (v: number) => v.toFixed(5)
    expect(KEYVIS_GLSL).toContain(`pc * ${KV_NZ}.0 + zf * ${KV_NZ - 1}.0 + 0.5) * ${f5(1 / LAYERS)}`)
    expect(KEYVIS_GLSL).toContain(`clamp(pz / ${f5(KV_ZMIN)}, 0.0, 1.0)`)
    expect(KEYVIS_GLSL).toContain(`(dx + ${f5(KV_DXR)}) * ${f5(0.5 / KV_DXR)}`)
  })
})

describe('the keyboard is periodic per octave (the table is only valid then; otherwise the bake silently stays off)', () => {
  const keys = KEYBOARD_LAYOUT.keys
  it('88 keys, A0 first', () => {
    expect(keys).toHaveLength(88)
    expect(keys[0].midi).toBe(21)
  })
  it('every key repeats 12 keys later at +7 white-key widths with the same width', () => {
    for (let i = 0; i + 12 < keys.length; i++) {
      expect(keys[i + 12].x - keys[i].x, `key ${i}`).toBeCloseTo(7 * WHITE_KEY_WIDTH, 5)
      expect(keys[i + 12].width, `key ${i}`).toBeCloseTo(keys[i].width, 6)
    }
  })
  it('the reference keys (octave 4) are one per pitch class, starting from key 60 = C4', () => {
    const ref = Array.from({ length: 12 }, (_, c) => keys[60 + c - 21])
    ref.forEach((k, c) => expect(k.midi % 12).toBe(c))
  })
})
