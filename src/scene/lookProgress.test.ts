import { describe, expect, it } from 'vitest'
import { beginSwitch, clearSwitch, finishSwitch, reportPhase, switchProgress } from './lookProgress'

describe('look switch progress', () => {
  it('is 0 with no run and moves only forward', () => {
    clearSwitch()
    expect(switchProgress()).toBe(0)
    beginSwitch(['models', 'bake', 'programs', 'frames'])
    reportPhase('bake', 0.5)
    const a = switchProgress()
    reportPhase('bake', 0.2) // a lower report is ignored
    expect(switchProgress()).toBeGreaterThanOrEqual(a)
    reportPhase('programs', 0.5)
    expect(switchProgress()).toBeGreaterThan(a)
  })
  it('counts the phases before a reporting phase as done and stays below 1 until finished', () => {
    beginSwitch(['models', 'bake', 'programs', 'frames'])
    reportPhase('frames', 1)
    expect(switchProgress()).toBeLessThan(1)
    expect(switchProgress()).toBeGreaterThan(0.8)
    finishSwitch()
    expect(switchProgress()).toBe(1)
  })
  it('an unknown-length phase never claims its whole share', () => {
    beginSwitch(['chunk', 'frames'])
    expect(switchProgress()).toBeLessThan(0.1)
    reportPhase('chunk', 1)
    expect(switchProgress()).toBeGreaterThanOrEqual(0.5)
  })
})
