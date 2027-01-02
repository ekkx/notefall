/**
 * A Standard MIDI File as single events that know their bytes, so that an edit can replace a few of them and leave
 * every other byte of the file alone. Knows nothing of the app's notes: those are read in `readSong.ts` and written
 * back in `patchSong.ts`.
 */

export type SmfEvent = {
  /** Ticks since the start of the track. */
  tick: number
  /** Offsets in the file: the delta time starts at `at`, the event itself at `body`, the next event at `end`. */
  at: number
  body: number
  end: number
  /** The status byte, also where the file leaves it out (running status). 0xff = meta, 0xf0 / 0xf7 = sysex. */
  status: number
  /** Channel events: the data bytes. Meta events: `a` is the type. */
  a: number
  b: number
}

export type SmfTrack = {
  /** Offsets in the file: the chunk with its 8-byte header is `at`..`end`. */
  at: number
  end: number
  events: SmfEvent[]
  /** Where the events stop. After it only bytes behind the end of the track that are no event. */
  eventsEnd: number
}

export type Smf = { bytes: Uint8Array; format: number; division: number; tracks: SmfTrack[] }

export const META = 0xff
export const META_TRACK_NAME = 0x03
export const META_END_OF_TRACK = 0x2f
export const META_TEMPO = 0x51

/** The longest time between two events that a file can hold. */
const MAX_DELTA = 0x0fffffff

export const isChannelEvent = (e: { status: number }): boolean => e.status < 0xf0
export const isNoteOn = (e: { status: number; b: number }): boolean => e.status >> 4 === 9 && e.b !== 0
/** A note-on with velocity 0 is a note-off. */
export const isNoteOff = (e: { status: number; b: number }): boolean => e.status >> 4 === 8 || (e.status >> 4 === 9 && e.b === 0)
/** The text or numbers a meta event carries, behind its type and length. */
export function metaData(bytes: Uint8Array, e: SmfEvent): Uint8Array {
  let at = e.body + 2
  while (bytes[at] & 0x80) at++
  return bytes.subarray(at + 1, e.end)
}
export const isEndOfTrack = (e: { status: number; a: number }): boolean => e.status === META && e.a === META_END_OF_TRACK

/** Throws on a file that it does not understand completely: writing such a file back could damage it. */
export function readSmf(file: ArrayBuffer): Smf {
  const bytes = new Uint8Array(file)
  if (chunkId(bytes, 0) !== 'MThd' || bytes.length < 14) throw new Error('MIDI: no header')
  const u16 = (p: number) => (bytes[p] << 8) | bytes[p + 1]
  const headerLength = u32(bytes, 4)
  if (headerLength < 6) throw new Error('MIDI: header too short')
  const format = u16(8)
  const trackCount = u16(10)
  const division = u16(12)

  const tracks: SmfTrack[] = []
  let pos = 8 + headerLength
  while (pos < bytes.length && tracks.length < trackCount) {
    const id = chunkId(bytes, pos)
    if (id === null) throw new Error(`MIDI: no chunk at ${pos}`)
    // The last chunk of a cut file may claim more than there is.
    const end = Math.min(bytes.length, pos + 8 + u32(bytes, pos + 4))
    // Other kinds of chunk are allowed between the tracks and mean nothing here. The writer keeps them.
    if (id === 'MTrk') tracks.push(readTrack(bytes, pos, end))
    pos = end
  }
  return { bytes, format, division, tracks }
}

function u32(bytes: Uint8Array, p: number): number {
  return ((bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]) >>> 0
}

/** The four letters at `p`; null where no chunk starts. */
function chunkId(bytes: Uint8Array, p: number): string | null {
  if (p + 8 > bytes.length) return null
  const id = String.fromCharCode(...bytes.subarray(p, p + 4))
  return /^[ -~]{4}$/.test(id) ? id : null
}

