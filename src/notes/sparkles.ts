// Stars: single bright movers, launched by a share of note-ons a moment
// after the note (0 .. 0.4 s). They climb mostly upward on a wandering heading
// (a launch angle that settles, plus a few smooth, overlapping bends to either
// side, so the path has S-curves and the odd lateral reversal), speed up over
// the first stretch and then move by irregular pushes (a quick, smooth gathering of
// speed, a longer easing off into a drift) until they burn out or leave the top of
// the picture; some start out sideways,
// on a shallow slant, and curve into the climb. A star never heads downward, so once
// out it stays above the keys. Along its path a star sheds
// small grains (its trail "dust"): they are shed in a thin line on the path and
// fan out sideways as they age (a narrow line at the star, a cone further back), live a fraction of a second and
// mostly flash on and off while they do, so the trail reads as a sparkling
// streak behind the head. There is no dust anywhere else.
//
// Everything (speeds, distances, burnout heights, sizes) is in keyboard units, like
// the notes: a star moves identically relative to the keys whatever the picture's
// shape, window size or export resolution. The tuned numbers are written in `H_REF`
// (the 16:9 note-area height, 16.8 white keys) and scaled once. `SparkleParams.h`
// (the current note-area height) is only where a star is culled: the top of the
// picture. Same sim units as `particleSim.ts` (y = 0 at the hit line).
// The motion is stepped in fixed substeps (any frame rate, the export's fps
// included). Nothing uses `Math.random`: everything about a star (whether the
// note launches one, its delay, path, speed changes, lifetime, grains, haze) comes
// from the note's identity, so a replay or an export draws the same stars.
// React- and three-free: the component copies the `fill*` outputs into its buffers.

import { LIVE_ID, mix, next } from './seeded'
import { brighten } from './wisps'
import { SIM_KEYBOARD_WIDTH } from './particleSim'

const MAX_STARS = 96
const MAX_LAUNCHES = 128
const MAX_GRAINS = 16384
const MAX_HAZE = 4096
const SUBSTEP = 1 / 120

/**
 * Sizes and spreads (a star's quad, the grains, the haze, the trail's scatter and wander) are in white-key
 * widths of the keyboard, like the notes: a star keeps its size relative to the keys whatever the window's
 * shape. Speeds and heights are in keyboard units too, written below in H (the 16:9 note-area height,
 * about 16.8 white keys) so the values tuned at the default framing stay readable.
 */
const KEY_W = SIM_KEYBOARD_WIDTH / 52
/** The note-area height (sim units) at the default 16:9 framing: the unit "H" of the constants below. */
const H_REF = 16.8 * KEY_W

// ── Stars ───────────────────────────────────────────────────────────────
const STAR_DELAY_MAX = 0.4 // s after the note-on
const STAR_V0 = 0.29 // H/s at launch
const STAR_V1 = 0.47 // H/s once up to speed
const STAR_RAMP_H = 0.2 // height over which it speeds up from V0 to V1
// Heading wander, tuned so a typical path climbs ~2 s / ~300 px with: heading range 39°, |heading| 18° early and 8° late,
// peak turn rate ~90°/s, lateral direction changes ~0.5 per second (77 % of stars
// reverse at least once), lateral excursion ~1 key peak to peak, one wave per ~1 H.
// The heading is a function of the distance climbed (in "flight seconds": seconds of
// STAR_V1 flight) so the shape of the path does not change with the speed setting.
const WANDER_H0_SD = 0.36 // rad: launch heading sd (decays)
const WANDER_H0_TAU = 0.9 // flight seconds
const WANDER_PULSES = 7 // smooth bends per star
const WANDER_PULSE_AMP = 0.18 // rad (≈10°), × lognormal(sd WANDER_PULSE_SPREAD)
const WANDER_PULSE_SPREAD = 0.6
const WANDER_PULSE_WIDTH: readonly [number, number] = [0.4, 1.0] // flight seconds (raised-cosine half widths)
const WANDER_PULSE_AT: readonly [number, number] = [-0.2, 2.6]
const STAR_SIDE_SHARE_MAX = 1
const STAR_SIDE_HOLD: readonly [number, number] = [0.4, 0.9] // s of slanting flight
const STAR_SIDE_HEADING = 1.15 // rad from vertical (66 deg): mostly sideways, still rising
// The heading (launch slant plus wander) is left alone up to the knee and then eases toward the limit, short
// of level: with no downward part a star's height only ever grows, so it cannot dip under the keys.
const HEADING_KNEE = 1.0 // rad
const HEADING_LIMIT = 1.4 // rad (80 deg)
const STAR_TURN = 0.5 // s to curve into the climb
// Stars that burn out before the top (`starBurnout` = the share that does) get a lifetime of their own,
// whatever their speed does; the height they end at is the result, held between two bounds. Above 1 every
// star burns out, and earlier (lifetime and bounds divided by it). The lifetime is counted in seconds at
// STAR_LIFE_SPEED: the speed setting scales it, so the setting does not move the heights; a star's own
// speed (base factor, surges) does not touch it. Level flight before the climb is not counted.
const STAR_LIFE: readonly [number, number] = [1.8, 5.2] // s, log-uniform
const STAR_LIFE_SPEED = 0.55 // the speed setting the lifetimes are written for
const STAR_END_H: readonly [number, number] = [0.2, 1.2] // H: never ends below / above these
const STAR_END_H_MAX = 0.95 // H: and never above this, so a burning star does it inside the picture
// Fade-out durations: at burnout variation 0 every star fades over STAR_FADE; at the slider's top (2)
// they run (log-uniformly) from a quick snuff to a slow dimming. Some fades also flicker.
const STAR_FADE = 0.3
const STAR_FADE_LO = 0.1 // s, shortest at variation 2
const STAR_FADE_HI = 2.0 // s, longest at variation 2
// Speed: each star's base speed is drawn around the mean (`starSpeedSpread`). On top of it, events at
// irregular times each set a target (anywhere from a drift to a strong push) which then eases back toward a
// drift level, and the speed follows the target as a critically damped spring, so speed and acceleration are
// both continuous. Nothing alternates or repeats: intervals are long-tailed, targets, easing and the spring's
// stiffness are drawn per event, and every star is more or less eventful than the next.
// (`starSpeedChange` = how far the speed departs from steady, `starSpeedChangeRate` = how often.)
const LAUNCH_FACTOR = 1.2
const DRIFT_LEVEL: readonly [number, number] = [0.22, 0.75] // where a push eases off to (never a stop)
const PUSH_MAX = 2.25 // a target is DRIFT_LEVEL + (up to PUSH_MAX more) x u^1.5: mostly modest, now and then strong
const EASE_S: readonly [number, number] = [0.18, 0.75] // s, time constant of the easing off (log-uniform)
const SPRING: readonly [number, number] = [8, 16] // rad/s, how quickly the speed follows (log-uniform)
const GAP_MEDIAN_S = 0.42 // between events, log-normal: quick double pushes and long calm stretches
const GAP_SD = 0.85
const GAP_LIMITS: readonly [number, number] = [0.1, 2.8]
const LIVELY_SD = 0.45 // log-normal spread of how eventful a star is
const LIVELY_LIMITS: readonly [number, number] = [0.6, 2]
const STAR_SPREAD_SD = 0.35 // sd of the base speed's factor at spread 1
/** The last stretch before a burnout over which the twinkle gets stronger and quicker: of the lifetime
 *  (seconds at STAR_LIFE_SPEED) or, for a star heading into the upper bound, of height (H). */
