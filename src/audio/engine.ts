import * as Tone from 'tone'
import type { EqNode } from './eq'
import type { ParsedSong } from '../midi/types'
import {
  buildSpeedMap,
  EMPTY_SPEED_MAP,
  midiToTimeline,
  timelineToMidi,
  type SpeedMap,
  type SpeedPoint,
} from '../midi/speedMap'
import {
  createPiano,
  type PianoInstrument,
  type LoadProgress,
} from './sampler'
import type { LevelTap } from './levelTap'
import { masterBus, type MasterBus } from './masterBus'
import { now } from './clock'
import { devNoAudio } from '../dev/mode'
import { startAudioContext } from './startContext'
import { pedalLift } from './pedalDepth'
import { PedalFade, pedalAtKeyUp } from './pedalFade'
import { track } from '../usage'
import { waitBucket, type UsageEvents } from '../usage/events'
import { PedalNoiseTracker } from './pedalNoise'
import { softPedalNote, softValueAt } from './softPedal'
import { holdRelease } from './smoothRelease'
import {
  DEFAULT_VELOCITY_CURVE,
  clampVelocityCurve,
  evaluateVelocityCurve,
  type VelocityCurve,
} from './velocityCurve'
import { DEFAULT_VELOCITY_COMPENSATION, neighbourSampleNames } from './pianoDescriptor'
import { DecodePriority, type SampleStore, type SampleStoreStats } from './sampleStore'
import type { ReverbConfig } from './reverbConfig'
import { BUILTIN_PIANO_SOURCE, type PianoSource } from './pianoSource'

type ActiveNote = {
  id: number
  midi: number
  endTime: number
  /** When the key was struck, on `now()`'s clock. */
  struck: number
  stop: (time?: number) => void
}

/**
 * Buffer in seconds added when calling `stop` so it always lands after the
 * scheduled `start` time (which uses a 15 ms lookahead). Without this,
 * `voice.stop()` defaults to `ctx.currentTime` and — if the note's start was
 * scheduled in the future — the source is cancelled before it ever plays.
 * Symptom: silently dropped notes at high playback speed when many notes
 * collapse into a single frame.
 */
const STOP_BUFFER = 0.02

/**
 * Background-tab ticking. `requestAnimationFrame` (which drives `useFrame`
 * → `tick()`) is paused while `document.hidden = true`, so notes scheduled
 * during the hidden period pile up and burst at once on return. A Web Worker
 * timer is exempt from main-thread throttling and keeps the scheduler running.
 * 25 ms gives ~40 Hz tick rate, well within the 15 ms audio lookahead window.
 */
const TICK_INTERVAL_MS = 25

/** Seconds of playback (wall clock) whose samples are decoded ahead of the playhead. */
const PREFETCH_AHEAD_S = 6
/** Seconds behind the playhead kept ready while paused (notes that rise as a trail still on screen). */
const PREFETCH_BEHIND_S = 2
/** The prefetch window is recomputed at most this often while playing (ms). */
const PREFETCH_EVERY_MS = 250
/**
 * Seconds of playback the window always keeps ready whatever the budget (the store goes over its budget rather than
 * play a note late); only what lies beyond them is held to `PREFETCH_BUDGET_SHARE` of the budget (estimated decoded bytes).
 */
const PREFETCH_MUST_S = 3
const PREFETCH_BUDGET_SHARE = 0.7
/** The velocity touch / mouse / PC-keyboard input sends (Keyboard.tsx, pcInput.ts). */
export const FIXED_LIVE_VELOCITY = 0.78
/** Most estimated decoded bytes the editor focus (all layers of the selected keys) may hold. */
const EDITOR_FOCUS_MAX_BYTES = 256 * 1024 * 1024

/**
 * Tail of song time we keep ticking after the last MIDI event before stopping
 * playback (when loop is off). Lets the in-flight visuals — falling notes
 * still rising/landing, hit-line particles (~2.5s lifetime by default),
 * landing flashes — and the reverb wash play out instead of getting cut
 * off. Tuned to be just longer than the longest natural decay so the player
 * doesn't feel stuck waiting at 100%. Loop mode bypasses this so the loop
 * point is exactly the song end with no audible gap.
 */
const SONG_TAIL_SECONDS = 5

/** Note triggered live by the user (touch/click), independent of song timeline. */
export type LiveNote = {
  id: number
  midi: number
  velocity: number
  startTime: number // clock.now() at trigger
  endTime: number | null // null while still held
}

export type KeyEventListener = (
  event:
    | {
        type: 'on'
        midi: number
        velocity: number
        songTime: number
        /** Source track index for song-driven notes; undefined for
         *  live input (touch / MIDI device / PC keyboard) and previews.
         *  Visual subsystems (particles, key glow) use this to resolve
         *  the per-track colour from settings.trackColors. */
        track?: number
        /** Song note id (per-note random colours); undefined for live input. */
        id?: number
      }
    | { type: 'off'; midi: number; songTime: number },
) => void

/**
 * Subscriber for "live" input events — fires only for user-initiated input
 * (PC keyboard, on-screen keyboard, physical MIDI device), NOT for song
 * playback. `time` is `clock.now()` at the moment the event
 * was generated. The recorder uses this to capture only what the user
 * actually played.
 */
export type LiveInputListener = (
  event:
    | { type: 'noteOn'; midi: number; velocity: number; time: number }
    | { type: 'noteOff'; midi: number; time: number }
    /** Sustain (CC64), `value` 0..1 as sent (half-pedal depth kept). */
    | { type: 'pedal'; value: number; time: number }
    /** Other pedal CCs (66 sostenuto, 67 soft): recorded, not sounded. */
    | { type: 'control'; number: number; value: number; time: number },
) => void

/** Sends that the piano started loading; the function it returns sends how that ended. */
function countPianoLoad(source: UsageEvents['piano_loaded']['source']) {
  const since = performance.now()
  track('piano_load_started', { source })
  return (outcome: UsageEvents['piano_loaded']['outcome']) =>
    track('piano_loaded', { source, outcome, wait: waitBucket((performance.now() - since) / 1000) })
}

/**
 * Self-driven scheduler. Visual layer reads currentSongTime() each frame and
 * also calls tick() to push due events to the sampler.
 */
export class AudioEngine {
  private piano: PianoInstrument | null = null
  private song: ParsedSong | null = null

  private playing = false
  private starts = 0
  private startedAt = 0 // clock.now() at last play
  private offsetAtStart = 0 // song time at startedAt
  // clock.now() when the realtime AudioContext stopped running during play
  // (null while it runs): the song clock holds until the context runs again.
  private stalledAt: number | null = null

  private rate = 1
  private pedalEnabled = true
  // Master gain — multiplies both sampler and user-audio output.
  private masterVolume = 0.5
  // MIDI sampler-only gain. Applied as `master × midi × (enabled?1:0)`
  // before reaching `piano.setVolume`.
  private midiVolume = 1.0
  private midiEnabled = true
  private loop = false
  private reverb: ReverbConfig | null = null
  private releaseTime = 0.3
  private detuneCents = 0
  private eqNodes: readonly EqNode[] = []
  // Velocity shaping applied to every triggered note (song + live + touch).
  // See `audio/velocityCurve.ts` for the curve format.
  private velocityCurve: VelocityCurve = DEFAULT_VELOCITY_CURVE
  // How much of smplr's built-in quadratic velocity-to-gain we cancel
  // out via per-layer group volume. See
  // `pianoDescriptor.velocityGroupVolumes`.
  private velocityCompensation = DEFAULT_VELOCITY_COMPENSATION
  // Pitch shift in semitones. Applied to song notes here; live MIDI input
  // applies its own copy in midiInput.ts before calling triggerKey, and
  // screen-keyboard touches stay un-shifted (the user clicks visible keys).
  private transpose = 0

  private noteIdx = 0
  private pedalIdx = 0
  private pedalValue = 0 // raw CC64 value (0..1) at the current song time
  // When each pedal goes down / up and the noise it makes (`pedalNoise.ts`).
  private songPedalNoise = new PedalNoiseTracker()
  private livePedalNoise = new PedalNoiseTracker()
  private pedalNoiseVolume = 0.08
  // Soft pedal (CC67, `softPedal.ts`): the user's strength setting and the live pedal's value.
  private softPedalStrength = 1
  private liveSoftValue = 0
  // Live pedal from the user's physical MIDI device. Independent of the
  // song's pedal events and of `pedalEnabled` (the user's physical pedal
  // should always work even when the song's pedal track is muted).
  private livePedalValue = 0

  // notes currently sounding (key still held)
  private active = new Map<number, ActiveNote>()
  // Notes whose key is up and that a pedal holds, or may still catch: under the
  // dampers (`fade.lift` 0) one stays here until its release is over
  // (`pedalFade.ts`). `source` is the pedal it follows, so that one pedal going
  // up releases only its own notes while the other stays down; a note played by
  // the user (`live`) can be caught by either.
  private pedalHeld: Array<{
    midi: number
    fade: PedalFade
    source: 'song' | 'live'
    live: boolean
    struck: number
  }> = []
  // When each key was last struck (`now()`), by the song or the user.
  private lastStrike = new Map<number, number>()

