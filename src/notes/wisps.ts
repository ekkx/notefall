// Wisps: short glowing streaks that shoot up from held keys. Each wisp is a
// point launched in a fan, braking and stalling over its life while a smooth
// 3D noise bends its path; the points it passes are kept as a trail and
// drawn as a ribbon (the whole ribbon takes the wisp's current width and
// alpha). Stars are a separate layer (`sparkles.ts`).
//
// Same sim units as `particleSim.ts` (keyboard = SIM_KEYBOARD_WIDTH,
// y = 0 at the hit line). The motion is stepped in fixed substeps, so paths
// are the same at any frame rate (the export's fps included).
//
// Nothing uses `Math.random`. Each press is a `WispVoice` seeded from the key and
// the song note's id; while it is held it flips one coin per `TICK` of held time
// (not per frame), and a wisp's launch values come from (press, tick, index). The
// sway field of a song note's wisps runs on the song's time, so a replay or an
// export draws the same wisps. React- and three-free: the component copies the
// `fill*` outputs into its buffers.

import { SIM_KEYBOARD_WIDTH } from './particleSim'
import { LIVE_ID, mix, next } from './seeded'

const MAX_WISPS = 768
/** Trail points kept per wisp (the oldest drop first when a very long trail fills the ring). */
const MAX_POINTS = 96

// Emission: wisps per held key per second at count 1 (7 / 4 × 0.75 × 1.1), and the factor on the first tick of a press
// (it multiplies the chance, not the count).
const WISP_RATE = 1.44375
const PRESS_BURST = 6
const TICK = 1 / 60 // s of held time per coin flip
/** Longest stretch of ticks one frame catches up on (a frame is clamped to 0.05 s). */
const MAX_TICKS = 6
/** Voices of deleted notes (no key of their own) are counted from here. */
const DEATH_KEY = 128
/** Spawn height: just under the hit line, so a wisp's head appears out of it. */
const SPAWN_Y = -0.1
const KEY_SLOT = SIM_KEYBOARD_WIDTH / 88
/** Extra sideways scatter of the spawn point around the key (± this). */
const SPAWN_SCATTER = 0.12

// Launch: r1 ∈ [1, 4.25]; the sideways share grows with r1, so the fan has a
// constant angle (faster = wider).
const SPEED_BASE = 1.277576 // at speed 1 (1.597 × 0.8)
const LIFETIME = 1.1988 // seconds at life 1 (1.08 × 1.11)
/** Trail duration as a share of the lifetime at length 1. */
const TRAIL_SHARE = 0.36
/** Ribbon width at width 1 (sim units, before the curves): 0.75 × 1.15 × 0.135. */
const WIDTH = 0.1164375
/** Shortest distance between trail points. */
const MIN_SPACING = 0.01
/** Shortest time between trail points (a trail point per 1/60 s, like a 60 fps frame loop). */
const MIN_POINT_DT = 1 / 60 - 1e-4
const SUBSTEP = 1 / 120

// Sway: velocity added from a 3D noise (frequency, scroll along z, strength
// at sway 1 = 1.05 × 2.15).
const NOISE_FREQ = 0.35
const NOISE_SCROLL = -0.1 // z per second
const NOISE_STRENGTH = 2.2575

type Key = readonly [number, number, number, number] // time, value, in tangent, out tangent

/** Unity-style hermite curve; clamped outside the keys. */
function evalCurve(keys: readonly Key[], t: number): number {
  const first = keys[0]
  const last = keys[keys.length - 1]
  if (t <= first[0]) return first[1]
  if (t >= last[0]) return last[1]
  let i = 1
  while (keys[i][0] < t) i++
  const a = keys[i - 1]
  const b = keys[i]
  const dt = b[0] - a[0]
  const u = (t - a[0]) / dt
  const u2 = u * u
  const u3 = u2 * u
  return (
    (2 * u3 - 3 * u2 + 1) * a[1] +
    (u3 - 2 * u2 + u) * dt * a[3] +
    (-2 * u3 + 3 * u2) * b[1] +
    (u3 - u2) * dt * b[2]
  )
}

