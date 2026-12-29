import { Midi } from '@tonejs/midi'
import type { NoteEvent, ParsedSong } from './types'

export type SerializeOptions = {
  /**
   * When true, emit one SMF track per `NoteEvent.track` index, keeping
   * the original track names so the structure round-trips through
   * `.nfz` (manifest assets) and stays compatible with per-track
   * features (colours, track listing in Inspector).
   *
   * When false (default), collapses every note into a single track —
   * the right behaviour for the user-facing "Save Song as MIDI…"
   * export, which is meant to give DAWs a single instrument lane.
   */
  preserveTracks?: boolean
}

/** Steps a second of the times in a file from `serializeMidi`: 480 a beat at 120 beats a minute. */
const STEPS = 960

/** A note as it comes back from a saved file: times on the file's steps, loudness cut off to a whole step of 127. */
export function asSaved(n: NoteEvent): NoteEvent {
  const time = Math.round(n.time * STEPS) / STEPS
  return { ...n, time, duration: Math.round((time + n.duration) * STEPS) / STEPS - time, velocity: Math.floor(n.velocity * 127) / 127 }
}

/**
 * Serialise a `ParsedSong` back to a Standard MIDI File. Symmetric
 * counterpart to `parseMidi` — parse → edit → serialize round-trips
 * the data the editor cares about (notes + pedal CCs 64 / 66 / 67).
 *
 * See `SerializeOptions.preserveTracks` for the two output modes.
 */
export function serializeMidi(
  song: ParsedSong,
  options: SerializeOptions = {},
): ArrayBuffer {
  const midi = new Midi()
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
      t.addNote({
        midi: n.midi,
        time: n.time,
        duration: n.duration,
        velocity: n.velocity,
      })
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
    // Legacy single-track output (default). Used by the explicit
    // "Save Song as MIDI…" download — DAWs see one instrument lane.
    const track = midi.addTrack()
    for (const n of song.notes) {
      track.addNote({
        midi: n.midi,
        time: n.time,
        duration: n.duration,
        velocity: n.velocity,
      })
    }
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
