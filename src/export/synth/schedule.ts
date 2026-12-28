import type { ParsedSong } from '../../midi/types'
import { midiToTimeline, timelineToMidi } from '../../midi/speedMap'
import type { Settings } from '../../store'
import { evaluateVelocityCurve } from '../../audio/velocityCurve'
import { LOOKAHEAD, RENDER_LEAD, STOP_BUFFER } from './consts'
import { pedalLift } from '../../audio/pedalDepth'
import { PedalFade, pedalAtKeyUp } from '../../audio/pedalFade'
import { holdRelease } from '../../audio/smoothRelease'
import { masterBus } from '../../audio/masterBus'
import { PedalNoiseTracker } from '../../audio/pedalNoise'
import { softPedalNote, softValueAt } from '../../audio/softPedal'
import type { ExportTimeline } from '../timeline'
import type { OfflinePiano, UserAudioTrack } from './types'

/**
 * Schedule the user-provided accompaniment alongside the piano. Goes
 * through its own GainNode so the mix volume is independent of the
 * sampler's. Negative offsets aren't supported in the MVP, so the
 * start time is always ≥ 0; if the offset overshoots the rendered
 * window the source simply never fires.
 */
export function scheduleUserAudio(
  ctx: OfflineAudioContext,
  userAudio: UserAudioTrack,
  settings: Settings,
  timeline: ExportTimeline,
): void {
  const { audioTrimStart, audioTrimEnd, totalDuration } = timeline
  if (userAudio.offsetSec >= totalDuration || audioTrimEnd <= audioTrimStart) return
  const src = ctx.createBufferSource()
  src.buffer = userAudio.buffer
  const gain = ctx.createGain()
  // Master × per-track stacking so the export tracks live playback.
  gain.gain.value = settings.volume * userAudio.volume
  src.connect(gain)
  gain.connect(masterBus(ctx).accompaniment)
  // Schedule with `(when, offset, duration)` so the trim window is
  // honoured by the audio graph itself rather than us needing to
  // pre-slice the buffer.
  const startTime = Math.max(0, userAudio.offsetSec + audioTrimStart) + RENDER_LEAD
  src.start(startTime, audioTrimStart, audioTrimEnd - audioTrimStart)
}

/**
 * Hands `run` to the caller to be called shortly before `at` (see `runChunked`). `names` are the samples `run` plays:
 * the caller has them decoded before it runs.
 */
export type Defer = (at: number, run: () => void, names?: readonly string[]) => void

export type DeferredEvent = { at: number; run: () => void; names?: readonly string[] }

/** Samples of a slice, to be ready before the slice runs: `release` lets go of them once its voices exist. */
export type SlicePrep = { ready: Promise<void>; release: () => void }

/** Seconds of events scheduled per slice (`runChunked`). */
const CHUNK_SEC = 5

/**
 * Run the deferred events in slices: the first slice now, each later one while
 * the render is suspended at the slice's start. Every voice made up front
 * (about 2 nodes each, from the render's first block to its disconnect) is
 * walked by the render thread on every block, so a whole song's voices at once
 * cost several times more than the same voices made as they come due.
 * Returns a function that rethrows the first error an event threw.
 */
export async function runChunked(
  ctx: OfflineAudioContext,
  events: DeferredEvent[],
  duration: number,
  signal?: AbortSignal,
  prepare?: (names: string[]) => SlicePrep,
): Promise<() => void> {
  events.sort((a, b) => a.at - b.at)
  let k = 0
  let error: unknown = null
  const flush = (to: number) => {
    while (k < events.length && events[k].at < to) {
      const e = events[k++]
      if (signal?.aborted || error) continue
      try {
        e.run()
      } catch (err) {
        error = err
      }
    }
  }
  // Slice i = [i * CHUNK_SEC, (i + 1) * CHUNK_SEC): its samples are decoded (and kept) while the slice before it
  // renders, and the render waits at the slice's suspend point for any that are not ready.
  const sliceCount = Math.max(1, Math.ceil(duration / CHUNK_SEC))
  const preps: (SlicePrep | undefined)[] = []
  const prep = (i: number) => {
    if (!prepare || i >= sliceCount || preps[i]) return
    const names = new Set<string>()
    for (const e of events) {
      if (e.at >= (i + 1) * CHUNK_SEC) break
      if (e.at >= i * CHUNK_SEC && e.names) for (const n of e.names) names.add(n)
    }
    preps[i] = prepare([...names])
  }
  const runSlice = async (i: number) => {
    prep(i)
    prep(i + 1)
    await preps[i]?.ready
    flush((i + 1) * CHUNK_SEC)
    preps[i]?.release()
    preps[i] = undefined
  }
  await runSlice(0)
  // Firefox has no OfflineAudioContext.suspend(): make every voice up front (slower to render, same output).
  const canSuspend = typeof ctx.suspend === 'function'
  for (let i = 1; i * CHUNK_SEC < duration; i++) {
    if (!canSuspend) {
      if (signal?.aborted) break
      await runSlice(i)
      continue
    }
    ctx.suspend(i * CHUNK_SEC).then(async () => {
      await runSlice(i)
      return ctx.resume()
    })
  }
  return () => {
    if (error) throw error
  }
}

