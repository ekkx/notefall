// Hand motion for the loaded song, from the hand runtime in ./runtime (a WebAssembly module, its Worker and a small client;
// built artifacts, see runtime/README.md). The hand data is a separate ~22 MB download, fetched by the Worker only while
// hands are on and kept in Cache Storage, like the piano samples.
import { MIDI_MAX, MIDI_MIN } from '../keyboard/layout'
import { midiToTimeline, type SpeedMap } from '../midi/speedMap'
import type { NoteEvent, ParsedSong } from '../midi/types'
import { HandsRuntime, type Hand, type HandsMotion, type HandsNote } from './runtime/hands'
import { drawnKeyLayout } from './keyShape'
import { devHandBand, devReach, devThumbKeep, devVelInfluence } from '../dev/mode'
import workerUrl from './runtime/hands-worker.js?url'
import wasmUrl from './runtime/hands.wasm?url'

export type { HandsMotion }

/** The hand data on the sample CDN under a content-hashed name (immutable). `VITE_HANDS_DB_URL` overrides; `npm run dev`
 *  goes through Vite's `/samples-cdn` proxy (the bucket's CORS allows only notefall.app, see audio/sampler.ts).
 *  `DB_FILE` is the hand data that responds to loudness (louder passages get more energetic playing, see `DYNAMICS`);
 *  `DB_FILE_PLAIN` is the earlier file without it: used only when `DB_FILE` cannot be fetched, and then the loudness has no effect. */
const DB_FILE = 'motion.5f409b1ec4.bin'
const DB_FILE_PLAIN = 'motion.82cbd97028.bin'
const DB_OVERRIDE = import.meta.env.VITE_HANDS_DB_URL as string | undefined
const dbUrl = (file: string) => (import.meta.env.DEV ? `/samples-cdn/hands/${file}` : `https://samples.notefall.app/hands/${file}`)
const DB_URL = DB_OVERRIDE ?? dbUrl(DB_FILE)

/** How strongly the notes' loudness shapes the hands' playing (the runtime's `dynamics`; 0 = not at all). Songs whose notes all
 *  have the same loudness are not affected. Dev builds: `?velInfluence=` overrides (see `dev/mode.ts`). */
const DYNAMICS = 70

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
 * (selection card) is passed on and kept; the rest are planned by the runtime, which takes the hands from the song's
 * tracks when there are two and they look like the two hands.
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
    out.push({ note: n, hn: { midi, on, off, hand: n.hand ?? null, finger: n.finger ?? null, track: n.track, velocity: Math.max(1, Math.min(127, Math.round(n.velocity * 127))) } })
  }
  out.sort((a, b) => a.hn.on - b.hn.on || a.hn.midi - b.hn.midi)
  return out
}

// ---- status, for the Inspector -------------------------------------------------------------------------------------

export type HandsStatus =
  | { state: 'idle' }
  /** downloading / unpacking the hand data (fraction 0..1 of that stage) */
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

// ---- the runtime: one per page, created on first use, released a while after hands are turned off ------------------

/** The runtime without the hand data (enough for `plan`), and the same runtime once the data is loaded (for `synth`). */
let created: Promise<HandsRuntime> | null = null
let runtime: Promise<HandsRuntime> | null = null
let users = 0
let releaseTimer = 0
/** The Worker holds ~300 MB once the data is loaded; keep it through quick off / on toggles, free it after this. */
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
      setStatus({ state: 'loading', stage: stage === 'download' ? 'download' : 'prepare', fraction: f }) // (decode and build report one 0..1 between them)
    try {
      await rt.load(DB_URL, progress)
    } catch (e) {
      rt.dispose()
      created = null
      if (DB_OVERRIDE) throw e
      // the current file is not there (yet): the earlier one plays the same way, only without the loudness
      console.warn('hands: the hand data failed to load, trying the earlier file', e)
      const rt2 = await (created ??= createRuntime())
      try {
        await rt2.load(dbUrl(DB_FILE_PLAIN), progress)
      } catch (e2) {
        rt2.dispose()
        created = null
        throw e2
      }
      return rt2
    }
    return rt
  })()
  p.catch((e) => {
    console.error('hands: the motion runtime failed to load', e)
    if (runtime === p) runtime = null // a later attempt starts over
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
    setStatus({ state: 'idle' })
  }, RELEASE_AFTER_MS)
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
 * (so no ~22 MB download). Same plan the motion is made from. Rejects with an AbortError when `signal` aborts.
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

export type ReadyMotion = { motion: HandsMotion; poseAt: HandsRuntime['poseAt'] }

/** Work the export must wait for: motion being made, the hand meshes loading. */
const pending = new Set<Promise<unknown>>()
/** Registers `p` as work `handsSettled` waits for. */
export function trackHandsWork(p: Promise<unknown>): void {
  const q = p.catch(() => {}).finally(() => pending.delete(q))
  pending.add(q)
}

/** The motion of `notes`; rejects with an AbortError when `signal` aborts (a newer request replaced it). */
export function synthHandMotion(notes: HandsNote[], signal: AbortSignal): Promise<ReadyMotion> {
  const job = (async () => {
    runtime ??= startRuntime()
    const rt = await runtime
    if (signal.aborted) throw new DOMException('aborted', 'AbortError')
    setStatus({ state: 'working', fraction: 0 })
    try {
      const motion = await rt.synth(notes, { signal, keys: drawnKeyLayout(), band: import.meta.env.DEV ? devHandBand() : true, ...(import.meta.env.DEV && devThumbKeep() !== undefined ? { thumbBend: devThumbKeep() } : {}), dynamics: import.meta.env.DEV ? (devVelInfluence() ?? DYNAMICS) : DYNAMICS, reach: import.meta.env.DEV ? (devReach() ?? REACH) : REACH, onProgress: (_stage, f) => setStatus({ state: 'working', fraction: f }) })
      setStatus({ state: 'ready' })
      return { motion, poseAt: rt.poseAt.bind(rt) }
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
