import {
  Smplr,
  SampleLoader,
  Scheduler,
  type SmplrJson,
  type StopFn,
} from 'smplr'
import {
  applyVelocityCompensation,
  buildPianoDescriptor,
  PEDAL_SAMPLE_NAMES,
  PIANO_HIGH_MIDI,
  PIANO_LOW_MIDI,
  pianoSampleNames,
} from './pianoDescriptor'
import { DecodePriority, SampleStore, type DecodePriorityValue } from './sampleStore'
import { createReverbIr, type ReverbParams } from './reverbIr'
import { pedalNoiseVoice, type PedalNoiseKind } from './pedalNoise'
import { dryMix, listeningMetres, loudnessTrim } from './listening'
import type { ReverbConfig } from './reverbConfig'
// Side-effect import: patches AudioParam.prototype.linearRampToValueAtTime
// so smplr's hardcoded linear release becomes an exponential decay.
// MUST be imported before any Smplr instance is created; placing it
// here (top of sampler.ts) guarantees that since createPiano is the
// only construction site.
import './smoothRelease'
import { createSampleStorage } from './sampleCache'
import * as Tone from 'tone'
import { createEqChain, type EqNode } from './eq'
import { clampPianoGainDb, dbToGain } from './pianoGain'
import { openLevelTap, type LevelTap } from './levelTap'

/**
 * The sample set the app plays (The bitKlavier Grand, Piano Bar mic image,
 * prepared by `scripts/prepare-bitklavier.mjs`). The hash names the prepared
 * files, so a new build of the set gets a new folder and old app versions
 * keep working. Update it with the script's output.
 */
export const SAMPLE_SET = 'bitklavier-pianobar/695c36cf21'

/**
 * Sample base URL: always `<root>/${SAMPLE_SET}`. `VITE_SAMPLES_ROOT_URL`
 * overrides only the root at build time (staging / preview deploys, a local
 * static server); which set is played is decided here alone, so a setting left
 * behind in a build environment can never keep an older set in use. Without it
 * we go directly to the production R2-backed CDN.
 *
 * In `npm run dev` we route through Vite's `/samples-cdn` proxy
 * (see `vite.config.ts`; `SAMPLES_PROXY_TARGET` points it at a local server)
 * — the R2 bucket's CORS allow-list is locked to https://notefall.app, so a
 * direct cross-origin fetch from localhost would be blocked. Going through the
 * proxy makes the request same-origin and CORS-free.
 *
 * Cache Storage (see `sampleCache.ts`) absorbs the one-time download —
 * subsequent loads return from disk without touching the network, so there's
 * no UX cost to always hitting the CDN on first play.
 */
const SAMPLES_ROOT_URL =
  (import.meta.env.VITE_SAMPLES_ROOT_URL as string | undefined)?.replace(/\/$/, '') ||
  (import.meta.env.DEV ? '/samples-cdn' : 'https://samples.notefall.app')
const SAMPLES_BASE_URL = `${SAMPLES_ROOT_URL}/${SAMPLE_SET}`

/** Cross-fade (s) between the old and the new reverb IR when it changes while playing. */
const IR_CROSSFADE = 0.04

const FADE_STEPS = 32
const FADE_IN = Float32Array.from({ length: FADE_STEPS }, (_, i) => Math.sin((i / (FADE_STEPS - 1)) * Math.PI / 2))
const FADE_OUT = Float32Array.from({ length: FADE_STEPS }, (_, i) => Math.cos((i / (FADE_STEPS - 1)) * Math.PI / 2))

export type LoadProgress = { loaded: number; total: number }

/**
 * Why a note starts, for the sample store's counters: a `song` note (prefetched ahead: a miss is a late note), a
 * `live` one (played by the user: a miss delays it), anything else (after a seek, an editor preview) is delayed
 * without counting as late.
 */
export type NoteOrigin = 'song' | 'live' | 'other'

/** A note released before its sample was decoded still sounds for at least this long (s). */
const MIN_DELAYED_HOLD = 0.06
/** A pin on a voice's samples is dropped this long after its stop call even if the voice never reports its end (s). */
const PIN_SAFETY_S = 60

