/**
 * What the app shows of a MIDI file: tracks, notes, pedals and their times, with each note still tied to its two events
 * in the file. Both opening (`parse.ts`) and writing back (`patchSong.ts`) go through here, so they cannot disagree
 * about which events are a note. The results equal those of `@tonejs/midi`, which read the files before: colors saved
 * per track are keyed by its track numbers.
 */
import { isChannelEvent, isNoteOff, isNoteOn, META, META_TRACK_NAME, metaData, readSmf, type Smf, type SmfEvent, type SmfTrack } from './smf'
import { readTimeMap, type TimeMap } from './timeMap'
import type { MidiSource } from './types'

/** One of the app's tracks: what one track of the file plays with one program on one channel. */
export type SongTrack = {
  /** Which track of the file. */
  chunk: number
  /** null: that track has no channel events. */
  channel: number | null
  program: number | null
  /** Empty when the file gives none. */
  name: string
}

/**
 * Saved in a project beside its `song.mid`, for what an edited file no longer says by itself: which number a track had
 * before an edit emptied it, and which two events are a note where the rules below would now choose others.
 */
export type SongMap = {
  /** Without them the tracks are found as in any file. */
  tracks?: SongTrack[]
  /** A note's on and off, counted over all note events of the file, and its track. */
  links?: SongLink[]
}
export type SongLink = [on: number, off: number, track: number]

export type SongNote = {
  track: number
  chunk: number
  on: SmfEvent
  off: SmfEvent
  time: number
  duration: number
  /** Named by a `SongLink`. */
  linked: boolean
}

export type SongReading = {
  smf: Smf
  timeMap: TimeMap
  tracks: SongTrack[]
  /** The first track of a format 1 file when it holds no notes: it gets no number. */
  unlisted: SongTrack | null
  /** A note's id in the app is its index here. */
  notes: SongNote[]
  /** Control changes per track, in the file's order. */
  controls: SmfEvent[][]
}

/** `map` comes with a project's file. */
export function readSong(file: ArrayBuffer, map: SongMap | null = null): SongReading {
  const smf = readSmf(file)
  const timeMap = readTimeMap(smf)
  const known = map?.tracks?.every((t) => t.chunk < smf.tracks.length) ? map.tracks : null
  let tracks = known ?? findTracks(smf)
  if (!known && tracks.length === 0) throw new Error('MIDI: no events')

  const trackOf = new Map(tracks.map((t, i) => [keyOf(t.chunk, t.channel, t.program), i]))
  const links = linkedNotes(smf, known, map?.links)
  const linkedOffs = new Set([...links.values()].map((l) => l.off))
  const found = tracks.map(() => ({ ons: [] as SmfEvent[], offs: new Map<number, SmfEvent[]>(), controls: [] as SmfEvent[] }))
  for (const [chunk, { events }] of smf.tracks.entries()) {
    for (const [e, program] of withPrograms(events)) {
      const link = links.get(e)
      if (link) found[link.track].ons.push(e)
      const track = trackOf.get(keyOf(chunk, e.status & 0x0f, program))
      if (link || linkedOffs.has(e) || track === undefined) continue
      const { ons, offs, controls } = found[track]
      if (isNoteOn(e)) ons.push(e)
      else if (isNoteOff(e)) {
        const same = offs.get(e.a)
        if (same) same.push(e)
        else offs.set(e.a, [e])
      } else if (e.status >> 4 === 0xb) controls.push(e)
    }
  }

  let notes = found.flatMap(({ ons, offs }, track) => {
    const used = new Map<number, number>()
    return ons.flatMap((on): SongNote[] => {
      const linked = links.has(on)
      let off = links.get(on)?.off
      if (!off) {
        // The first free note-off of the pitch at or after the note-on, even one that the file has before it at the same
        // tick. A note-on without one is not shown.
        const same = offs.get(on.a) ?? []
        let i = used.get(on.a) ?? 0
        while (i < same.length && same[i].tick < on.tick) i++
        used.set(on.a, i + 1)
        off = same[i]
        if (!off) return []
      }
      const time = timeMap.secondsAt(on.tick)
      return [{ track, chunk: tracks[track].chunk, on, off, time, duration: timeMap.secondsAt(off.tick) - time, linked }]
    })
  })
  let controls = found.map((f) => f.controls)

  let unlisted: SongTrack | null = null
  if (!known && smf.format === 1 && !notes.some((n) => n.track === 0 && n.time + n.duration !== 0)) {
    unlisted = tracks[0]
    tracks = tracks.slice(1)
    controls = controls.slice(1)
    notes = notes.filter((n) => n.track > 0).map((n) => ({ ...n, track: n.track - 1 }))
  }
  return { smf, timeMap, tracks, unlisted, notes, controls }
}

