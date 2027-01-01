// A made-up answer for the unit tests: a stiff hand and forearm that slide along the keys. Imported by tests only.
import { digest, sumOf } from './askedNotes'
import type { NoteColumns } from './requestHands'
import { EYES_EVERY, packHands, ROWS, type HandsBlock, type SongHands } from './songHands'
import type { Entry, Shelf } from './storedHands'

/** A flat right hand, mm from its wrist: thumb to little finger, root to tip; the left one is its mirror picture. */
const FLAT = [
  [[-17.5, 15, -10.6], [-45, 42, -16], [-62, 67, -20], [-72, 82, -23]],
  [[-31.5, 75.6, 2.1], [-34, 115, 0], [-35, 134, -6], [-35.5, 146, -12]],
  [[-11.2, 78.6, 6.4], [-11, 122, 4], [-11, 145, -3], [-11, 157, -10]],
  [[7, 73.4, 6.5], [10, 114, 4], [11, 133, -3], [12, 145, -10]],
  [[26.3, 67.7, 3], [32, 95, 0], [34, 111, -5], [35, 120, -10]],
]
export const madeUpNumbers = (h: 0 | 1, x: number, z = 40): number[] =>
  [x, -110, z, ...FLAT.flat().flatMap(([a, b, c]) => [h ? a : -a, b, c]), 5, 1, 2, 3, 4, h ? 90 : -90, -204, 30].map((v) => Math.round(v * 10))

/** Where a made-up hand is in frame `i` (mm along the keys). */
export const madeUpX = (h: 0 | 1, i: number, nth = 0): number => (h ? 200 : -200) + 50 * Math.sin(i / 20) + i / 40 + 3 * nth

/** No two frames are alike, nor the same frame of two answers (`nth`): numbers laid in the wrong place, or the hands before in place of the new, show. */
export function madeUpHands(total: number, over: Partial<SongHands> = {}, nth = 0): SongHands {
  const at = ([0, 1] as const).map((h) => Int16Array.from(Array.from({ length: total }, (_, i) => madeUpNumbers(h, madeUpX(h, i, nth))).flat())) as [Int16Array, Int16Array]
  return { format: 1, fps: 60, start: 0, total, hand: [], finger: [], song: 'x', at, have: [[0, total]], ...over }
}

/** A request as it goes out, as far as a made-up server has to read it. */
export type Sent = { notes: { pitches: number[]; hands: number[] }; edit?: object; playbackOffsetMicros?: number }

/** The API's no. `delay` = seconds until it is worth asking again. */
export const refusedWith = (reason: string, delay?: number, status = ''): Response => {
  const type = 'type.googleapis.com/google.rpc.'
  const details = [{ '@type': `${type}ErrorInfo`, reason, domain: 'notefall.app' }, ...(delay === undefined ? [] : [{ '@type': `${type}RetryInfo`, retryDelay: `${delay}s` }])]
  return Response.json({ error: { code: 400, status, message: 'x', details } }, { status: 400 })
}

/** The frames `from` to `from + frames` of `m` as a block, as the server sends them: the stays of these frames, the string only with the last one, the
 *  head's other fields only in a first one (or a part: `first`). */
export function blockOf(m: SongHands, from: number, frames: number, first = from === 0): HandsBlock {
  const { at, have: _h, shown, song, eyes, shoulders, ...head } = m
  const to = from + frames
  const rows = (o: Int32Array) => o.slice(Math.ceil(from / EYES_EVERY) * 6, Math.ceil(to / EYES_EVERY) * 6)
  return {
    ...(first ? head : {}),
    ...(shown ? { shown: shown.map((l) => l.map(([a, b]): [number, number] => [Math.max(a, from), Math.min(b, to)]).filter(([a, b]) => a < b)) } : {}),
    ...(to === m.total || (first && from > 0) ? { song } : {}),
    from,
    frames,
    at: at.map((a) => a.slice(from * ROWS, to * ROWS)) as [Int16Array, Int16Array],
    ...(eyes && { eyes: rows(eyes) }),
    ...(shoulders && { shoulders: rows(shoulders) }),
  }
}

/** Eyes (or shoulders) of which no two rows are alike, nor the same row of two answers. */
export const madeUpEyes = (total: number, nth = 0): Int32Array =>
  Int32Array.from(Array.from({ length: Math.ceil(total / EYES_EVERY) }, (_, i) => [i + 1000 * nth, -1750 + 3 * i, 5130 - i * i, 10 * i, -300 + nth, i % 7]).flat())

/** `m` as the server has it from before for these notes (`madeBefore.ts`), in one block. */
export async function fromBefore(m: SongHands, notes: NoteColumns): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', await digest(`BLOCKS_1 key ${await sumOf(notes)}`), 'AES-GCM', false, ['encrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const z = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, (await packHands(m)).slice(4)))
  const out = new Uint8Array(16 + z.length)
  new DataView(out.buffer).setUint32(0, 12 + z.length, true)
  out.set(iv, 4)
  out.set(z, 16)
  return out
}

/** The browser's storage, made up. `all` = what lies in it. */
export function madeUpShelf(): Shelf & { all: Map<string, { entry: Entry; bytes: Uint8Array }> } {
  const all = new Map<string, { entry: Entry; bytes: Uint8Array }>()
  return {
    all,
    entries: async () => [...all.values()].map((q) => ({ ...q.entry })),
    read: async (key) => all.get(key)?.bytes,
    async write(put, drop) {
      for (const key of drop) all.delete(key)
      const bytes = put && (put.bytes ?? all.get(put.entry.key)?.bytes)
      if (bytes) all.set(put.entry.key, { entry: put.entry, bytes })
    },
  }
}