  private listeners = new Set<KeyEventListener>()
  private liveListeners = new Set<LiveInputListener>()

  // Silent / export-only playback. When true, `tick()` emits keyboard
  // listener events (so the visual layer paints the same scene it
  // would during live playback at this song time) but never touches
  // the sampler, AudioContext, or pedal-held audio queue. The video
  // exporter sets this between `beginExportPlayback` and
  // `endExportPlayback`. End-of-song auto-stop is also skipped — the
  // export driver decides when the timeline ends.
  private silent = false
  // Saved values needed to restore the engine after an export pass.
  // Populated by beginExportPlayback, drained by endExportPlayback.
  private savedExportState: {
    rate: number
  } | null = null

  // user-triggered notes (touch/click on the keyboard)
  private liveNotes: LiveNote[] = []
  private liveIdCounter = 0
  // map liveNote.id → its smplr stop fn
  private liveStops = new Map<number, () => void>()

  // Worker-driven ticker that keeps scheduling alive in background tabs
  private tickWorker: Worker | null = null
  private tickWorkerUrl: string | null = null

  // Cached in-flight init. Concurrent callers (e.g. one click triggers
  // a preview while another click triggers another preview before the
  // sampler finishes loading) all share this single promise instead of
  // each kicking off their own ~60 MB sample download.
  private initPromise: Promise<void> | null = null
  private requestedSource: PianoSource = BUILTIN_PIANO_SOURCE
  private builtSource: PianoSource | null = null
  private sourceGeneration = 0

  // ── User-provided accompaniment audio (WAV / MP3 / etc.) ──
  // The decoded buffer + sync offset + volume; the buffer is also used by
  // the offline export pipeline. Realtime playback is wired through a
  // dedicated GainNode so volume changes don't restart the source.
  private videoEndSec = 0
  private userAudioBuffer: AudioBuffer | null = null
  private userAudioOffsetSec = 0
  private userAudioVolume = 1
  // Sync offset for the MIDI track. Shifts the entire song forward in
  // timeline-time so the user can drag the MIDI clip relative to the
  // accompaniment audio. Notes still compare against MIDI-time
  // internally (`n.time` is unchanged); the offset is applied only at
  // the timeline-time ↔ MIDI-time boundary in `tick()`, `seek()`, and
  // `recomputeIndices()`.
  private midiOffsetSec = 0
  private userAudioGain: GainNode | null = null
  private userAudioSource: AudioBufferSourceNode | null = null
  // Non-destructive trim — `[start, end]` window into the underlying
  // MIDI / audio. `end = null` means "use natural end". Trim is in the
  // respective source's own time coordinate: MIDI-time for the MIDI
  // trim, buffer-time (seconds into the decoded AudioBuffer) for the
  // audio trim.
  private midiTrimStart = 0
  private midiTrimEnd: number | null = null
  private userAudioTrimStart = 0
  private userAudioTrimEnd: number | null = null
  // Speed automation curve. Only affects MIDI playback / scheduling;
  // user audio plays at constant rate. See `midi/speedMap.ts` for the
  // coordinate-mapping conventions.
  private speedMap: SpeedMap = EMPTY_SPEED_MAP

  // Samples (`sampleStore.ts`): what is decoded ahead and what is kept for the fixed-velocity live input / the editor.
  private midiConnected = false
  private lastPrefetchAt = 0
  private fixedKey = ''
  private fixedRelease: (() => void) | null = null
  private focusRelease: (() => void) | null = null

  async init(onProgress?: (p: LoadProgress) => void): Promise<void> {
    if (this.piano) return
    // Dev "No audio": skip the ~60 MB sample load; the timeline / listeners still run (see tick()).
    if (devNoAudio()) return
    if (this.initPromise) return this.initPromise
    this.initPromise = (async () => {
      const source = this.requestedSource
      const loaded = countPianoLoad(source.kind === 'sf2' ? 'soundfont' : 'builtin')
      try {
        this.piano = await createPiano(undefined, onProgress, { source })
        this.builtSource = source
        this.piano.setVolume(this.effectiveSamplerVolume())
        if (this.reverb) this.piano.setReverb(this.reverb)
        this.piano.setReleaseTime(this.releaseTime)
        this.piano.setDetune(this.detuneCents)
        this.piano.setVelocityCompensation(this.velocityCompensation)
        this.piano.setEq(this.eqNodes)
        this.piano.setPedalNoise(this.pedalNoiseVolume)
        this.piano.store.setKeepAll(this.midiConnected)
        this.prefetchSong(true)
        this.syncFixedVelocityLayer()
        loaded(this.piano.complete ? 'ok' : 'incomplete')
      } catch (e) {
        loaded('error')
        throw e
      } finally {
        this.initPromise = null
      }
    })()
    return this.initPromise
  }

  /** Before the first `init()` only records the source; afterwards rebuilds the piano from it. */
  async setInstrument(
    source: PianoSource,
    onProgress?: (p: LoadProgress) => void,
  ): Promise<void> {
    this.requestedSource = source
    const generation = ++this.sourceGeneration
    if (this.initPromise) await this.initPromise.catch(() => {})
    if (generation !== this.sourceGeneration) return
    const old = this.piano
    if (!old || this.builtSource === this.requestedSource) return
    this.releaseAll()
    this.piano = null
    this.builtSource = null
    old.dispose()
    await this.init(onProgress)
  }

  isReady(): boolean {
    return this.piano !== null || devNoAudio()
  }

  /** True once the real sampler is loaded (isReady() is also true in dev no-audio mode). */
  hasSampler(): boolean {
    return this.piano !== null
  }

  /** The realtime context's sample rate (null when there is none). */
  contextSampleRate(): number | null {
    try {
      return Tone.getContext().rawContext.sampleRate
    } catch {
      return null
    }
  }

  /**
   * The realtime piano's decoded sample buffers (read-only), or null while it
   * isn't loaded. The offline export plays them through its own context
   * instead of decoding the files a second time.
   */
  sampleStore(): SampleStore | null {
    return this.piano?.store ?? null
  }

  /** The realtime SoundFont piano's buffers (read-only), for the export to share; null for the built-in piano. */
  soundfontBuffers(): NonNullable<PianoInstrument['soundfont']> | null {
    return this.piano?.soundfont ?? null
  }

  /** Counters of the sample store (null while the piano isn't loaded). */
  sampleStats(): SampleStoreStats | null {
    return this.piano?.store.stats ?? null
  }

  isMidiConnected(): boolean {
    return this.midiConnected
  }

  /**
   * A MIDI keyboard is connected: its velocities are anything, so every sample is decoded and kept (in the
   * background, nearest what is played first). When the last device leaves, the store shrinks back to its budget
   * after a grace period.
   */
  setMidiConnected(on: boolean): void {
    if (this.midiConnected === on) return
    this.midiConnected = on
    this.piano?.store.setKeepAll(on)
  }

  /**
   * Master volume — multiplies both the MIDI sampler and the user
   * accompaniment. Equivalent to a "main fader" the user can pull
   * down to silence the whole mix without losing per-source levels.
   */
  setVolume(value: number): void {
    this.masterVolume = value
    this.applyVolumes()
  }

  /** MIDI-only volume. Stacks with master before reaching the sampler. */
  setMidiVolume(value: number): void {
    this.midiVolume = Math.max(0, value)
    this.applyVolumes()
  }

  /**
   * Mute / unmute the MIDI sampler without touching its volume value
   * — toggling back keeps the previously-set midi gain intact. The
   * visual layer (falling notes, key glow, particles) continues to
   * fire either way; only the sampler audio is gated.
   */
  setMidiEnabled(enabled: boolean): void {
    this.midiEnabled = enabled
    this.applyVolumes()
  }

  /** The master gain in dB (`masterGain.ts`): piano and accompaniment alike. */
  setMasterGain(db: number): void {
    this.bus()?.setGain(db)
  }

  /** A reader of the output level (piano and accompaniment), or null without an audio context. */
  openLevelTap(): LevelTap | null {
    return this.bus()?.openLevelTap() ?? null
  }

  /** The realtime context's master bus. */
  private bus(): MasterBus | null {
    try {
      return masterBus(Tone.getContext().rawContext as AudioContext)
    } catch {
      return null
    }
  }

  private effectiveSamplerVolume(): number {
    return this.midiEnabled ? this.masterVolume * this.midiVolume : 0
  }

  /**
   * Recompute and push down the per-source effective gains. Cheap
   * (just a few multiplies + property writes) so we run it on every
   * volume / mute change instead of caching.
   */
  private applyVolumes(): void {
    this.piano?.setVolume(this.effectiveSamplerVolume())
    if (this.userAudioGain) {
      const ctx = this.userAudioGain.context
      const target = this.masterVolume * this.userAudioVolume
      this.userAudioGain.gain.setTargetAtTime(target, ctx.currentTime, 0.01)
    }
  }