export type PianoInstrument = {
  readonly context: BaseAudioContext
  /**
   * Schedule a note. `atAudioTime` is in the AudioContext clock; default = now.
   * `stopId` should be unique per voice so the returned StopFn only stops THIS
   * voice — smplr's default stopId is the midi number, which makes
   * back-to-back notes of the same pitch interfere with each other.
   */
  start(
    midi: number,
    velocity: number,
    atAudioTime?: number,
    stopId?: string,
    cutoffHz?: number,
    origin?: NoteOrigin,
  ): StopFn
  stopAll(): void
  /**
   * The samples (decoded on demand, encoded files resident: see `sampleStore.ts`). The realtime engine prefetches
   * through it; the offline export reads the realtime piano's store as a donor (`CreatePianoOptions.donor`).
   */
  readonly store: SampleStore
  /** The samples a note of `velocity` (0..1, as passed to `start`) at `midi` plays (none outside A0..C8). */
  namesFor(midi: number, velocity: number): string[]
  /** Decodes `names` ahead of use (no wait, no protection: see `store.setWanted`). */
  prefetch(names: readonly string[], priority?: DecodePriorityValue): void
  /**
   * The noise of the damper pedal going down / up (`pedalNoise.ts`), through
   * the same chain as the notes (master, EQ, direct / reverb). `strength` 0..1
   * picks the recording and its level; nothing sounds at volume 0.
   */
  pedalNoise(kind: PedalNoiseKind, strength: number, atAudioTime?: number): void
  /** The pedal noise volume (0 = silent, 1 = the recorded level, up to 0.5). */
  setPedalNoise(volume: number): void
  /** Master output gain. Linear scale: 0 = silent, 1 = unity, >1 = boost. */
  setVolume(value: number): void
  /** The piano's own gain in dB (`pianoGain.ts`), after the reverb and before the limiter. */
  setGain(db: number): void
  /** Start reading the output level (after the limiter); close it when done. Realtime only. */
  openLevelTap(): LevelTap
  /**
   * The whole reverb chain in one call (see `ReverbConfig`): the room (size,
   * decay, bass / treble decay, early reflections, width), the wet path
   * (amount, pre-delay, hi / lo cut) and the listening position, which moves
   * only the direct sound and the reflections' timing. The impulse response
   * is rebuilt (coalesced to one rebuild per frame) only when one of its own inputs changed.
   */
  setReverb(config: ReverbConfig): void
  /**
   * Release/decay time applied when a held note is stopped. Maps to smplr's
   * `decayTime` start option. Smaller values = sharper cutoff; larger = the
   * note rings out longer. Affects all notes triggered after the call.
   */
  setReleaseTime(seconds: number): void
  /** Pitch detune in cents applied to subsequent notes. */
  setDetune(cents: number): void
  /** Parametric master EQ (`audio/eq.ts`); an empty list is a bypass. */
  setEq(nodes: readonly EqNode[]): void
  /**
   * Adjust how much of smplr's built-in quadratic velocity-to-gain
   * curve we cancel out via the per-layer group `volume`. See
   * `pianoDescriptor.applyVelocityCompensation`. 0 = leave
   * smplr's default attenuation in place; 1 = neutralise it
   * entirely. Changes apply to subsequent voices only.
   */
  setVelocityCompensation(compensation: number): void
  dispose(): void
}

/** Limiter threshold (dBFS). */
const LIMITER_THRESHOLD_DB = -3
/** Make-up gain the DynamicsCompressorNode adds by itself at this setting (measured). */
const LIMITER_MAKEUP_DB = 1.71


/**
 * The bitKlavier Grand (Piano Bar, 16 vel layers, 30 sampled roots) via
 * smplr. Same effect-chain wiring is shared between the realtime engine and
 * the offline export — see `pianoDescriptor.ts` for the descriptor,
 * `reverbIr.ts` for the reverb and `sampleCache.ts` for the Cache Storage
 * persistence layer.
 */
