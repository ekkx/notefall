import { describe, expect, it } from 'vitest'
import { ParticleSim, particleVoice, type EmitSource, type ParticleParams } from './particleSim'

const PP: ParticleParams = {
  dotCount: 1, dotSize: 1, life: 1, rise: 1, spread: 0.5, emitterWidth: 1, flowStrength: 0.5, flowX: 1, flowY: 1, flowZ: 1,
  flowOctaves: 2, flowOctaveScale: 2, flowOctaveGain: 0.5, flowFrequency: 1, flowEvolution: 1, flowFollow: 0.5,
  launchSpeed: 1, randomDirection: 1, randomSpeed: 1, airFriction: 0.2, gravityCurl: 0.2, twirl: 0, twirlVariance: 0,
  motionTrail: false, raysEnabled: true, rayLength: 1, rayAngle: 0, raySpread: 0, fogEnabled: true, fogCount: 1,
}
const SRC: EmitSource = { x: 0, halfWidth: 0.5, y: 0, halfHeight: 0.1, r: 1, g: 1, b: 1 }

function counts(fps: number, count: number) {
  const sim = new ParticleSim()
  const v = particleVoice(7, true)
  const out: Record<string, number> = {}
  const dt = 1 / fps
  const frames = Math.round(0.5 * fps)
  for (let f = 1; f <= frames; f++) {
    sim.emitVoice(v, SRC, dt, { ...PP, dotCount: count })
    const t = f * dt
    if (Math.abs(t - 0.1) < 1e-9) out.at01 = sim.dots.count
  }
  out.at05 = sim.dots.count
  return out
}

describe('emission does not depend on the frame rate', () => {
  for (const c of [1, 2, 3.7]) {
    it(`dot count 0.1 s and 0.5 s after a press is the same at 30, 60 and 120 fps (dotCount ${c})`, () => {
      const a = counts(60, c)
      expect(counts(30, c)).toEqual(a)
      expect(counts(120, c)).toEqual(a)
      // closed form: a burst tick (x8) then one tick per 1/60 s held; rounding up per tick
      const perTick = (k: number) => Math.ceil(130.45 * c * (1 / 60) * k)
      expect(a.at01).toBe(perTick(8) + 5 * perTick(1))
      expect(a.at05).toBe(perTick(8) + 29 * perTick(1))
    })
  }
})