const inFile = new WeakMap<MidiSource, Pick<SongReading, 'notes' | 'timeMap'>>()

/** The notes of an opened file, by id, without reading it anew each time. */
export function notesInFile(source: MidiSource): Pick<SongReading, 'notes' | 'timeMap'> {
  let r = inFile.get(source)
  if (!r) {
    const { notes, timeMap } = readSong(source.file, source.map)
    inFile.set(source, (r = { notes, timeMap }))
  }
  return r
}

const keyOf = (chunk: number, channel: number | null, program: number | null) => `${chunk} ${channel} ${program}`

/** The channel events, each with the program its channel plays by then (0 before the first program change). */
function* withPrograms(events: readonly SmfEvent[]): Generator<[SmfEvent, number]> {
  const programs = new Array<number>(16).fill(0)
  for (const e of events) {
    if (!isChannelEvent(e)) continue
    const channel = e.status & 0x0f
    if (e.status >> 4 === 0xc) programs[channel] = e.a
    yield [e, programs[channel]]
  }
}

/** A track of the file becomes one track per program and channel in it, in the order they appear. The first takes its name. */
function findTracks(smf: Smf): SongTrack[] {
  const tracks: SongTrack[] = []
  for (const [chunk, track] of smf.tracks.entries()) {
    if (track.events.length === 0) continue
    const own: SongTrack[] = []
    const seen = new Set<string>()
    for (const [e, program] of withPrograms(track.events)) {
      const channel = e.status & 0x0f
      const key = keyOf(chunk, channel, program)
      if (seen.has(key)) continue
      seen.add(key)
      own.push({ chunk, channel, program, name: '' })
    }
    if (own.length === 0) own.push({ chunk, channel: null, program: null, name: '' })
    own[0].name = trackName(smf.bytes, track)
    tracks.push(...own)
  }
  return tracks
}

function trackName(bytes: Uint8Array, track: SmfTrack): string {
  const e = track.events.find((e) => e.status === META && e.a === META_TRACK_NAME)
  return e ? Array.from(metaData(bytes, e), (b) => String.fromCharCode(b)).join('').trim() : ''
}

/** All note events of the file in order: what `SongLink` counts. */
export function* noteEvents(smf: Smf): Generator<{ chunk: number; event: SmfEvent }> {
  for (const [chunk, { events }] of smf.tracks.entries()) {
    for (const event of events) if (isNoteOn(event) || isNoteOff(event)) yield { chunk, event }
  }
}

function linkedNotes(smf: Smf, tracks: SongTrack[] | null, named: SongLink[] = []): Map<SmfEvent, { off: SmfEvent; track: number }> {
  const links = new Map<SmfEvent, { off: SmfEvent; track: number }>()
  if (!tracks || named.length === 0) return links
  const all = [...noteEvents(smf)]
  for (const [on, off, track] of named) {
    const a = all[on]
    const b = all[off]
    if (!a || !b || !isNoteOn(a.event) || !isNoteOff(b.event)) continue
    if (a.chunk === b.chunk && a.chunk === tracks[track]?.chunk) links.set(a.event, { off: b.event, track })
  }
  return links
}

/** The map from a project file, without the parts that make no sense. null when the project has none. */
export function checkedSongMap(raw: unknown): SongMap | null {
  if (!raw || typeof raw !== 'object') return null
  const { tracks, links } = raw as SongMap
  const isIndex = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 0
  const isTrack = (t: SongTrack | null): boolean =>
    !!t && isIndex(t.chunk) && (t.channel === null ? t.program === null : isIndex(t.channel) && isIndex(t.program)) && typeof t.name === 'string'
  if (!Array.isArray(tracks) || !tracks.every(isTrack)) return {}
  const good = Array.isArray(links) ? links.filter((l) => Array.isArray(l) && l.length === 3 && l.every(isIndex)) : []
  return good.length > 0 ? { tracks, links: good } : { tracks }
}
