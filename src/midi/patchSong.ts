/**
 * Writes a song back into the MIDI file it was opened from. Only the note-ons and note-offs of notes that differ from
 * the file are touched; every other event keeps its bytes, tick, order and track.
 */
import { isEndOfTrack, isNoteOff, isNoteOn, readSmf, writeSmf, type NewEvent, type Smf, type SmfEvent } from './smf'
import { noteEvents, readSong, type SongLink, type SongMap, type SongTrack } from './readSong'
import type { MidiSource, ParsedSong } from './types'
import { moves, writtenInItsFile } from './asWritten'

type Item = SmfEvent | NewEvent

/** What changes in one track of the file. */
type Edit = {
  /** Events that go, or give way to another in the same place. */
  replaced: Map<SmfEvent, NewEvent | null>
  offs: NewEvent[]
  /** `off` only for a note of no length: its off must not come before its on. */
  ons: { on: NewEvent; off: NewEvent | null; tick: number }[]
}

export type PatchedSong = { file: ArrayBuffer; map: SongMap }

/** The release speed MIDI gives a key when nothing measured one. */
const DEFAULT_RELEASE = 64

export function patchSong(song: ParsedSong, source: MidiSource): PatchedSong {
  const { smf, timeMap, notes, ...read } = readSong(source.file, source.map)
  if (notes.length !== source.noteCount) throw new Error('MIDI: the notes of the file are not the ones that were edited')
  const tracks = read.tracks.map((t) => ({ ...t }))
  const edits = new Map<number, Edit>()
  // Every note of the song with its events, and whether a link has to name them.
  const placed: { track: number; on: Item; off: Item; linked: boolean }[] = []

  const insert = (chunk: number, on: NewEvent | null, off: NewEvent | null) => {
    const edit = editOf(edits, chunk)
    if (on) edit.ons.push({ on, off: off?.tick === on.tick ? off : null, tick: on.tick })
    if (off && off.tick !== on?.tick) edit.offs.push(off)
  }

  const current = new Map(song.notes.map((n) => [n.id, n]))
  for (const [id, was] of notes.entries()) {
    const n = current.get(id)
    current.delete(id)
    const { replaced } = editOf(edits, was.chunk)
    if (!n) {
      replaced.set(was.on, null).set(was.off, null)
      continue
    }
    const to = writtenInItsFile(n, was, timeMap)
    const on: NewEvent = { tick: to.on, status: was.on.status, a: n.midi, b: to.velocity }
    const off: NewEvent = { tick: to.off, status: was.off.status, a: n.midi, b: was.off.b }
    const moving = moves(n, was, to)
    const changesOn = moving.on || to.velocity !== was.on.b
    if (changesOn) replaced.set(was.on, moving.on ? null : on)
    if (moving.off) replaced.set(was.off, null)
    insert(was.chunk, moving.on ? on : null, moving.off ? off : null)
    placed.push({ track: n.track, on: changesOn ? on : was.on, off: moving.off ? off : was.off, linked: was.linked || changesOn || moving.off })
  }

  // What is left was drawn or split off in the app.
  for (const n of current.values()) {
    if (tracks.length === 0) tracks.push({ ...(read.unlisted ?? { chunk: 0, channel: null, program: null, name: '' }) })
    const track = n.track < tracks.length ? n.track : 0
    const { chunk, channel } = playable(tracks[track])
    const to = writtenInItsFile(n, undefined, timeMap)
    const on = { tick: to.on, status: 0x90 | channel, a: n.midi, b: to.velocity }
    const off = { tick: to.off, status: 0x80 | channel, a: n.midi, b: DEFAULT_RELEASE }
    insert(chunk, on, off)
    placed.push({ track, on, off, linked: true })
  }

  const lists = new Map<number, Item[]>()
  for (const [chunk, edit] of edits) {
    if (edit.replaced.size > 0 || edit.ons.length > 0 || edit.offs.length > 0) lists.set(chunk, applyEdit(smf.tracks[chunk].events, edit))
  }
  const file = lists.size > 0 ? writeSmf(smf, lists) : source.file
  if (lists.size > 0) assertWritten(file, smf, lists)

  const places = new Map<Item, number>()
  for (const [chunk, { events }] of smf.tracks.entries()) {
    for (const e of lists.get(chunk) ?? events) if (isNoteOn(e) || isNoteOff(e)) places.set(e, places.size)
  }
  const linkOf = ({ on, off, track }: { on: Item; off: Item; track: number }): SongLink => [places.get(on)!, places.get(off)!, track]
  // Without the edited notes the usual pairing finds the others as it did before, so only they need a link.
  const map: SongMap = readsBack(file, tracks, placed.map(linkOf)) ? { tracks } : { tracks, links: placed.filter((p) => p.linked).map(linkOf) }
  return { file, map }
}