  /** The whole reverb (room, amount, listening position, ...). */
  setReverb(config: ReverbConfig): void {
    this.reverb = config
    this.piano?.setReverb(config)
  }

  setReleaseTime(seconds: number): void {
    this.releaseTime = seconds
    this.piano?.setReleaseTime(seconds)
  }

  setDetune(cents: number): void {
    this.detuneCents = cents
    this.piano?.setDetune(cents)
  }

  /** The master EQ's nodes (an empty list = bypass). */
  setEq(nodes: readonly EqNode[]): void {
    this.eqNodes = nodes
    this.piano?.setEq(nodes)
  }

  setVelocityCurve(curve: VelocityCurve): void {
    this.velocityCurve = clampVelocityCurve(curve)
    this.syncFixedVelocityLayer()
    this.prefetchSong(true)
  }
  setVelocityCompensation(c: number): void {
    this.velocityCompensation = Math.max(0, Math.min(1, c))
    this.piano?.setVelocityCompensation(this.velocityCompensation)
  }
  setTranspose(semitones: number): void {
    this.transpose = Math.round(semitones)
    this.prefetchSong(true)
  }
  getTranspose(): number {
    return this.transpose
  }

  /**
   * Apply the user's velocity curve to a 0..1 velocity. The curve's
   * endpoints are fixed at (0,0) and (1,1); interior control points
   * shape the response (low-end lift, high-end ceiling, mid-range
   * compression/expansion).
   */
  private shapeVelocity(velocity: number): number {
    return evaluateVelocityCurve(this.velocityCurve, velocity)
  }

  setRate(rate: number): void {
    const t = this.currentSongTime()
    this.rate = Math.max(0.25, Math.min(4, rate))
    this.startedAt = now()
    this.stalledAt = null
    this.offsetAtStart = t
    // Rate change must rebuild the user-audio source — `playbackRate` is
    // a constructor-time-stable AudioParam on AudioBufferSourceNode but
    // we restart anyway so the in-flight render stays sample-aligned
    // with the new rate from the current playhead. Cheap (just creates
    // a new source pointing at the same buffer).
    if (this.playing) this.restartUserAudioFromCurrent()
  }

  // ─────────── User audio (accompaniment track) ───────────

  /**
   * Attach (or detach with `null`) a decoded accompaniment buffer. The
   * buffer was decoded against a separate `AudioContext` in
   * `userAudio.ts` — `AudioBuffer` is portable across contexts so we
   * can schedule it against Tone's rawContext without a re-decode.
   * Restarts any in-flight playback so the new buffer becomes audible
   * from the current playhead.
   */
  setUserAudio(buffer: AudioBuffer | null): void {
    if (this.userAudioBuffer === buffer) return
    this.userAudioBuffer = buffer
    this.stopUserAudioSource()
    // The last clip went: nothing is left to hold a position in.
    if (!buffer && !this.hasTimeline()) this.stop()
    else if (this.playing) this.startUserAudioFromCurrent()
  }

  /** Sync offset in seconds — audio's t=0 corresponds to this song time. */
  setUserAudioOffset(seconds: number): void {
    if (this.userAudioOffsetSec === seconds) return
    this.userAudioOffsetSec = seconds
    if (this.playing) this.restartUserAudioFromCurrent()
  }

  /**
   * Sync offset in seconds for the MIDI track — the song's t=0 plays
   * at this many seconds into the timeline. Mirror semantics of
   * `setUserAudioOffset`: timeline-time stays the canonical clock,
   * the MIDI is shifted relative to it.
   */
  setMidiOffset(seconds: number): void {
    if (this.midiOffsetSec === seconds) return
    this.midiOffsetSec = seconds
    // Re-walk indices so the next tick's `n.time <= midiSongTime`
    // comparison aligns to the new offset. Without this, dragging the
    // clip during pause would emit stale notes when play resumes.
    if (this.song) this.recomputeIndices(this.currentSongTime())
    this.prefetchSong(true)
  }

  /**
   * Set the MIDI trim window. `start` / `end` are in MIDI-time
   * (matching `n.time`); `end = null` defers to `song.duration`.
   * Notes at `n.time < start` or `n.time >= end` are silenced (and
   * hidden by the visual layer). Notes that span `end` have their
   * note-off clamped to `end` so we don't get hanging sustain.
   * Re-walks the scheduling cursor so a change made mid-play is
   * picked up by the next tick.
   */
  setMidiTrim(start: number, end: number | null): void {
    if (this.midiTrimStart === start && this.midiTrimEnd === end) return
    this.midiTrimStart = start
    this.midiTrimEnd = end
    if (this.song) this.recomputeIndices(this.currentSongTime())
    this.prefetchSong(true)
    // Active notes may now span the new trim end — clamp their
    // endTime so the next tick releases them on time. We don't emit
    // 'off' immediately; the tick's existing endTime≤songTime path
    // will, mirroring the normal note-off lifecycle.
    const effEnd = this.effectiveMidiTrimEnd()
    for (const a of this.active.values()) {
      if (a.endTime > effEnd) a.endTime = effEnd
    }
  }

  /**
   * Set the user-audio trim window. `start` / `end` are in
   * buffer-time (seconds into the decoded AudioBuffer); `end = null`
   * defers to `buffer.duration`. Restarts the source so the new
   * window takes effect immediately.
   */
  setUserAudioTrim(start: number, end: number | null): void {
    if (this.userAudioTrimStart === start && this.userAudioTrimEnd === end) return
    this.userAudioTrimStart = start
    this.userAudioTrimEnd = end
    if (this.playing) this.restartUserAudioFromCurrent()
  }

  private effectiveMidiTrimEnd(): number {
    return this.midiTrimEnd ?? (this.song?.duration ?? Number.POSITIVE_INFINITY)
  }

  private effectiveUserAudioTrimEnd(): number {
    return this.userAudioTrimEnd ?? (this.userAudioBuffer?.duration ?? 0)
  }

  /**
   * Replace the MIDI speed automation curve. Empty `points` resets to
   * constant 1.0. Active scheduling cursor is re-walked so the next
   * tick lands on the right note for the new curve. Note: changing
   * the curve during playback can cause the MIDI playhead to jump in
   * MIDI-time (user audio stays put, since timeline-time is the
   * shared anchor); minor edits near the playhead produce near-zero
   * jumps, so this only matters for sweeping mid-play edits.
   */
  setSpeedAutomation(points: readonly SpeedPoint[]): void {
    this.speedMap = buildSpeedMap(points)
    if (this.song) this.recomputeIndices(this.currentSongTime())
    this.prefetchSong(true)
  }

  setUserAudioVolume(linear: number): void {
    this.userAudioVolume = Math.max(0, linear)
    // Stacks with masterVolume — `applyVolumes` does the multiply and
    // the smooth setTargetAtTime ramp.
    this.applyVolumes()
  }

  /**
   * End time of the user audio in song-time coordinates. 0 when no
   * buffer is loaded. Used by the UI to decide the timeline's right
   * edge (= max(song.duration, userAudioEnd)) and by `tick()` to
   * extend the auto-stop window past the audio's tail.
   */
  userAudioEndSec(): number {
    if (!this.userAudioBuffer) return 0
    return this.userAudioOffsetSec + this.effectiveUserAudioTrimEnd()
  }

  private ensureUserAudioGain(): GainNode | null {
    if (this.userAudioGain) return this.userAudioGain
    // Tone's raw AudioContext is the only running context once the user
    // has started it (startAudioContext); reuse it so the user audio mixes
    // alongside the sampler. Before Tone is started there's nothing
    // playing yet — bail out and let the next `play()` call retry.
    const ctx = Tone.getContext().rawContext as AudioContext
    if (!ctx) return null
    const gain = ctx.createGain()
    gain.gain.value = this.masterVolume * this.userAudioVolume
    gain.connect(masterBus(ctx).accompaniment)
    this.userAudioGain = gain
    return gain
  }

  private stopUserAudioSource(): void {
    if (!this.userAudioSource) return
    try {
      this.userAudioSource.stop()
    } catch {
      /* already stopped — ignore */
    }
    this.userAudioSource.disconnect()
    this.userAudioSource = null
  }

