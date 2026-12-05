// Stars: single bright movers, launched by a share of note-ons a moment
// after the note (0 .. 0.5 s). They climb mostly upward on a wandering heading
// (a launch angle that settles, plus a few smooth, overlapping bends to either
// side, so the path has S-curves and the odd lateral reversal), speed up over
// the first stretch, then hold their speed until they leave the top of the
// picture; some start out sideways, level, and curve into the climb. Along its path a star sheds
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
// included); only the note-on coin flips and the grains' scatter are random.
// React- and three-free: the component copies the `fill*` outputs into its buffers.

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
// Heading wander, fitted to measured paths (about 110 stars of a reference clip,
// ~2 s and ~300 px of climb each): heading range 39°, |heading| 18° early and 8° late,
// peak turn rate ~90°/s, lateral direction changes ~0.5 per second (77 % of stars
// reverse at least once), lateral excursion ~1 key peak to peak, one wave per ~1 H.
// The heading is a function of the distance climbed (in "reference seconds" of
// STAR_V1 flight) so the shape of the path does not change with the speed setting.
const WANDER_H0_SD = 0.36 // rad: launch heading sd (decays)
const WANDER_H0_TAU = 0.9 // reference seconds
const WANDER_PULSES = 7 // smooth bends per star
const WANDER_PULSE_AMP = 0.18 // rad (≈10°), × lognormal(sd WANDER_PULSE_SPREAD)
const WANDER_PULSE_SPREAD = 0.6
const WANDER_PULSE_WIDTH: readonly [number, number] = [0.4, 1.0] // reference seconds (raised-cosine half widths)
const WANDER_PULSE_AT: readonly [number, number] = [-0.2, 2.6]
const STAR_SIDE_SHARE_MAX = 1
const STAR_SIDE_HOLD: readonly [number, number] = [0.4, 0.9] // s of level flight
const STAR_TURN = 0.5 // s to curve into the climb
// Stars that burn out before the top (`starBurnout` = the share that does). On a reference clip (109
// stars climbing ~300 px) 6 to 18 % end inside the picture (the dust hides the rest of the deaths), at
// heights from 0.35 to 0.85 of the note area (median ~0.65), mostly within a few frames; the owner
// watches many more die than that, so the default is well above it.
const STAR_END_AT: readonly [number, number] = [0.3, 0.9] // height share they end at
// Fade-out durations: at burnout variation 0 every star fades over STAR_FADE; at the slider's top (2)
// they run (log-uniformly) from a quick snuff to a slow dimming. Some fades also flicker.
const STAR_FADE = 0.3
const STAR_FADE_LO = 0.1 // s, shortest at variation 2
const STAR_FADE_HI = 2.0 // s, longest at variation 2
// Speed: each star's base speed is drawn around the mean (`starSpeedSpread`), and while climbing its speed
// swells and eases (`starSpeedWobble` = amplitude as a share of the speed, `starSpeedWobbleRate` = how fast)
// on two incommensurate seeded sines, so the speed is always smooth and bounded in acceleration. The reference's
// own swing was small (sd ≈ 3.7 % of the mean, a swing every ~0.4 to 1 s); the defaults are clearly more visible.
const STAR_WOBBLE_PERIODS: readonly [readonly [number, number], readonly [number, number]] = [[1.0, 2.0], [0.55, 1.0]]
const STAR_WOBBLE_W: readonly [number, number] = [0.65, 0.35]
const STAR_SPREAD_SD = 0.35 // sd of the base speed's factor at spread 1
/** The last stretch before a burnout (share of the note area) over which the twinkle gets stronger. */
const STAR_WARN_H = 0.2
const STAR_DAMP_PER = 8 // chance ÷ (1 + alive / this): a dense passage does not launch more
/** Quad size of a star at size 1 (white keys): the long rays' full extent. */
const STAR_QUAD_KEYS = 2.27