function evalLinear(keys: readonly (readonly [number, number])[], t: number): number {
  if (t <= keys[0][0]) return keys[0][1]
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) {
      const a = keys[i - 1]
      const b = keys[i]
      return a[1] + ((b[1] - a[1]) * (t - a[0])) / (b[0] - a[0])
    }
  }
  return keys[keys.length - 1][1]
}

// Speed multiplier over the life (the head brakes and stalls), size over the
// life, width over the trail (head → tail, ×1.6), alpha over the life and
// over the trail.
const SPEED_CURVE: readonly Key[] = [
  [0, 1, 0, 0],
  [0.576, 0.9559, -0.569, -0.569],
  [0.7113, -0.0536, -1.611, -1.611],
]
const SIZE_CURVE: readonly Key[] = [
  [0.0028, 0, 0, 0],
  [0.1907, 0.7508, 1.408, 1.408],
  [0.3548, 0.992, 0.27, 0.27],
  [0.4854, 0.9587, -0.038, -0.038],
  [0.819, 0.9155, -0.425, -0.425],
  [0.9175, 0.8989, 0.001, 0.001],
  [1, 0.8869, 0.026, 0.026],
]
const TRAIL_WIDTH_CURVE: readonly Key[] = [
  [0, 0.4705, 0, 0],
  [0.2312, 0.4729, 0, 0],
  [0.4063, 0.5533, 1.375, 1.375],
  [0.4505, 0.9375, 2.915, 2.915],
  [0.5062, 0.9994, -0.024, -0.024],
  [0.5657, 0.9286, -3.02, -3.02],
  [0.614, 0.559, -0.981, -0.981],
  [0.7979, 0.4821, -0.089, -0.089],
  [0.9938, 0.4691, 0, 0],
]
const TRAIL_WIDTH_GAIN = 1.6
const LIFE_ALPHA: readonly (readonly [number, number])[] = [
  [0, 0],
  [0.2294, 1],
  [0.797, 0.941],
  [1, 0],
]
const TRAIL_ALPHA: readonly (readonly [number, number])[] = [
  [0, 0.118],
  [0.1353, 0.922],
  [0.4, 1],
  [0.6, 1],
  [0.8765, 0.922],
  [1, 0.118],
]

// Smooth 3D gradient noise, two octaves (×1.6 frequency, ×0.4 amplitude).
function hash3(x: number, y: number, z: number, s: number) {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647 + s * 1274126177) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295
}
function grad(ix: number, iy: number, iz: number, s: number, fx: number, fy: number, fz: number) {
  const a = hash3(ix, iy, iz, s) * Math.PI * 2
  const b = hash3(ix, iy, iz, s + 17) * 2 - 1
  const r = Math.sqrt(1 - b * b)
  return r * Math.cos(a) * fx + r * Math.sin(a) * fy + b * fz
}
function noise3(x: number, y: number, z: number, s: number) {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const iz = Math.floor(z)
  const fx = x - ix
  const fy = y - iy
  const fz = z - iz
  const u = fx * fx * (3 - 2 * fx)
  const v = fy * fy * (3 - 2 * fy)
  const w = fz * fz * (3 - 2 * fz)
  let acc = 0
  for (let c = 0; c < 2; c++)
    for (let b = 0; b < 2; b++)
      for (let a = 0; a < 2; a++) {
        const g = grad(ix + a, iy + b, iz + c, s, fx - a, fy - b, fz - c)
        acc += g * (a ? u : 1 - u) * (b ? v : 1 - v) * (c ? w : 1 - w)
      }
  return acc * 1.6
}
function fbm(x: number, y: number, z: number, s: number) {
  return (noise3(x, y, z, s) + 0.4 * noise3(x * 1.6, y * 1.6, z * 1.6, s + 101)) / 1.4
}