const STAR_WARN_S = 0.75
const STAR_WARN_H = 0.2
const STAR_DAMP_PER = 8 // chance ÷ (1 + alive / this): a dense passage does not launch more
/** Quad size of a star at size 1 (white keys): the long rays' full extent. */
const STAR_QUAD_KEYS = 2.27

// ── Trail grains ────────────────────────────────────────────────────────
const TRAIL_SPACING: readonly [number, number] = [0.0026, 0.0055] // H of path per grain at amount 1 (≈ 0.8 grain per screen px at 720p)
const TRAIL_SCATTER = 0.168 // keys: sideways sd around the path where a grain is shed
// The trail is a cone: each grain also moves sideways at a speed proportional to the
// star's, so the grain cloud is a thin line right behind the star and widens with distance
// (sd ≈ 3.7 px + 0.077 × distance behind the star at the default lifetime).
const TRAIL_FAN = 0.06 // sideways sd of a grain's speed, as a share of the star's speed without its pushes
const TRAIL_ALONG = 0.1 // keys: scatter along the path
const TRAIL_LIFE: readonly [number, number] = [0.25, 0.7] // s
const TRAIL_DRIFT = 0.336 // keys/s sd of a grain's own wander at drift 1
/** Quad core diameter of a grain at size 1 (white keys). */
const TRAIL_SIZE_KEYS = 0.1135

// ── Haze: every other trail grain also carries one faint, wide fog puff (the hit particles'
// fog shader) that lives and fades with the grain's life, so the haze is exactly where the dust is,
// as dense as the dust is, and goes with it ──
const HAZE_SHARE = 0.5 // share of grains that carry a puff
const HAZE_SIZE: readonly [number, number] = [1.34, 2.35] // keys, quad size

export type SparkleParams = {
  /** The current note-area height (sim units): only where a star leaves the picture (it is culled there). */
  h: number
  /** Share of note-ons that launch a star (0 = none). */
  starChance: number
  starSpeed: number
  /** Share of stars that start out sideways. */
  starSideways: number
  /** Heading wander multiplier (1 = as measured, 0 = ruler-straight). */
  starWander: number
  /** Share of stars that burn out before the top (0 = none, 1 = all); above 1 all do, the end heights scaled down by it. */
  starBurnout: number
  /** Spread of the burn-out fade durations (0 = all the same). */
  starBurnoutVariation: number
  starSpeedSpread: number
  /** Strength of the pushes and drifts (0 = steady). */
  starSpeedChange: number
  /** How often they come. */
  starSpeedChangeRate: number
  /** Twinkle rate multiplier (the phase is integrated per star). */
  starTwinkleSpeed: number
  /** Haze strength (0 = grains carry no puff). */
  haze: number
  /** Trail grains: amount multiplier (0 = none), lifetime multiplier, wander multiplier. */
  trail: number
  trailLife: number
  trailDrift: number
}

