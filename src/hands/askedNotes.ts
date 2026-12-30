// The notes the hands are asked for, and what changed between two states of a song.
import { asSaved } from '../midi/serialize'
import type { Hand, ParsedSong } from '../midi/types'
import type { NoteColumns } from './requestHands'
import { mapSongNotes, type HandsTimeMap } from './songNotes'
import { TICKS } from './songHands'

/** One note as the server is asked about it, in ticks from the start of the MIDI clip: where the clip stands on the timeline moves notes and hands together. */
export type AskedNote = {
  /** the note in the song */
  id: number
  midi: number
  on: number
  off: number
  velocity: number
  /** as the user set them: hand 0 left, 1 right, -1 not set; finger 1 to 5, 0 not set */
  hand: number
  finger: number
}

/** A key struck again sooner than this is one note (ticks). */
const SAME_STRIKE = 150
const SHORTEST = 100

/** The song's notes to ask for, by time, with the numbers a saved song comes back with (`asSaved`): its hands are then good for the opened one as well. A key
 *  sounds once at a time: a note reaching into the next one on its key ends there. */
export function askedNotes(song: ParsedSong, map: Omit<HandsTimeMap, 'midiOffsetSec'>): AskedNote[] {
  const saved = song.notes.map(asSaved).sort((a, b) => a.time - b.time || a.track - b.track) // (in the order they come back in)
  const all = mapSongNotes({ ...song, notes: saved }, { ...map, midiOffsetSec: 0 }).map(({ note, hn }): AskedNote => {
    const on = Math.max(0, Math.round(hn.on * TICKS))
    return {
      id: note.id,
      midi: hn.midi,
      on,
      off: Math.max(on + SHORTEST, Math.round(hn.off * TICKS)),
      velocity: hn.velocity,
      hand: hn.hand ? 'LR'.indexOf(hn.hand) : -1,
      finger: hn.finger ?? 0,
    }
  })
  const last = new Map<number, AskedNote>()
  const out: AskedNote[] = []
  for (const n of all) {
    const before = last.get(n.midi)
    if (before && n.on - before.on < SAME_STRIKE) {
      before.off = Math.max(before.off, n.off)
      continue
    }
    if (before && before.off > n.on) before.off = n.on
    last.set(n.midi, n)
    out.push(n)
  }
  return out
}

/** This near is the same note (ticks). */
const NEAR = 40

export type Span = { from: number; to: number }
/** Changes with less than this between them are one span: hands gone from both would only just come back between them (ticks). */
const APART = 5 * TICKS

export type Changes = {
  /** for every new note the old one it is, or -1 */
  was: Int32Array
  /** new notes that are not among the old ones, and the other way round */
  added: number
  gone: number
  /** the span in which anything changed (ticks), and the spans round every group of changes, in order */
  from: number
  to: number
  spans: Span[]
  /** the notes that changed, as they were and as they are */
  changed: AskedNote[]
}

/** What changed from `before` to `now`. */
export function changesOf(before: readonly AskedNote[], now: readonly AskedNote[]): Changes {
  const byKey = new Map<number, number[]>()
  before.forEach((n, i) => {
    const l = byKey.get(n.midi)
    if (l) l.push(i)
    else byKey.set(n.midi, [i])
  })
  const next = new Map<number, number>()
  const was = new Int32Array(now.length).fill(-1)
  const taken = new Uint8Array(before.length)
  let added = 0
  const changed: AskedNote[] = []
  now.forEach((n, i) => {
    const l = byKey.get(n.midi) ?? []
    let p = next.get(n.midi) ?? 0
    while (p < l.length && before[l[p]].on < n.on - NEAR) p++
    next.set(n.midi, p)
    const b = p < l.length ? before[l[p]] : null
    if (b && Math.abs(b.on - n.on) <= NEAR && Math.abs(b.off - n.off) <= NEAR && b.velocity === n.velocity && b.hand === n.hand && b.finger === n.finger) {
      was[i] = l[p]
      taken[l[p]] = 1
      next.set(n.midi, p + 1)
    } else {
      added++
      changed.push(n)
    }
  })
  let gone = 0
  before.forEach((n, i) => {
    if (taken[i]) return
    gone++
    changed.push(n)
  })
  const spans: Span[] = []
  for (const n of changed.sort((a, b) => a.on - b.on)) {
    const last = spans[spans.length - 1]
    if (last && n.on - last.to < APART) last.to = Math.max(last.to, n.off)
    else spans.push({ from: n.on, to: n.off })
  }
  return { was, added, gone, from: spans[0]?.from ?? Infinity, to: spans[spans.length - 1]?.to ?? -Infinity, spans, changed }
}