  /**
   * Schedule the user audio source so that `currentSongTime()` already
   * reflects the playback position. Handles three regimes:
   *   - audio hasn't started yet (relPos < 0): delay source.start by |relPos|
   *   - audio is in-flight (0 ≤ relPos < duration): start now, seeking into the buffer
   *   - audio is past its end (relPos ≥ duration): nothing to play
   */
  private startUserAudioFromCurrent(): void {
    if (!this.userAudioBuffer || devNoAudio()) return
    const gain = this.ensureUserAudioGain()
    if (!gain) return
    const ctx = gain.context as AudioContext
    const songTime = this.currentSongTime()
    const relPos = songTime - this.userAudioOffsetSec
    // Trim defines the audible window into the buffer. Outside the
    // window the source produces silence — by passing `duration` to
    // `source.start` we let the audio graph stop the source for us
    // when the trim end is reached.
    const trimStart = Math.max(0, this.userAudioTrimStart)
    const trimEnd = Math.min(this.userAudioBuffer.duration, this.effectiveUserAudioTrimEnd())
    if (trimEnd <= trimStart) return
    if (relPos >= trimEnd) return

    const src = ctx.createBufferSource()
    src.buffer = this.userAudioBuffer
    // Match the song's playback rate so the accompaniment stays in
    // sync at non-1× speeds. Pitch will shift — that's expected for
    // a generic playbackRate slider; users who care about pitch can
    // export at 1× or use a future rubberband-style stretcher.
    src.playbackRate.value = this.rate
    src.connect(gain)
    if (relPos < trimStart) {
      // Trimmed-in head hasn't reached its in-point yet. Delay start
      // by the remaining gap (scaled by rate so a 1.5× tempo
      // proportionally shortens the wait) and play the whole trim
      // window from its in-point.
      const delay = (trimStart - relPos) / this.rate
      src.start(ctx.currentTime + delay, trimStart, trimEnd - trimStart)
    } else {
      // Inside the trim window. Buffer offset = current playhead
      // position; remaining duration = trimEnd - relPos.
      src.start(ctx.currentTime, relPos, trimEnd - relPos)
    }
    this.userAudioSource = src
  }

  private restartUserAudioFromCurrent(): void {
    this.stopUserAudioSource()
    this.startUserAudioFromCurrent()
  }

  setPedalEnabled(enabled: boolean): void {
    this.pedalEnabled = enabled
    // Only release song-pedal-held notes — the user's physical pedal still
    // governs live notes regardless of this song-side toggle.
    if (!enabled) this.flushPedalHeld('song')
  }

  /** Pedal noise volume (`audio/pedalNoise.ts`), 0 = silent. */
  setPedalNoise(volume: number): void {
    this.pedalNoiseVolume = volume
    this.piano?.setPedalNoise(volume)
  }

  /**
   * Live sustain pedal from the user's MIDI device (CC#64, 0..1). A partial
   * value is a half pedal: held notes fade out sooner (`pedalDepth.ts`).
   */
  setLivePedal(value: number): void {
    if (this.livePedalValue === value) return
    this.livePedalValue = value
    this.updatePedalHeld('live', pedalLift(value), now())
    const noise = this.livePedalNoise.feed(value, now())
    if (noise && this.piano) this.piano.pedalNoise(noise.kind, noise.strength)
    this.emitLive({ type: 'pedal', value, time: now() })
  }

  /**
   * The user's MIDI device went away: both live pedals up. Not a pedal move,
   * so it makes no noise (the tracker just takes the state).
   */
  resetLivePedals(): void {
    if (this.liveSoftValue !== 0) {
      this.liveSoftValue = 0
      this.emitLive({ type: 'control', number: 67, value: 0, time: now() })
    }
    if (this.livePedalValue !== 0) {
      this.livePedalValue = 0
      this.livePedalNoise.sync(0)
      this.updatePedalHeld('live', 0, now())
      this.emitLive({ type: 'pedal', value: 0, time: now() })
    }
  }

  /** Soft pedal strength setting, 0 (ignore CC67) .. 1. */
  setSoftPedalStrength(strength: number): void {
    this.softPedalStrength = strength
    this.prefetchSong(true)
  }

  /** Other live pedal CCs: passed to the recorder; the soft pedal (CC67) also shapes the notes played next. */
  setLiveControl(number: number, value: number): void {
    if (number === 67) this.liveSoftValue = value
    this.emitLive({ type: 'control', number, value, time: now() })
  }

  setLoop(loop: boolean): void {
    this.loop = loop
  }

  /**
   * A start of playback that has to wait (for the samples) takes a ticket first. It says false once the start has been
   * taken back: by a pause, a stop, another song, an export, or `dropPendingStart`.
   */
  startTicket(): () => boolean {
    const issued = this.starts
    return () => issued === this.starts
  }

  dropPendingStart(): void {
    this.starts++
  }

  loadSong(song: ParsedSong): void {
    this.dropPendingStart()
    this.releaseAll()
    this.stopUserAudioSource()
    this.song = song
    this.noteIdx = 0
    this.pedalIdx = 0
    this.pedalValue = 0
    this.songPedalNoise.sync(0)
    this.offsetAtStart = 0
    this.startedAt = now()
    this.stalledAt = null
    this.playing = false
    this.prefetchSong(true)
  }

  /**
   * Replace the current song with an edited version while preserving the
   * playhead. Used by the in-app MIDI editor: the user mutates the loaded
   * song in place (delete / move / add notes) and we need the engine's
   * scheduling cursor to track the new note array.
   *
   * Active-note handling is selective on purpose: editing an unrelated
   * note shouldn't kill the visualizer state of an in-flight note. We
   * keep active entries whose corresponding note in the new song is
   * structurally unchanged (same id, same playedMidi, same endTime),
   * and only emit off + drop entries whose note was deleted or whose
   * timing/pitch changed. The engine's tick then naturally fires
   * note-off when each surviving in-flight note's endTime passes —
   * exactly as it would have if the user hadn't edited at all.
   */
  updateSong(song: ParsedSong): void {
    const t = this.currentSongTime()
    const newById = new Map<number, ParsedSong['notes'][number]>()
    for (const n of song.notes) newById.set(n.id, n)
    for (const a of Array.from(this.active.values())) {
      const next = newById.get(a.id)
      const unchanged =
        next !== undefined &&
        next.midi + this.transpose === a.midi &&
        next.time + next.duration === a.endTime
      if (!unchanged) {
        this.emit({ type: 'off', midi: a.midi, songTime: t })
        this.active.delete(a.id)
      }
    }
    // Pedal-held entries don't carry a note id, so we can't filter them
    // by what changed in the edit. Leave them — they'll release when
    // the pedal flips or when the song's pedal track is muted.
    this.song = song
    this.recomputeIndices(t)
    this.prefetchSong(true)
  }

  /**
   * Clear the loaded song so the visual layer (falling notes) draws nothing
   * and the engine has no scheduled events. Used when starting a fresh
   * recording — the previously-loaded MIDI shouldn't sit on screen as an
   * implicit backing track.
   */
  unloadSong(): void {
    this.dropPendingStart()
    this.piano?.store.setWanted('song', null)
    this.releaseAll()
    this.stopUserAudioSource()
    this.song = null
    this.noteIdx = 0
    this.pedalIdx = 0
    this.pedalValue = 0
    this.songPedalNoise.sync(0)
    this.offsetAtStart = 0
    this.startedAt = now()
    this.stalledAt = null
    this.playing = false
  }

  /**
   * End of the hand video on the timeline (0 = none). It is a third clip beside the song and the accompaniment: the
   * transport plays, seeks and loops over the longest of the three, so a hand video or an audio file alone (no MIDI) can play.
   */
  setVideoEnd(sec: number): void {
    this.videoEndSec = Math.max(0, sec)
  }

  /** Whether there is anything to play: a song, an audio file or a hand video. */
  hasTimeline(): boolean {
    return this.song !== null || this.userAudioEndSec() > 0 || this.videoEndSec > 0
  }

  /** End of the song / accompaniment / hand video, whichever is last (timeline seconds; trim included, no tail). */
  timelineEnd(): number {
    const songEnd = this.song ? this.midiOffsetSec + midiToTimeline(this.speedMap, this.effectiveMidiTrimEnd()) : 0
    return Math.max(songEnd, this.userAudioEndSec(), this.videoEndSec)
  }

  async play(): Promise<void> {
    if (!this.hasTimeline()) return
    startAudioContext()
    this.prefetchSong(true)
    this.startedAt = now()
    this.stalledAt = null
    this.playing = true
    this.startBackgroundTicker()
    this.startUserAudioFromCurrent()
  }

  pause(): void {
    this.dropPendingStart()
    if (!this.playing) return
    const t = this.currentSongTime()
    this.offsetAtStart = t
    this.playing = false
    // Audio off, but visualizer state (key glow, landing flash, hit
    // particles) is intentionally preserved — pausing should freeze
    // the moment, not wipe the on-screen state. The "stuck forever"
    // bug after pause + edit + resume is handled inside updateSong
    // (which emits off for the in-flight notes when the song
    // structure changes underneath them).
    this.releaseAllSounding()
    this.stopBackgroundTicker()
    this.stopUserAudioSource()
  }

