import { describe, expect, it } from 'vitest'
import { SILENT_TCS, dampTc, liftAt, pedalLift } from './pedalDepth'
import { SOFT_CC, softPedalNote, softValueAt } from './softPedal'
import { PEDAL_NOISE_SAMPLES, PedalNoiseTracker, pedalNoiseVoice } from './pedalNoise'

describe('pedalLift / dampTc', () => {
  it('has no lift at or below 0.15 and full lift at or above 0.85', () => {
    expect(pedalLift(0)).toBe(0)
    expect(pedalLift(0.15)).toBe(0)
    expect(pedalLift(0.85)).toBe(1)
    expect(pedalLift(1)).toBe(1)
    expect(pedalLift(0.5)).toBeCloseTo(0.5, 9)
  })

  it('is monotone', () => {
    let prev = -1
    for (let i = 0; i <= 100; i++) {
      const l = pedalLift(i / 100)
      expect(l).toBeGreaterThanOrEqual(prev)
      prev = l
    }
  })

  it('a 0/127 pedal behaves as a threshold (lift exactly 0 or 1)', () => {
    expect(pedalLift(0 / 127)).toBe(0)
    expect(pedalLift(127 / 127)).toBe(1)
  })

  it('full lift holds forever, no lift is the plain release', () => {
    expect(dampTc(1, 0.2)).toBe(Infinity)
    expect(dampTc(0, 0.2)).toBe(0.2)
  })

  it('half lift is about 0.4 s and never below the release constant', () => {
    expect(dampTc(0.5, 0.01)).toBeCloseTo(0.4, 9)
    expect(dampTc(0.01, 0.5)).toBe(0.5)
  })

  it('a deeper pedal fades slower', () => {
    let prev = 0
    for (const l of [0.1, 0.3, 0.5, 0.7, 0.9, 0.99]) {
      const tc = dampTc(l, 0.02)
      expect(tc).toBeGreaterThan(prev)
      prev = tc
    }
  })

  it('a held voice is stopped after SILENT_TCS time constants (about -61 dB)', () => {
    expect(20 * Math.log10(Math.exp(-SILENT_TCS))).toBeCloseTo(-60.8, 0)
  })

  it('liftAt returns the last event at or before time', () => {
    const p = [
      { time: 1, value: 1 },
      { time: 2, value: 0 },
      { time: 3, value: 0.5 },
    ]
    expect(liftAt(p, 0.5)).toEqual({ lift: 0, next: 0 })
    expect(liftAt(p, 1)).toEqual({ lift: 1, next: 1 })
    expect(liftAt(p, 2.5)).toEqual({ lift: 0, next: 2 })
    expect(liftAt(p, 99).lift).toBeCloseTo(0.5, 9)
    expect(liftAt(p, 99).next).toBe(3)
    expect(liftAt([], 1)).toEqual({ lift: 0, next: 0 })
  })
})

describe('soft pedal', () => {
  it('leaves a note alone with the pedal up or strength 0 (no filter at all)', () => {
    expect(softPedalNote(0, 1, 0.5)).toEqual({ velocityScale: 1 })
    expect(softPedalNote(1, 0, 0.5)).toEqual({ velocityScale: 1 })
    expect(softPedalNote(0.01, 1, 0.5)).toEqual({ velocityScale: 1 })
  })

  it('full depth plays at 0.8 of the velocity', () => {
    expect(softPedalNote(1, 1, 0.5).velocityScale).toBeCloseTo(0.8, 9)
  })

  it('depth = value x strength, so a half pedal gives half the effect', () => {
    expect(softPedalNote(0.5, 1, 0.5).velocityScale).toBeCloseTo(0.9, 9)
    expect(softPedalNote(1, 0.5, 0.5).velocityScale).toBeCloseTo(0.9, 9)
    expect(softPedalNote(2, 1, 0.5).velocityScale).toBeCloseTo(0.8, 9) // clamped
  })

  it('full-depth cutoff: 6 kHz for soft notes down to 1.5 kHz from velocity 0.4', () => {
    expect(softPedalNote(1, 1, 0.1).cutoffHz).toBeCloseTo(6000, 3)
    expect(softPedalNote(1, 1, 0.25).cutoffHz).toBeCloseTo(6000, 3)
    expect(softPedalNote(1, 1, 0.4).cutoffHz).toBeCloseTo(1500, 3)
    expect(softPedalNote(1, 1, 1).cutoffHz).toBeCloseTo(1500, 3)
  })

  it('cutoff falls with note hardness and with depth', () => {
    let prev = Infinity
    for (let v = 0.2; v <= 0.5; v += 0.05) {
      const c = softPedalNote(1, 1, v).cutoffHz!
      expect(c).toBeLessThanOrEqual(prev + 1e-9)
      prev = c
    }
    prev = Infinity
    for (const d of [0.1, 0.4, 0.7, 1]) {
      const c = softPedalNote(d, 1, 0.3).cutoffHz!
      expect(c).toBeLessThan(prev)
      prev = c
    }
    expect(softPedalNote(0.03, 1, 0.3).cutoffHz).toBeGreaterThan(15000)
  })

  it('softValueAt reads only CC67, the last event at or before the time', () => {
    const controls = [
      { number: 66, time: 0.5, value: 1 },
      { number: SOFT_CC, time: 2, value: 1 },
      { number: SOFT_CC, time: 1, value: 0.4 },
      { number: SOFT_CC, time: 4, value: 0 },
    ]
    expect(softValueAt(controls, 0.9)).toBe(0)
    expect(softValueAt(controls, 1)).toBe(0.4)
    expect(softValueAt(controls, 3)).toBe(1)
    expect(softValueAt(controls, 5)).toBe(0)
    expect(softValueAt(undefined, 1)).toBe(0)
    expect(softValueAt([], 1)).toBe(0)
  })
})