/**
 * How far back a rebuild after a seek has to look for stars: the launch delay plus the longest flight (the burn-out
 * lifetimes are written for speed 0.55; a star that does not burn climbs about 2.5 picture heights of time), capped.
 */
export function starWindowSeconds(p: SparkleParams): number {
  const speed = Math.max(0.1, p.starSpeed)
  return Math.min(12, STAR_DELAY_MAX + (STAR_LIFE[1] * STAR_LIFE_SPEED) / speed + 1)
}

export type SparkleSource = { x: number; r: number; g: number; b: number }

const smooth = (t: number) => {
  const u = t <= 0 ? 0 : t >= 1 ? 1 : t
  return u * u * (3 - 2 * u)
}
const limitHeading = (a: number) => {
  const over = Math.abs(a) - HEADING_KNEE
  if (over <= 0) return a
  const room = HEADING_LIMIT - HEADING_KNEE
  return Math.sign(a) * (HEADING_KNEE + room * Math.tanh(over / room))
}
/** Smooth noise in [0, 1] with a new random value per unit of `x` (aperiodic, unlike a sine). */
const valueNoise = (x: number, seed: number) => {
  const i = Math.floor(x)
  const at = (n: number) => (mix(n, seed) >>> 0) / 4294967296
  const a = at(i)
  return a + (at(i + 1) - a) * smooth(x - i)
}
const between = (st: Int32Array, i: number, a: number, b: number) => a + (b - a) * next(st, i)
const gauss = (st: Int32Array, i: number) =>
  Math.sqrt(-2 * Math.log(1 - next(st, i))) * Math.cos(2 * Math.PI * next(st, i))
export class SparklePool {
  readonly starCapacity = MAX_STARS
  readonly grainCapacity = MAX_GRAINS
  readonly hazeCapacity = MAX_HAZE

  // Queued launches (a star starts a moment after its note-on).
  private launchCount = 0
  private readonly lDue = new Float64Array(MAX_LAUNCHES)
  private readonly lX = new Float32Array(MAX_LAUNCHES)
  private readonly lR = new Float32Array(MAX_LAUNCHES)
  private readonly lG = new Float32Array(MAX_LAUNCHES)
  private readonly lB = new Float32Array(MAX_LAUNCHES)
  private readonly lSeed = new Int32Array(MAX_LAUNCHES)
  private readonly liveNotes = new Int32Array(128) // note-ons without an id, per key
  private readonly scratch = new Int32Array(1)

  // Stars, swap-removed.
  private starCount = 0
  private readonly sx = new Float32Array(MAX_STARS) // path x (the sway is added on top)
  private readonly sy = new Float32Array(MAX_STARS)
  private readonly sage = new Float32Array(MAX_STARS)
  private readonly sh0 = new Float32Array(MAX_STARS) // heading at launch (rad, + = right)
  private readonly sh1 = new Float32Array(MAX_STARS) // heading once turned
  private readonly shold = new Float32Array(MAX_STARS)
  private readonly sdist = new Float32Array(MAX_STARS) // distance climbed, in flight seconds
  private readonly shead0 = new Float32Array(MAX_STARS) // launch heading offset (decays)
  private readonly spulse = new Float32Array(MAX_STARS * WANDER_PULSES * 3) // (centre, half width, amplitude) per bend
  private readonly sseed = new Float32Array(MAX_STARS)
  private readonly slife = new Float32Array(MAX_STARS) // lifetime left (s at STAR_LIFE_SPEED), Infinity = leaves the picture
  private readonly slow = new Float32Array(MAX_STARS) // height (H) bounds of its burnout
  private readonly shigh = new Float32Array(MAX_STARS)
  private readonly swarn = new Float32Array(MAX_STARS) // 0..1 how close it is to burning out
  private readonly stw = new Float32Array(MAX_STARS) // twinkle phase (s)
  private readonly sfadeDur = new Float32Array(MAX_STARS) // this star's fade-out duration (s)
  // Speed changes: the factor and its rate (a spring toward the target), the target and the drift level it
  // eases back to, this event's easing and stiffness, the time to the next event, how eventful the star is.
  private readonly sfac = new Float32Array(MAX_STARS)
  private readonly sfacRate = new Float32Array(MAX_STARS)
  private readonly starget = new Float32Array(MAX_STARS)
  private readonly sdrift = new Float32Array(MAX_STARS)
  private readonly sease = new Float32Array(MAX_STARS)
  private readonly sspring = new Float32Array(MAX_STARS)
  private readonly snext = new Float32Array(MAX_STARS)
  private readonly slively = new Float32Array(MAX_STARS)
  // The last substep's displacement: drawing carries it on by the time not yet simulated.
  private readonly sdx = new Float32Array(MAX_STARS)
  private readonly sdy = new Float32Array(MAX_STARS)
  // Streams of their own, so the trail settings never change how a star moves.
  private readonly srngSpeed = new Int32Array(MAX_STARS)
  private readonly srngTrail = new Int32Array(MAX_STARS)
  private readonly sbase = new Float32Array(MAX_STARS) // base speed factor
  private readonly sflick = new Float32Array(MAX_STARS) // 0..1 how much its fade flickers
  private readonly sfade = new Float32Array(MAX_STARS) // 0 = alive, then seconds since it started to vanish
  private readonly strail = new Float32Array(MAX_STARS) // path left until the next trail grain (H)
  private readonly sr = new Float32Array(MAX_STARS)
  private readonly sg = new Float32Array(MAX_STARS)
  private readonly sb = new Float32Array(MAX_STARS)

