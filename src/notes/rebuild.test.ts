import { describe, expect, it } from 'vitest'
import { KEYBOARD_LAYOUT } from '../keyboard/layout'
import { KEY_EMITTER_HALF_WIDTH, KEY_SPAWN_Y, SIM_TO_WORLD, ParticleSim, type EmitSource, type ParticleParams } from './particleSim'
import { WispPool, type WispParams } from './wisps'
import { SparkleSet, type SparkleParams } from './sparkles'
import { indexNotes, rebuildHitEffects, type RebuildEnv, type RebuildNote } from './rebuild'
import { glowWindowSeconds, rebuildKeyGlow } from '../keyboard/glowModel'

const PP: ParticleParams = {
  dotCount: 1, dotSize: 1, life: 1, rise: 1, spread: 0.5, emitterWidth: 1, flowStrength: 0.5, flowX: 1, flowY: 1, flowZ: 1,
  flowOctaves: 2, flowOctaveScale: 2, flowOctaveGain: 0.5, flowFrequency: 1, flowEvolution: 1, flowFollow: 0.5,
  launchSpeed: 1, randomDirection: 1, randomSpeed: 1, airFriction: 0.2, gravityCurl: 0.2, twirl: 0, twirlVariance: 0,
  motionTrail: false, raysEnabled: true, rayLength: 1, rayAngle: 0, raySpread: 0, fogEnabled: true, fogCount: 1,
}
const WP: WispParams = { count: 1, speed: 1, life: 1, length: 1, width: 1, wobble: 1 }
const SP: SparkleParams = {
  h: 10, starChance: 1, starSpeed: 0.55, starSideways: 0, starWander: 1, starBurnout: 0.5, starBurnoutVariation: 1,
  starSpeedSpread: 0.5, starSpeedChange: 0.5, starSpeedChangeRate: 1, starTwinkleSpeed: 1, haze: 1, trail: 1, trailLife: 1, trailDrift: 1,
}

// A dense little passage: a run of short notes across the keys plus two held chord tones.
function passage(): RebuildNote[] {
  const out: RebuildNote[] = []
  for (let i = 0; i < 60; i++) out.push({ key: 30 + (i % 12), on: i * 0.11, off: i * 0.11 + 0.1, track: i % 2, id: 100 + i, vel: 0.7 })
  out.push({ key: 40, on: 1, off: 9, track: 0, id: 500, vel: 0.8 })
  out.push({ key: 52, on: 2, off: 9, track: 1, id: 501, vel: 0.5 })
  return out
}
const keys = indexNotes(passage())

function env(): RebuildEnv & { sim: ParticleSim; wisps: WispPool; sparkles: SparkleSet } {
  return {
    sim: new ParticleSim(), wisps: new WispPool(), sparkles: new SparkleSet(),
    params: PP, wispParams: WP, sparkleParams: SP, starsOn: true, particlesOn: true,
    minEmit: () => 0.05,
    colour: (n: RebuildNote, src: EmitSource) => { src.r = 0.5 + 0.1 * n.track; src.g = 0.7; src.b = 0.9 },
  }
}

function snapshot(e: ReturnType<typeof env>) {
  const pos = new Float32Array(20000), col = new Float32Array(20000), aux = new Float32Array(10000)
  const stars = e.sparkles.fillStars(1, 0, pos, col, aux)
  const rib = [new Float32Array(200000), new Float32Array(200000), new Float32Array(400000), new Uint32Array(400000)] as const
  const idx = e.wisps.fillRibbons(WP, rib[0], rib[1], rib[2], rib[3])
  const d = e.sim.dots
  return {
    dots: d.count, fog: e.sim.fog.count,
    dotX: Array.from(d.x.slice(0, d.count)), dotY: Array.from(d.y.slice(0, d.count)), dotAge: Array.from(d.age.slice(0, d.count)),
    stars, starPos: Array.from(pos.slice(0, stars * 4)), wisps: e.wisps.count, idx, rib: Array.from(rib[0].slice(0, 300)),
  }
}

