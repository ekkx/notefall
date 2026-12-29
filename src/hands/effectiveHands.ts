// The hand of every note, always: its own (selection card, loaded project) wins; otherwise the hands source decides, the
// automatic plan or the note's MIDI track. Nothing is written into the song.
import { create } from 'zustand'
import type { Hand, NoteEvent, ParsedSong } from '../midi/types'
import { trackHandsOf } from './trackHands'

/** The automatic plan: which song (by its `tracks`, which edits keep) it is for; `made` = these are the hands of the virtual hands made for it. */
export const useAutoHands = create<{
  tracks: ParsedSong['tracks'] | null
  hands: ReadonlyMap<number, Hand> | null
  made: boolean
}>(() => ({ tracks: null, hands: null, made: false }))

/** Whether the notes without a hand take it from their tracks: chosen, and the song has exactly two note tracks. */
export function usesTrackHands(song: ParsedSong | null, source: 'auto' | 'tracks'): boolean {
  return source === 'tracks' && trackHandsOf(song) !== null
}

/** Effective hand of a note (undefined only while the automatic plan is not ready). */
export function effectiveHand(song: ParsedSong, n: NoteEvent, source: 'auto' | 'tracks', auto: Pick<ReturnType<typeof useAutoHands.getState>, 'tracks' | 'hands'>): Hand | undefined {
  if (n.hand) return n.hand
  if (usesTrackHands(song, source)) return n.track === trackHandsOf(song)!.left ? 'L' : 'R'
  return auto.tracks === song.tracks ? auto.hands?.get(n.id) : undefined
}

const withTrackHandsCache = new WeakMap<ParsedSong, ParsedSong>()
/** The song with each note's hand taken from its track where the note has none (for the virtual hands). */
export function songWithTrackHands(song: ParsedSong): ParsedSong {
  const th = trackHandsOf(song)
  if (!th) return song
  let out = withTrackHandsCache.get(song)
  if (!out) {
    out = { ...song, notes: song.notes.map((n) => (n.hand ? n : { ...n, hand: n.track === th.left ? ('L' as const) : ('R' as const) })) }
    withTrackHandsCache.set(song, out)
  }
  return out
}
