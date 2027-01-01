// The song's hands in the app: what the keeper has is drawn (Hands.tsx), colours the notes by hand, and goes into the project file.
import { useEffect, type MutableRefObject } from 'react'
import { useThree } from '@react-three/fiber'
import { clockEpoch, now } from '../audio/clock'
import { audioEngine } from '../audio/engine'
import { buildSpeedMap, type SpeedMap } from '../midi/speedMap'
import type { Hand, ParsedSong } from '../midi/types'
import { useStore, type Settings } from '../store'
import { askedNotes, changesOf, handName, type AskedNote } from './askedNotes'
import { songWithTrackHands, useAutoHands, usesTrackHands } from './effectiveHands'
import { thereFor } from './handFade'
import type { DrawnHands } from './Hands'
import { Away, goneBy } from './handsAway'
import { poseOf } from './handPose'
import { HandsKeeper, type MadeHands } from './handsKeeper'
import { setHandsStatus, trackHandsWork, unlessExporting } from './handsStatus'
import { handsSoon } from './handsSoon'
import { handsLoaded, handsNotWanted, handsWanted } from './loadedUsage'
import { fingerNotes, pushedKeys, type FingerNotes } from './pushedKeys'
import { fillHands } from './split'
import { arrivedAt, frameAt, numbersAt, packHands, ROWS, stayAt, thereIn, TICKS, unpackHands, type SongHands } from './songHands'
import { StoredHands } from './storedHands'
import { headOf } from './headOfHands'
import { wearHead } from '../scene/playerView'
import type { HandPose, HandPoses } from './types'

export const keeper = new HandsKeeper()
const stored = new StoredHands()
keeper.stored = stored
void stored.tidy()
keeper.playhead = () => Math.round((audioEngine.currentSongTime() - useStore.getState().settings.midiOffsetSec) * TICKS)

let known: MadeHands | null = null
let tracked = false
keeper.subscribe(() => {
  // an export waits for what is under way, for the quiet after an edit, and for what follows at once when one thing is done
  if (!tracked && keeper.busy()) {
    tracked = true
    trackHandsWork((async () => {
      while (keeper.busy()) await keeper.settled()
      tracked = false
    })())
  }

  const s = keeper.state
  setHandsStatus(s.state === 'working' ? { state: 'working', fraction: keeper.fraction, update: !!keeper.made } : s)
  if (keeper.made && keeper.made !== known) colorByMade()
  if (keeper.made !== known) wearMade()
  known = keeper.made
})
const backOnline = () => { if (keeper.state.state === 'error' && keeper.state.why === 'offline') keeper.again() }
if (typeof window !== 'undefined') window.addEventListener('online', () => unlessExporting(backOnline))

type Placing = Pick<Settings, 'midiTrimStartSec' | 'midiTrimEndSec' | 'transpose' | 'handsSource'>
export const askedOf = (song: ParsedSong, s: Placing, speedMap: SpeedMap): AskedNote[] =>
  askedNotes(usesTrackHands(song, s.handsSource) ? songWithTrackHands(song) : song, {
    speedMap,
    trimStartSec: s.midiTrimStartSec,
    trimEndSec: s.midiTrimEndSec ?? Infinity, // (the song's length comes back rounded from a saved one)
    transpose: s.transpose,
  })

/** The hands made for the song are the hands of its notes, wherever those show; notes left out or changed since take the nearest one's. Once most of them
 *  have changed (another speed or pitch), the plan takes over (AutoHandsDriver). */
export function colorByMade(): void {
  const { song, settings, songLoadId } = useStore.getState()
  const made = keeper.madeFor(songLoadId)
  if (!song || !made || usesTrackHands(song, settings.handsSource)) return
  const notes = askedOf(song, settings, buildSpeedMap(settings.midiSpeedAutomation))
  const { was } = changesOf(made.notes, notes)
  const planned = new Map<number, Hand>()
  notes.forEach((n, i) => {
    const h = was[i] < 0 ? null : handName(made.hands.hand[was[i]])
    if (h) planned.set(n.id, h)
  })
  useAutoHands.setState(planned.size * 2 > notes.length ? { tracks: song.tracks, hands: fillHands(song, planned), made: true } : { made: false })
}

