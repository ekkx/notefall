import type { ParsedSong } from '../../midi/types'
import { midiToTimeline, timelineToMidi } from '../../midi/speedMap'
import type { Settings } from '../../store'
import { evaluateVelocityCurve } from '../../audio/velocityCurve'
import { LOOKAHEAD, RENDER_LEAD, STOP_BUFFER } from './consts'
import { dampTc, liftAt, pedalLift, SILENT_TCS } from '../../audio/pedalDepth'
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
  const releaseTc = releaseTime / 5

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
      // lifted pedal the voice is kept and faded at the depth's rate, re-targeted
      // at every later pedal event, like the engine's `updatePedalHeld`.
      const naturalOff = Math.min(n.time + n.duration, midiTrimEnd)
      const stopFn = piano.start(playedMidi, shaped * soft.velocityScale, onTime, `s${n.id}`, soft.cutoffHz)
      const start = settings.pedalEnabled ? liftAt(song.pedals, naturalOff) : { lift: 0, next: 0 }
      if (start.lift <= 0 || naturalOff >= pedalEnd) {
        stopFn(tl(naturalOff))
        return
      }
      const voice = holdRelease(stopFn, tl(naturalOff))
      let lift = start.lift
      let at = tl(naturalOff)
      let faded = 0
      voice.decay(at, dampTc(lift, releaseTc))
      for (let i = start.next; ; i++) {
        // Next pedal event, or the end of the rendered window (a release).
        const ev = i < song.pedals.length && song.pedals[i].time < pedalEnd ? song.pedals[i] : null
        const nextAt = tl(ev ? ev.time : pedalEnd)
        const tc = dampTc(lift, releaseTc)
        if (faded + (nextAt - at) / tc >= SILENT_TCS) {
          voice.end(at + (SILENT_TCS - faded) * tc)
          break
        }
        faded += (nextAt - at) / tc
        at = nextAt
        const nextLift = ev ? pedalLift(ev.value) : 0
        if (nextLift <= 0) {
          voice.decay(at, releaseTc)
          voice.end(at + releaseTime)
          break
        }
        if (nextLift !== lift) voice.decay(at, dampTc(nextLift, releaseTc))
        lift = nextLift
      }
    }, names)
  }
}