  // Trail grains, swap-removed.
  private grainCount = 0
  private readonly gx = new Float32Array(MAX_GRAINS)
  private readonly gy = new Float32Array(MAX_GRAINS)
  private readonly gvx = new Float32Array(MAX_GRAINS)
  private readonly gvy = new Float32Array(MAX_GRAINS)
  private readonly gage = new Float32Array(MAX_GRAINS)
  private readonly glife = new Float32Array(MAX_GRAINS)
  private readonly gseed = new Float32Array(MAX_GRAINS)
  private readonly gsize = new Float32Array(MAX_GRAINS) // relative to the grain size
  private readonly gbright = new Float32Array(MAX_GRAINS)
  private readonly gr = new Float32Array(MAX_GRAINS)
  private readonly gg = new Float32Array(MAX_GRAINS)
  private readonly gb = new Float32Array(MAX_GRAINS)

  private readonly ghaze = new Float32Array(MAX_GRAINS) // 0 = none, else the puff's size (H)
  private readonly tint = [0, 0, 0]
  private carry = 0
  /** Stars launched since `clear()` (measurement). */
  launched = 0
  /** Stars that burned out partway / left the top since `clear()` (measurement). */
  burnedOut = 0
  leftTop = 0
  /** The note-area height (sim units) of the last step (measurement). */
  lastH = 0
  /** Seconds simulated since the last `clear()`: the launch delays' clock. */
  time = 0

  get stars() {
    return this.starCount
  }
  get grains() {
    return this.grainCount
  }
  get idle() {
    return this.starCount + this.launchCount + this.grainCount === 0
  }

  clear() {
    this.launchCount = this.starCount = this.grainCount = 0
    this.carry = 0
    this.time = 0
    this.launched = 0
    this.burnedOut = 0
    this.leftTop = 0
    this.liveNotes.fill(0)
  }

  /**
   * A note started on `key` at sim x: maybe a star launches a moment later. `noteId` is the song note's id
   * (-1 = played live); with the key it decides everything about the star.
   */
  noteOn(src: SparkleSource, p: SparkleParams, key: number, noteId: number) {
    const seed = mix(key, noteId >= 0 ? noteId : LIVE_ID + this.liveNotes[key]++)
    if (p.starChance <= 0) return
    brighten(src.r, src.g, src.b, this.tint)
    const chance = p.starChance / (1 + this.starCount / STAR_DAMP_PER)
    const st = this.scratch
    st[0] = mix(seed, 0)
    if (next(st, 0) < chance && this.launchCount < MAX_LAUNCHES) {
      const k = this.launchCount++
      this.lDue[k] = this.time + next(st, 0) * STAR_DELAY_MAX
      this.lSeed[k] = seed
      this.lX[k] = src.x
      this.lR[k] = this.tint[0]
      this.lG[k] = this.tint[1]
      this.lB[k] = this.tint[2]
    }
  }

  /** Advance everything by `dt` seconds, in fixed substeps. */
  step(dt: number, p: SparkleParams) {
    if (this.idle) {
      this.carry = 0
      return
    }
    if (dt <= 0) return
    this.carry += dt
    while (this.carry >= SUBSTEP) {
      this.substep(SUBSTEP, p)
      this.carry -= SUBSTEP
    }
  }

  private substep(dt: number, p: SparkleParams) {
    const now = this.time
    this.lastH = p.h
    // Launches that are due.
    for (let k = 0; k < this.launchCount; k++) {
      if (this.lDue[k] > now) continue
      this.startStar(k, p)
      const l = --this.launchCount
      this.lDue[k] = this.lDue[l]
      this.lX[k] = this.lX[l]
      this.lR[k] = this.lR[l]
      this.lG[k] = this.lG[l]
      this.lB[k] = this.lB[l]
      this.lSeed[k] = this.lSeed[l]
      k--
    }
    this.stepStars(dt, p)
    this.stepGrains(dt)
    this.time += dt
  }

