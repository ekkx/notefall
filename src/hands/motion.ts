// Hand motion for the loaded song, from the hand runtime in ./runtime (a WebAssembly module, its Worker and a small client;
// built artifacts, see runtime/README.md). The motion is made in the Worker from one data file (~7 MB), fetched only while
// hands are on and kept in Cache Storage, like the piano samples.
import { MIDI_MAX, MIDI_MIN } from '../keyboard/layout'
import { midiToTimeline, type SpeedMap } from '../midi/speedMap'
import type { NoteEvent, ParsedSong } from '../midi/types'
import { HandsRuntime, type Hand, type HandsMotion, type HandsNote } from './runtime/hands'
import { drawnKeyLayout } from './keyShape'
import { devReach } from '../dev/mode'
import { entranceTune } from './entranceTune'
import workerUrl from './runtime/hands-worker.js?url'
import wasmUrl from './runtime/hands.wasm?url'

export type { HandsMotion }

/** The hand data file on the sample CDN under a content-hashed name (immutable). `VITE_HANDS_DATA_URL` (a full URL) overrides, e.g. a local
 *  static server for a file that is not uploaded yet; `npm run dev` goes through Vite's `/samples-cdn` proxy (the bucket's CORS allows
 *  only notefall.app, see audio/sampler.ts). */
const DATA_FILE = 'set.ec20806629.bin'
const DATA_OVERRIDE = import.meta.env.VITE_HANDS_DATA_URL as string | undefined
const DATA_URL = DATA_OVERRIDE ?? (import.meta.env.DEV ? `/samples-cdn/hands/${DATA_FILE}` : `https://samples.notefall.app/hands/${DATA_FILE}`)

/** How far the fingers may fan sideways (the runtime's `reach`, 0..1; 0 = the narrower range of earlier versions). Dev builds: `?reach=` overrides (see `dev/mode.ts`). */
const REACH = 1

/** How the app places the song on the timeline (the same inputs FallingNotes uses). */
export type HandsTimeMap = {
  speedMap: SpeedMap
  midiOffsetSec: number
  trimStartSec: number
  trimEndSec: number
  transpose: number
}

/**
 * The song's notes on the TIMELINE clock (`audioEngine.currentSongTime()`): note times go through the speed map and the
 * clip offset, notes outside the trim window are dropped, pitches get the global transpose. A note's own hand / finger
 * (selection card, or filled in from the tracks when the user chose that) is passed on and kept; the rest are planned by the runtime. The MIDI tracks are
 * never passed (two tracks are often voices or staves, not hands).
 */
export function songHandNotes(song: ParsedSong, map: HandsTimeMap): HandsNote[] {
  return mapSongNotes(song, map).map((e) => e.hn)
}

/** `songHandNotes` with the song's note each entry came from (notes the mapping drops have no entry). */
export function mapSongNotes(song: ParsedSong, map: HandsTimeMap): { note: NoteEvent; hn: HandsNote }[] {
  const tl = (t: number) => map.midiOffsetSec + midiToTimeline(map.speedMap, t)
  const out: { note: NoteEvent; hn: HandsNote }[] = []
  for (const n of song.notes) {
    if (n.time < map.trimStartSec || n.time >= map.trimEndSec) continue
    const midi = n.midi + map.transpose
    if (midi < MIDI_MIN || midi > MIDI_MAX) continue
    const on = tl(n.time)
    const off = Math.max(on, tl(Math.min(n.time + n.duration, map.trimEndSec)))
    out.push({ note: n, hn: { midi, on, off, hand: n.hand ?? null, finger: n.finger ?? null, velocity: Math.max(1, Math.min(127, Math.round(n.velocity * 127))) } })
  }
  out.sort((a, b) => a.hn.on - b.hn.on || a.hn.midi - b.hn.midi)
  return out
}

// ---- status, for the Inspector -------------------------------------------------------------------------------------

export type HandsStatus =
  | { state: 'idle' }
  /** downloading / opening the hand data (fraction 0..1 of that stage) */
  | { state: 'loading'; stage: 'download' | 'prepare'; fraction: number }
  /** making the motion for the song */
  | { state: 'working'; fraction: number }
  | { state: 'ready' }
  | { state: 'error' }

