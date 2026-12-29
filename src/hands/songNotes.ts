// The song's notes as everything that follows them in time wants them: on the timeline clock, trimmed, transposed.
import { MIDI_MAX, MIDI_MIN } from '../keyboard/layout'
import { midiToTimeline, type SpeedMap } from '../midi/speedMap'
import type { NoteEvent, ParsedSong } from '../midi/types'

/** How the app places the song on the timeline (the same inputs FallingNotes uses). */
export type HandsTimeMap = {
  speedMap: SpeedMap
  midiOffsetSec: number
  trimStartSec: number
  trimEndSec: number
  transpose: number
}

/** A note as it sounds: `on` and `off` in seconds on the timeline, `velocity` 1 to 127, hand and finger only where the user set them. */
export type PlacedNote = Pick<NoteEvent, 'hand' | 'finger'> & { midi: number; on: number; off: number; velocity: number }

/**
 * The song's notes on the TIMELINE clock (`audioEngine.currentSongTime()`), each with the note it comes from: note times go through the speed map and the
 * clip offset, notes outside the trim window are dropped, pitches get the global transpose. The MIDI tracks are never passed (two tracks are often voices
 * or staves, not hands).
 */
export function mapSongNotes(song: ParsedSong, map: HandsTimeMap): { note: NoteEvent; hn: PlacedNote }[] {
  const tl = (t: number) => map.midiOffsetSec + midiToTimeline(map.speedMap, t)
  const out: { note: NoteEvent; hn: PlacedNote }[] = []
  for (const n of song.notes) {
    if (n.time < map.trimStartSec || n.time >= map.trimEndSec) continue
    const midi = n.midi + map.transpose
    if (midi < MIDI_MIN || midi > MIDI_MAX) continue
    const on = tl(n.time)
    const off = Math.max(on, tl(Math.min(n.time + n.duration, map.trimEndSec)))
    out.push({ note: n, hn: { midi, on, off, hand: n.hand, finger: n.finger, velocity: Math.max(1, Math.min(127, Math.round(n.velocity * 127))) } })
  }
  out.sort((a, b) => a.hn.on - b.hn.on || a.hn.midi - b.hn.midi)
  return out
}