  private startStar(q: number, p: SparkleParams) {
    if (this.starCount >= MAX_STARS) return
    const i = this.starCount++
    this.launched++
    const st = this.scratch
    st[0] = mix(this.lSeed[q], 1)
    const rand = () => next(st, 0)
    this.srngSpeed[i] = mix(this.lSeed[q], 2)
    this.srngTrail[i] = mix(this.lSeed[q], 3)
    this.sx[i] = this.lX[q]
    this.sy[i] = 0
    this.sage[i] = 0
    const side = rand() < p.starSideways * STAR_SIDE_SHARE_MAX
    const dir = rand() < 0.5 ? -1 : 1
    this.sh1[i] = 0
    this.sh0[i] = side ? dir * STAR_SIDE_HEADING : 0
    this.sdist[i] = 0
    this.shead0[i] = gauss(st, 0) * WANDER_H0_SD
    const o = i * WANDER_PULSES * 3
    for (let k = 0; k < WANDER_PULSES; k++) {
      this.spulse[o + k * 3] = between(st, 0, WANDER_PULSE_AT[0], WANDER_PULSE_AT[1])
      this.spulse[o + k * 3 + 1] = between(st, 0, WANDER_PULSE_WIDTH[0], WANDER_PULSE_WIDTH[1])
      this.spulse[o + k * 3 + 2] = (rand() < 0.5 ? -1 : 1) * WANDER_PULSE_AMP * Math.exp(gauss(st, 0) * WANDER_PULSE_SPREAD)
    }
    const hold = between(st, 0, STAR_SIDE_HOLD[0], STAR_SIDE_HOLD[1])
    this.shold[i] = side ? hold : 0
    this.sseed[i] = rand()
    const burns = rand() < p.starBurnout
    const early = 1 / Math.max(1, p.starBurnout)
    const life = STAR_LIFE[0] * Math.pow(STAR_LIFE[1] / STAR_LIFE[0], rand())
    this.slife[i] = burns ? life * early : Infinity
    this.slow[i] = STAR_END_H[0] * early
    this.shigh[i] = Math.min(STAR_END_H_MAX, STAR_END_H[1] * early)
    this.swarn[i] = 0
    this.stw[i] = 0
    this.sfade[i] = 0
    {
      const v = Math.min(1, p.starBurnoutVariation / 2)
      const lo = STAR_FADE * Math.pow(STAR_FADE_LO / STAR_FADE, v)
      const hi = STAR_FADE * Math.pow(STAR_FADE_HI / STAR_FADE, v)
      this.sfadeDur[i] = lo * Math.pow(hi / lo, rand())
      this.sflick[i] = Math.max(0, rand() * 2 - 1) * Math.min(1, p.starBurnoutVariation)
    }
    this.sbase[i] = Math.min(2, Math.max(0.35, 1 + gauss(st, 0) * STAR_SPREAD_SD * p.starSpeedSpread))
    const lively = Math.exp(gauss(this.srngSpeed, i) * LIVELY_SD)
    this.slively[i] = Math.min(LIVELY_LIMITS[1], Math.max(LIVELY_LIMITS[0], lively))
    this.sfac[i] = this.starget[i] = LAUNCH_FACTOR
    this.sfacRate[i] = 0
    this.sdrift[i] = between(this.srngSpeed, i, DRIFT_LEVEL[0], DRIFT_LEVEL[1])
    this.sease[i] = EASE_S[1]
    this.sspring[i] = SPRING[0]
    this.snext[i] = between(this.srngSpeed, i, 0.05, 0.7)
    this.sdx[i] = this.sdy[i] = 0
    this.strail[i] = between(this.srngTrail, i, TRAIL_SPACING[0], TRAIL_SPACING[1])
    this.sr[i] = this.lR[q]
    this.sg[i] = this.lG[q]
    this.sb[i] = this.lB[q]
  }

  private stepStars(dt: number, p: SparkleParams) {
    const h = H_REF
    const top = p.h * 1.08
    for (let i = 0; i < this.starCount; i++) {
      const age = (this.sage[i] += dt)
      const hold = this.shold[i]
      const t = age - hold
      // `cruise` is the speed without the pushes (the trail's fan-out goes by it).
      const cruise = (STAR_V0 + (STAR_V1 - STAR_V0) * smooth(this.sy[i] / (STAR_RAMP_H * h))) * p.starSpeed * h * this.sbase[i]
      const speed = cruise * this.speedFactor(i, dt, p)
      const turn = hold > 0 ? smooth(t / STAR_TURN) : 0
      const heading = limitHeading(this.sh0[i] + (this.sh1[i] - this.sh0[i]) * turn + this.wanderAt(i) * p.starWander)
      const dx = Math.sin(heading) * speed * dt
      const dy = Math.cos(heading) * speed * dt
      const path = Math.hypot(dx, dy) / h
      this.sdist[i] += path / STAR_V1
      this.sx[i] += dx
      this.sy[i] += dy
      this.sdx[i] = dx
      this.sdy[i] = dy
      const up = this.sy[i] / h
      // Burnout: when its lifetime is over (but not below the lower bound), or at the upper bound.
      let warn = 0
      if (this.slife[i] !== Infinity) {
        if (t >= 0) this.slife[i] -= (dt * p.starSpeed) / STAR_LIFE_SPEED
        const burning = this.sfade[i] > 0 || (this.slife[i] <= 0 && up >= this.slow[i]) || up >= this.shigh[i]
        if (burning) this.sfade[i] += dt
        warn = burning
          ? 1
          : Math.min(1, Math.max(0, 1 - this.slife[i] / STAR_WARN_S, 1 - (this.shigh[i] - up) / STAR_WARN_H))
      }
      this.swarn[i] = warn
      this.stw[i] += dt * p.starTwinkleSpeed * (1 + 0.6 * warn)
      if (this.sfade[i] > this.sfadeDur[i] || this.sy[i] > top) {
        if (this.sfade[i] > 0) this.burnedOut++
        else this.leftTop++
        this.removeStar(i)
        i--
        continue
      }
      // Grains along the path.
      if (p.trail > 0) {
        const shed = path * p.trail
        this.strail[i] -= shed
        const st = this.srngTrail
        while (this.strail[i] <= 0) {
          // Where along this substep's stretch the grain falls due (a pushing star sheds several).
          const f = shed > 0 ? Math.min(1, Math.max(0, 1 + this.strail[i] / shed)) : 1
          this.strail[i] += between(st, i, TRAIL_SPACING[0], TRAIL_SPACING[1])
          const x = this.sx[i] - dx * (1 - f) + gauss(st, i) * TRAIL_SCATTER * KEY_W
          const y = this.sy[i] - dy * (1 - f) + (next(st, i) - 0.5) * 2 * TRAIL_ALONG * KEY_W
          const d = TRAIL_DRIFT * p.trailDrift * KEY_W
          // Sideways speed ∝ the star's (normal to its heading): the trail widens with distance.
          const fan = gauss(st, i) * TRAIL_FAN * cruise
          const vx = gauss(st, i) * d + Math.cos(heading) * fan
          const vy = gauss(st, i) * d - Math.sin(heading) * fan
          const life = between(st, i, TRAIL_LIFE[0], TRAIL_LIFE[1]) * p.trailLife
          const bright = 0.75 + 0.25 * next(st, i)
          const seed = next(st, i)
          const size = 0.7 + 0.6 * next(st, i)
          // Drawn whether or not it is used, so the haze setting does not reshuffle the grains.
          const puffs = next(st, i) < HAZE_SHARE
          const puff = between(st, i, HAZE_SIZE[0], HAZE_SIZE[1]) * KEY_W
          this.addGrain(x, y, vx, vy, life, bright, seed, size, this.sr[i], this.sg[i], this.sb[i], p.haze > 0 && puffs ? puff : 0)
        }
      } else this.strail[i] = 0
    }
  }