export type WispParams = {
  count: number
  speed: number
  life: number
  length: number
  width: number
  wobble: number
}

/** Seconds a wisp (its trail goes with it) lives for these params: the window a rebuild after a seek has to cover. */
export function wispLifeSeconds(p: WispParams): number {
  return Math.max(0.05, LIFETIME * p.life)
}

export type WispSource = { x: number; halfWidth: number; y: number; halfHeight: number; r: number; g: number; b: number }

/** One press (or one deleted note) emitting wisps. */
export type WispVoice = {
  seed: number
  /** Held time (s) and the next tick to flip. */
  age: number
  tick: number
  started: boolean
  /** Song time of the press, or null (played live: the sway field runs on the pool's clock). */
  songTime: number | null
}

/** Pitch colour → the brightened colour a wisp is drawn in (V up, S eased). */
export function brighten(r: number, g: number, b: number, out: number[]) {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d > 0) {
    if (max === r) h = ((g - b) / d + 6) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
  }
  let s = max > 0 ? d / max : 0
  let v = max
  if (v >= 1) {
    if (s > 0.5) s /= 1.16
  } else {
    const v2 = v * 1.4
    if (v2 <= 1) v = v2
    else {
      const vo = v
      v = 1
      if (s > 0.5) s /= 1 + (0.4 * (v2 - 1)) / vo
    }
  }
  const c = v * s
  const x = c * (1 - Math.abs((h % 2) - 1))
  const m = v - c
  const k = Math.floor(h) % 6
  const rgb = k === 0 ? [c, x, 0] : k === 1 ? [x, c, 0] : k === 2 ? [0, c, x] : k === 3 ? [0, x, c] : k === 4 ? [x, 0, c] : [c, 0, x]
  out[0] = rgb[0] + m
  out[1] = rgb[1] + m
  out[2] = rgb[2] + m
}

export class WispPool {
  readonly capacity = MAX_WISPS
  readonly maxPoints = MAX_POINTS
  /** Live slots (unordered: additive drawing doesn't care). */
  private readonly live = new Int32Array(MAX_WISPS)
  private liveCount = 0
  private readonly free = new Int32Array(MAX_WISPS)
  private freeCount = MAX_WISPS

  private readonly x = new Float32Array(MAX_WISPS)
  private readonly y = new Float32Array(MAX_WISPS)
  private readonly z = new Float32Array(MAX_WISPS) // only the noise reads it
  private readonly vx = new Float32Array(MAX_WISPS)
  private readonly vy = new Float32Array(MAX_WISPS)
  private readonly vz = new Float32Array(MAX_WISPS)
  private readonly age = new Float32Array(MAX_WISPS)
  private readonly noiseT0 = new Float64Array(MAX_WISPS) // the sway field's time at birth
  private readonly pressCount = new Int32Array(129) // presses without a note id, per key; deleted notes last
  private readonly rng = new Int32Array(1)
  private readonly lifeS = new Float32Array(MAX_WISPS)
  private readonly trailS = new Float32Array(MAX_WISPS)
  private readonly r = new Float32Array(MAX_WISPS)
  private readonly g = new Float32Array(MAX_WISPS)
  private readonly b = new Float32Array(MAX_WISPS)
  // Trail, a ring per wisp: oldest at `tail`, `points` in a row; the newest is the head.
  private readonly px = new Float32Array(MAX_WISPS * MAX_POINTS)
  private readonly py = new Float32Array(MAX_WISPS * MAX_POINTS)
  private readonly pt = new Float64Array(MAX_WISPS * MAX_POINTS) // pool time the point was laid / last moved
  private readonly tail = new Int32Array(MAX_WISPS)
  private readonly points = new Int32Array(MAX_WISPS)
  private readonly laid = new Float64Array(MAX_WISPS) // time the newest point was laid

