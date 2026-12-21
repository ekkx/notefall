// Hands from the MIDI tracks: which of a song's two note tracks is the left hand, and the hands it gives the notes.
import type { Hand, ParsedSong } from '../midi/types'

export type TrackHands = { left: number; right: number }

const LEFT_NAME = /(^|[^a-z])(left|links|lh|l\.h\.?)([^a-z]|$)|左/i
const RIGHT_NAME = /(^|[^a-z])(right|rechts|rh|r\.h\.?)([^a-z]|$)|右/i

function nameHand(name: string): Hand | null {
  const l = LEFT_NAME.test(name)
  const r = RIGHT_NAME.test(name)
  return l === r ? null : l ? 'L' : 'R'
}

/**
 * The song's two tracks that contain notes as { left, right } track numbers; null unless there are exactly two.
 * Names that clearly say left / right decide (a name for one track alone is enough when the other does not say the
 * same); otherwise the track with the lower mean pitch is the left hand.
 */
export function trackHandsOf(song: ParsedSong | null): TrackHands | null {
  if (!song) return null
  // Store selectors ask on every update: the answer is kept per song object (songs are replaced, never mutated).
  if (cache.has(song)) return cache.get(song)!
  const th = computeTrackHands(song)
  cache.set(song, th)
  return th
}

const cache = new WeakMap<ParsedSong, TrackHands | null>()

function computeTrackHands(song: ParsedSong): TrackHands | null {
  const sum = new Map<number, { n: number; pitch: number }>()
  for (const n of song.notes) {
    const e = sum.get(n.track) ?? { n: 0, pitch: 0 }
    e.n++
    e.pitch += n.midi
    sum.set(n.track, e)
  }
  if (sum.size !== 2) return null
  const [a, b] = [...sum.keys()].sort((x, y) => x - y)
  const ha = nameHand(song.tracks[a]?.name ?? '')
  const hb = nameHand(song.tracks[b]?.name ?? '')
  if (ha === 'L' && hb !== 'L') return { left: a, right: b }
  if (hb === 'L' && ha !== 'L') return { left: b, right: a }
  if (ha === 'R' && hb !== 'R') return { left: b, right: a }
  if (hb === 'R' && ha !== 'R') return { left: a, right: b }
  const ma = sum.get(a)!.pitch / sum.get(a)!.n
  const mb = sum.get(b)!.pitch / sum.get(b)!.n
  return mb < ma ? { left: b, right: a } : { left: a, right: b }
}