describe('PedalNoiseTracker', () => {
  it('presses above 0.2 and releases below 0.1, with a hysteresis band', () => {
    const t = new PedalNoiseTracker()
    expect(t.feed(0.15, 1)).toBeNull() // under the press threshold
    expect(t.feed(0.21, 2)?.kind).toBe('down')
    expect(t.feed(0.12, 3)).toBeNull() // inside the band: still down
    expect(t.feed(0.3, 4)).toBeNull() // no second 'down'
    expect(t.feed(0.09, 5)?.kind).toBe('up')
    expect(t.feed(0.15, 6)).toBeNull()
  })

  it('a pedal resting inside the band does not chatter', () => {
    const t = new PedalNoiseTracker()
    t.feed(1, 0)
    let fired = 0
    for (let i = 0; i < 20; i++) if (t.feed(i % 2 ? 0.12 : 0.18, 1 + i)) fired++
    expect(fired).toBe(0)
  })

  it('does not fire two noises within 0.05 s', () => {
    const t = new PedalNoiseTracker()
    expect(t.feed(1, 10)?.kind).toBe('down')
    expect(t.feed(0, 10.03)).toBeNull() // too soon (the state still moved)
    expect(t.feed(1, 10.2)?.kind).toBe('down')
  })

  it('allows the next noise at 0.05 s apart', () => {
    const t = new PedalNoiseTracker()
    expect(t.feed(1, 10)).not.toBeNull()
    expect(t.feed(0, 10.05)?.kind).toBe('up')
  })

  it('a single jump is full strength, a slow ramp is weaker', () => {
    const jump = new PedalNoiseTracker()
    expect(jump.feed(1, 5)?.strength).toBe(1)
    const slow = new PedalNoiseTracker()
    slow.feed(0, 0)
    slow.feed(0.1, 0.2)
    const ev = slow.feed(0.25, 0.4)
    expect(ev?.kind).toBe('down')
    expect(ev!.strength).toBeGreaterThan(0)
    expect(ev!.strength).toBeLessThan(0.5)
  })

  it('sync takes the state without a noise (seek, restart)', () => {
    const t = new PedalNoiseTracker()
    t.sync(1)
    expect(t.feed(0.9, 1)).toBeNull() // already down
    expect(t.feed(0, 2)?.kind).toBe('up')
  })

  it('sounds again right after a jump back, and the jump itself makes no noise', () => {
    const t = new PedalNoiseTracker()
    expect(t.feed(1, 100)?.kind).toBe('down')
    t.sync(1) // back to a place where the pedal is held
    expect(t.feed(1, 2)).toBeNull()
    expect(t.feed(0, 3)?.kind).toBe('up')
    expect(t.feed(1, 3.02)).toBeNull() // still no two noises within 0.05 s
    t.sync(0) // another song
    expect(t.feed(1, 0.5)?.kind).toBe('down')
  })

  it('sync keeps the hysteresis band: down inside the band stays down', () => {
    const t = new PedalNoiseTracker()
    t.sync(1)
    t.sync(0.15)
    expect(t.feed(0.05, 1)?.kind).toBe('up')
  })
})

describe('pedalNoiseVoice', () => {
  it('uses the soft recording below half strength and the full one above (pseudo-notes 0..3)', () => {
    expect(pedalNoiseVoice('down', 0.2, 0.1).note).toBe(PEDAL_NOISE_SAMPLES[0].note)
    expect(pedalNoiseVoice('down', 0.9, 0.1).note).toBe(PEDAL_NOISE_SAMPLES[1].note)
    expect(pedalNoiseVoice('up', 0.2, 0.1).note).toBe(PEDAL_NOISE_SAMPLES[2].note)
    expect(pedalNoiseVoice('up', 0.9, 0.1).note).toBe(PEDAL_NOISE_SAMPLES[3].note)
  })

  it('pseudo-notes lie below A0 (21), so they can never be a piano key', () => {
    for (const p of PEDAL_NOISE_SAMPLES) expect(p.note).toBeLessThan(21)
  })

  it('velocity is in 1..127 and grows with volume and strength; volume 0 is the quietest', () => {
    for (const k of ['down', 'up'] as const) {
      for (const s of [0, 0.3, 0.6, 1]) {
        for (const vol of [0, 0.08, 0.5, 5]) {
          const v = pedalNoiseVoice(k, s, vol).velocity
          expect(v).toBeGreaterThanOrEqual(1)
          expect(v).toBeLessThanOrEqual(127)
        }
      }
      expect(pedalNoiseVoice(k, 1, 0.5).velocity).toBeGreaterThan(pedalNoiseVoice(k, 1, 0.08).velocity)
    }
    expect(pedalNoiseVoice('down', 1, 0).velocity).toBe(1)
  })

  it('level steps smoothly where the soft recording hands over to the full one', () => {
    const below = pedalNoiseVoice('down', 0.499, 0.3).velocity
    const above = pedalNoiseVoice('down', 0.5, 0.3).velocity
    // smplr gain is (v/127)^2: the step across the handover stays small (< 3 dB)
    expect(Math.abs(40 * Math.log10(above / below) / 2)).toBeLessThan(3)
  })
})