const reaches = (n: AskedNote, s: Span) => n.on < s.to && n.off > s.from
export const meet = (a: Span, b: Span): boolean => a.from < b.to && a.to > b.from

/** The changed notes that reach into `s`. */
export const changedIn = (c: Changes, s: Span): AskedNote[] => c.changed.filter((n) => reaches(n, s))

/** `now`, but in the spans `kept` as `before` was; `c` = what changed between them. A changed note that reaches into a span belongs to it. */
export function keptIn(before: readonly AskedNote[], now: readonly AskedNote[], c: Changes, kept: readonly Span[]): AskedNote[] {
  const there = new Set(c.was)
  const gone = before.filter((_, i) => !there.has(i))
  const added = new Set(now.filter((_, i) => c.was[i] < 0))
  const spans = kept.map((s) => ({ ...s }))
  const inside = (n: AskedNote) => spans.find((s) => reaches(n, s))
  for (let grew = true; grew; ) {
    grew = false
    for (const n of [...gone, ...added]) {
      const s = inside(n)
      if (!s || (n.on >= s.from && n.off <= s.to)) continue
      s.from = Math.min(s.from, n.on)
      s.to = Math.max(s.to, n.off)
      grew = true
    }
  }
  return [...now.filter((n) => !added.has(n) || !inside(n)), ...gone.filter(inside)].sort((a, b) => a.on - b.on || a.midi - b.midi)
}

const places = new WeakMap<readonly AskedNote[], Map<number, number[]>>()

/** Do most of the notes of `now` still stand where notes of `before` stood: the same key struck at the same time? After another speed or transposition
 *  they do not, and hands made for `before` are wrong everywhere. What the user set for a note does not count here. */
export function samePlaces(before: readonly AskedNote[], now: readonly AskedNote[]): boolean {
  if (!now.length) return true
  let byKey = places.get(before)
  if (!byKey) {
    places.set(before, (byKey = new Map()))
    for (const n of before) {
      const l = byKey.get(n.midi)
      if (l) l.push(n.on)
      else byKey.set(n.midi, [n.on])
    }
    for (const l of byKey.values()) l.sort((a, b) => a - b)
  }
  let found = 0
  for (const n of now) {
    const l = byKey.get(n.midi)
    if (!l) continue
    let lo = 0, hi = l.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (l[mid] < n.on - NEAR) lo = mid + 1
      else hi = mid
    }
    if (lo < l.length && l[lo] <= n.on + NEAR && ++found * 2 >= now.length) return true
  }
  return false
}

/** The columns to send. `made` gives the hand and finger a note was given before (null = none); `keep` pins those as well. */
export function columnsOf(notes: readonly AskedNote[], made?: (i: number) => { hand: number; finger: number; keep: boolean } | null): NoteColumns {
  const c: NoteColumns = { midi: [], on: [], off: [], velocity: [], hand: [], finger: [], pinned: [] }
  notes.forEach((n, i) => {
    const m = made?.(i) ?? null
    const hand = n.hand >= 0 ? n.hand : (m?.hand ?? -1)
    const finger = n.finger || (m?.finger ?? 0)
    c.midi.push(n.midi)
    c.on.push(n.on)
    c.off.push(n.off)
    c.velocity.push(n.velocity)
    c.hand.push(hand)
    c.finger.push(finger)
    c.pinned.push((n.hand >= 0 || (m?.keep && hand >= 0) ? 1 : 0) + (n.finger || (m?.keep && finger > 0) ? 2 : 0))
  })
  return c
}

/** A number (hex) these columns add up to: the same notes, with the same hands and fingers set by the user, give the same one. */
export async function sumOf({ midi, on, off, velocity, hand, finger, pinned }: NoteColumns): Promise<string> {
  return hexOf(await digest(JSON.stringify([midi, on, off, velocity, hand, finger, pinned])))
}
export const digest = (s: string): Promise<ArrayBuffer> => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
export const hexOf = (b: ArrayBuffer): string => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')

export const handName = (h: number): Hand | null => (h === 0 ? 'L' : h === 1 ? 'R' : null)