  /** 1 = frozen by a pause (not stepped, still drawn). */
  private readonly stilled = new Uint8Array(MAX_WISPS)
  private stilledCount = 0
  private stillAt = 0
  private readonly tint = [0, 0, 0]
  /** Lines launched since `clear()` (measurement). */
  spawned = 0
  private carry = 0
  /** Seconds simulated since the last `clear()`: the trails' clock, and the sway field's for live notes. */
  time = 0

  constructor() {
    for (let i = 0; i < MAX_WISPS; i++) this.free[i] = MAX_WISPS - 1 - i
  }

  get count() {
    return this.liveCount
  }

  /** Wisps that are moving (not frozen by a pause). */
  get moving() {
    return this.liveCount - this.stilledCount
  }

  /** A pause: every wisp on screen stands still (trail included); wisps launched from now on move normally. */
  freeze() {
    for (let k = 0; k < this.liveCount; k++) this.stilled[this.live[k]] = 1
    this.stilledCount = this.liveCount
    this.stillAt = this.time
  }

  /** Resume: the frozen wisps go on from where they stood (their trail points' clock is moved by the pause). */
  thaw() {
    const delta = this.time - this.stillAt
    for (let k = 0; k < this.liveCount; k++) {
      const i = this.live[k]
      if (!this.stilled[i]) continue
      this.stilled[i] = 0
      const o = i * MAX_POINTS
      for (let q = 0; q < this.points[i]; q++) this.pt[o + ((this.tail[i] + q) % MAX_POINTS)] += delta
      this.laid[i] += delta
    }
    this.stilledCount = 0
  }

  clear() {
    for (let k = 0; k < this.liveCount; k++) this.free[this.freeCount++] = this.live[k]
    this.stilled.fill(0)
    this.stilledCount = 0
    this.liveCount = 0
    this.carry = 0
    this.time = 0
    this.pressCount.fill(0)
  }

  /**
   * A voice for a press of `key` (null = a deleted note's puff). `noteId` is the song note's id, -1 when
   * played live. `burst` false = a key found already held, without the press's extra chance.
   */
  press(key: number | null, noteId: number, songTime: number, burst = true): WispVoice {
    const k = key ?? DEATH_KEY
    const live = noteId < 0
    const seed = mix(mix(k, live ? LIVE_ID + this.pressCount[k]++ : noteId), 4)
    return { seed, age: 0, tick: burst ? 0 : 1, started: false, songTime: live ? null : songTime }
  }

  /**
   * Emission of one voice over a frame of `dt` seconds. Call it every frame the voice is held, with `p`
   * null while wisps are off (the ticks pass without launching).
   */
  emit(voice: WispVoice, src: WispSource, dt: number, p: WispParams | null) {
    if (voice.started) voice.age += Math.max(0, dt)
    voice.started = true
    const due = Math.floor(voice.age / TICK + 1e-4)
    if (due - voice.tick >= MAX_TICKS) voice.tick = due - MAX_TICKS + 1
    if (p) brighten(src.r, src.g, src.b, this.tint)
    for (; voice.tick <= due; voice.tick++) {
      if (p) this.flip(voice, src, p)
    }
  }

  private flip(voice: WispVoice, src: WispSource, p: WispParams) {
    let n = WISP_RATE * p.count * TICK * (voice.tick === 0 ? PRESS_BURST : 1)
    if (n <= 0) return
    const seed = mix(voice.seed, voice.tick)
    this.rng[0] = seed
    // Under one: a coin flip for a single wisp; else the count rounded up.
    n = n < 1 ? (next(this.rng, 0) <= n ? 1 : 0) : Math.ceil(n)
    for (let k = 0; k < n; k++) {
      this.rng[0] = mix(seed, k + 1)
      const noiseT0 = voice.songTime === null ? this.time : voice.songTime + voice.tick * TICK
      this.spawn(src, p, noiseT0)
    }
  }