  stop(): void {
    this.dropPendingStart()
    this.playing = false
    this.offsetAtStart = 0
    this.noteIdx = 0
    this.pedalIdx = 0
    this.pedalValue = 0
    this.songPedalNoise.sync(0)
    this.releaseAll()
    this.stopBackgroundTicker()
    this.stopUserAudioSource()
  }

  seek(tlAudio: number): void {
    const wasPlaying = this.playing
    // `tlAudio` is the engine's INTERNAL time axis (wall-clock × rate
    // since playback start). Aligned with the AudioContext schedule
    // and what the SeekBar shows as "elapsed time". For the diff-
    // based release/retrigger logic below we also need the
    // corresponding MIDI-time, which goes through the inverse speed
    // map.
    const songDur = this.song?.duration ?? 0
    const midiEndTimeline = midiToTimeline(this.speedMap, songDur)
    const dur = this.song ? Math.max(midiEndTimeline + this.midiOffsetSec, this.userAudioEndSec(), this.videoEndSec) : this.timelineEnd()
    const clamped = Math.max(0, Math.min(dur, tlAudio))
    const midiClamped = timelineToMidi(
      this.speedMap,
      clamped - this.midiOffsetSec,
    )

    // Diff-based release/retrigger so notes that span the new playback
    // position stay sounding (and stay represented in the visual layer's
    // listeners — particles, key glow, landing flash). A naive
    // releaseAll-then-recompute would silently drop spanning notes from
    // `active`, never emit 'on' for them, and leave the visualisations
    // empty until the next song-event cursor. Diffing also avoids
    // re-attacking those same notes on every drag-tick during a live
    // seek-bar drag (no audible attack-spam).
    const newActiveIds = new Set<number>()
    const seekTrimStart = this.midiTrimStart
    const seekTrimEnd = this.effectiveMidiTrimEnd()
    if (this.song) {
      for (const n of this.song.notes) {
        if (n.time > midiClamped) break
        if (n.time < seekTrimStart) continue
        if (n.time >= seekTrimEnd) continue
        // Use the trim-clamped end so a note whose natural release
        // sits past trimEnd doesn't get re-triggered for the silent
        // tail. Touching boundaries (`>` not `>=`) keeps spanning
        // notes sounding consistently with the normal tick path.
        const effEnd = Math.min(n.time + n.duration, seekTrimEnd)
        if (effEnd > midiClamped) newActiveIds.add(n.id)
      }
    }

    const ctxNow = this.piano?.context.currentTime ?? 0
    const stopAt = ctxNow + STOP_BUFFER
    const audioBase = ctxNow + 0.015
    // Decode around the new position first (the notes spanning it start right below and wait for theirs).
    this.prefetchSong(true, clamped)

    // Release active notes no longer sounding at the new position.
    for (const a of [...this.active.values()]) {
      if (!newActiveIds.has(a.id)) {
        a.stop(stopAt)
        this.emit({ type: 'off', midi: a.midi, songTime: clamped })
        this.active.delete(a.id)
      }
    }

    // Pedal-held notes: always cleared on seek (they were tied to the
    // pedal-on context at the previous time, which no longer applies).
    for (const h of this.pedalHeld) {
      if (h.fade.lift <= 0) continue
      h.fade.letGo(stopAt, this.releaseTime)
      this.emit({ type: 'off', midi: h.midi, songTime: clamped })
    }
    this.pedalHeld = []

    // Live (user-played) notes: always cleared on seek.
    const liveNow = now()
    for (const n of this.liveNotes) {
      if (n.endTime === null) {
        n.endTime = liveNow
        this.emit({ type: 'off', midi: n.midi, songTime: clamped })
      }
    }
    for (const stop of this.liveStops.values()) stop()
    this.liveStops.clear()

    // Trigger newly-spanning song notes (not already in `active`). Each
    // gets a normal note-on so listeners (particles / glow / flash) react,
    // and audio is started at the new context time so the user hears what
    // would be sounding at this moment in the song.
    if (this.song && (this.piano || devNoAudio())) {
      for (const n of this.song.notes) {
        if (n.time > midiClamped) break
        if (!newActiveIds.has(n.id)) continue
        if (this.active.has(n.id)) continue
        const playedMidi = n.midi + this.transpose
        if (playedMidi < 0 || playedMidi > 127) continue
        const shaped = this.shapeVelocity(n.velocity)
        const soft = softPedalNote(softValueAt(this.song.controls, n.time), this.softPedalStrength, shaped)
        const stopFn = this.piano ? this.piano.start(playedMidi, shaped * soft.velocityScale, audioBase, `s${n.id}`, soft.cutoffHz, 'other') : noopStop
        const endTime = Math.min(n.time + n.duration, seekTrimEnd)
        const struck = now()
        this.lastStrike.set(playedMidi, struck)
        this.active.set(n.id, { id: n.id, midi: playedMidi, endTime, struck, stop: stopFn })
        this.emit({ type: 'on', midi: playedMidi, velocity: shaped, songTime: clamped, track: n.track, id: n.id })
      }
    }

    this.offsetAtStart = clamped
    this.startedAt = now()
    this.stalledAt = null
    this.recomputeIndices(clamped)
    this.playing = wasPlaying
    this.prefetchSong(true)

    // Restart the accompaniment source at the new position so it
    // tracks the seek instead of continuing from the old playhead.
    this.stopUserAudioSource()
    if (wasPlaying) this.startUserAudioFromCurrent()
  }

  isPlaying(): boolean {
    return this.playing
  }

  /**
   * The engine's INTERNAL playback clock — TL_audio. Advances at
   * `rate × wall-clock` from `startedAt`. This is the time axis the
   * audio context is actually scheduled against; it's NOT the
   * timeline shown in the UI (which is in natural MIDI-time when
   * speed automation is active).
   *
   * Callers that need "where the cursor should sit on the UI
   * timeline" want `currentDisplayTime()` instead.
   */
  currentSongTime(): number {
    if (!this.playing) return this.offsetAtStart
    const wall = now()
    // Notes are voiced against the AudioContext's own time. While it is not
    // running (Safari starts it late, or leaves it 'interrupted') that time
    // stands still, so a song clock that kept going would queue every note
    // due meanwhile at one instant and play them all at once when the
    // context starts. Hold the song where it is until the context runs.
    if (this.audioStalled()) {
      if (this.stalledAt === null) this.stalledAt = wall
      return this.offsetAtStart + (this.stalledAt - this.startedAt) * this.rate
    }
    if (this.stalledAt !== null) {
      this.startedAt += wall - this.stalledAt
      this.stalledAt = null
    }
    return this.offsetAtStart + (wall - this.startedAt) * this.rate
  }

  /** True while the realtime piano's AudioContext cannot sound (never in an export or dev no-audio). */
  private audioStalled(): boolean {
    if (this.silent || !this.piano || devNoAudio()) return false
    return (this.piano.context as AudioContext).state !== 'running'
  }

  /**
   * MIDI-time playhead — the MIDI position the sampler is currently
   * voicing. Routes the TL_audio clock through the inverse speed
   * map. Visual code that compares against `n.time` (e.g. note
   * highlighting at the cursor) reads this. Falling-note placement
   * does NOT — see `midiTimeToTimeline` for the "constant descent
   * rate" model.
   */
  currentMidiTime(): number {
    return timelineToMidi(this.speedMap, this.currentSongTime() - this.midiOffsetSec)
  }

  /**
   * Cursor position on the natural-duration UI timeline = MIDI-time
   * of audio playhead, shifted by the configured MIDI clip offset.
   * Advances at the speed-curve-adjusted rate so the cursor sits at
   * the MIDI position the user is actually hearing.
   *
   * The UI's seek bar / timeline cursor / time readout all use THIS,
   * not `currentSongTime()`, so the timeline doesn't visually
   * stretch with the speed curve.
   */
  currentDisplayTime(): number {
    if (!this.song) return this.currentSongTime()
    return this.midiOffsetSec + this.currentMidiTime()
  }

  /**
   * Convert a MIDI-time position to its TL_audio firing moment
   * (offset + map(midiTime)). Used by the visual layer to compute
   * each falling note's "wall-clock seconds until it lands", which
   * is what keeps the descent rate constant regardless of the speed
   * curve. With no automation this collapses to `offset + midiTime`.
   */
  midiTimeToTimeline(midiTime: number): number {
    return this.midiOffsetSec + midiToTimeline(this.speedMap, midiTime)
  }

  /** Returns a shallow snapshot of the current speed map for callers
   *  that need to render the curve (Timeline editor). The internal
   *  map is treated as immutable, so the snapshot doesn't need to be
   *  defensively copied. */
  getSpeedMap(): SpeedMap {
    return this.speedMap
  }

  isPedalDown(): boolean {
    return this.pedalValue >= 0.5 && this.pedalEnabled
  }

  /** Damper lift of the song pedal as it acts on playback (0 when muted). */
  private songPedalLift(): number {
    return this.pedalEnabled ? pedalLift(this.pedalValue) : 0
  }