/** The camera of the player's view goes with the head that came with the hands; hands without one leave it still. */
function wearMade(): void {
  const load = useStore.getState().songLoadId, hands = keeper.madeFor(load)?.hands
  if (hands) wearHead(load, headOf(hands), hands)
}

// ---- the project file ------------------------------------------------------------------------------------------------

type InFile = SongHands & { notes?: number[][] }

/** The hands of the loaded song `load` for the project file, with the notes they were made for; null when there are none. */
export async function handsForFile(load: number): Promise<Uint8Array | null> {
  const m = keeper.madeFor(load)
  if (!m) return null
  const notes = m.notes.map((n) => [n.midi, n.on, n.off, n.velocity, n.hand, n.finger])
  const file: InFile = { ...m.hands, notes }
  return packHands(file)
}

async function read(bytes: Uint8Array): Promise<MadeHands> {
  const { notes, ...hands } = (await unpackHands(bytes)) as InFile
  if (!Array.isArray(notes) || notes.length !== hands.hand.length) throw new Error('hands: without their notes')
  return { hands, notes: notes.map(([midi, on, off, velocity, hand, finger], i) => ({ id: -1 - i, midi, on, off, velocity, hand, finger })) }
}

/** Takes the hands of the project that was just loaded (null = it has none). */
export function handsFromFile(bytes: Uint8Array | null): void {
  keeper.open(useStore.getState().songLoadId, bytes ? read(bytes) : Promise.resolve(null))
}

// ---- drawing ---------------------------------------------------------------------------------------------------------

/** Where the finished hands do not fit the song any more and no new ones came, they are away: gone from this long before to this long after (s). */
const ROUND_HOLE = 1
/** Before and after that they dissolve where they are, playing on, and come back so (s): no way back from the keys, which would be a movement no note asks for. */
const DISSOLVE = 0.8

/** How far both hands are there at frame `x` for the edits they do not know: 1, less toward a hole, 0 in it. */
function besideHoles(m: MadeHands, x: number): number {
  let there = 1
  for (const hole of m === keeper.made ? keeper.holes : []) {
    const from = frameAt(m.hands, hole.from / TICKS - ROUND_HOLE), to = frameAt(m.hands, hole.to / TICKS + ROUND_HOLE)
    const u = Math.min(1, Math.max(0, from - x, x - to) / (DISSOLVE * m.hands.fps))
    there = Math.min(there, u * u * (3 - 2 * u))
  }
  return there
}

/** The hands of the loaded song. None without a song, though the keeper has the last one's: a take may be called off. */
function ours(): { coming: MadeHands | null; made: MadeHands | null } {
  const load = useStore.getState().songLoadId
  return { coming: keeper.comingFor(load), made: keeper.madeFor(load) }
}

/** The hands to draw at `t` seconds from the start of the MIDI clip: the new ones where they have arrived, else the ones there were, unless those are
 *  wrong everywhere by now. */
function handsAt(t: number): MadeHands | null {
  const { coming, made } = ours()
  if (coming && keeper.fits(coming) && arrivedAt(coming.hands, frameAt(coming.hands, t))) return coming
  return made && keeper.fits(made) ? made : null
}

/** Are there hands in memory that are not drawn because they do not fit? */
const lost = (): boolean => {
  const { coming, made } = ours()
  const m = made ?? coming
  return !!m && !keeper.fits(m)
}

const numbers = new Float64Array(ROWS)
const away = new Away()
/** the poses drawn last, to leave from */
let last: HandPoses = { L: null, R: null }
let lastLoad = -1