// ── Trail grains ────────────────────────────────────────────────────────
const TRAIL_SPACING: readonly [number, number] = [0.0026, 0.0055] // H of path per grain at amount 1 (≈ 0.8 grain per screen px at 720p)
const TRAIL_SCATTER = 0.168 // keys: sideways sd around the path where a grain is shed
// The trail is a cone: each grain also moves sideways at a speed proportional to the
// star's, so the grain cloud is a thin line right behind the star and widens with distance
// (the reference's grain cloud has sd ≈ 3.7 px + 0.077 × distance behind it; the grains here die
// sooner than its, so the fan is set a little wider to match the cloud at the same distances).
const TRAIL_FAN = 0.06 // sideways sd of a grain's speed, as a share of the star's speed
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
  starSpeedWobble: number
  starSpeedWobbleRate: number
  /** Haze strength (0 = grains carry no puff). */
  haze: number
  /** Trail grains: amount multiplier (0 = none), lifetime multiplier, wander multiplier. */
  trail: number
  trailLife: number
  trailDrift: number
}

export type SparkleSource = { x: number; r: number; g: number; b: number }

const smooth = (t: number) => {
  const u = t <= 0 ? 0 : t >= 1 ? 1 : t
  return u * u * (3 - 2 * u)
}
const rand = Math.random
const between = (a: number, b: number) => a + (b - a) * rand()
const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand())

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

  // Stars, swap-removed.
  private starCount = 0
  private readonly sx = new Float32Array(MAX_STARS) // path x (the sway is added on top)
  private readonly sy = new Float32Array(MAX_STARS)
  private readonly sage = new Float32Array(MAX_STARS)
  private readonly sh0 = new Float32Array(MAX_STARS) // heading at launch (rad, + = right)
  private readonly sh1 = new Float32Array(MAX_STARS) // heading once turned
  private readonly shold = new Float32Array(MAX_STARS)
  private readonly sdist = new Float32Array(MAX_STARS) // distance climbed, in reference seconds
  private readonly shead0 = new Float32Array(MAX_STARS) // launch heading offset (decays)
  private readonly spulse = new Float32Array(MAX_STARS * WANDER_PULSES * 3) // (centre, half width, amplitude) per bend
  private readonly sseed = new Float32Array(MAX_STARS)
  private readonly send = new Float32Array(MAX_STARS) // height (H) it vanishes at, Infinity = leaves the picture
  private readonly sfadeDur = new Float32Array(MAX_STARS) // this star's fade-out duration (s)
  private readonly smod = new Float32Array(MAX_STARS * 4) // speed wobble: two (period, phase) pairs, phase integrated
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
  /** Seconds simulated since the last `clear()`: the motion's clock and the twinkles'. */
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
  }

  /** A note started on the key at sim x: maybe a star launches a moment later. */
  noteOn(src: SparkleSource, p: SparkleParams) {
    if (p.starChance <= 0) return
    brighten(src.r, src.g, src.b, this.tint)
    const chance = p.starChance / (1 + this.starCount / STAR_DAMP_PER)
    if (rand() < chance && this.launchCount < MAX_LAUNCHES) {
      const k = this.launchCount++
      this.lDue[k] = this.time + rand() * STAR_DELAY_MAX
      this.lX[k] = src.x
      this.lR[k] = this.tint[0]
      this.lG[k] = this.tint[1]
      this.lB[k] = this.tint[2]
    }
  }

  /** Advance everything by `dt` seconds, in fixed substeps. */
  step(dt: number, p: SparkleParams) {
    if (dt <= 0 || this.idle) {
      this.carry = 0
      return
    }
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
    this.sx[i] = this.lX[q]
    this.sy[i] = 0
    this.sage[i] = 0
    const side = rand() < p.starSideways * STAR_SIDE_SHARE_MAX
    const dir = rand() < 0.5 ? -1 : 1
    this.sh1[i] = 0
    this.sh0[i] = side ? dir * Math.PI * 0.5 : 0
    this.sdist[i] = 0
    this.shead0[i] = gauss() * WANDER_H0_SD
    const o = i * WANDER_PULSES * 3
    for (let k = 0; k < WANDER_PULSES; k++) {
      this.spulse[o + k * 3] = between(WANDER_PULSE_AT[0], WANDER_PULSE_AT[1])
      this.spulse[o + k * 3 + 1] = between(WANDER_PULSE_WIDTH[0], WANDER_PULSE_WIDTH[1])
      this.spulse[o + k * 3 + 2] = (rand() < 0.5 ? -1 : 1) * WANDER_PULSE_AMP * Math.exp(gauss() * WANDER_PULSE_SPREAD)
    }
    this.shold[i] = side ? between(STAR_SIDE_HOLD[0], STAR_SIDE_HOLD[1]) : 0
    this.sseed[i] = rand()
    this.send[i] = rand() < p.starBurnout ? between(STAR_END_AT[0], STAR_END_AT[1]) / Math.max(1, p.starBurnout) : Infinity
    this.sfade[i] = 0
    {
      const v = Math.min(1, p.starBurnoutVariation / 2)
      const lo = STAR_FADE * Math.pow(STAR_FADE_LO / STAR_FADE, v)
      const hi = STAR_FADE * Math.pow(STAR_FADE_HI / STAR_FADE, v)
      this.sfadeDur[i] = lo * Math.pow(hi / lo, rand())
      this.sflick[i] = Math.max(0, rand() * 2 - 1) * Math.min(1, p.starBurnoutVariation)
    }
    this.sbase[i] = Math.min(2, Math.max(0.35, 1 + gauss() * STAR_SPREAD_SD * p.starSpeedSpread))
    for (let k = 0; k < 2; k++) {
      this.smod[i * 4 + k * 2] = between(STAR_WOBBLE_PERIODS[k][0], STAR_WOBBLE_PERIODS[k][1])
      this.smod[i * 4 + k * 2 + 1] = rand() * Math.PI * 2
    }
    this.strail[i] = between(TRAIL_SPACING[0], TRAIL_SPACING[1])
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
      const speed = (STAR_V0 + (STAR_V1 - STAR_V0) * smooth(this.sy[i] / (STAR_RAMP_H * h))) * p.starSpeed * h * this.sbase[i] * this.speedMod(i, dt, p)
      const turn = hold > 0 ? smooth(t / STAR_TURN) : 0
      const heading = this.sh0[i] + (this.sh1[i] - this.sh0[i]) * turn + this.wanderAt(i) * p.starWander
      const dx = Math.sin(heading) * speed * dt
      const dy = Math.cos(heading) * speed * dt
      this.sdist[i] += (Math.hypot(dx, dy) / h) / STAR_V1
      this.sx[i] += dx
      this.sy[i] += dy
      const up = this.sy[i] / h
      if (this.sfade[i] > 0 || up > this.send[i]) this.sfade[i] += dt
      if (this.sfade[i] > this.sfadeDur[i] || this.sy[i] > top) {
        if (this.sfade[i] > 0) this.burnedOut++
        else this.leftTop++
        this.removeStar(i)
        i--
        continue
      }
      // Grains along the path.
      if (p.trail > 0) {
        this.strail[i] -= (Math.hypot(dx, dy) / h) * p.trail
        while (this.strail[i] <= 0) {
          this.strail[i] += between(TRAIL_SPACING[0], TRAIL_SPACING[1])
          const x = this.sx[i] + gauss() * TRAIL_SCATTER * KEY_W
          const y = this.sy[i] + (rand() - 0.5) * 2 * TRAIL_ALONG * KEY_W
          const d = TRAIL_DRIFT * p.trailDrift * KEY_W
          // Sideways speed ∝ the star's (normal to its heading): the trail widens with distance.
          const fan = gauss() * TRAIL_FAN * speed
          this.addGrain(x, y, gauss() * d + Math.cos(heading) * fan, gauss() * d - Math.sin(heading) * fan, between(TRAIL_LIFE[0], TRAIL_LIFE[1]) * p.trailLife, 0.75 + 0.25 * rand(), this.sr[i], this.sg[i], this.sb[i], p.haze > 0 && rand() < HAZE_SHARE ? between(HAZE_SIZE[0], HAZE_SIZE[1]) * KEY_W : 0)
        }
      } else this.strail[i] = 0
    }
  }

  /** Seeded smooth speed factor (mean 1): the phases are integrated, so changing the rate live never jumps. */
  private speedMod(i: number, dt: number, p: SparkleParams) {
    const m = this.smod
    const k = i * 4
    m[k + 1] += (2 * Math.PI * dt * p.starSpeedWobbleRate) / m[k]
    m[k + 3] += (2 * Math.PI * dt * p.starSpeedWobbleRate) / m[k + 2]
    return 1 + p.starSpeedWobble * (STAR_WOBBLE_W[0] * Math.sin(m[k + 1]) + STAR_WOBBLE_W[1] * Math.sin(m[k + 3]))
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
    this.send[i] = this.send[l]
    this.sfade[i] = this.sfade[l]
    this.sfadeDur[i] = this.sfadeDur[l]
    this.smod.copyWithin(i * 4, l * 4, l * 4 + 4)
    this.sbase[i] = this.sbase[l]
    this.sflick[i] = this.sflick[l]
    this.strail[i] = this.strail[l]
    this.sr[i] = this.sr[l]
    this.sg[i] = this.sg[l]
    this.sb[i] = this.sb[l]
  }

  private addGrain(x: number, y: number, vx: number, vy: number, life: number, bright: number, r: number, g: number, b: number, haze: number) {
    const k = this.grainCount
    if (k >= MAX_GRAINS) return
    this.grainCount++
    this.gx[k] = x
    this.gy[k] = y
    this.gvx[k] = vx
    this.gvy[k] = vy
    this.gage[k] = 0
    this.glife[k] = Math.max(0.02, life)
    this.gseed[k] = rand()
    this.gsize[k] = 0.7 + 0.6 * rand()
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
   * `whiten` toward white) + alpha. Returns the count.
   */
  fillStars(size: number, whiten: number, pos: Float32Array, col: Float32Array): number {
    let n = 0
    for (let i = 0; i < this.starCount; i++) {
      const f = Math.min(1, this.sfade[i] / this.sfadeDur[i])
      let fade = 1 - f * (2 - f) // ease-out: starts dimming at once, ends soft
      // Some fades flicker out: the brightness stutters, deeper the further the fade has gone.
      if (this.sflick[i] > 0 && f > 0) {
        const fl = 0.5 + 0.5 * Math.sin(this.sfade[i] * 2 * Math.PI * (5 + 7 * this.sseed[i]))
        fade *= 1 - this.sflick[i] * Math.min(1, f * 2.5) * 0.9 * (1 - fl)
      }
      const al = Math.min(1, this.sage[i] * 25) * fade
      // How close it is to its burnout (0..1, in 1/16 steps carried in the seed's integer part).
      const warn = Number.isFinite(this.send[i]) ? Math.min(1, Math.max(0, (this.sy[i] / H_REF - (this.send[i] - STAR_WARN_H)) / STAR_WARN_H)) : 0
      if (al <= 0.003) continue
      pos[n * 4] = this.sx[i]
      pos[n * 4 + 1] = this.sy[i]
      pos[n * 4 + 2] = STAR_QUAD_KEYS * KEY_W * size
      pos[n * 4 + 3] = this.sseed[i] * 0.999 + Math.round(warn * 15)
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
      pos[n * 3] = this.gx[k]
      pos[n * 3 + 1] = this.gy[k]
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

  /** The grains in the same layout (the quad's core diameter is `TRAIL_SIZE_KEYS × key width × size`; alpha = brightness × fade in / out). */
  fillTrail(size: number, whiten: number, pos: Float32Array, col: Float32Array): number {
    const n = this.grainCount
    const s = TRAIL_SIZE_KEYS * KEY_W * size
    for (let k = 0; k < n; k++) {
      const u = this.gage[k] / this.glife[k]
      pos[k * 4] = this.gx[k]
      pos[k * 4 + 1] = this.gy[k]
      pos[k * 4 + 2] = s * this.gsize[k]
      pos[k * 4 + 3] = this.gseed[k]
      col[k * 4] = this.gr[k] + (1 - this.gr[k]) * whiten
      col[k * 4 + 1] = this.gg[k] + (1 - this.gg[k]) * whiten
      col[k * 4 + 2] = this.gb[k] + (1 - this.gb[k]) * whiten
      col[k * 4 + 3] = this.gbright[k] * Math.min(1, u * 8) * (1 - u * u)
    }
    return n
  }
}