let status: HandsStatus = { state: 'idle' }
const listeners = new Set<() => void>()
function setStatus(s: HandsStatus): void {
  status = s
  for (const l of listeners) l()
}
export const getHandsStatus = (): HandsStatus => status
export function subscribeHandsStatus(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Dev builds: the last motion made (notes, milliseconds in the Worker and in all, the Worker's memory after it); shown in the dev panel. */
export type HandsLastRun = { notes: number; wallMs: number; workerMs: number; workerMemMB: number }
let lastRun: HandsLastRun | null = null
function setLastRun(r: HandsLastRun): void {
  lastRun = r
}
export const getHandsLastRun = (): HandsLastRun | null => lastRun

// ---- the runtime: one per page, created on first use, released a while after hands are turned off ------------------

/** The runtime without the hand data (enough for `plan`), and the same runtime once the data is open (for `synth`). */
let created: Promise<HandsRuntime> | null = null
let runtime: Promise<HandsRuntime> | null = null
let users = 0
/** The last motion made, with the inputs it was made from; dropped with the runtime that owns it. */
let madeMotion: { key: string; ready: ReadyMotion } | null = null
let releaseTimer = 0
/** The Worker holds ~130 MB once the data is open; keep it through quick off / on toggles, free it after this. */
const RELEASE_AFTER_MS = 20_000

function createRuntime(): Promise<HandsRuntime> {
  const p = HandsRuntime.create({ worker: workerUrl, wasm: wasmUrl })
  p.catch(() => {
    if (created === p) created = null
  })
  return p
}

function startRuntime(): Promise<HandsRuntime> {
  const p = (async () => {
    setStatus({ state: 'loading', stage: 'download', fraction: 0 })
    const rt = await (created ??= createRuntime())
    const progress = (stage: string, f: number) =>
      setStatus({ state: 'loading', stage: stage === 'download' ? 'download' : 'prepare', fraction: f }) // (opening reports nothing between)
    try {
      await rt.open(DATA_URL, progress)
    } catch (e) {
      rt.dispose()
      created = null
      throw e
    }
    return rt
  })()
  p.catch((e) => {
    console.error('hands: the motion runtime failed to load', e)
    if (runtime === p) {
      runtime = null // a later attempt starts over
      madeMotion = null
    }
    setStatus({ state: 'error' })
  })
  return p
}

/** Frees the runtime after RELEASE_AFTER_MS unless someone holds it again. */
function scheduleRelease(): void {
  window.clearTimeout(releaseTimer)
  if (users > 0) return
  releaseTimer = window.setTimeout(() => {
    const r = created
    created = null
    runtime = null
    r?.then((rt) => rt.dispose()).catch(() => {})
    madeMotion = null
    setStatus({ state: 'idle' })
  }, RELEASE_AFTER_MS)
}

/** Dev builds: pushes the dev panel's coming-in / leaving settings to the runtime (the poses follow at the next frame). */
export function applyEntranceTune(): void {
  if (!import.meta.env.DEV) return
  void created?.then((rt) => rt.setTune(entranceTune)).catch(() => {})
}

/** Hands mounted: keeps the runtime alive. Returns the release function. */
export function retainHandsRuntime(): () => void {
  users++
  window.clearTimeout(releaseTimer)
  return () => {
    users--
    scheduleRelease()
  }
}

/**
 * Which hand (and finger) plays each note, without making any motion: needs only the small module, never the hand data
 * (so no ~16 MB download). Same plan the motion is made from. Rejects with an AbortError when `signal` aborts.
 */
export async function planHandNotes(notes: HandsNote[], signal: AbortSignal): Promise<{ hand: (Hand | null)[]; finger: number[] }> {
  window.clearTimeout(releaseTimer)
  try {
    const rt = await (created ??= createRuntime())
    return await rt.plan(notes, { signal })
  } finally {
    scheduleRelease()
  }
}

export type ReadyMotion = { motion: HandsMotion; poseAt: HandsRuntime['poseAt']; keyDepths: HandsRuntime['keyDepths'] }

/** Work the export must wait for: motion being made, the hand meshes loading. */
const pending = new Set<Promise<unknown>>()
/** Registers `p` as work `handsSettled` waits for. */
export function trackHandsWork(p: Promise<unknown>): void {
  const q = p.catch(() => {}).finally(() => pending.delete(q))
  pending.add(q)
}

/** The motion of `notes`; rejects with an AbortError when `signal` aborts (a newer request replaced it). */
export function synthHandMotion(notes: HandsNote[], signal: AbortSignal): Promise<ReadyMotion> {
  // The motion depends on the notes and the settings below only: the same inputs (Hands remounted by a look switch) get the motion that was made, no Worker run.
  const reach = import.meta.env.DEV ? (devReach() ?? REACH) : REACH
  const key = JSON.stringify([reach, notes])
  if (madeMotion && madeMotion.key === key && runtime) return Promise.resolve(madeMotion.ready)
  const job = (async () => {
    runtime ??= startRuntime()
    const rt = await runtime
    if (import.meta.env.DEV) rt.setTune(entranceTune)
    if (signal.aborted) throw new DOMException('aborted', 'AbortError')
    setStatus({ state: 'working', fraction: 0 })
    try {
      const t0 = performance.now()
      const motion = await rt.synth(notes, { signal, keys: drawnKeyLayout(), reach, onProgress: (_stage, f) => setStatus({ state: 'working', fraction: f }) })
      if (import.meta.env.DEV) setLastRun({ notes: notes.length, wallMs: Math.round(performance.now() - t0), workerMs: Math.round(rt.last?.ms ?? 0), workerMemMB: Math.round((rt.last?.memoryBytes ?? 0) / 1048576) })
      setStatus({ state: 'ready' })
      const ready = { motion, poseAt: rt.poseAt.bind(rt), keyDepths: rt.keyDepths.bind(rt) }
      madeMotion = { key, ready }
      return ready
    } catch (e) {
      if ((e as Error).name === 'AbortError') {
        if (status.state === 'working') setStatus({ state: 'ready' }) // a newer request sets its own
      } else {
        console.error('hands: making the motion failed', e)
        setStatus({ state: 'error' })
      }
      throw e
    }
  })()
  trackHandsWork(job)
  return job
}

/** Resolves once no hand work is in flight (the export waits for it, so the video has the current song's hands). */
export async function handsSettled(): Promise<void> {
  while (pending.size) await Promise.all(pending)
}