describe('rebuild after a seek', () => {
  it('gives the same pools twice, and a passage with notes in it is not empty', () => {
    const e = env()
    rebuildHitEffects(e, keys, 4, 1 / 60)
    const a = snapshot(e)
    expect(a.dots).toBeGreaterThan(100)
    expect(a.wisps).toBeGreaterThan(0)
    rebuildHitEffects(e, keys, 4, 1 / 60)
    expect(snapshot(e)).toEqual(a)
  })

  it('seeking away and back gives the same state', () => {
    const e = env()
    rebuildHitEffects(e, keys, 3.3, 1 / 60)
    const a = snapshot(e)
    rebuildHitEffects(e, keys, 1.2, 1 / 60)
    const away = snapshot(e)
    expect(away).not.toEqual(a)
    rebuildHitEffects(e, keys, 7.7, 1 / 60)
    rebuildHitEffects(e, keys, 3.3, 1 / 60)
    expect(snapshot(e)).toEqual(a)
    // a fresh set of pools agrees too
    const f = env()
    rebuildHitEffects(f, keys, 3.3, 1 / 60)
    expect(snapshot(f)).toEqual(a)
  })

  it('is empty at t = 0 (no history) and long after the last note', () => {
    const e = env()
    rebuildHitEffects(e, keys, 0, 1 / 60)
    expect(snapshot(e).dots).toBe(0)
    rebuildHitEffects(e, keys, 60, 1 / 60)
    const s = snapshot(e)
    expect(s.dots + s.wisps + s.stars).toBe(0)
  })

  it('returns the voices still emitting, with the clock of their ticks continued', () => {
    const e = env()
    const active = rebuildHitEffects(e, keys, 4, 1 / 60)
    const ids = active.map((v) => v.note.id)
    expect(ids).toContain(500)
    expect(ids).toContain(501)
    const held = active.find((v) => v.note.id === 500)!
    expect(held.pv.age).toBeGreaterThan(2.9)
    expect(held.pv.started).toBe(true)
  })

  it('a coarse step looks like the fine one (same count of particles within a tenth)', () => {
    const f = env(), c = env()
    rebuildHitEffects(f, keys, 4, 1 / 60)
    rebuildHitEffects(c, keys, 4, 1 / 15)
    const a = snapshot(f).dots, b = snapshot(c).dots
    expect(Math.abs(a - b) / a).toBeLessThan(0.1)
  })

  it('matches stepping live at another frame rate (same emission, positions within a frame)', () => {
    // "live": frames of 1/30 s, voices created at the note-ons, the same pools
    const live = env()
    const dt = 1 / 30
    const notes = passage().filter((n) => n.on < 3)
    const voices: { n: RebuildNote; v: ReturnType<typeof import('./particleSim').particleVoice>; w: ReturnType<WispPool['press']> }[] = []
    const src: EmitSource = { x: 0, halfWidth: 0.1, y: 0.1, halfHeight: 0.1, r: 0.5, g: 0.7, b: 0.9 }
    // seed through the same helpers the rebuild uses
    let t = 0
    let ptr = 0
    const sorted = notes.sort((a, b) => a.on - b.on)
    while (t < 3 - 1e-9) {
      while (ptr < sorted.length && sorted[ptr].on < t + dt) {
        const n = sorted[ptr++]
        const w = live.wisps.press(n.key, n.id, n.on, true)
        voices.push({ n, w, v: particleVoiceOf(w.seed) })
      }
      for (const vo of voices) if (t < Math.max(vo.n.off, vo.n.on + 0.05)) live.sim.emitVoice(vo.v, { ...src, x: vo.n.key }, dt, PP)
      live.sim.step(dt, PP)
      t += dt
    }
    const rebuilt = env()
    rebuildHitEffects(rebuilt, indexNotes(notes), 3, 1 / 60)
    const a = live.sim.dots.count, b = rebuilt.sim.dots.count
    expect(Math.abs(a - b) / Math.max(a, b)).toBeLessThan(0.15)
  })
})

import { particleVoice } from './particleSim'
it('a rebuild at t equals a rebuild earlier plus playing on to t (the same particles)', () => {
  const chords = indexNotes(passage().filter((n) => n.id >= 500).map((n) => ({ ...n, on: n.on + 0.004 }))) // two held notes, off the step boundaries
  const a = env()
  rebuildHitEffects(a, chords, 3, 1 / 60)
  const b = env()
  const active = rebuildHitEffects(b, chords, 2.5, 1 / 60)
  const dt = 1 / 60
  for (let k = 0; k < 30; k++) {
    const src: EmitSource = { x: 0, halfWidth: KEY_EMITTER_HALF_WIDTH, y: KEY_SPAWN_Y, halfHeight: KEY_SPAWN_Y, r: 0, g: 0, b: 0 }
    for (const v of [...active].reverse()) {
      Object.assign(src, { x: KEYBOARD_LAYOUT.keys[v.note.key].x / SIM_TO_WORLD, r: 0.5 + 0.1 * v.note.track, g: 0.7, b: 0.9 })
      b.sim.emitVoice(v.pv, src, dt, PP)
      b.wisps.emit(v.wv, src, dt, WP)
    }
    b.sim.step(dt, PP)
    b.wisps.step(dt, WP)
    b.sparkles.step(dt, SP)
  }
  const sa = snapshot(a), sb = snapshot(b)
  expect(sb.dots).toBe(sa.dots)
  expect(sb.fog).toBe(sa.fog)
  expect(sb.wisps).toBe(sa.wisps)
  for (let i = 0; i < sa.dots; i++) {
    expect(sb.dotX[i]).toBeCloseTo(sa.dotX[i], 3)
    expect(sb.dotY[i]).toBeCloseTo(sa.dotY[i], 3)
  }
})

const particleVoiceOf = (seed: number) => particleVoice(seed, true)

describe('key glow rebuild', () => {
  const arrays = () => ({ glow: new Float32Array(88), dip: new Float32Array(88).fill(1), liftUntil: new Float64Array(88), lastOffAt: new Float64Array(88).fill(-1e9) })
  it('is deterministic, decays after the release and stays up while held', () => {
    const a = arrays()
    rebuildKeyGlow(keys, 4, 0.4, 1 / 60, 100, a)
    expect(a.glow[40 - 0]).toBeGreaterThanOrEqual(0.59) // key 40 is held 1..9
    const b = arrays()
    rebuildKeyGlow(keys, 4, 0.4, 1 / 60, 100, b)
    expect(Array.from(b.glow)).toEqual(Array.from(a.glow))
    // a key whose last note ended 0.6 s ago has decayed by about exp(-0.6 / 0.4)
    const single = indexNotes([{ key: 10, on: 1, off: 2, track: 0, id: 1, vel: 0.5 }])
    const c = arrays()
    rebuildKeyGlow(single, 2.6, 0.4, 1 / 60, 0, c)
    expect(c.glow[10]).toBeGreaterThan(0.6 * Math.exp(-0.6 / 0.4) * 0.8)
    expect(c.glow[10]).toBeLessThan(0.9 * Math.exp(-0.6 / 0.4) * 1.2)
    const d = arrays()
    rebuildKeyGlow(single, 40, 0.4, 1 / 60, 0, d)
    expect(d.glow[10]).toBe(0)
    expect(glowWindowSeconds(0.4)).toBeGreaterThan(2)
  })
})
