/**
 * Tells players about the AAC priming in a finished MP4, which needs two things together: an edit list that starts the
 * sound after the priming (and ends it at its true length, so the encoder's padding is not played), and the `roll`
 * sample group, without which Apple's players skip the priming a second time on top of the edit list. mediabunny cannot
 * write the group, so both are added to its finished `moov`, which sits in front of the media (`fastStart`): either in a
 * whole file held in memory (the media moves back and the chunk offsets with it), or into the space reserved for the
 * header of a file streamed to disk (the `free` box behind `moov` shrinks and the media stays where it is).
 *
 * Deliberately narrow: it only accepts the layout mediabunny writes, and anything else returns `null` so the file stays
 * exactly as it was.
 */

export type AacTiming = {
  /** Samples the encoder put in front of the sound. */
  priming: number
  /** Samples of real sound that went into the encoder. */
  samples: number
  sampleRate: number
}

type Box = { type: string; start: number; end: number; children?: Box[] }

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts'])

class Refused extends Error {}

function need(condition: unknown): asserts condition {
  if (!condition) throw new Refused()
}

/** The boxes in `[start, end)`; 64-bit and open-ended sizes are refused except where the caller allows them. */
function parseBoxes(view: DataView, start: number, end: number): Box[] {
  const boxes: Box[] = []
  let at = start
  while (at < end) {
    need(at + 8 <= end)
    const size = view.getUint32(at)
    need(size >= 8 && at + size <= end)
    const type = fourcc(view, at + 4)
    const box: Box = { type, start: at, end: at + size }
    if (CONTAINERS.has(type)) box.children = parseBoxes(view, at + 8, box.end)
    boxes.push(box)
    at += size
  }
  return boxes
}

const fourcc = (view: DataView, at: number) =>
  String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3))

const all = (box: Box, type: string) => box.children!.filter((b) => b.type === type)

function one(box: Box, ...path: string[]): Box {
  for (const type of path) {
    const found = all(box, type)
    need(found.length === 1)
    box = found[0]
  }
  return box
}

/** Byte offset of the duration field of `mvhd` / `tkhd` / `mdhd`, and of the timescale before it. */
function timeFields(view: DataView, box: Box) {
  const version = view.getUint8(box.start + 8)
  need(version === 0 || version === 1)
  const times = box.start + 12 + (version ? 16 : 8)
  const wide = version === 1
  // tkhd has a track id and a reserved word where the others have the timescale
  const duration = times + (box.type === 'tkhd' ? 8 : 4)
  need(duration + (wide ? 8 : 4) <= box.end)
  return { timescale: times, duration, wide }
}

function readDuration(view: DataView, box: Box): number {
  const { duration, wide } = timeFields(view, box)
  return wide ? Number(view.getBigUint64(duration)) : view.getUint32(duration)
}

function writeDuration(view: DataView, box: Box, value: number): void {
  const { duration, wide } = timeFields(view, box)
  if (wide) view.setBigUint64(duration, BigInt(value))
  else view.setUint32(duration, value)
}