/**
 * Schedule every song note's on/off on the offline piano (all times shifted
 * by `RENDER_LEAD`), with the
 * same trim, transpose, velocity-curve and pedal-sustain semantics as
 * the realtime engine's tick.
 */
export function scheduleSongNotes(
  piano: OfflinePiano,
  song: ParsedSong,
  settings: Settings,
  timeline: ExportTimeline,
  defer: Defer,
): void {
  const { speedMap, midiOffset, midiTrimStart, midiTrimEnd, totalDuration } = timeline

  // Pedal handling. Mirror the engine: when settings.pedalEnabled is off,
  // ignore the song's pedal track entirely (notes release at their
  // natural offTime). Pedal events are stored in MIDI-time, so the
  // pedal walk runs in MIDI-time and each step is mapped to timeline-time.
  // The walk stops at the end of the rendered window, converted to MIDI-time
  // through the speed map (the window end is timeline-time: comparing it to
  // MIDI-time directly lifted the pedal seconds early when the song was sped
  // up). Like the engine, the pedal is NOT cut at the song's / trim's end:
  // its events keep sustaining the last notes through the tail.
  const pedalEnd = timelineToMidi(speedMap, totalDuration - midiOffset)
  const tl = (midiT: number) => RENDER_LEAD + midiOffset + midiToTimeline(speedMap, midiT) + STOP_BUFFER
  const releaseTime = settings.releaseTime

  // Pedal noises: the same tracker as the engine walks the song's pedal events.
  // (The sampler drops them at volume 0.)
  if (settings.pedalEnabled) {
    const tracker = new PedalNoiseTracker()
    for (const ev of song.pedals) {
      if (ev.time >= pedalEnd) break
      const noise = tracker.feed(ev.value, ev.time)
      const at = RENDER_LEAD + midiOffset + midiToTimeline(speedMap, ev.time) + LOOKAHEAD
      if (noise && at >= RENDER_LEAD) defer(at, () => piano.pedalNoise(noise.kind, noise.strength, at))
    }
  }

  // When each key is struck next, per note (MIDI-time).
  const nextStrike = new Map<number, number>()
  const strikes = new Map<number, number>()
  for (let i = song.notes.length - 1; i >= 0; i--) {
    const n = song.notes[i]
    if (n.time < midiTrimStart || n.time >= midiTrimEnd) continue
    nextStrike.set(n.id, strikes.get(n.midi) ?? Number.POSITIVE_INFINITY)
    strikes.set(n.midi, n.time)
  }

  for (const n of song.notes) {
    // Trim filter — match the engine's tick semantics so a rendered
    // export sounds the same as live playback under the same trim.
    if (n.time < midiTrimStart) continue
    if (n.time >= midiTrimEnd) continue
    const playedMidi = n.midi + settings.transpose
    if (playedMidi < 0 || playedMidi > 127) continue

    const shaped = evaluateVelocityCurve(settings.velocityCurve, n.velocity)
    // n.time is MIDI-time; map through the speed curve and shift by
    // `midiOffset` to land on the export timeline. Without
    // automation `midiToTimeline` is the identity, so this collapses
    // to the linear `n.time + midiOffset` of before.
    const onTime = RENDER_LEAD + midiOffset + midiToTimeline(speedMap, n.time) + LOOKAHEAD
    // Soft pedal (CC67) at the note-on, like the engine.
    const soft = softPedalNote(softValueAt(song.controls, n.time), settings.softPedalStrength, shaped)
    const names = piano.namesFor(playedMidi, shaped * soft.velocityScale)
    defer(onTime, () => {
      // Clamp the natural note-off to the trim end (MIDI-time). Under a
      // lifted pedal, or a pedal that comes down before the release is over,
      // the voice follows every later pedal event (`pedalFade.ts`), like the
      // engine's `updatePedalHeld`.
      const naturalOff = Math.min(n.time + n.duration, midiTrimEnd)
      const stopFn = piano.start(playedMidi, shaped * soft.velocityScale, onTime, `s${n.id}`, soft.cutoffHz)
      const pedal = settings.pedalEnabled ? pedalAtKeyUp(song.pedals, naturalOff, releaseTime, (a, b) => tl(b) - tl(a)) : null
      if (!pedal || naturalOff >= pedalEnd || (pedal.lift <= 0 && !pedal.returns)) {
        stopFn(tl(naturalOff))
        return
      }
      const offAt = tl(naturalOff)
      const struckAgain = nextStrike.get(n.id) ?? Number.POSITIVE_INFINITY
      const fade = new PedalFade(holdRelease(stopFn, offAt), offAt, offAt, pedal.lift, releaseTime)
      for (let i = pedal.next; ; i++) {
        // Next pedal event, or the end of the rendered window (a release).
        const ev = i < song.pedals.length && song.pedals[i].time < pedalEnd ? song.pedals[i] : null
        const time = ev ? ev.time : pedalEnd
        const at = tl(time)
        if (!fade.move(at, at, ev ? pedalLift(ev.value) : 0, releaseTime, struckAgain <= time) || !ev) break
      }
    }, names)
  }
}