function readTrack(bytes: Uint8Array, at: number, end: number): SmfTrack {
  const events: SmfEvent[] = []
  let pos = at + 8
  let tick = 0
  let running = 0
  let ended = false

  const byte = (): number => {
    if (pos >= end) throw new Error(`MIDI: event cut off at ${end}`)
    return bytes[pos++]
  }
  const varInt = (): number => {
    let value = 0
    for (let i = 0; i < 4; i++) {
      const b = byte()
      value = value * 128 + (b & 0x7f)
      if (b < 0x80) return value
    }
    throw new Error(`MIDI: number too long at ${pos}`)
  }
  const skip = (length: number): void => {
    if (pos + length > end) throw new Error(`MIDI: event cut off at ${end}`)
    pos += length
  }
  const readEvent = (): SmfEvent => {
    const start = pos
    const eventTick = tick + varInt()
    const body = pos
    let status = byte()
    let a = 0
    let b = 0
    if (status === META) {
      a = byte()
      // Some writers count the chunk one byte short, which cuts the length byte off the end of the track.
      if (a === META_END_OF_TRACK && pos === end) return { tick: eventTick, at: start, body, end: pos, status, a, b }
      const length = varInt()
      if (a === META_END_OF_TRACK && length !== 0) throw new Error(`MIDI: end of track with data at ${body}`)
      skip(length)
    } else if (status === 0xf0 || status === 0xf7) {
      skip(varInt())
    } else if (status >= 0xf0) {
      throw new Error(`MIDI: status ${status} at ${body}`)
    } else {
      if (status >= 0x80) a = byte()
      else {
        if (running === 0) throw new Error(`MIDI: data without a status at ${body}`)
        a = status
        status = running
      }
      const kind = status >> 4
      if (kind !== 0xc && kind !== 0xd) b = byte()
      running = status
    }
    return { tick: eventTick, at: start, body, end: pos, status, a, b }
  }

  while (pos < end) {
    const start = pos
    try {
      const event = readEvent()
      events.push(event)
      tick = event.tick
      if (isEndOfTrack(event)) ended = true
    } catch (e) {
      // Padding behind the end of the track.
      if (!ended) throw e
      return { at, end, events, eventsEnd: start }
    }
  }
  return { at, end, events, eventsEnd: end }
}

/** An event to write that is not in the file. */
export type NewEvent = { tick: number; status: number; a: number; b: number; body?: undefined }

/**
 * The file with the events of some tracks replaced. An entry of `replaced` is the track's whole new list, in order:
 * events of the file (at another tick if need be) and new channel events. Bytes that an edit does not reach stay.
 */
export function writeSmf(smf: Smf, replaced: ReadonlyMap<number, readonly (SmfEvent | NewEvent)[]>): ArrayBuffer {
  const parts: Uint8Array[] = []
  let copied = 0
  for (const [index, track] of smf.tracks.entries()) {
    const events = replaced.get(index)
    if (!events) continue
    const data = encodeTrack(smf.bytes, track, events)
    const header = new Uint8Array(8)
    header.set(smf.bytes.subarray(track.at, track.at + 4))
    new DataView(header.buffer).setUint32(4, data.length)
    parts.push(smf.bytes.subarray(copied, track.at), header, data)
    copied = track.end
  }
  parts.push(smf.bytes.subarray(copied))
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let pos = 0
  for (const p of parts) {
    out.set(p, pos)
    pos += p.length
  }
  return out.buffer
}

function encodeTrack(bytes: Uint8Array, track: SmfTrack, events: readonly (SmfEvent | NewEvent)[]): Uint8Array {
  const out: number[] = []
  const copy = (from: number, to: number) => {
    for (let i = from; i < to; i++) out.push(bytes[i])
  }
  let tick = 0
  // The status that data without one would get here: strictly (a meta event or sysex ends it), and as most readers do it.
  let strict = 0
  let lenient = 0
  // The file offset after the event written last, if that one came from the file.
  let previousEnd = track.at + 8
  for (const e of events) {
    const delta = e.tick - tick
    if (delta < 0 || delta > MAX_DELTA) throw new Error(`MIDI: cannot write a gap of ${delta} ticks`)
    tick = e.tick
    if (e.body === undefined) {
      pushVarInt(out, delta)
      out.push(e.status, e.a)
      const kind = e.status >> 4
      if (kind !== 0xc && kind !== 0xd) out.push(e.b)
      strict = lenient = e.status
      previousEnd = -1
      continue
    }
    const follows = previousEnd === e.at
    if (follows && readVarInt(bytes, e.at, e.body) === delta) copy(e.at, e.body)
    else pushVarInt(out, delta)
    if (isEndOfTrack(e)) out.push(META, META_END_OF_TRACK, 0)
    else {
      if (isChannelEvent(e) && bytes[e.body] < 0x80 && !(lenient === e.status && (strict === e.status || follows))) out.push(e.status)
      copy(e.body, e.end)
    }
    if (isChannelEvent(e)) strict = lenient = e.status
    else strict = 0
    previousEnd = e.end
  }
  copy(track.eventsEnd, track.end)
  return Uint8Array.from(out)
}

function readVarInt(bytes: Uint8Array, from: number, to: number): number {
  let value = 0
  for (let i = from; i < to; i++) value = value * 128 + (bytes[i] & 0x7f)
  return value
}

function pushVarInt(out: number[], value: number): void {
  const at = out.length
  out.push(value & 0x7f)
  for (let v = Math.floor(value / 128); v > 0; v = Math.floor(v / 128)) out.splice(at, 0, (v & 0x7f) | 0x80)
}
