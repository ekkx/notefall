// Hit particles, wisps and stars keep history: what is on screen at time t depends on the notes played in the seconds before.
// After the playhead jumps (seek, scrub, loop) `rebuildHitEffects` throws the pools away and plays the song's notes from
// t - W to t into them at a fixed step (W = how long the longest-lived effect can still be visible), so the frame at t looks
// like playback would have looked. Pure (no React, no rendering): the pools, their params and the notes come in as arguments.
import { KEYBOARD_LAYOUT, MIDI_MIN } from '../keyboard/layout'
import {
  KEY_EMITTER_HALF_WIDTH,
  KEY_SPAWN_Y,
  SIM_TO_WORLD,
  particleLifeSeconds,
  particleVoice,
  type EmitSource,
  type ParticleParams,
  type ParticleSim,
  type ParticleVoice,
} from './particleSim'
import { starWindowSeconds, type SparkleParams, type SparkleSet } from './sparkles'
import { wispLifeSeconds, type WispParams, type WispPool, type WispVoice } from './wisps'

/** A song note on the timeline clock; `key` 0 = A0. */
export type RebuildNote = { key: number; on: number; off: number; track: number; id: number; /** 0..1 */ vel: number }

/** Notes per key (88), in time order. */
export type KeyNotes = RebuildNote[][]

export function indexNotes(notes: readonly RebuildNote[]): KeyNotes {
  const per: KeyNotes = Array.from({ length: 88 }, () => [])
  for (const n of notes) if (n.key >= 0 && n.key < 88) per[n.key].push(n)
  for (const l of per) l.sort((a, b) => a.on - b.on)
  return per
}

export type RebuildEnv = {
  sim: ParticleSim
  wisps: WispPool
  sparkles: SparkleSet
  params: ParticleParams
  /** null = wisps off */
  wispParams: WispParams | null
  sparkleParams: SparkleParams
  starsOn: boolean
  /** Hit particles are on at all (else only a clear). */
  particlesOn: boolean
  /** Seconds a key keeps emitting after a note-on at least (staccato notes), per key. */
  minEmit: (key: number) => number
  /** Writes the note's colour into `src`. */
  colour: (n: RebuildNote, src: EmitSource) => void
}

/** A voice still emitting at the rebuilt time: the live loop carries on with it. */
export type ActiveVoice = { note: RebuildNote; pv: ParticleVoice; wv: WispVoice; end: number }

type Voice = ActiveVoice & { src: EmitSource }

/**
 * Rebuilds the pools for time `t` (timeline seconds) with steps of about `step` seconds. Returns the voices still
 * emitting at `t`. Deterministic: the same notes, params and `t` give the same pools.
 */
export function rebuildHitEffects(env: RebuildEnv, keys: KeyNotes, t: number, step: number): ActiveVoice[] {
  const { sim, wisps, sparkles } = env
  sim.clear()
  wisps.clear()
  sparkles.clear()
  if (!env.particlesOn) return []
  const lifeDots = particleLifeSeconds(env.params)
  const lifeWisps = env.wispParams ? wispLifeSeconds(env.wispParams) : 0
  const lifeStars = env.starsOn ? starWindowSeconds(env.sparkleParams) : 0
  const W = Math.max(lifeDots, lifeWisps, lifeStars)
  const n = Math.max(1, Math.ceil(W / step - 1e-6))
  const h = W / n
  const s0 = t - W
  sim.time = s0

  // Notes that can still matter: they start before t and their emission ends after the start of the window.
  const cand: RebuildNote[] = []
  for (let k = 0; k < keys.length; k++) {
    const list = keys[k]
    for (let i = list.length - 1; i >= 0; i--) {
      const nt = list[i]
      if (nt.on >= t) continue
      if (Math.max(nt.off, nt.on + env.minEmit(k)) < s0) break // same-key notes do not overlap: everything before ends earlier
      cand.push(nt)
    }
  }
  cand.sort((a, b) => a.on - b.on || a.key - b.key)

  let ptr = 0
  const active: Voice[] = []
  const burstOf = (nt: RebuildNote, a: number) => nt.on >= a
  for (let s = 0; s < n; s++) {
    const a = s0 + s * h
    const b = s === n - 1 ? t : a + h
    while (ptr < cand.length && cand[ptr].on < b) {
      const nt = cand[ptr++]
      const burst = burstOf(nt, a)
      const wv = wisps.press(nt.key, nt.id, nt.on, burst)
      const pv = particleVoice(wv.seed, burst)
      if (!burst) {
        // A note that was already sounding at the start of the window: continue its tick counters from there.
        const age = a - nt.on
        pv.age = wv.age = age
        pv.tick = Math.floor(age / (1 / 60) + 1e-4)
        wv.tick = Math.floor(age / (1 / 60)) + 1
        pv.started = wv.started = true
      }
      const src: EmitSource = {
        x: KEYBOARD_LAYOUT.keys[nt.key].x / SIM_TO_WORLD,
        halfWidth: KEY_EMITTER_HALF_WIDTH,
        y: KEY_SPAWN_Y,
        halfHeight: KEY_SPAWN_Y,
        r: 0,
        g: 0,
        b: 0,
      }
      env.colour(nt, src)
      if (env.starsOn && nt.on >= t - lifeStars) env.sparkles.noteOn(src, env.sparkleParams, nt.key, nt.id)
      active.push({ note: nt, pv, wv, end: Math.max(nt.off, nt.on + env.minEmit(nt.key)), src })
    }
    for (let v = active.length - 1; v >= 0; v--) {
      const vo = active[v]
      if (vo.end <= a) {
        active.splice(v, 1)
        continue
      }
      sim.emitVoice(vo.pv, vo.src, h, env.params, b >= t - lifeDots)
      wisps.emit(vo.wv, vo.src, h, env.wispParams && b >= t - lifeWisps ? env.wispParams : null)
    }
    sim.step(h, env.params)
    if (env.wispParams) wisps.step(h, env.wispParams)
    sparkles.step(h, env.sparkleParams)
  }
  return active.filter((v) => v.end > t).map(({ note, pv, wv, end }) => ({ note, pv, wv, end }))
}

/** `RebuildNote`s from the notes the app maps onto the timeline clock (`mapSongNotes`). */
export function toRebuildNotes(mapped: readonly { note: { id?: number; track?: number; velocity?: number }; hn: { midi: number; on: number; off: number } }[]): RebuildNote[] {
  const out: RebuildNote[] = []
  for (const e of mapped) {
    const key = e.hn.midi - MIDI_MIN
    if (key < 0 || key >= 88) continue
    out.push({ key, on: e.hn.on, off: e.hn.off, track: e.note.track ?? -1, id: e.note.id ?? -1, vel: e.note.velocity ?? 0.75 })
  }
  return out
}