export type CreatePianoOptions = {
  /**
   * Override smplr's note Scheduler. The default `Scheduler` polls a
   * `setInterval` to dispatch queued events whose time exceeds the
   * lookahead window (~100 ms by default) — dead in an
   * `OfflineAudioContext`, where `currentTime` jumps from 0 to the
   * buffer length over a single `startRendering()` call and the
   * interval never gets to fire. Pass a Scheduler with a very large
   * `lookaheadMs` (e.g. `Number.POSITIVE_INFINITY`) so EVERY scheduled
   * event satisfies the synchronous-dispatch branch of `schedule()`.
   * The realtime engine leaves this undefined and gets the default.
   */
  scheduler?: Scheduler
  /**
   * The realtime piano's store, for the offline export: its encoded files are used instead of fetching again, and
   * its resident buffers at the export's own rate are adopted instead of decoded (never mutated or evicted from
   * here). An export whose rate differs decodes its own, as before.
   */
  donor?: SampleStore
  /** Decoded budget in bytes (default `SAMPLE_BUDGET_BYTES_48K` scaled by the context's rate). */
  budgetBytes?: number
}

/**
 * What smplr gets as its buffer map: a `get` that answers from the store's resident buffers (smplr resolves a
 * buffer synchronously when a voice starts). A name that is not resident is a note smplr drops silently, so it is
 * counted: `createPiano`'s `start` waits for the decode first, and the offline export awaits each slice's samples,
 * so the counter must stay 0.
 */
class StoreBufferMap extends Map<string, AudioBuffer> {
  constructor(private readonly store: SampleStore) {
    super()
  }
  override get(name: string): AudioBuffer | undefined {
    const b = this.store.get(name)
    if (!b) this.store.noteDropped()
    return b
  }
}

/** The format smplr's own loader would pick for `formats` (the first this browser plays; Safari skips Ogg). */
function pickFormat(formats: readonly string[]): string {
  if (typeof document !== 'undefined') {
    const ua = navigator.userAgent
    const skipOgg = ua.includes('Safari') && !ua.includes('Chrome') && !ua.includes('Chromium')
    const audio = document.createElement('audio')
    const ok = (t: string) => audio.canPlayType(t) === 'probably' || audio.canPlayType(t) === 'maybe'
    for (const f of formats) {
      if (skipOgg && f === 'ogg') continue
      if (ok(`audio/${f}`) || (f === 'm4a' && ok('audio/aac'))) return f
    }
  }
  return formats[0] ?? 'ogg'
}

/**
 * smplr's loader slot, filled differently: it downloads the ENCODED files into the store (Cache Storage as before)
 * and decodes nothing; the buffer map it returns reads from the store. Loading is done when the download is.
 */
class PianoSampleLoader extends SampleLoader {
  constructor(
    context: BaseAudioContext,
    private readonly storage: ReturnType<typeof createSampleStorage>,
    private readonly store: SampleStore,
  ) {
    super(context as AudioContext, { storage })
  }
  override async load(
    json: SmplrJson,
    onProgress?: ((loaded: number, total: number) => void) | { onProgress?: (loaded: number, total: number) => void },
  ): Promise<Map<string, AudioBuffer>> {
    const cb = typeof onProgress === 'function' ? onProgress : onProgress?.onProgress
    const format = pickFormat(json.samples.formats)
    const base = json.samples.baseUrl.replace(/\/$/, '')
    const names = [...new Set(json.groups.flatMap((g) => g.regions.map((r) => r.sample)))]
    const total = names.length
    let loaded = 0
    await Promise.all(
      names.map(async (name) => {
        if (!this.store.hasEncoded(name)) {
          const url = `${base}/${name}.${format}`
          try {
            const res = await this.storage.fetch(url)
            if (res.status === 200) this.store.setEncoded(name, await res.arrayBuffer())
            else console.warn('Error loading buffer. Invalid status: ', res.status, url)
          } catch (err) {
            console.warn('Error loading buffer', err, url)
          }
        }
        loaded++
        cb?.(loaded, total)
      }),
    )
    return new StoreBufferMap(this.store)
  }
}

