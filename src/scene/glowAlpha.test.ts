import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { ADDED_LIGHT, OWN_GLOW, askedMore, mayGlow } from './glowAlpha'

const LIGHT = 1
/** What GlowMarks writes: from a black surface (0) to one as bright as anything gets. */
const surfaces = Array.from({ length: 21 }, (_, i) => 1 - i / 20)

describe('the alpha of the picture on its way to the glow', () => {
  it('leaves light alone', () => expect([askedMore(LIGHT), mayGlow(LIGHT)]).toEqual([0, 1]))
  it('asks a surface for as much more as its mark says, and lets all of what is over that glow', () => {
    for (const a of surfaces) {
      expect(askedMore(a)).toBeCloseTo(1 - a, 9)
      expect(mayGlow(a)).toBe(1)
    }
  })
  it('makes no glow of light that brings its own, whatever is behind it, and none of a pixel that it fills by three quarters', () => {
    for (const under of [LIGHT, ...surfaces]) for (const share of [0.75, 1]) expect(mayGlow(under + share * OWN_GLOW)).toBe(0)
  })
  it('is left as it is by whatever only adds light', () => {
    expect([ADDED_LIGHT.blendSrcAlpha, ADDED_LIGHT.blendDstAlpha]).toEqual([THREE.ZeroFactor, THREE.OneFactor])
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [join(dir, e.name)] : []))
    const src = join(__dirname, '..')
    for (const f of files(src)) expect(/blending: THREE\.AdditiveBlending|blending=\{THREE\.AdditiveBlending/.test(readFileSync(f, 'utf8')), `${f} spreads ADDED_LIGHT (glowAlpha.ts)`).toBe(false)
  })
})