  private spawn(src: WispSource, p: WispParams, noiseT0: number) {
    if (this.freeCount === 0) return
    const i = this.free[--this.freeCount]
    this.spawned++
    this.live[this.liveCount++] = i
    this.stilled[i] = 0
    // A key emits from its slot; a death emitter covers a note: anywhere over it.
    const area = src.halfHeight > 0.5
    const r = () => next(this.rng, 0)
    this.noiseT0[i] = noiseT0
    this.x[i] = area
      ? src.x + src.halfWidth * (r() * 2 - 1)
      : src.x + KEY_SLOT * (r() - 0.5) + SPAWN_SCATTER * (r() * 2 - 1)
    this.y[i] = area ? src.y + src.halfHeight * (r() * 2 - 1) : SPAWN_Y
    this.z[i] = 0
    const sp = SPEED_BASE * p.speed
    const r1 = 1 + r() * 3.25
    this.vx[i] = (r1 / 4.25) * sp * (r() * 4.5 - 2.25)
    this.vy[i] = r1 * sp * 1.15
    this.vz[i] = sp * (r() - 0.5)
    this.age[i] = 0
    this.lifeS[i] = Math.max(0.05, LIFETIME * p.life)
    this.trailS[i] = this.lifeS[i] * TRAIL_SHARE * p.length
    this.r[i] = this.tint[0]
    this.g[i] = this.tint[1]
    this.b[i] = this.tint[2]
    this.tail[i] = 0
    this.points[i] = 0
    this.laid[i] = -1
  }

  /** Advance everything by `dt` seconds, in fixed substeps. */
  step(dt: number, p: WispParams) {
    if (dt <= 0 || this.liveCount === 0) {
      this.carry = 0
      return
    }
    this.carry += dt
    while (this.carry >= SUBSTEP) {
      this.substep(SUBSTEP, p)
      this.carry -= SUBSTEP
    }
  }

  private substep(dt: number, p: WispParams) {
    const now = this.time
    const strength = NOISE_STRENGTH * p.wobble
    for (let n = 0; n < this.liveCount; n++) {
      const i = this.live[n]
      if (this.stilled[i]) continue
      const life = this.lifeS[i]
      const u = this.age[i] / life
      const sm = evalCurve(SPEED_CURVE, u)
      let nx = 0
      let ny = 0
      let nz = 0
      if (strength > 0) {
        const fx = this.x[i] * NOISE_FREQ
        const fy = this.y[i] * NOISE_FREQ
        const fz = this.z[i] * NOISE_FREQ + NOISE_SCROLL * (this.noiseT0[i] + this.age[i])
        nx = fbm(fx, fy, fz, 0) * strength
        ny = fbm(fx, fy, fz, 1) * strength
        nz = fbm(fx, fy, fz, 2) * strength
      }
      this.x[i] += (this.vx[i] * sm + nx) * dt
      this.y[i] += (this.vy[i] * sm + ny) * dt
      this.z[i] += (this.vz[i] * sm + nz) * dt
      const a = (this.age[i] += dt)
      this.layPoint(i, now)
      // The trail goes with the wisp: its alpha is zero from here on.
      if (a >= life) {
        this.free[this.freeCount++] = i
        this.live[n--] = this.live[--this.liveCount]
        continue
      }
      // Points older than the trail duration expire (the head is never older).
      const o = i * MAX_POINTS
      const limit = now - this.trailS[i]
      while (this.points[i] > 1 && this.pt[o + this.tail[i]] < limit) {
        this.tail[i] = (this.tail[i] + 1) % MAX_POINTS
        this.points[i]--
      }
    }
    this.time += dt
  }

