import { asSaved } from '../midi/asWritten'
import { applyNoteHands, collectNoteHands } from '../midi/noteHands'
import { parseMidi } from '../midi/parse'
import { serializeForProject } from '../midi/serialize'
import type { ParsedSong } from '../midi/types'
import type { Project } from './types'

/** The parts of a project that hold its song. */
export type ProjectSong = Pick<Project, 'songMidi' | 'songMap' | 'noteHands'>

export function packSong(song: ParsedSong | null): ProjectSong {
  if (!song) return { songMidi: null, songMap: null, noteHands: null }
  const { file, map } = serializeForProject(song)
  // Hands and fingers find their notes again by start time, so give them the times that are in the file: its ticks can be
  // far apart.
  return { songMidi: file, songMap: map ?? null, noteHands: collectNoteHands({ ...song, notes: asSaved(song) }) }
}

/** Throws when the MIDI file cannot be read. */
export async function unpackSong({ songMidi, songMap, noteHands }: ProjectSong, name: string): Promise<ParsedSong | null> {
  if (!songMidi) return null
  // Without a map the app wrote the file itself: a song made here, or a project from before the original file was kept.
  return applyNoteHands(await parseMidi(songMidi, name, { ownFile: !songMap, map: songMap }), noteHands)
}