function livePoses(m: MadeHands, t: number): HandPoses {
  const x = frameAt(m.hands, t)
  const beside = besideHoles(m, x)
  const one = (h: 0 | 1): HandPose | null => {
    const stay = stayAt(m.hands, h, x)
    const got = arrivedAt(m.hands, x)
    const there = stay ? beside * thereIn(m.hands, stay, x) : 0
    if (!stay || !got || there <= 0) return null
    const p = poseOf(numbersAt(m.hands, h, x, [Math.max(got[0], stay[0]), Math.min(got[1], stay[1])], numbers), h ? 'R' : 'L')
    return { ...p, there }
  }
  return { L: one(0), R: one(1) }
}

/** `playing` = the poses are those of the notes, not hands on their way out or gone. Asked for by a frame that can draw them (their models are there). */
export function posesAt(t: number): HandPoses & { playing: boolean } {
  const m = handsAt(t)
  const load = useStore.getState().songLoadId
  if (load !== lastLoad) {
    lastLoad = load
    last = { L: null, R: null }
    away.reset()
  }
  const far = away.step(now(), clockEpoch(), !!m, lost())
  if (m) {
    last = livePoses(m, t)
    handsLoaded('ok')
  }
  // (a hand that is not there at all is no pose: no skin, no shadow, no reflection is worked out for it)
  const one = (p: HandPose | null): HandPose | null => {
    if (!p || far >= 1 || (!m && far <= 0)) return null
    const q = goneBy(p, far), there = (q.there ?? 1) * thereFor(q, far)
    return there > 0 ? { ...q, there } : null
  }
  return { L: one(last.L), R: one(last.R), playing: !!m }
}

const held = new WeakMap<MadeHands, FingerNotes>()
function heldBy(m: MadeHands): FingerNotes {
  let f = held.get(m)
  if (!f) held.set(m, (f = fingerNotes(m.notes.map((n) => ({ midi: n.midi, on: n.on / TICKS, off: n.off / TICKS })), m.hands.hand, m.hands.finger)))
  return f
}

/** Keeps `drawn` (Hands.tsx) at the hands of the loaded song. */
export function useServerHands(
  drawn: MutableRefObject<DrawnHands | null>,
  song: ParsedSong | null,
  s: Placing & Pick<Settings, 'midiOffsetSec'>,
  speedMap: SpeedMap,
): void {
  const invalidate = useThree((st) => st.invalidate)
  const load = useStore((st) => st.songLoadId)
  const { midiTrimStartSec, midiTrimEndSec, transpose, handsSource } = s
  useEffect(() => {
    if (!song) {
      drawn.current = null
      handsNotWanted()
      keeper.want(load, null)
      return
    }
    if (song.notes.length) handsWanted()
    keeper.want(load, () => askedOf(song, { midiTrimStartSec, midiTrimEndSec, transpose, handsSource }, speedMap))
    handsSoon(() => keeper.willAsk())
  }, [drawn, song, load, speedMap, midiTrimStartSec, midiTrimEndSec, transpose, handsSource])
  useEffect(() => () => keeper.want(useStore.getState().songLoadId, null), [])

  const offset = s.midiOffsetSec
  useEffect(() => {
    const show = () => {
      const { coming, made } = ours()
      const m = coming ?? made
      // (also while the last ones are on their way out and nothing has arrived)
      drawn.current = (m || away.far > 0) ? {
        poseAt: (t) => {
          const poses = posesAt(t - offset)
          if (away.moving(poses.playing)) invalidate()
          return poses
        },
        keyDepths: (t, out, poses) => {
          const here = handsAt(t - offset)
          // (hands on their way out or back press nothing: the notes do)
          if (!here || away.far > 0 || (!poses.L && !poses.R)) return false
          pushedKeys(poses, heldBy(here), t - offset, out)
          return true
        },
      } : null
      if (keeper.state.state === 'error') handsLoaded('error', keeper.state.cause ?? keeper.state.why)
      invalidate()
    }
    show()
    return keeper.subscribe(show)
  }, [drawn, offset, invalidate])
}