  /**
   * A new trail point once the head is MIN_SPACING from the newest point and
   * MIN_POINT_DT after it was laid; until then the newest point follows the head.
   */
  private layPoint(i: number, now: number) {
    const o = i * MAX_POINTS
    const cnt = this.points[i]
    const x = this.x[i]
    const y = this.y[i]
    if (cnt > 0) {
      const h = o + ((this.tail[i] + cnt - 1) % MAX_POINTS)
      if (Math.hypot(x - this.px[h], y - this.py[h]) < MIN_SPACING || now - this.laid[i] < MIN_POINT_DT) {
        this.px[h] = x
        this.py[h] = y
        this.pt[h] = now
        return
      }
    }
    const slot = o + ((this.tail[i] + cnt) % MAX_POINTS)
    if (cnt === MAX_POINTS) this.tail[i] = (this.tail[i] + 1) % MAX_POINTS
    else this.points[i]++
    this.px[slot] = x
    this.py[slot] = y
    this.pt[slot] = now
    this.laid[i] = now
  }

  /**
   * Write every wisp's ribbon: two vertices per trail point (`pos` xy in sim
   * units, `uv` = (along the trail 0 = head .. 1 = tail by arc length, across
   * −1..1), `color` = rgb + alpha) and the triangle indices. Returns the
   * index count.
   *
   * The whole ribbon takes the wisp's CURRENT size and alpha (curves over its
   * age); only the width and alpha curves over the trail's length vary along it.
   */
  fillRibbons(p: WispParams, pos: Float32Array, uv: Float32Array, color: Float32Array, index: Uint32Array): number {
    let v = 0
    let ix = 0
    const maxVerts = pos.length / 2
    for (let n = 0; n < this.liveCount; n++) {
      const i = this.live[n]
      const cnt = this.points[i]
      if (cnt < 2 || v + cnt * 2 > maxVerts) continue
      const u = Math.min(1, this.age[i] / this.lifeS[i])
      const alpha = evalLinear(LIFE_ALPHA, u)
      if (alpha <= 0) continue
      const size = WIDTH * p.width * evalCurve(SIZE_CURVE, u)
      const o = i * MAX_POINTS
      const tail = this.tail[i]
      // Point k of the trail, 0 = oldest.
      const at = (k: number) => o + ((tail + k) % MAX_POINTS)
      let total = 0
      for (let k = 1; k < cnt; k++) {
        const a = at(k - 1)
        const b = at(k)
        total += Math.hypot(this.px[b] - this.px[a], this.py[b] - this.py[a])
      }
      const first = v
      let acc = 0
      for (let k = cnt - 1; k >= 0; k--) {
        const q = at(k)
        if (k < cnt - 1) {
          const nq = at(k + 1)
          acc += Math.hypot(this.px[nq] - this.px[q], this.py[nq] - this.py[q])
        }
        const t = total > 0 ? acc / total : 0
        const a = at(Math.max(0, k - 1))
        const b = at(Math.min(cnt - 1, k + 1))
        let dx = this.px[b] - this.px[a]
        let dy = this.py[b] - this.py[a]
        const len = Math.hypot(dx, dy) || 1
        dx /= len
        dy /= len
        const half = 0.5 * size * evalCurve(TRAIL_WIDTH_CURVE, t) * TRAIL_WIDTH_GAIN
        const ca = alpha * evalLinear(TRAIL_ALPHA, t)
        const x = this.px[q]
        const y = this.py[q]
        for (let side = -1; side <= 1; side += 2) {
          pos[v * 2] = x - dy * half * side
          pos[v * 2 + 1] = y + dx * half * side
          uv[v * 2] = t
          uv[v * 2 + 1] = side
          color[v * 4] = this.r[i]
          color[v * 4 + 1] = this.g[i]
          color[v * 4 + 2] = this.b[i]
          color[v * 4 + 3] = ca
          v++
        }
      }
      for (let k = 0; k + 1 < cnt; k++) {
        const a0 = first + k * 2
        index[ix++] = a0
        index[ix++] = a0 + 1
        index[ix++] = a0 + 2
        index[ix++] = a0 + 1
        index[ix++] = a0 + 3
        index[ix++] = a0 + 2
      }
    }
    return ix
  }
}
