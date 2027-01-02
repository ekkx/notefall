import { Midi } from '@tonejs/midi'
import { patchSong, type PatchedSong } from './patchSong'
import type { NoteEvent, ParsedSong } from './types'
import { writtenInNewFile } from './asWritten'

/**
 * The song as a Standard MIDI File: the file it was opened from with the edits put in, or a new file for a song that
 * came from nowhere else.
 */
export function serializeMidi(song: ParsedSong): ArrayBuffer {
  return patchedFile(song)?.file ?? buildMidi(song, { preserveTracks: false })
}

/** The song for a project. `map` comes only with a song that was opened from a file. */
export function serializeForProject(song: ParsedSong): Pick<PatchedSong, 'file'> & Partial<PatchedSong> {
  return patchedFile(song) ?? { file: buildMidi(song, { preserveTracks: true }) }
}

function patchedFile(song: ParsedSong): PatchedSong | null {
  if (!song.source) return null
  try {
    return patchSong(song, song.source)
  } catch (e) {
    console.warn('The original MIDI file could not be edited; writing only the notes and pedals:', e)
    return null
  }
}

/**
 * A new file at 120 bpm with the notes and the pedals.
 *
 * With `preserveTracks`, one SMF track per `NoteEvent.track` index with its name, as projects need it: colors and hands
 * go by the track. Without, every note in one track, which gives a DAW a single instrument lane.
 */
function buildMidi(song: ParsedSong, options: { preserveTracks: boolean }): ArrayBuffer {
  const midi = new Midi()
  const written = (n: NoteEvent) => {
    const { on, off, velocity } = writtenInNewFile(n)
    return { midi: n.midi, ticks: on, durationTicks: off - on, velocity: velocity / 127 }
  }
  if (options.preserveTracks) {
    // Multi-track output. Emit one SMF track for EVERY index
    // 0..max (empty ones included, e.g. a source tempo track) so each
    // note keeps its `NoteEvent.track` index across the round-trip —
    // `trackColors` is keyed by that index, and skipping empty tracks
    // shifted every later track down by one on reload. The encoder's
    // own leading meta track is dropped again by the parser (format 1,
    // zero duration), so it doesn't shift anything. Pedal events
    // currently live on the song as a flat array (no track tag); we
    // attach them to whichever track has the lowest index that
    // contains notes, so reparse still picks them up.
    const trackByIdx = new Map<number, ReturnType<typeof midi.addTrack>>()
    const noteTrackIndices: number[] = []
    let maxIdx = song.tracks.length - 1
    for (const n of song.notes) {
      if (!noteTrackIndices.includes(n.track)) noteTrackIndices.push(n.track)
      if (n.track > maxIdx) maxIdx = n.track
    }
    noteTrackIndices.sort((a, b) => a - b)
    for (let idx = 0; idx <= maxIdx; idx++) {
      const t = midi.addTrack()
      // Restore the friendly track name when we have one. The encoder
      // writes it as the SMF "trackName" meta event so reparse via
      // `parseMidi` picks it up unchanged.
      const meta = song.tracks[idx]
      if (meta?.name) t.name = meta.name
      trackByIdx.set(idx, t)
    }
    for (const n of song.notes) {
      const t = trackByIdx.get(n.track)
      if (!t) continue
      t.addNote(written(n))
    }
    if (song.pedals.length > 0 && noteTrackIndices.length > 0) {
      const pedalTrack = trackByIdx.get(noteTrackIndices[0])!
      for (const p of song.pedals) {
        pedalTrack.addCC({ number: 64, time: p.time, value: p.value })
      }
      // addCC deletes `number` from the object it is given: pass a copy.
      for (const c of song.controls ?? []) pedalTrack.addCC({ ...c })
    }
  } else {
    const track = midi.addTrack()
    for (const n of song.notes) track.addNote(written(n))
    for (const p of song.pedals) {
      track.addCC({ number: 64, time: p.time, value: p.value })
    }
    for (const c of song.controls ?? []) track.addCC({ ...c })
  }
  // toArray() returns Uint8Array<ArrayBufferLike>; copy into a fresh
  // ArrayBuffer so callers (Blob, parseMidi) get a guaranteed plain
  // ArrayBuffer regardless of platform-specific lib typings.
  const arr = midi.toArray()
  const buf = new ArrayBuffer(arr.length)
  new Uint8Array(buf).set(arr)
  return buf
}