  /** The speed's factor now: see the constants above. */
  private speedFactor(i: number, dt: number, p: SparkleParams) {
    const pace = dt * p.starSpeedChangeRate
    this.snext[i] -= pace * this.slively[i]
    if (this.snext[i] <= 0) {
      const st = this.srngSpeed
      const drift = between(st, i, DRIFT_LEVEL[0], DRIFT_LEVEL[1])
      const u = next(st, i)
      this.sdrift[i] = drift
      // A star that is fast to begin with pushes less, so the fastest moments stay in bounds.
      const reach = Math.min(1.25, Math.sqrt(this.slively[i])) / Math.max(1, Math.sqrt(this.sbase[i]))
      this.starget[i] = drift + PUSH_MAX * u * Math.sqrt(u) * reach
      this.sease[i] = EASE_S[0] * Math.pow(EASE_S[1] / EASE_S[0], next(st, i))
      this.sspring[i] = SPRING[0] * Math.pow(SPRING[1] / SPRING[0], next(st, i))
      const gap = GAP_MEDIAN_S * Math.exp(gauss(st, i) * GAP_SD)
      this.snext[i] += Math.min(GAP_LIMITS[1], Math.max(GAP_LIMITS[0], gap))
    }
    this.starget[i] += (this.sdrift[i] - this.starget[i]) * (1 - Math.exp(-pace / this.sease[i]))
    const w = this.sspring[i]
    this.sfacRate[i] += (w * w * (this.starget[i] - this.sfac[i]) - 2 * w * this.sfacRate[i]) * dt
    this.sfac[i] += this.sfacRate[i] * dt
    return Math.max(0, 1 + p.starSpeedChange * (this.sfac[i] - 1))
  }

  /** Heading offset from vertical (rad) at the star's distance climbed. */
  private wanderAt(i: number) {
    const u = this.sdist[i]
    let a = this.shead0[i] * Math.exp(-u / WANDER_H0_TAU)
    const o = i * WANDER_PULSES * 3
    for (let k = 0; k < WANDER_PULSES; k++) {
      const z = (u - this.spulse[o + k * 3]) / this.spulse[o + k * 3 + 1]
      if (z > -1 && z < 1) a += this.spulse[o + k * 3 + 2] * 0.5 * (1 + Math.cos(Math.PI * z))
    }
    return a
  }

  private removeStar(i: number) {
    const l = --this.starCount
    if (i === l) return
    this.sx[i] = this.sx[l]
    this.sy[i] = this.sy[l]
    this.sage[i] = this.sage[l]
    this.sh0[i] = this.sh0[l]
    this.sh1[i] = this.sh1[l]
    this.shold[i] = this.shold[l]
    this.sdist[i] = this.sdist[l]
    this.shead0[i] = this.shead0[l]
    this.spulse.copyWithin(i * WANDER_PULSES * 3, l * WANDER_PULSES * 3, (l + 1) * WANDER_PULSES * 3)
    this.sseed[i] = this.sseed[l]
    this.slife[i] = this.slife[l]
    this.slow[i] = this.slow[l]
    this.shigh[i] = this.shigh[l]
    this.swarn[i] = this.swarn[l]
    this.stw[i] = this.stw[l]
    this.sfade[i] = this.sfade[l]
    this.sfadeDur[i] = this.sfadeDur[l]
    this.sfac[i] = this.sfac[l]
    this.sfacRate[i] = this.sfacRate[l]
    this.starget[i] = this.starget[l]
    this.sdrift[i] = this.sdrift[l]
    this.sease[i] = this.sease[l]
    this.sspring[i] = this.sspring[l]
    this.snext[i] = this.snext[l]
    this.slively[i] = this.slively[l]
    this.sdx[i] = this.sdx[l]
    this.sdy[i] = this.sdy[l]
    this.srngSpeed[i] = this.srngSpeed[l]
    this.srngTrail[i] = this.srngTrail[l]
    this.sbase[i] = this.sbase[l]
    this.sflick[i] = this.sflick[l]
    this.strail[i] = this.strail[l]
    this.sr[i] = this.sr[l]
    this.sg[i] = this.sg[l]
    this.sb[i] = this.sb[l]
  }

