// The automatic plan of which hand plays each note (no hand data needed): used for notes that have no hand of their own.
import type { Hand, ParsedSong } from '../midi/types'
import { mapSongNotes, planHandNotes, type HandsTimeMap } from './motion'

/** How far (in neighbours by time) the nearest-note search for a note the planner dropped looks. */
const NEAR_WINDOW = 12
/** Seconds one semitone counts as when picking the nearest assigned note. */
const SEMITONE_S = 0.05

/**
 * Hand of every note of the song: the planner's, with the notes' own hands as pins. A note it drops, or one the mapping
 * leaves out (trimmed, out of range), takes the hand of the nearest assigned note in time and pitch.
 */
export async function planSongHands(song: ParsedSong, map: HandsTimeMap, signal: AbortSignal): Promise<Map<number, Hand>> {
  const mapped = mapSongNotes(song, map)
  const planned = new Map<number, Hand>()
  if (mapped.length > 0) {
    const plan = await planHandNotes(
      mapped.map((e) => e.hn),
      signal,
    )
    mapped.forEach((e, i) => {
      const h = plan.hand[i]
      if (h) planned.set(e.note.id, h)
    })
  }
  const have = song.notes.filter((n) => planned.has(n.id) || n.hand).sort((a, b) => a.time - b.time)
  const out = new Map<number, Hand>()
  for (const n of song.notes) {
    let h: Hand | undefined = planned.get(n.id) ?? n.hand
    if (!h) {
      if (have.length === 0) h = n.midi < 60 ? 'L' : 'R'
      else {
        let lo = 0
        let hi = have.length
        while (lo < hi) {
          const mid = (lo + hi) >> 1
          if (have[mid].time < n.time) lo = mid + 1
          else hi = mid
        }
        let best = Infinity
        for (let k = Math.max(0, lo - NEAR_WINDOW); k < Math.min(have.length, lo + NEAR_WINDOW); k++) {
          const c = Math.abs(have[k].time - n.time) + Math.abs(have[k].midi - n.midi) * SEMITONE_S
          if (c < best) {
            best = c
            h = planned.get(have[k].id) ?? have[k].hand
          }
        }
      }
    }
    out.set(n.id, h!)
  }
  return out
}