  /** Key released at `at` (`now()`'s clock) with the dampers at `lift`: the voice follows the pedal from here on. */
  private holdNote(note: { midi: number; stop: (time?: number) => void; struck: number }, source: 'song' | 'live', live: boolean, lift: number, at: number): void {
    const when = (this.piano?.context.currentTime ?? 0) + STOP_BUFFER
    const fade = new PedalFade(holdRelease(note.stop, when), at, when, lift, this.releaseTime)
    this.pedalHeld.push({ midi: note.midi, fade, source, live, struck: note.struck })
  }

  /** One pedal is at `lift` from `at` on (`now()`'s clock): every voice that follows it moves along (`PedalFade.move`). */
  private updatePedalHeld(source: 'song' | 'live', lift: number, at: number): void {
    if (this.pedalHeld.length === 0) return
    const when = (this.piano?.context.currentTime ?? 0) + STOP_BUFFER
    this.pedalHeld = this.pedalHeld.filter((h) => {
      if (h.source !== source) {
        if (!h.live || h.fade.lift > 0 || lift <= 0) return true
        h.source = source
      }
      const strike = this.lastStrike.get(h.midi) ?? h.struck
      return h.fade.move(at, when, lift, this.releaseTime, strike > h.struck && strike <= at)
    })
  }

  /**
   * Trigger a note from the user (touch/click). Returns a release function.
   * Returns null if the piano isn't loaded yet.
   */
  triggerKey(midi: number, velocity = 0.75): { id: number; release: () => void } | null {
    if (!this.piano && !devNoAudio()) return null
    const id = this.liveIdCounter++
    const shaped = this.shapeVelocity(velocity)
    const soft = softPedalNote(this.liveSoftValue, this.softPedalStrength, shaped)
    const stopFn = this.piano ? this.piano.start(midi, shaped * soft.velocityScale, undefined, `live${id}`, soft.cutoffHz, 'live') : noopStop
    this.prefetchNeighbours(midi, shaped * soft.velocityScale)
    const startTime = now()
    this.lastStrike.set(midi, startTime)
    const note: LiveNote = { id, midi, velocity: shaped, startTime, endTime: null }
    this.liveNotes.push(note)
    this.liveStops.set(id, stopFn)
    this.emit({ type: 'on', midi, velocity, songTime: this.currentSongTime() })
    this.emitLive({ type: 'noteOn', midi, velocity, time: startTime })

    return {
      id,
      release: () => {
        if (note.endTime !== null) return
        note.endTime = now()
        const stopTime = (this.piano?.context.currentTime ?? 0) + STOP_BUFFER
        // Live notes are sustained by either pedal source. Tag with whichever
        // is currently down — live takes precedence when both are pressed,
        // since the physical pedal is the more direct controller. The song
        // pedal only counts while playing: paused, `pedalDown` is frozen at
        // the playhead's CC64 state and no pedal-up would ever flush it.
        const played = { midi, stop: stopFn, struck: startTime }
        const songPedal = this.playing && this.pedalEnabled && (this.song?.pedals.length ?? 0) > 0
        if (pedalLift(this.livePedalValue) > 0) {
          this.holdNote(played, 'live', true, pedalLift(this.livePedalValue), note.endTime)
        } else if (songPedal && this.songPedalLift() > 0) {
          this.holdNote(played, 'song', true, this.songPedalLift(), note.endTime)
        } else if (this.midiConnected || songPedal) {
          // No pedal is down, but one may still come and catch the note.
          this.holdNote(played, 'live', true, 0, note.endTime)
        } else {
          stopFn(stopTime)
        }
        this.liveStops.delete(id)
        this.emit({ type: 'off', midi, songTime: this.currentSongTime() })
        this.emitLive({ type: 'noteOff', midi, time: note.endTime })
      },
    }
  }

  /** Live notes currently visible / recently played (for visualization). */
  getLiveNotes(): readonly LiveNote[] {
    return this.liveNotes
  }

  // Monotonic counter for the unique smplr stopId of preview triggers.
  // A preview's stopId must not collide with `s${songId}` or `live${liveId}`,
  // otherwise stopping a preview could cancel a real sounding note.
  private previewIdCounter = 0

  /**
   * Brief audible cue for the editor — used when the user clicks a falling
   * note (or drags it to a new pitch) to confirm the action audibly. Does
   * NOT emit key listener events and is NOT added to liveNotes, so:
   *   • the keyboard's press-glow stays dark
   *   • LandingFlashes / HitParticles stay quiet
   *   • a "live" rising falling-note bar is not drawn
   * Returns silently when the sampler hasn't been initialised yet — the
   * caller is responsible for kicking off the load (see audio/preview.ts).
   */
  triggerPreview(midi: number, velocity = 0.7, durationMs = 200): void {
    if (!this.piano) return
    const shaped = this.shapeVelocity(velocity)
    const id = this.previewIdCounter++
    const stopFn = this.piano.start(midi, shaped, undefined, `prev-${id}`, undefined, 'other')
    this.prefetchNeighbours(midi, shaped)
    // setTimeout is fine here — the stop call doesn't need sample-accurate
    // timing for an audible-cue note, and we already pad smplr's stop with
    // STOP_BUFFER internally for the AudioContext-side schedule.
    setTimeout(() => stopFn(), Math.max(40, durationMs))
  }

  private cleanupLiveNotes(): void {
    const nowSec = now()
    // retain held notes always; drop released notes after 10s (well past any reasonable fall window)
    this.liveNotes = this.liveNotes.filter((n) => n.endTime === null || nowSec - n.endTime < 10)
  }