  private addGrain(x: number, y: number, vx: number, vy: number, life: number, bright: number, seed: number, size: number, r: number, g: number, b: number, haze: number) {
    const k = this.grainCount
    if (k >= MAX_GRAINS) return
    this.grainCount++
    this.gx[k] = x
    this.gy[k] = y
    this.gvx[k] = vx
    this.gvy[k] = vy
    this.gage[k] = 0
    this.glife[k] = Math.max(0.02, life)
    this.gseed[k] = seed
    this.gsize[k] = size
    this.gbright[k] = bright
    this.gr[k] = r
    this.gg[k] = g
    this.gb[k] = b
    this.ghaze[k] = haze
  }

  private stepGrains(dt: number) {
    for (let k = 0; k < this.grainCount; k++) {
      const a = (this.gage[k] += dt)
      if (a >= this.glife[k]) {
        const l = --this.grainCount
        if (k !== l) {
          this.gx[k] = this.gx[l]
          this.gy[k] = this.gy[l]
          this.gvx[k] = this.gvx[l]
          this.gvy[k] = this.gvy[l]
          this.gage[k] = this.gage[l]
          this.glife[k] = this.glife[l]
          this.gseed[k] = this.gseed[l]
          this.gsize[k] = this.gsize[l]
          this.gbright[k] = this.gbright[l]
          this.gr[k] = this.gr[l]
          this.gg[k] = this.gg[l]
          this.gb[k] = this.gb[l]
          this.ghaze[k] = this.ghaze[l]
        }
        k--
        continue
      }
      this.gx[k] += this.gvx[k] * dt
      this.gy[k] += this.gvy[k] * dt
    }
  }

  /**
   * One entry per star: `pos` = (x, y, quad size, seed), `col` = rgb (lifted
   * `whiten` toward white) + alpha, `aux` = (twinkle phase, closeness to burnout). Returns the count.
   */
  fillStars(size: number, whiten: number, pos: Float32Array, col: Float32Array, aux: Float32Array): number {
    let n = 0
    // Drawn ahead by the time not yet simulated, so motion is even at any display rate.
    const ahead = this.carry / SUBSTEP
    for (let i = 0; i < this.starCount; i++) {
      const f = Math.min(1, this.sfade[i] / this.sfadeDur[i])
      let fade = 1 - f * (2 - f) // ease-out: starts dimming at once, ends soft
      // Some fades flicker out: the brightness stutters, deeper the further the fade has gone.
      if (this.sflick[i] > 0 && f > 0) {
        const fl = valueNoise(this.sfade[i] * (10 + 10 * this.sseed[i]), (this.sseed[i] * 1e6) | 0)
        fade *= 1 - this.sflick[i] * Math.min(1, f * 2.5) * 0.9 * (1 - fl)
      }
      const al = Math.min(1, this.sage[i] * 25) * fade
      if (al <= 0.003) continue
      pos[n * 4] = this.sx[i] + this.sdx[i] * ahead
      pos[n * 4 + 1] = this.sy[i] + this.sdy[i] * ahead
      pos[n * 4 + 2] = STAR_QUAD_KEYS * KEY_W * size
      pos[n * 4 + 3] = this.sseed[i]
      aux[n * 2] = this.stw[i]
      aux[n * 2 + 1] = this.swarn[i]
      col[n * 4] = this.sr[i] + (1 - this.sr[i]) * whiten
      col[n * 4 + 1] = this.sg[i] + (1 - this.sg[i]) * whiten
      col[n * 4 + 2] = this.sb[i] + (1 - this.sb[i]) * whiten
      col[n * 4 + 3] = al
      n++
    }
    return n
  }

  /**
   * The haze puffs, one per carrying grain, in the hit particles' fog-batch layout (sim units):
   * `pos` = xyz, `shape` = size, rotation, age share, life (s), `col` = rgb, `extra` = (envelope, phase, 0).
   * The envelope is the grain's life curve (a smooth in / out, not its flicker). Returns the count.
   */
  fillHaze(whiten: number, pos: Float32Array, shape: Float32Array, col: Float32Array, extra: Float32Array): number {
    let n = 0
    for (let k = 0; k < this.grainCount && n < MAX_HAZE; k++) {
      const size = this.ghaze[k]
      if (size <= 0) continue
      const u = this.gage[k] / this.glife[k]
      const env = Math.min(1, u * 4) * (1 - u)
      if (env <= 0.002) continue
      pos[n * 3] = this.gx[k] + this.gvx[k] * this.carry
      pos[n * 3 + 1] = this.gy[k] + this.gvy[k] * this.carry
      pos[n * 3 + 2] = 0
      shape[n * 4] = size
      shape[n * 4 + 1] = this.gseed[k] * 360
      shape[n * 4 + 2] = u
      shape[n * 4 + 3] = this.glife[k]
      col[n * 3] = this.gr[k] + (1 - this.gr[k]) * whiten
      col[n * 3 + 1] = this.gg[k] + (1 - this.gg[k]) * whiten
      col[n * 3 + 2] = this.gb[k] + (1 - this.gb[k]) * whiten
      extra[n * 3] = env
      extra[n * 3 + 1] = this.gseed[k] * 2
      extra[n * 3 + 2] = 0
      n++
    }
    return n
  }

