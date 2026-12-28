import type { ParsedSong } from '../midi/types'
import type { SongKind } from './events'

/** The bundled song that was opened last, by its `tracks`: note edits keep that object, any other song brings its own. */
let demo: ParsedSong['tracks'] | null = null

/** A bundled song was opened (null: anything else was). */
export function noteDemo(song: ParsedSong | null): void {
  demo = song?.tracks ?? null
}

export function songKind(song: ParsedSong | null): SongKind {
  if (!song) return 'none'
  return song.tracks === demo ? 'demo' : 'own'
}