  addKeyListener(fn: KeyEventListener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  addLiveListener(fn: LiveInputListener): () => void {
    this.liveListeners.add(fn)
    return () => this.liveListeners.delete(fn)
  }

  private emit(ev: Parameters<KeyEventListener>[0]): void {
    this.listeners.forEach((l) => l(ev))
  }

  private emitLive(ev: Parameters<LiveInputListener>[0]): void {
    this.liveListeners.forEach((l) => l(ev))
  }

  /** The voices one pedal (or both) holds are released, and none of them is caught any more. */
  private flushPedalHeld(source: 'song' | 'live' | 'all' = 'all'): void {
    const stopTime = (this.piano?.context.currentTime ?? 0) + STOP_BUFFER
    this.pedalHeld = this.pedalHeld.filter((h) => {
      if (source !== 'all' && h.source !== source) return true
      h.fade.letGo(stopTime, this.releaseTime)
      return false
    })
  }

  private startBackgroundTicker(): void {
    if (this.tickWorker || typeof Worker === 'undefined') return
    try {
      const code = `setInterval(() => postMessage(0), ${TICK_INTERVAL_MS})`
      const blob = new Blob([code], { type: 'application/javascript' })
      this.tickWorkerUrl = URL.createObjectURL(blob)
      this.tickWorker = new Worker(this.tickWorkerUrl)
      this.tickWorker.onmessage = () => this.tick()
    } catch {
      /* fall back to rAF-only ticking when Worker construction fails */
    }
  }

  private stopBackgroundTicker(): void {
    this.tickWorker?.terminate()
    this.tickWorker = null
    if (this.tickWorkerUrl) {
      URL.revokeObjectURL(this.tickWorkerUrl)
      this.tickWorkerUrl = null
    }
  }

  private releaseAll(): void {
    this.piano?.stopAll()
    const t = this.currentSongTime()
    for (const a of this.active.values()) {
      this.emit({ type: 'off', midi: a.midi, songTime: t })
    }
    this.active.clear()
    for (const h of this.pedalHeld) {
      if (h.fade.lift > 0) this.emit({ type: 'off', midi: h.midi, songTime: t })
    }
    // Held voices are already "stopping" to smplr, so stopAll skips them.
    this.flushPedalHeld()
    // also mark live notes as released (audio already stopped via stopAll)
    const nowSec = now()
    for (const n of this.liveNotes) {
      if (n.endTime === null) {
        n.endTime = nowSec
        this.emit({ type: 'off', midi: n.midi, songTime: t })
      }
    }
    this.liveStops.clear()
  }

  private releaseAllSounding(): void {
    this.piano?.stopAll()
    this.flushPedalHeld()
  }

  /** Walks the song's note + pedal arrays to bring the scheduling
   *  cursors (`noteIdx` / `pedalIdx`) up to the current playhead, so
   *  the next `tick()` resumes from the right point.
   *
   *  `songTime` is timeline-time (the same coordinate space as
   *  `currentSongTime()`). Internally we shift it back to MIDI-time
   *  via `midiOffsetSec` so `n.time` and `pedal.time` (still stored in
   *  MIDI-time) compare correctly. Negative MIDI-times collapse to 0
   *  — the cursor then sits at the start of the song. */
  private recomputeIndices(songTime: number): void {
    // Timeline-time → MIDI-time via the speed automation curve. With
    // no curve this collapses to the linear subtract.
    const midiSongTime = timelineToMidi(
      this.speedMap,
      songTime - this.midiOffsetSec,
    )
    if (!this.song) return
    let ni = 0
    while (ni < this.song.notes.length && this.song.notes[ni].time <= midiSongTime) ni++
    this.noteIdx = ni

    let pi = 0
    let pedalValue = 0
    while (pi < this.song.pedals.length && this.song.pedals[pi].time <= midiSongTime) {
      pedalValue = this.song.pedals[pi].value
      pi++
    }
    this.pedalIdx = pi
    this.pedalValue = pedalValue
    this.songPedalNoise.sync(pedalValue)
  }

  /** Called every frame from the visual loop, plus from the background-tab worker. */
  tick(): void {
    this.cleanupLiveNotes()
    this.updatePedalHeld('live', pedalLift(this.livePedalValue), now())
    // Audio or a hand video without a song has no notes to walk: only the end of the timeline matters.
    if (!this.song && this.playing && !this.silent) this.stopAtTimelineEnd(this.currentSongTime())
    if (!this.song || !this.playing) return
    // In silent mode (export pass) we operate without a sampler — the
    // tick still walks the song to fire listener events for the
    // visual layer, but no audio is scheduled.
    if (!this.silent && !this.piano && !devNoAudio()) return
    if (!this.silent && this.piano) {
      // Some browsers suspend the AudioContext on background tabs even with
      // sources active; nudge it back to running so scheduled notes still fire.
      // The realtime engine always runs against an AudioContext (Tone's
      // rawContext). Cast for the resume() call which is not on
      // BaseAudioContext.
      // Safari can leave it 'interrupted' instead of 'suspended'.
      const realCtx = this.piano.context as AudioContext
      if (realCtx.state !== 'running' && realCtx.state !== 'closed') {
        realCtx.resume().catch(() => {})
      }
    }
    const songTime = this.currentSongTime()
    if (!this.silent) this.prefetchSong(false)
    // Notes + pedals are stored in MIDI-time. With speed automation
    // the timeline ↔ MIDI relationship is non-linear, so we go
    // through the speed map. Without a curve, `timelineToMidi` is
    // the identity, leaving this equivalent to the legacy subtract.
    const midiSongTime = timelineToMidi(
      this.speedMap,
      songTime - this.midiOffsetSec,
    )

    // When a moment of the song was, on `now()`'s clock.
    const clock = now()
    const clockAt = (midiTime: number) =>
      clock - (songTime - this.midiOffsetSec - midiToTimeline(this.speedMap, midiTime)) / this.rate

    // process note ons. Schedule a small lookahead in the AudioContext clock
    // so the sample starts on a clean buffer boundary instead of mid-quantum
    // — this is what causes the audible "click" at note start.
    const LOOKAHEAD = 0.015
    const audioBase =
      !this.silent && this.piano ? this.piano.context.currentTime + LOOKAHEAD : 0
    const trimStart = this.midiTrimStart
    const trimEnd = this.effectiveMidiTrimEnd()
    while (this.noteIdx < this.song.notes.length && this.song.notes[this.noteIdx].time <= midiSongTime) {
      const n = this.song.notes[this.noteIdx]
      this.noteIdx++
      // Trim filter — notes outside the configured window are silently
      // skipped. Head-trim (`n.time < trimStart`) just drops the note;
      // tail-trim (`n.time >= trimEnd`) does too, but the natural
      // end-of-song detection below still uses the trimmed end so we
      // don't hold playback open waiting for notes that will never
      // fire.
      if (n.time < trimStart) continue
      if (n.time >= trimEnd) continue
      // Apply transpose to the played pitch. Out-of-range notes after
      // shifting are silently dropped (no audio + no glow); the falling
      // note for them is also clipped on the visualization side.
      const playedMidi = n.midi + this.transpose
      if (playedMidi < 0 || playedMidi > 127) continue
      // Notes that are slightly overdue still align to the same lookahead floor,
      // notes scheduled close to "on time" land precisely. The delay
      // must be measured in TIMELINE-time (which `audioBase` lives
      // in) — going through the speed map keeps the offset accurate
      // when the upcoming MIDI-time region is at a non-unity speed.
      const noteTimelineRel = midiToTimeline(this.speedMap, n.time)
      const currentTimelineRel = songTime - this.midiOffsetSec
      const offset = Math.max(0, (noteTimelineRel - currentTimelineRel) / this.rate)
      // Unique stopId per note prevents cross-talk when the same pitch repeats
      // close enough that voices overlap in smplr's voice manager.
      const shaped = this.shapeVelocity(n.velocity)
      const soft = softPedalNote(softValueAt(this.song.controls, n.time), this.softPedalStrength, shaped)
      const stopFn =
        this.silent || !this.piano
          ? noopStop
          : this.piano.start(playedMidi, shaped * soft.velocityScale, audioBase + offset, `s${n.id}`, soft.cutoffHz, 'song')
      // Clamp note-off to the trim end so a note that originally
      // extended past the tail trim gets cut at the trim boundary
      // instead of sustaining indefinitely.
      const endTime = Math.min(n.time + n.duration, trimEnd)
      const struck = clockAt(n.time)
      this.lastStrike.set(playedMidi, struck)
      this.active.set(n.id, { id: n.id, midi: playedMidi, endTime, struck, stop: stopFn })
      this.emit({ type: 'on', midi: playedMidi, velocity: shaped, songTime, track: n.track, id: n.id })
    }

    // Key-ups and pedal moves, in the order they happen in the song: a key let
    // go just before the pedal comes down is released and then caught, one let
    // go after it is held, also when one tick sees both. a.endTime and the
    // pedal events are in MIDI-time.
    const ended: ActiveNote[] = []
    for (const a of this.active.values()) if (a.endTime <= midiSongTime) ended.push(a)
    const pedals = this.song.pedals
    let k = 0
    if (ended.length > 1 && this.pedalIdx < pedals.length && pedals[this.pedalIdx].time <= midiSongTime) ended.sort((a, b) => a.endTime - b.endTime)
    while (this.pedalIdx < pedals.length && pedals[this.pedalIdx].time <= midiSongTime) {
      const pedalEv = pedals[this.pedalIdx]
      while (k < ended.length && ended[k].endTime < pedalEv.time) this.endSongNote(ended[k++], songTime, clockAt)
      this.pedalValue = pedalEv.value
      // The noise of the dampers lifting / falling (only for a sounding song pedal).
      if (this.pedalEnabled && !this.silent && this.piano) {
        const noise = this.songPedalNoise.feed(pedalEv.value, pedalEv.time)
        if (noise) this.piano.pedalNoise(noise.kind, noise.strength, this.piano.context.currentTime + 0.015)
      } else {
        this.songPedalNoise.sync(pedalEv.value, pedalEv.time)
      }
      this.updatePedalHeld('song', this.songPedalLift(), clockAt(pedalEv.time))
      this.pedalIdx++
    }
    while (k < ended.length) this.endSongNote(ended[k++], songTime, clockAt)
    this.updatePedalHeld('song', this.songPedalLift(), clock)

    // end of song. Loop snaps back at the exact end; non-loop adds a tail
    // window so the in-flight visuals + reverb finish naturally. Silent
    // (export) mode skips this — the exporter is the authority on when
    // the timeline ends, and an auto-stop here would terminate a render
    // mid-frame.
    //
    // User audio extends the effective timeline: if the accompaniment
    // ends after the MIDI it must finish playing before we auto-stop,
    // so we take max(song.duration, userAudioEnd) as the end point.
    if (!this.silent) {
      const audioEnd = this.userAudioEndSec()
      // MIDI now starts at `midiOffsetSec` on the timeline, so its end
      // in timeline-time is `songDuration + midiOffsetSec`. Audio end
      // is already in timeline-time (`userAudioOffsetSec + dur`).
      // MIDI clip end in timeline-time = offset + map(trimEnd). With
      // a speed curve below 1 over part of the range this stretches
      // beyond the natural song duration — auto-stop must wait for
      // the stretched end.
      const effectiveEnd = Math.max(
        this.midiOffsetSec + midiToTimeline(this.speedMap, this.effectiveMidiTrimEnd()),
        audioEnd,
        this.videoEndSec,
      )
      const endThreshold = effectiveEnd + (this.loop ? 0 : SONG_TAIL_SECONDS)
      if (songTime >= endThreshold && this.active.size === 0 && !this.pedalHeld.some((h) => h.fade.lift > 0)) {
        if (this.loop) {
          this.seek(0)
        } else {
          this.stop()
        }
      }
    }
  }

  /** A song note's key goes up, with the song pedal where it is at that moment. */
  private endSongNote(a: ActiveNote, songTime: number, clockAt: (midiTime: number) => number): void {
    const lift = this.songPedalLift()
    const followed =
      !this.silent &&
      this.pedalEnabled &&
      (lift > 0 || pedalAtKeyUp(this.song!.pedals, a.endTime, this.releaseTime, (from, to) => clockAt(to) - clockAt(from)).returns)
    if (followed) this.holdNote(a, 'song', false, lift, clockAt(a.endTime))
    else a.stop(!this.silent && this.piano ? this.piano.context.currentTime + STOP_BUFFER : 0)
    this.emit({ type: 'off', midi: a.midi, songTime })
    this.active.delete(a.id)
  }

  /** End-of-timeline handling without a song (audio, hand video): loop back or stop (no tail, nothing is ringing). */
  private stopAtTimelineEnd(songTime: number): void {
    const end = Math.max(this.userAudioEndSec(), this.videoEndSec)
    if (end > 0 && songTime < end) return
    if (this.loop && end > 0) this.seek(0)
    else this.stop()
  }

  /**
   * Set up the engine for a one-pass offline render. Walks the song
   * from t=0 in lockstep with the externally-driven `VirtualClock`
   * (see `audio/clock.ts`): each `tick()` after this point reads
   * `currentSongTime()` = `clock.now()` and fires the listener
   * events the visual layer needs to paint the same scene it would
   * during live playback. No audio is scheduled — `silent` blocks
   * every `piano.start()` and pedal-held queue mutation.
   *
   * The caller is expected to: (a) install a `VirtualClock` via
   * `setActiveClock`, (b) call `engine.loadSong(song)` so the
   * timeline is in place, (c) call `beginExportPlayback`, (d) drive
   * the virtual clock + R3F frame stepping, (e) call
   * `endExportPlayback` to restore the engine to a clean stopped
   * state.
   *
   * Pre-existing playback is torn down (releaseAll + stop the
   * background ticker) so leftover sounding notes don't bleed into
   * the rendered visualization.
   */
  beginExportPlayback(): void {
    if (this.savedExportState) return
    this.dropPendingStart()
    this.savedExportState = { rate: this.rate }
    this.releaseAll()
    this.stopUserAudioSource()
    this.stopBackgroundTicker()
    this.silent = true
    this.playing = true
    this.rate = 1
    this.startedAt = 0
    this.stalledAt = null
    this.offsetAtStart = 0
    this.noteIdx = 0
    this.pedalIdx = 0
    this.pedalValue = 0
    this.songPedalNoise.sync(0)
  }

  /**
   * Tear down the export pass. Leaves the engine in a clean stopped
   * state with the song still loaded — equivalent to the user having
   * pressed Stop. The user can press Play to resume from the
   * beginning. The previously-saved playback rate is restored so the
   * user's UI slider continues to mean what it said.
   */
  endExportPlayback(): void {
    if (!this.savedExportState) return
    const saved = this.savedExportState
    this.savedExportState = null
    this.releaseAll()
    this.silent = false
    this.playing = false
    this.rate = saved.rate
    this.startedAt = now()
    this.stalledAt = null
    this.offsetAtStart = 0
    this.noteIdx = 0
    this.pedalIdx = 0
    this.pedalValue = 0
    this.songPedalNoise.sync(0)
  }

  // ─────────── Sample prefetch (see sampleStore.ts) ───────────

  /**
   * Decodes what the song is about to play: its notes from a little behind the playhead to `PREFETCH_AHEAD_S` of
   * playback ahead, mapped like the tick does (clip offset, speed map, trim, transpose, velocity curve, soft pedal,
   * and the layer the velocity picks), nearest first, and keeps them from eviction while they are wanted. Paused,
   * the same window covers what is on screen. Throttled while playing; `force` for every change that moves it.
   */
  private prefetchSong(force: boolean, atSongTime?: number): void {
    const piano = this.piano
    if (!piano || this.silent) return
    const nowMs = performance.now()
    if (!force && nowMs - this.lastPrefetchAt < PREFETCH_EVERY_MS) return
    this.lastPrefetchAt = nowMs
    const song = this.song
    if (!song) {
      piano.store.setWanted('song', null)
      return
    }
    const t = atSongTime ?? this.currentSongTime()
    const behind = this.playing ? 0.3 : PREFETCH_BEHIND_S
    const from = timelineToMidi(this.speedMap, t - behind - this.midiOffsetSec)
    const to = timelineToMidi(this.speedMap, t + PREFETCH_AHEAD_S * this.rate - this.midiOffsetSec)
    const mustTo = timelineToMidi(this.speedMap, t + PREFETCH_MUST_S * this.rate - this.midiOffsetSec)
    const trimStart = this.midiTrimStart
    const trimEnd = this.effectiveMidiTrimEnd()
    const store = piano.store
    const cap = store.stats.budgetBytes * PREFETCH_BUDGET_SHARE
    const wanted = new Set<string>()
    let bytes = 0
    for (const n of song.notes) {
      if (n.time > to) break
      // Notes that ended before the window do not matter; ones sounding across it are already playing.
      if (n.time + n.duration < from) continue
      if (n.time < trimStart || n.time >= trimEnd) continue
      const played = n.midi + this.transpose
      if (played < 0 || played > 127) continue
      const shaped = this.shapeVelocity(n.velocity)
      const soft = softPedalNote(softValueAt(song.controls, n.time), this.softPedalStrength, shaped)
      for (const name of piano.namesFor(played, shaped * soft.velocityScale)) {
        if (wanted.has(name)) continue
        bytes += store.estimateBytes(name)
        if (bytes > cap && n.time > mustTo) continue
        wanted.add(name)
      }
    }
    store.setWanted('song', wanted)
    piano.prefetch([...wanted], DecodePriority.Song)
  }

  /** Neighbours (adjacent sampled keys and layers) of a note just played by hand: where a hand goes next. */
  private prefetchNeighbours(midi: number, velocity: number): void {
    const piano = this.piano
    if (!piano || piano.store.isKeepAll()) return
    const v127 = Math.max(1, Math.min(127, Math.round(velocity * 127)))
    const names = neighbourSampleNames(midi, v127).filter((n) => !piano.store.isResident(n))
    if (names.length) piano.prefetch(names, DecodePriority.Neighbour)
  }

  /**
   * Touch / mouse / PC-keyboard input always sends `FIXED_LIVE_VELOCITY`, which the user's velocity curve maps to ONE
   * layer: that layer of every sampled key stays decoded (~150 MB, pinned on top of the budget), so playing by hand
   * never waits. A changed curve pins the new layer first and lets go of the old one once the new one is decoded.
   */
  private syncFixedVelocityLayer(): void {
    const piano = this.piano
    if (!piano) return
    const v = this.shapeVelocity(FIXED_LIVE_VELOCITY)
    const names: string[] = []
    for (let m = 21; m <= 108; m++) for (const n of piano.namesFor(m, v)) if (!names.includes(n)) names.push(n)
    const key = names.join(',')
    if (key === this.fixedKey) return
    this.fixedKey = key
    const old = this.fixedRelease
    const release = piano.store.pin(names)
    this.fixedRelease = release
    void piano.store.ensure(names, DecodePriority.Neighbour).then(() => {
      if (old) old()
    })
  }

  /**
   * The editor's selection card is open on notes `items` (MIDI pitch as played + 0..1 velocity as stored), or closed
   * (null). A velocity drag sweeps across layers, so every layer of the keys the selection uses is decoded (nearest
   * the current velocities first, capped) and kept while the card is open.
   */
  setEditorFocus(items: readonly { midi: number; velocity: number }[] | null): void {
    const piano = this.piano
    const old = this.focusRelease
    this.focusRelease = null
    if (!piano || !items || items.length === 0) {
      old?.()
      return
    }
    // (root, current layer) per distinct pitch; layers by distance from the note's own.
    const perRoot = new Map<string, { names: string[]; layer: number }>()
    for (const it of items) {
      // The sample `triggerPreview` plays for this note (previews ignore the soft pedal).
      const own = piano.namesFor(it.midi, this.shapeVelocity(it.velocity))[0]
      if (!own) continue
      const m = /^(.*)v(\d+)$/.exec(own)
      if (!m) continue
      const root = m[1]
      const entry = perRoot.get(root) ?? { names: [], layer: Number(m[2]) }
      entry.layer = Number(m[2])
      perRoot.set(root, entry)
    }
    const ranked: { name: string; d: number }[] = []
    for (const [root, e] of perRoot) {
      for (let l = 1; l <= 16; l++) ranked.push({ name: `${root}v${l}`, d: Math.abs(l - e.layer) })
    }
    ranked.sort((a, b) => a.d - b.d)
    const store = piano.store
    const names: string[] = []
    let bytes = 0
    for (const r of ranked) {
      bytes += store.estimateBytes(r.name)
      if (bytes > EDITOR_FOCUS_MAX_BYTES) break
      names.push(r.name)
    }
    this.focusRelease = store.pin(names)
    // Closest layers decode first (the queue keeps the order of this call).
    piano.prefetch(names, DecodePriority.Song)
    old?.()
  }
}

const noopStop: (time?: number) => void = () => {}

export const audioEngine = new AudioEngine()
