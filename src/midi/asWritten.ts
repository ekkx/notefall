/**
 * What a saved file says of a note. Writing (`serialize.ts`, `patchSong.ts`) and foretelling what the note comes back as
 * (`asSaved`) both take it from here, so they cannot drift apart.
 */
import { notesInFile, type SongNote } from './readSong'
import { TIME_NOISE_SEC, type TimeMap } from './timeMap'
import type { NoteEvent, ParsedSong } from './types'

/** Ticks of the note-on and the note-off, and the velocity as a whole number up to 127. */
export type WrittenNote = { on: number; off: number; velocity: number }

/** Ticks a second in a file that the app makes itself: 480 a beat at 120 beats a minute. */
const NEW_FILE_TICKS = 960

export function writtenInNewFile(n: NoteEvent): WrittenNote {
  const on = Math.round(n.time * NEW_FILE_TICKS)
  return { on, off: Math.round((on / NEW_FILE_TICKS + n.duration) * NEW_FILE_TICKS), velocity: Math.floor(n.velocity * 127) }
}

/** In the file the song was opened from. `was` is the note as it is there, undefined for a new one. What is still the same keeps its ticks. */
export function writtenInItsFile(n: NoteEvent, was: SongNote | undefined, timeMap: TimeMap): WrittenNote {
  const sameStart = n.time === was?.time
  const on = sameStart ? was!.on.tick : timeMap.tickAt(n.time, was?.on.tick)
  const off =
    sameStart && n.duration === was!.duration ? was!.off.tick
    : n.duration <= TIME_NOISE_SEC ? on
    // A hair early, so that the end of a note never lands behind the start of one that touches it.
    : Math.max(on + 1, timeMap.tickAt(n.time + n.duration - TIME_NOISE_SEC, was?.off.tick))
  const velocity = was && n.velocity === was.on.b / 127 ? was.on.b : Math.max(1, Math.min(127, Math.round(n.velocity * 127)))
  return { on, off, velocity }
}

/** Whether a note of the file has to be taken out and put in again elsewhere. One that only gets another velocity stays in its place. */
export function moves(n: NoteEvent, was: SongNote, to: WrittenNote): { on: boolean; off: boolean } {
  const otherKey = n.midi !== was.on.a
  const on = otherKey || to.on !== was.on.tick
  const off = otherKey || to.off !== was.off.tick
  // A note of no length moves as a whole: its off must not come before its on.
  return to.on === to.off ? { on: on || off, off: on || off } : { on, off }
}

/**
 * The song's notes exactly as they come back when it is saved in a project and opened again, in that order; only their ids
 * differ. Runs on every edit: what was not edited is given back as it is.
 */
export function asSaved(song: ParsedSong): NoteEvent[] {
  const byPlace = (a: NoteEvent, b: NoteEvent) => a.time - b.time || a.track - b.track
  if (!song.source) {
    const secondsAt = (tick: number) => tick / NEW_FILE_TICKS
    return song.notes.map((n) => comesBack(n, writtenInNewFile(n), secondsAt)).sort(byPlace)
  }
  const { notes, timeMap } = notesInFile(song.source)
  const moved = new Set<number>()
  const saved = song.notes.map((n) => {
    const was = notes[n.id]
    const to = writtenInItsFile(n, was, timeMap)
    if (was && moves(n, was, to).on) moved.add(n.id)
    return comesBack(n, to, timeMap.secondsAt)
  })
  // At one tick: the notes that stayed, the ones that were moved there, the new ones.
  const rank = (n: NoteEvent) => (n.id >= notes.length ? 2 : moved.has(n.id) ? 1 : 0)
  return saved.sort((a, b) => byPlace(a, b) || rank(a) - rank(b) || (rank(a) < 2 ? a.id - b.id : 0))
}

function comesBack(n: NoteEvent, to: WrittenNote, secondsAt: (tick: number) => number): NoteEvent {
  const time = secondsAt(to.on)
  const duration = secondsAt(to.off) - time
  const velocity = to.velocity / 127
  return time === n.time && duration === n.duration && velocity === n.velocity ? n : { ...n, time, duration, velocity }
}