  /** The grains in the same layout (the quad's core diameter is `TRAIL_SIZE_KEYS × key width × size`; alpha = brightness × fade in / out; `aux.x` = age). */
  fillTrail(size: number, whiten: number, pos: Float32Array, col: Float32Array, aux: Float32Array): number {
    const n = this.grainCount
    const s = TRAIL_SIZE_KEYS * KEY_W * size
    for (let k = 0; k < n; k++) {
      const u = this.gage[k] / this.glife[k]
      pos[k * 4] = this.gx[k] + this.gvx[k] * this.carry
      pos[k * 4 + 1] = this.gy[k] + this.gvy[k] * this.carry
      pos[k * 4 + 2] = s * this.gsize[k]
      pos[k * 4 + 3] = this.gseed[k]
      aux[k * 2] = this.gage[k]
      aux[k * 2 + 1] = 0
      col[k * 4] = this.gr[k] + (1 - this.gr[k]) * whiten
      col[k * 4 + 1] = this.gg[k] + (1 - this.gg[k]) * whiten
      col[k * 4 + 2] = this.gb[k] + (1 - this.gb[k]) * whiten
      col[k * 4 + 3] = this.gbright[k] * Math.min(1, u * 8) * (1 - u * u)
    }
    return n
  }
}

/**
 * `SparklePool`s with a pause: at a pause every pool that has something in flight is frozen as it is (never stepped,
 * still drawn), and stars launched from then on go into a fresh pool that moves normally. A resume lets all of them
 * go on. Everything the pools do is per pool, so a frozen star continues exactly where it stood.
 */
export class SparkleSet {
  readonly starCapacity = MAX_STARS
  readonly grainCapacity = MAX_GRAINS
  readonly hazeCapacity = MAX_HAZE
  private pools: SparklePool[]
  private cur: SparklePool
  private readonly frozen = new Set<SparklePool>()
  private readonly spare: SparklePool[] = []

  constructor() {
    this.cur = new SparklePool()
    this.pools = [this.cur]
  }

  /** Nothing in flight anywhere (frozen pools included). */
  get idle() {
    return this.pools.every((p) => p.idle)
  }

  /** Nothing is moving (frozen pools do not count). */
  get settled() {
    return this.pools.every((p) => p.idle || this.frozen.has(p))
  }

  clear() {
    for (const p of this.pools) p.clear()
    this.frozen.clear()
    this.pools = [this.cur]
  }

  noteOn(src: SparkleSource, p: SparkleParams, key: number, noteId: number) {
    this.cur.noteOn(src, p, key, noteId)
  }

  step(dt: number, p: SparkleParams) {
    for (const pool of this.pools) if (!this.frozen.has(pool)) pool.step(dt, p)
    // Drop pools that ran dry (the current one stays).
    if (this.pools.length > 1) {
      const keep: SparklePool[] = []
      for (const pool of this.pools) {
        if (pool === this.cur || this.frozen.has(pool) || !pool.idle) keep.push(pool)
        else {
          pool.clear()
          this.spare.push(pool)
        }
      }
      this.pools = keep
    }
  }

  freeze() {
    let any = false
    for (const pool of this.pools) {
      if (!pool.idle) {
        this.frozen.add(pool)
        any = true
      }
    }
    if (any && this.frozen.has(this.cur)) {
      this.cur = this.spare.pop() ?? new SparklePool()
      this.pools.push(this.cur)
    }
  }

  thaw() {
    this.frozen.clear()
  }

  fillStars(size: number, whiten: number, pos: Float32Array, col: Float32Array, aux: Float32Array): number {
    let n = 0
    for (const p of this.pools) n += p.fillStars(size, whiten, pos.subarray(n * 4), col.subarray(n * 4), aux.subarray(n * 2))
    return Math.min(n, MAX_STARS)
  }

  fillHaze(whiten: number, pos: Float32Array, shape: Float32Array, col: Float32Array, extra: Float32Array): number {
    let n = 0
    for (const p of this.pools) {
      n += p.fillHaze(whiten, pos.subarray(n * 3), shape.subarray(n * 4), col.subarray(n * 3), extra.subarray(n * 3))
    }
    return Math.min(n, MAX_HAZE)
  }

  fillTrail(size: number, whiten: number, pos: Float32Array, col: Float32Array, aux: Float32Array): number {
    let n = 0
    for (const p of this.pools) n += p.fillTrail(size, whiten, pos.subarray(n * 4), col.subarray(n * 4), aux.subarray(n * 2))
    return Math.min(n, MAX_GRAINS)
  }
}