export async function createPiano(
  context: BaseAudioContext = Tone.getContext().rawContext as AudioContext,
  onProgress?: (p: LoadProgress) => void,
  options?: CreatePianoOptions,
): Promise<PianoInstrument> {

  // Signal chain:
  //   piano -> masterGain -> eq[0..5] -> split:
  //     ├─ dryLP ─> width matrix ─> dryGain ───────────────────────────┐
  //     └─ preDelay ─> lowCut(HP) ─> convolver A|B (cross-faded) ─> hiCut(LP) ─> wetGain ┴─> distanceTrim ─> pianoGain ─> limiter ─> destination
  // Master volume sits before EQ + split so it scales everything equally.
  // EQ before reverb so the reverb tail inherits the user's tone shaping.
  // The direct sound's gain / low-pass / width come from the listening
  // position (`listening.ts`); the wet amount is its own gain, so moving the
  // position changes the balance without touching the reverb itself, and
  // `distanceTrim` keeps the overall loudness about steady. The wet chain
  // shapes WHAT goes into the reverb (pre-delay, HP) and tames the tail's
  // brightness after the convolution (hi cut); damping lives in the IR.
  const masterGain = context.createGain()
  const dryGain = context.createGain()
  const wetGain = context.createGain()
  // Direct sound: low-pass (air / off-axis loss) -> width matrix -> gain.
  // The forced-stereo input keeps a mono source from losing a channel in the
  // matrix.
  const dryIn = context.createGain()
  dryIn.channelCount = 2
  dryIn.channelCountMode = 'explicit'
  dryIn.channelInterpretation = 'speakers'
  const dryLp = context.createBiquadFilter()
  dryLp.type = 'lowpass'
  dryLp.Q.value = Math.SQRT1_2
  const drySplit = context.createChannelSplitter(2)
  const dryMerge = context.createChannelMerger(2)
  // out L = a·L + b·R, out R = b·L + a·R with a = (1 + w) / 2, b = (1 - w) / 2.
  const matrix = { ll: context.createGain(), rl: context.createGain(), lr: context.createGain(), rr: context.createGain() }
  const distanceTrim = context.createGain()
  // The user's piano gain: its own node so nothing else rewrites it.
  const pianoGain = context.createGain()
  const preDelay = context.createDelay(1.0) // 1 s headroom — UI caps well below
  const lowCut = context.createBiquadFilter()
  lowCut.type = 'highpass'
  lowCut.frequency.value = 100
  lowCut.Q.value = 0.7
  const hiCut = context.createBiquadFilter()
  hiCut.type = 'lowpass'
  hiCut.frequency.value = 8000
  hiCut.Q.value = 0.7
  // Two convolvers, each behind its own gain: a new IR goes into the idle one
  // and the two cross-fade, because swapping the buffer of a convolver that is
  // sounding clicks (its output jumps to the new IR's response).
  const convolvers = [context.createConvolver(), context.createConvolver()]
  const convGains = [context.createGain(), context.createGain()]
  // The IR's own level is calibrated (`TAIL_LEVEL` in reverbIr.ts), so the
  // node's automatic loudness normalisation stays off: with it on, a longer
  // decay or a bigger room would be scaled back to the same power. Must be set
  // before the buffer.
  for (const c of convolvers) c.normalize = false
  convGains[0].gain.value = 1
  convGains[1].gain.value = 0
  let activeConv = 0
  let hasIr = false
  let fadeEndsAt = 0
  // Safety limiter at the very end (realtime and offline alike): a loud chord
  // plus the reverb must not clip. Fast attack, high ratio, hard knee; the
  // node's built-in ~6 ms look-ahead catches the first transient. The spec's
  // automatic make-up gain lifts everything by `LIMITER_MAKEUP_DB`, which
  // `limiterTrim` takes back so the limiter is invisible below threshold.
  const limiter = context.createDynamicsCompressor()
  limiter.threshold.value = LIMITER_THRESHOLD_DB
  limiter.knee.value = 0
  limiter.ratio.value = 20
  limiter.attack.value = 0.003
  limiter.release.value = 0.12
  const limiterTrim = context.createGain()
  limiterTrim.gain.value = Math.pow(10, -LIMITER_MAKEUP_DB / 20)
  // The reverb's current settings. The IR depends on the room and on the
  // source-to-listener distance only; everything else is node parameters.
  let cfg: ReverbConfig | null = null
  let irKey = ''
  let irEnergy = 0
  const irParamsOf = (c: ReverbConfig): ReverbParams => ({
    size: c.size,
    decayTime: c.decayTime,
    bassRatio: c.bassRatio,
    damping: c.damping,
    earlyLevel: c.earlyLevel,
    width: c.width,
    distance: listeningMetres(c.distance),
  })
  const buildIr = (c: ReverbConfig) => {
    const params = irParamsOf(c)
    const ir = createReverbIr(context, params)
    // The key and the energy are taken only once the IR is in place (below): a throw on the way
    // must leave `setReverb` seeing the old key, so the same config tries again instead of
    // looking built while nothing is audible.
    const key = JSON.stringify(params)
    if (!hasIr) {
      // First IR (or the offline render's only one): nothing is sounding yet.
      convolvers[activeConv].buffer = ir.buffer
      hasIr = true
      irEnergy = ir.pianoEnergy
      irKey = key
      return
    }
    const next = 1 - activeConv
    convolvers[next].buffer = ir.buffer
    const now = context.currentTime
    const end = now + IR_CROSSFADE
    // Equal power (the two IRs' tails are not correlated): cos out, sin in.
    // Curves, not ramps: `smoothRelease` turns a linear ramp to 0 into an
    // exponential release, which would dip the sum.
    for (const [i, curve] of [[activeConv, FADE_OUT], [next, FADE_IN]] as const) {
      const g = convGains[i].gain
      g.cancelScheduledValues(now)
      g.setValueCurveAtTime(curve, now, IR_CROSSFADE)
    }
    activeConv = next
    fadeEndsAt = end
    irEnergy = ir.pianoEnergy
    irKey = key
    // Once it is silent, the faded-out convolver drops its IR (no idle
    // convolution); the offline render never swaps after the first IR.
    if (!(context instanceof OfflineAudioContext)) {
      setTimeout(() => {
        if (activeConv === next && !disposed) convolvers[1 - next].buffer = null
      }, IR_CROSSFADE * 1000 + 60)
    }
  }
  // No IR until the first `setReverb` (the caller always sends one right after
  // creating the piano), so the default room is not built twice.

  // Coalesced IR rebuild. Building the IR (image sources + nine band-
  // filtered noise tails) takes ~20-130 ms, so dragging an IR-affecting
  // slider at 60 fps would otherwise rebuild the buffer every pointermove and
  // saturate the main thread. Setter calls in the same frame coalesce to a
  // single rebuild on the next animation frame.
  let irRebuildPending = false
  const scheduleIrRebuild = () => {
    if (irRebuildPending) return
    irRebuildPending = true
    // requestAnimationFrame keeps the cadence aligned to the screen and
    // automatically yields to the rest of the frame's work, but it never
    // fires in a hidden tab (background playback is supported, and the wet
    // path would stay silent), so a timer backs it up: whichever comes first
    // runs the rebuild, the other finds it done. An offline render context
    // takes a microtask instead: the exporter applies every setting and
    // starts rendering without waiting for a frame, so a rebuild left for
    // the next rAF would miss the render and the export would use the default
    // IR instead of the user's settings.
    let timer = 0
    let raf = 0
    const flush = () => {
      if (timer) clearTimeout(timer)
      if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      timer = 0
      raf = 0
      irRebuildPending = false
      if (!cfg || disposed) return
      // A cross-fade in progress owns both convolvers: wait for it to end.
      if (context.currentTime < fadeEndsAt) {
        irRebuildPending = true
        timer = window.setTimeout(flush, Math.ceil((fadeEndsAt - context.currentTime) * 1000) + 5)
        return
      }
      buildIr(cfg)
      applyMix(cfg)
    }
    if (
      !(context instanceof OfflineAudioContext) &&
      typeof requestAnimationFrame === 'function'
    ) {
      raf = requestAnimationFrame(flush)
      timer = window.setTimeout(flush, document.hidden ? 0 : 100)
    } else {
      queueMicrotask(flush)
    }
  }

  // The first apply, and every apply in an offline render, sets the values
  // outright: a ramp from the nodes' defaults (a 350 Hz low-pass, unity gains)
  // would leave the first ~100 ms of a render dull and quiet, and a render has
  // nothing to click against.
  const offline = context instanceof OfflineAudioContext
  let mixApplied = false
  const ramp = (param: AudioParam, value: number, tc = 0.02) => {
    if (offline || !mixApplied) {
      param.cancelScheduledValues(0)
      param.value = value
      return
    }
    const now = context.currentTime
    param.cancelScheduledValues(now)
    param.setTargetAtTime(value, now, tc)
  }
  /** Node settings that follow the config without an IR rebuild. */
  const applyMix = (c: ReverbConfig) => {
    const dry = dryMix(c.distance)
    const amount = c.enabled ? Math.max(0, c.amount) : 0
    ramp(dryGain.gain, dry.gain)
    ramp(dryLp.frequency, Math.min(dry.cutoff, context.sampleRate * 0.45))
    ramp(dryLp.Q, dry.q)
    const a = (1 + dry.width) / 2, b = (1 - dry.width) / 2
    ramp(matrix.ll.gain, a); ramp(matrix.rr.gain, a)
    ramp(matrix.rl.gain, b); ramp(matrix.lr.gain, b)
    ramp(wetGain.gain, amount)
    ramp(distanceTrim.gain, loudnessTrim(c.distance, amount * amount * irEnergy))
    ramp(preDelay.delayTime, Math.max(0, Math.min(0.5, c.preDelay)))
    ramp(hiCut.frequency, Math.max(200, Math.min(20000, c.hiCut)))
    ramp(lowCut.frequency, Math.max(20, Math.min(2000, c.lowCut)))
    mixApplied = true
  }

  // Parametric EQ (audio/eq.ts): crossfading chain, the same one offline and realtime.
  const eq = createEqChain(context)

  masterGain.gain.value = 1
  dryLp.frequency.value = Math.min(20000, context.sampleRate * 0.45)
  dryGain.gain.value = 1
  wetGain.gain.value = 0.3
  distanceTrim.gain.value = 1
  matrix.ll.gain.value = 1
  matrix.rr.gain.value = 1
  matrix.rl.gain.value = 0
  matrix.lr.gain.value = 0

  // Wire master → eq chain (in series) → split to dry/wet
  masterGain.connect(eq.input)
  const lastEq = eq.output
  lastEq.connect(dryIn)
  lastEq.connect(preDelay)
  dryIn.connect(dryLp)
  dryLp.connect(drySplit)
  drySplit.connect(matrix.ll, 0); drySplit.connect(matrix.lr, 0)
  drySplit.connect(matrix.rl, 1); drySplit.connect(matrix.rr, 1)
  matrix.ll.connect(dryMerge, 0, 0); matrix.rl.connect(dryMerge, 0, 0)
  matrix.lr.connect(dryMerge, 0, 1); matrix.rr.connect(dryMerge, 0, 1)
  dryMerge.connect(dryGain)
  dryGain.connect(distanceTrim)
  preDelay.connect(lowCut)
  for (let i = 0; i < 2; i++) {
    lowCut.connect(convolvers[i])
    convolvers[i].connect(convGains[i])
    convGains[i].connect(hiCut)
  }
  hiCut.connect(wetGain)
  wetGain.connect(distanceTrim)
  distanceTrim.connect(pianoGain)
  pianoGain.connect(limiter)
  limiter.connect(limiterTrim)
  limiterTrim.connect(context.destination)

  // smplr's signature is typed against AudioContext, but it only calls
  // BaseAudioContext APIs (AudioBufferSourceNode, GainNode). The cast lets
  // us share createPiano between the realtime engine and the offline
  // exporter without duplicating the effect-chain wiring.
  //
  // The prepared samples start with a 1 ms fade-in
  // (`scripts/prepare-bitklavier.mjs`), so no fade-in storage wrapper is
  // needed here.
  // Hold a reference to the descriptor so `setVelocityCompensation`
  // can mutate per-group `volume` later — smplr re-reads these on
  // every `piano.start()` (RegionMatcher stores `groupRef`).
  const descriptor = buildPianoDescriptor(SAMPLES_BASE_URL)
  const store = new SampleStore({
    context,
    budgetBytes: options?.budgetBytes,
    permanent: PEDAL_SAMPLE_NAMES,
    donor: options?.donor,
  })
  if (options?.donor) store.adoptEncoded(options.donor)
  const loader = new PianoSampleLoader(context, createSampleStorage(), store)
  const piano = new Smplr(
    context as AudioContext,
    descriptor,
    {
      destination: masterGain,
      loader,
      velocity: 100,
      scheduler: options?.scheduler,
      onLoadProgress: (p) =>
        onProgress?.({ loaded: p.loaded, total: p.total }),
    },
  )
  await piano.load
  // The pedal noises are small and always resident (no note ever waits for them).
  await store.ensure(PEDAL_SAMPLE_NAMES, DecodePriority.Urgent)

  // Per-voice options applied at start time. Held as closure variables and
  // mutated by setters so changes reach subsequent notes without rebuilding
  // the sampler.
  let releaseTime = 0.3
  let pedalNoiseVolume = 0
  let pedalNoiseSeq = 0
  let detuneCents = 0
  // Idempotency flag so dispose() is safe to call multiple times — Web
  // Audio's `node.disconnect()` throws `InvalidAccessError` if the node
  // already has no outgoing connections, which would surface here when a
  // caller tears down on both the abort path and the success path.
  let disposed = false
  let volumeSet = false
  let gainSet = false
  // Notes waiting for their sample to be decoded; `stopAll` and `dispose` cancel them.
  const waiting = new Set<{ cancelled: boolean; cancel: () => void }>()
  const toV127 = (velocity: number) => Math.max(1, Math.min(127, Math.round(velocity * 127)))

  return {
    context,
    store,
    namesFor(midi, velocity) {
      if (midi < PIANO_LOW_MIDI || midi > PIANO_HIGH_MIDI) return []
      return pianoSampleNames(midi, toV127(velocity))
    },
    prefetch(names, priority = DecodePriority.Song) {
      if (offline) return
      void store.ensure(names, priority)
    },
    start(midi, velocity, atAudioTime, stopId, cutoffHz, origin = 'live') {
      // Below A0 sit the pedal noises' pseudo-notes: a note there (a song
      // or a transposed one) must never play them.
      if (midi < PIANO_LOW_MIDI || midi > PIANO_HIGH_MIDI) return () => {}
      const v127 = toV127(velocity)
      const names = pianoSampleNames(midi, v127)
      const voice = (time: number | undefined, onEnded?: () => void): StopFn =>
        piano.start({
          note: midi,
          velocity: v127,
          time,
          stopId,
          // Per-note release. smplr's NoteEvent.ampRelease maps to the voice's
          // amplitude envelope release time (seconds).
          ampRelease: releaseTime,
          detune: detuneCents,
          // Soft pedal: a per-note low-pass, only when asked (`softPedal.ts`).
          lpfCutoffHz: cutoffHz,
          onEnded,
        })
      // The offline export awaits each slice's samples before scheduling it (nothing to wait for here).
      if (offline) return voice(atAudioTime)
      // A voice keeps its samples resident while it sounds (its end is reported by smplr; a safety timer covers a
      // voice that never starts, e.g. a note cancelled before its time).
      const startVoice = (time: number | undefined): StopFn => {
        const release = store.pin(names)
        let timer: ReturnType<typeof setTimeout> | undefined
        const done = () => {
          if (timer) clearTimeout(timer)
          release()
        }
        const stop = voice(time, done)
        return (t) => {
          if (!timer) timer = setTimeout(done, PIN_SAFETY_S * 1000)
          stop(t)
        }
      }
      if (names.length === 0 || store.allResident(names)) return startVoice(atAudioTime)

      // Not decoded yet: the note waits for its own sample (never another layer or key) and is never dropped.
      const wall0 = performance.now()
      const t0 = context.currentTime
      const unpin = store.pin(names)
      const entry = { cancelled: false, cancel: () => {} }
      let real: StopFn | null = null
      let held: number | null = null
      entry.cancel = () => {
        entry.cancelled = true
        unpin()
      }
      waiting.add(entry)
      void store.ensure(names, DecodePriority.Urgent).then(() => {
        waiting.delete(entry)
        if (entry.cancelled) return
        const waited = performance.now() - wall0
        store.noteMiss(origin === 'live' ? 'live' : origin === 'song' ? 'song' : 'other', waited)
        const nowT = context.currentTime
        // A time still ahead stays; one already gone means "now".
        const startAt = atAudioTime !== undefined && atAudioTime > nowT ? atAudioTime : undefined
        real = startVoice(startAt)
        unpin()
        // Released while it waited: it sounds for as long as the key was held (at least a moment), then releases.
        if (held !== null) real((startAt ?? nowT) + held)
      })
      return (time) => {
        if (real) {
          real(time)
          return
        }
        if (entry.cancelled || held !== null) return
        const at = time ?? context.currentTime
        held = Math.max(MIN_DELAYED_HOLD, at - (atAudioTime ?? t0))
      }
    },
    stopAll() {
      for (const w of waiting) w.cancel()
      waiting.clear()
      piano.stop()
    },
    pedalNoise(kind, strength, atAudioTime) {
      if (pedalNoiseVolume <= 0) return
      const v = pedalNoiseVoice(kind, strength, pedalNoiseVolume)
      // Straight to smplr: no detune, no release time (the recording ends itself).
      piano.start({ note: v.note, velocity: v.velocity, time: atAudioTime, stopId: `pedal${pedalNoiseSeq++}` })
    },
    setPedalNoise(volume) {
      pedalNoiseVolume = Math.max(0, Math.min(0.5, volume))
    },
    setVolume(value) {
      // Clamp to non-negative; >1 is allowed for boost (caller's choice).
      const target = Math.max(0, value)
      // The first call and every offline one set the value outright (see `ramp`).
      if (offline || !volumeSet) {
        volumeSet = true
        masterGain.gain.cancelScheduledValues(0)
        masterGain.gain.value = target
        return
      }
      const now = context.currentTime
      masterGain.gain.cancelScheduledValues(now)
      masterGain.gain.setTargetAtTime(target, now, 0.01)
    },
    setGain(db) {
      const target = dbToGain(clampPianoGainDb(db))
      // Outright the first time and offline (see `ramp`); smoothed while playing.
      if (offline || !gainSet) {
        gainSet = true
        pianoGain.gain.cancelScheduledValues(0)
        pianoGain.gain.value = target
        return
      }
      const now = context.currentTime
      pianoGain.gain.cancelScheduledValues(now)
      pianoGain.gain.setTargetAtTime(target, now, 0.02)
    },
    openLevelTap() {
      return openLevelTap(context, limiterTrim, limiter)
    },
    setReverb(config) {
      cfg = { ...config }
      applyMix(cfg)
      if (JSON.stringify(irParamsOf(cfg)) !== irKey) scheduleIrRebuild()
    },
    setReleaseTime(seconds) {
      releaseTime = Math.max(0.01, Math.min(5, seconds))
    },
    setDetune(cents) {
      detuneCents = Math.max(-1200, Math.min(1200, cents))
    },
    setEq(nodes) {
      eq.setNodes(nodes)
    },
    setVelocityCompensation(compensation) {
      const c = Math.max(0, Math.min(1, compensation))
      applyVelocityCompensation(descriptor, c)
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const w of waiting) w.cancel()
      waiting.clear()
      store.dispose()
      // Sever the entire effect chain so any still-pending offline
      // render pumps silence through (cheap) instead of continuing to
      // process the convolver + EQs (expensive). Without this, a
      // user-cancelled offline export keeps the OfflineAudioContext
      // burning CPU for tens of seconds after Cancel — `startRendering()`
      // has no abort API and the render only finishes when its full
      // buffer length elapses. Each `disconnect()` is wrapped because
      // the node may already have no outgoing edge in some teardown
      // orderings, which would otherwise throw InvalidAccessError.
      const safeDisconnect = (node: AudioNode) => {
        try {
          node.disconnect()
        } catch {
          /* already disconnected */
        }
      }
      try {
        piano.disconnect()
      } catch {
        /* ignore */
      }
      safeDisconnect(masterGain)
      eq.dispose()
      safeDisconnect(dryGain)
      safeDisconnect(dryIn)
      safeDisconnect(dryLp)
      safeDisconnect(drySplit)
      safeDisconnect(dryMerge)
      for (const g of Object.values(matrix)) safeDisconnect(g)
      safeDisconnect(distanceTrim)
      safeDisconnect(pianoGain)
      safeDisconnect(preDelay)
      safeDisconnect(lowCut)
      for (const c of convolvers) safeDisconnect(c)
      for (const g of convGains) safeDisconnect(g)
      safeDisconnect(hiCut)
      safeDisconnect(wetGain)
      safeDisconnect(limiter)
      safeDisconnect(limiterTrim)
    },
  }
}
