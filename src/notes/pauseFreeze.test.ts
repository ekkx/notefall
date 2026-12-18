import { describe, expect, it } from 'vitest'
import { ParticleSim, particleVoice, type EmitSource, type ParticleParams } from './particleSim'
import { WispPool, type WispParams } from './wisps'
import { SparkleSet, type SparkleParams } from './sparkles'
import { ambientDt, frameDemandInternals, onFreezeChange, ambientFrozen } from '../scene/frameDemand'

const PP: ParticleParams = {
  dotCount: 1, dotSize: 1, life: 2, rise: 1, spread: 0.5, emitterWidth: 1, flowStrength: 0.5, flowX: 1, flowY: 1, flowZ: 1,
  flowOctaves: 2, flowOctaveScale: 2, flowOctaveGain: 0.5, flowFrequency: 1, flowEvolution: 1, flowFollow: 0.5,
  launchSpeed: 1, randomDirection: 1, randomSpeed: 1, airFriction: 0.2, gravityCurl: 0.2, twirl: 0, twirlVariance: 0,
  motionTrail: false, raysEnabled: true, rayLength: 1, rayAngle: 0, raySpread: 0, fogEnabled: true, fogCount: 1,
}
const SRC: EmitSource = { x: 0, halfWidth: 0.5, y: 0, halfHeight: 0.1, r: 1, g: 1, b: 1 }
const WP: WispParams = { count: 3, speed: 1, life: 1, length: 1, width: 1, wobble: 1 } as WispParams
const SP: SparkleParams = {
  h: 10, starChance: 1, starSpeed: 1, starSideways: 0, starWander: 1, starBurnout: 0, starBurnoutVariation: 0,
  starSpeedSpread: 0, starSpeedChange: 0.5, starSpeedChangeRate: 1, starTwinkleSpeed: 1, haze: 1, trail: 1, trailLife: 1, trailDrift: 1,
}

describe('a pause freezes what is in flight', () => {
  it('particles: frozen ones stay put, new ones move, a thaw moves all', () => {
    const sim = new ParticleSim()
    const v = particleVoice(1, true)
    for (let i = 0; i < 20; i++) sim.emitVoice(v, SRC, 1 / 30, PP)
    sim.step(0.1, PP)
    const n = sim.dots.count
    expect(n).toBeGreaterThan(0)
    sim.freeze()
    const y0 = Array.from(sim.dots.y.slice(0, n))
    const a0 = Array.from(sim.dots.age.slice(0, n))
    for (let i = 0; i < 60; i++) sim.step(0.05, PP) // 3 s: more than a lifetime
    expect(sim.dots.count).toBe(n)
    expect(Array.from(sim.dots.y.slice(0, n))).toEqual(y0)
    expect(Array.from(sim.dots.age.slice(0, n))).toEqual(a0)
    expect(sim.moving).toBe(0)
    sim.emitVoice(particleVoice(2, true), SRC, 1 / 30, PP)
    expect(sim.moving).toBeGreaterThan(0)
    const born = sim.dots.count
    sim.step(0.1, PP)
    expect(Array.from(sim.dots.y.slice(0, n))).toEqual(y0)
    expect(sim.dots.age[born - 1]).toBeGreaterThan(0)
    sim.thaw()
    sim.step(0.1, PP)
    expect(sim.dots.age[0]).toBeGreaterThan(a0[0])
  })

  it('wisps: frozen wisps and their trails keep their state across a pause, then go on', () => {
    const w = new WispPool()
    const v = w.press(5, -1, 0)
    for (let i = 0; i < 30; i++) {
      w.emit(v, { x: 0, y: 0, halfWidth: 0.1, halfHeight: 0, r: 1, g: 1, b: 1 } as never, 1 / 30, WP)
      w.step(1 / 30, WP)
    }
    const n = w.count
    expect(n).toBeGreaterThan(0)
    w.freeze()
    const buf = () => {
      const pos = new Float32Array(100000), uv = new Float32Array(100000), col = new Float32Array(200000), idx = new Uint32Array(200000)
      const k = w.fillRibbons(WP, pos, uv, col, idx)
      return [k, Array.from(pos.slice(0, 400))] as const
    }
    const before = buf()
    for (let i = 0; i < 120; i++) w.step(0.05, WP)
    expect(w.count).toBe(n)
    expect(w.moving).toBe(0)
    expect(buf()).toEqual(before)
    w.thaw()
    expect(w.moving).toBe(n)
    w.step(0.05, WP)
    expect(buf()[0]).toBeGreaterThanOrEqual(0)
    expect(w.count).toBe(n) // a trail point's clock moved by the pause: nothing expired at once
  })

  it('stars: frozen pools do not step, new ones do, a thaw releases all', () => {
    const s = new SparkleSet()
    const src = { x: 0, r: 1, g: 1, b: 1 }
    for (let k = 0; k < 40; k++) s.noteOn(src, SP, k % 20, k)
    for (let i = 0; i < 20; i++) s.step(0.05, SP)
    expect(s.idle).toBe(false)
    s.freeze()
    const snap = () => {
      const pos = new Float32Array(4000), col = new Float32Array(4000), aux = new Float32Array(2000)
      const n = s.fillStars(1, 0, pos, col, aux)
      return [n, Array.from(pos.slice(0, n * 4))] as const
    }
    const before = snap()
    expect(before[0]).toBeGreaterThan(0)
    for (let i = 0; i < 200; i++) s.step(0.05, SP)
    expect(snap()).toEqual(before)
    expect(s.settled).toBe(true)
    s.noteOn(src, SP, 3, 999)
    for (let i = 0; i < 10; i++) s.step(0.05, SP)
    expect(snap()).not.toEqual(before)
    expect(snap()[1].slice(0, before[0] * 4)).toEqual(before[1])
    s.thaw()
    s.step(0.05, SP)
    expect(snap()[1].slice(0, before[0] * 4)).not.toEqual(before[1])
  })
})

describe('ambient time', () => {
  it('is 0 while paused and in the first frame after a gap, and full otherwise (export / playing)', () => {
    const seen: boolean[] = []
    const off = onFreezeChange((f) => seen.push(f))
    frameDemandInternals.beginFrame(true, false, 100)
    frameDemandInternals.beginFrame(true, false, 100.03)
    expect(ambientDt(0.03)).toBe(0.03)
    frameDemandInternals.beginFrame(false, false, 100.06) // a real pause begins
    expect(ambientFrozen()).toBe(true)
    expect(ambientDt(0.03)).toBe(0)
    frameDemandInternals.beginFrame(true, false, 105) // resume after a gap: that first frame steps by 0
    expect(ambientDt(0.1)).toBe(0)
    frameDemandInternals.beginFrame(true, false, 105.03)
    expect(ambientDt(0.03)).toBe(0.03)
    frameDemandInternals.beginFrame(false, true, 0) // an export never freezes
    expect(ambientDt(0.03)).toBe(0.03)
    off()
    expect(seen).toEqual([true, false])
  })
})
