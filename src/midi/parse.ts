import { Midi } from '@tonejs/midi'
import { readSong, type SongMap } from './readSong'
import { KEPT_CONTROLS, type ControlEvent, type ParsedSong, type NoteEvent, type PedalEvent, type TrackInfo } from './types'

export type ParseOptions = {
  /** The app wrote this file itself (a recording, an older project), so there is nothing in it to keep. */
  ownFile?: boolean
  /** Saved with a project's file. */
  map?: SongMap | null
}

/**
 * A MIDI file as the app's song. The song keeps the file (`source`), so that saving it as MIDI can give back everything
 * the app does not show.
 */
export async function parseMidi(file: ArrayBuffer, name: string, { ownFile = false, map = null }: ParseOptions = {}): Promise<ParsedSong> {
  let reading
  try {
    reading = readSong(file, map)
  } catch (e) {
    const song = parseWithLibrary(file, name)
    console.warn('This MIDI file opens, but saving it again keeps only notes and pedals:', e)
    return song
  }

  const notes: NoteEvent[] = reading.notes.map((n, id) => ({
    id,
    midi: n.on.a,
    time: n.time,
    duration: n.duration,
    velocity: n.on.b / 127,
    track: n.track,
  }))
  const pedals: PedalEvent[] = []
  const controls: ControlEvent[] = []
  for (const events of reading.controls) {
    const of = (number: number) =>
      events.filter((e) => e.a === number).map((e) => ({ number, time: reading.timeMap.secondsAt(e.tick), value: e.b / 127 }))
    pedals.push(...of(64).map(({ time, value }) => ({ time, value })))
    for (const number of KEPT_CONTROLS) controls.push(...of(number))
  }
  const withNotes = new Set(notes.map((n) => n.track))
  // The end of a file without any track is that of the library: -Infinity.
  const duration = notes.reduce((end, n) => Math.max(end, n.time + n.duration), reading.tracks.length > 0 ? 0 : -Infinity)
  const byTime = (a: { time: number }, b: { time: number }) => a.time - b.time
  return {
    name,
    duration,
    notes: notes.sort(byTime),
    pedals: pedals.sort(byTime),
    controls: controls.sort(byTime),
    tracks: reading.tracks.map((t, i) => trackInfo(t.name, i, withNotes.has(i))),
    ...(ownFile ? {} : { source: { file, map, noteCount: notes.length } }),
  }
}

// SMF track names are often empty or whitespace; fall back to a synthetic "Track N" label so the per-track UI has
// something to render. The index stays in lockstep with `NoteEvent.track`.
function trackInfo(name: string, index: number, hasNotes: boolean): TrackInfo {
  return { name: name || `Track ${index + 1}`, hasNotes }
}

/** For a file that our own reader refuses. */
export function parseWithLibrary(file: ArrayBuffer, name: string): ParsedSong {
  const midi = new Midi(file)
  const notes: NoteEvent[] = []
  const pedals: PedalEvent[] = []
  const controls: ControlEvent[] = []
  const tracks: TrackInfo[] = []
  let id = 0

  midi.tracks.forEach((track, trackIdx) => {
    track.notes.forEach((n) => {
      notes.push({
        id: id++,
        midi: n.midi,
        time: n.time,
        duration: n.duration,
        velocity: n.velocity,
        track: trackIdx,
      })
    })
    const cc64 = track.controlChanges[64]
    if (cc64) {
      cc64.forEach((cc) => {
        pedals.push({ time: cc.time, value: cc.value })
      })
    }
    for (const number of KEPT_CONTROLS) {
      for (const cc of track.controlChanges[number] ?? []) {
        controls.push({ number, time: cc.time, value: cc.value })
      }
    }
    tracks.push(trackInfo((track.name ?? '').trim(), trackIdx, track.notes.length > 0))
  })

  notes.sort((a, b) => a.time - b.time)
  pedals.sort((a, b) => a.time - b.time)
  controls.sort((a, b) => a.time - b.time)

  return {
    name,
    duration: midi.duration,
    notes,
    pedals,
    controls,
    tracks,
  }
}
