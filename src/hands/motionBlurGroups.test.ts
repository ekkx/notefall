import { describe, expect, it } from 'vitest'
import { blurGroups } from './motionBlur'

describe('blurGroups', () => {
  it('shares every sample out exactly once, newest group first, group 0 redrawn at the frame time', () => {
    for (const count of [2, 3, 5, 8]) {
      const g = blurGroups(count, 3)
      expect(g[0].from).toBe(0)
      expect(g[0].rep).toBe(0)
      expect(g[g.length - 1].to).toBe(count)
      for (let i = 1; i < g.length; i++) expect(g[i].from).toBe(g[i - 1].to)
      for (const x of g) { expect(x.to).toBeGreaterThan(x.from); expect(x.rep).toBeGreaterThanOrEqual(x.from); expect(x.rep).toBeLessThan(x.to) }
    }
  })
  it('never makes more groups than samples, and one group when asked for one', () => {
    expect(blurGroups(2, 3)).toHaveLength(2)
    expect(blurGroups(8, 1)).toEqual([{ from: 0, to: 8, rep: 0 }])
  })
})