/** A box with 32-bit fields after its header. */
function makeBox(type: string, words: number[]): Uint8Array {
  const out = new Uint8Array(8 + words.length * 4)
  const view = new DataView(out.buffer)
  view.setUint32(0, out.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  words.forEach((w, i) => view.setUint32(8 + i * 4, w >>> 0))
  return out
}

const word = (type: string) => new DataView(Uint8Array.from(type, (c) => c.charCodeAt(0)).buffer).getUint32(0)

/** The file as parts for a `Blob` (the media is not copied), or `null` to keep `buffer` as it is. */
export function addAacPrimingInfo(buffer: ArrayBuffer, timing: AacTiming): Uint8Array<ArrayBuffer>[] | null {
  return orRefused(() => patchFile(buffer, timing))
}

/**
 * For a file written with reserved header space: `head` is the `moov` and the header of the `free` box behind it, as
 * written at `position`. Returns the bytes to write over them at the same position (no longer than the space they
 * cover, so nothing after it moves), or `null` to leave the file as it is.
 */
export function addAacPrimingInfoInReserve(
  head: Uint8Array,
  position: number,
  timing: AacTiming,
): Uint8Array<ArrayBuffer> | null {
  return orRefused(() => patchReserve(head, position, timing))
}

function orRefused<T>(patch: () => T): T | null {
  try {
    return patch()
  } catch (e) {
    if (e instanceof Refused || e instanceof RangeError) return null
    throw e
  }
}

function patchFile(buffer: ArrayBuffer, timing: AacTiming): Uint8Array<ArrayBuffer>[] {
  const file = new DataView(buffer)

  // Top level: moov once, ahead of the one mdat (which alone may have a 64-bit size).
  let moovStart = -1
  let moovEnd = -1
  let mdatStart = -1
  for (let at = 0; at < buffer.byteLength; ) {
    let size = file.getUint32(at)
    const type = fourcc(file, at + 4)
    if (size === 1) size = Number(file.getBigUint64(at + 8))
    need(size >= 8 && at + size <= buffer.byteLength && type !== 'moof')
    if (type === 'moov') {
      need(moovStart < 0)
      moovStart = at
      moovEnd = at + size
    } else if (type === 'mdat') {
      need(mdatStart < 0)
      mdatStart = at
    }
    at += size
  }
  need(moovStart >= 0 && mdatStart >= moovEnd)

  // The media moves back by what the moov grows.
  const moov = rewriteMoov(new Uint8Array(buffer, moovStart, moovEnd - moovStart), timing, (offset, added) => {
    need(offset >= moovEnd && offset < buffer.byteLength)
    return offset + added
  })
  return [new Uint8Array(buffer, 0, moovStart), moov, new Uint8Array(buffer, moovEnd)]
}

function patchReserve(head: Uint8Array, position: number, timing: AacTiming): Uint8Array<ArrayBuffer> {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
  const moovSize = view.getUint32(0)
  need(position >= 0 && moovSize >= 8 && head.byteLength === moovSize + 8)
  const freeSize = view.getUint32(moovSize)
  need(fourcc(view, moovSize + 4) === 'free' && freeSize >= 8)

  const mediaStart = position + moovSize + freeSize
  const moov = rewriteMoov(head.subarray(0, moovSize), timing, (offset) => {
    need(offset >= mediaStart)
    return offset
  })
  // what is left of the reserved space: nothing, or at least the header of a free box
  const left = freeSize - (moov.length - moovSize)
  need(left === 0 || left >= 8)
  if (left === 0) return moov
  const free = makeBox('free', [])
  new DataView(free.buffer).setUint32(0, left)
  return concat([moov, free])
}

/** A copy of `original` with the edit list and the sample groups; `move` gives each chunk offset its new value. */
function rewriteMoov(
  original: Uint8Array,
  { priming, samples, sampleRate }: AacTiming,
  move: (offset: number, added: number) => number,
): Uint8Array<ArrayBuffer> {
  need(Number.isInteger(priming) && priming > 0 && samples > 0 && sampleRate > 0)
  // a copy: fields are rewritten in it before the new boxes are spliced in
  const moovBytes = new Uint8Array(original)
  const view = new DataView(moovBytes.buffer)
  const [moov] = parseBoxes(view, 0, moovBytes.length)
  need(moov?.type === 'moov' && moov.end === moovBytes.length && all(moov, 'mvex').length === 0)

  const traks = all(moov, 'trak')
  const sound = traks.filter((t) => fourcc(view, one(t, 'mdia', 'hdlr').start + 16) === 'soun')
  need(sound.length === 1)
  const [trak] = sound
  const mdia = one(trak, 'mdia')
  const minf = one(mdia, 'minf')
  const stbl = one(minf, 'stbl')
  const stsd = one(stbl, 'stsd')
  need(fourcc(view, stsd.start + 20) === 'mp4a')
  // Already has an edit list or sample groups: not the file this was written for.
  need(all(trak, 'edts').length === 0 && all(stbl, 'sgpd').length === 0 && all(stbl, 'sbgp').length === 0)

  const stsz = one(stbl, 'stsz')
  const packets = view.getUint32(stsz.start + 16)

  const mvhd = one(moov, 'mvhd')
  const movieScale = view.getUint32(timeFields(view, mvhd).timescale)
  const mdhd = one(mdia, 'mdhd')
  const mediaScale = view.getUint32(timeFields(view, mdhd).timescale)
  const mediaTime = Math.round((priming * mediaScale) / sampleRate)
  // the sound ends where the input ended, or earlier if the encoder gave fewer packets than that needs
  const available = readDuration(view, mdhd) - mediaTime
  need(packets > 0 && available > 0)
  const segment = Math.round(Math.min(samples / sampleRate, available / mediaScale) * movieScale)
  need(segment > 0 && segment <= 0xffffffff && mediaTime <= 0x7fffffff)

  const tkhd = one(trak, 'tkhd')
  writeDuration(view, tkhd, segment)
  writeDuration(view, mvhd, Math.max(...traks.map((t) => readDuration(view, one(t, 'tkhd')))))

  // One entry: segment_duration, media_time, rate 1.0.
  const elst = makeBox('elst', [0, 1, segment, mediaTime, 0x00010000])
  const edts = concat([makeBox('edts', []), elst])
  new DataView(edts.buffer).setUint32(0, edts.length)
  // AAC needs the one packet before (roll distance -1); every packet is in that group.
  const sgpd = makeBox('sgpd', [0x01000000, word('roll'), 2, 1, 0]).slice(0, 26)
  sgpd.set([0xff, 0xff], 24) // int16 -1
  new DataView(sgpd.buffer).setUint32(0, sgpd.length)
  const sbgp = makeBox('sbgp', [0, word('roll'), 1, packets, 1])
  const added = edts.length + sgpd.length + sbgp.length

  for (const t of traks) {
    const table = one(t, 'mdia', 'minf', 'stbl')
    const offsets = [...all(table, 'stco'), ...all(table, 'co64')]
    need(offsets.length === 1)
    const [box] = offsets
    const wide = box.type === 'co64'
    const count = view.getUint32(box.start + 12)
    need(box.start + 16 + count * (wide ? 8 : 4) === box.end)
    for (let i = 0; i < count; i++) {
      const at = box.start + 16 + i * (wide ? 8 : 4)
      const offset = move(wide ? Number(view.getBigUint64(at)) : view.getUint32(at), added)
      if (wide) view.setBigUint64(at, BigInt(offset))
      else {
        need(offset <= 0xffffffff)
        view.setUint32(at, offset)
      }
    }
  }

  for (const box of [moov, trak]) view.setUint32(box.start, box.end - box.start + added)
  for (const box of [mdia, minf, stbl]) view.setUint32(box.start, box.end - box.start + sgpd.length + sbgp.length)

  // edts goes right after tkhd, the sample groups at the end of stbl (which comes later in the file).
  return concat([
    moovBytes.subarray(0, tkhd.end),
    edts,
    moovBytes.subarray(tkhd.end, stbl.end),
    sgpd,
    sbgp,
    moovBytes.subarray(stbl.end),
  ])
}

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