function editOf(edits: Map<number, Edit>, chunk: number): Edit {
  let edit = edits.get(chunk)
  if (!edit) edits.set(chunk, (edit = { replaced: new Map(), offs: [], ons: [] }))
  return edit
}

/** A track without channel events gets its first note on channel 1. */
function playable(track: SongTrack): { chunk: number; channel: number } {
  track.channel ??= 0
  track.program ??= 0
  return { chunk: track.chunk, channel: track.channel }
}

/**
 * The events of one track with the edit put in. At one tick, note-offs come before the first note-on, so that a note
 * does not cut off the next one of its pitch, and note-ons come last, behind the program and controllers they play with.
 */
function applyEdit(events: readonly SmfEvent[], { replaced, offs, ons }: Edit): Item[] {
  let end = events.length
  while (end > 0 && isEndOfTrack(events[end - 1])) end--
  const kept = events.slice(0, end).flatMap((e): Item[] => {
    const other = replaced.get(e)
    return other === undefined ? [e] : other === null ? [] : [other]
  })
  offs.sort((a, b) => a.tick - b.tick)
  ons.sort((a, b) => a.tick - b.tick)

  const out: Item[] = []
  let k = 0
  let f = 0
  let n = 0
  while (k < kept.length || f < offs.length || n < ons.length) {
    const tick = Math.min(kept[k]?.tick ?? Infinity, offs[f]?.tick ?? Infinity, ons[n]?.tick ?? Infinity)
    while (kept[k]?.tick === tick && !isNoteOn(kept[k])) out.push(kept[k++])
    while (offs[f]?.tick === tick) out.push(offs[f++])
    while (kept[k]?.tick === tick) out.push(kept[k++])
    for (; ons[n]?.tick === tick; n++) {
      out.push(ons[n].on)
      if (ons[n].off) out.push(ons[n].off!)
    }
  }
  // The end of the track moves only for a note that now lies behind it.
  const last = out.at(-1)?.tick ?? 0
  for (const e of events.slice(end)) out.push(e.tick < last ? { ...e, tick: last } : e)
  return out
}

/** A file that does not read back as what was meant must not reach the user. */
function assertWritten(file: ArrayBuffer, smf: Smf, lists: ReadonlyMap<number, readonly Item[]>): void {
  const written = readSmf(file).tracks
  const same = smf.tracks.every(({ events }, chunk) => {
    const meant = lists.get(chunk) ?? events
    const got = written[chunk]?.events ?? []
    return got.length === meant.length && got.every((e, i) => e.tick === meant[i].tick && e.status === meant[i].status && e.a === meant[i].a && e.b === meant[i].b)
  })
  if (!same) throw new Error('MIDI: the written file does not read back')
}

/** Whether the file gives exactly these notes without any help from links. */
function readsBack(file: ArrayBuffer, tracks: SongTrack[], links: SongLink[]): boolean {
  const { smf, notes } = readSong(file, { tracks })
  const places = new Map([...noteEvents(smf)].map(({ event }, i) => [event, i]))
  const meant = new Set(links.map((l) => l.join(' ')))
  return notes.length === links.length && notes.every((n) => meant.has(`${places.get(n.on)} ${places.get(n.off)} ${n.track}`))
}
