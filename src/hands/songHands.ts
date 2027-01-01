// The hands of a song as the server sends them (`requestHands.ts`) and as the project file keeps them: blocks of frames, each block 4 bytes of length and so
// many bytes of gzip. This file reads and writes the blocks, lays an edited part into the hands there are, and gives the numbers of a hand at any moment.
import { apiErrorOf } from '../api'

/** Numbers a hand and frame: 21 points x 3 (wrist, then thumb to little finger: root, middle joint, end joint, tip; the fingers' counted from the wrist)
 *  in 0.1 mm, then each finger's turn about its own line in 0.1 degrees, then the elbow's place, counted from the wrist, in 0.1 mm. */
export const ROWS = 71
const TURNS = 63
export const ELBOW = 68
/** Ticks a second of every time in a request and in `start`. */
export const TICKS = 10_000

/** What of the player comes beside the hands: one row for every third frame of the song (0, 3, 6 ..), six whole numbers a row. In a block: the rows of its own frames, column by
 *  column, as second differences.
 *  eyes: x y z of the point between the eyes (0.1 mm), then turn to the treble, nod upward and tilt to the right of the face (0.01 degrees)
 *  shoulders: x y z of the left one, then of the right one (0.5 mm) */
export type Beside = { eyes?: Int32Array; shoulders?: Int32Array }
const BESIDE = ['eyes', 'shoulders'] as const
export const EYES_EVERY = 3
const COLUMNS = 6
const rowsTo = (frame: number): number => Math.ceil(frame / EYES_EVERY)

type Head = {
  format: number
  fps: number
  /** when frame 0 is, on the clock the notes were sent on (ticks) */
  start: number
  /** frames of the whole song */
  total: number
  /** left, right: the stretches of frames in which the hand is there; missing = all of them. Every block says it for its own frames */
  shown?: [number, number][][]
  /** the frames a hand takes to appear at the beginning of every stay and to vanish at its end, while it rests; missing = it does neither */
  fade?: number
  /** a number a note, in the order the notes were sent: 0 left, 1 right, -1 none; finger 1 to 5 from the thumb, 0 none */
  hand: number[]
  finger: number[]
  /** goes back with an edit, unread; comes last */
  song: string
  /** a whole number from 1 on, higher when hands made now look different from before; missing = the oldest */
  kind?: number
}
export type HandsBlock = Partial<Head> & { from: number; frames: number; at: [Int16Array, Int16Array] } & Beside
/** (eyes, shoulders: row by row; missing = they are not known) */
export type SongHands = Head & Beside & {
  at: [Int16Array, Int16Array]
  /** the frames that have arrived, in order, never touching each other */
  have: [number, number][]
}

const through = async (b: Uint8Array, by: ReadableWritablePair<Uint8Array, BufferSource>): Promise<Uint8Array> =>
  new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(by)).arrayBuffer())

async function* chunksOf(s: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const r = s.getReader() // (Safari cannot iterate a stream)
  try {
    for (;;) {
      const { done, value } = await r.read()
      if (done) return
      yield value
    }
  } finally {
    r.cancel().catch(() => {})
  }
}

/** The blocks of an answer as they arrive. Throws when the answer ends inside a block, and an `ApiError` when a block says that it cannot go on: what came
 *  before it stays good. `open` = what has to be done to a block before it can be read. */
export async function* handsBlocks(source: ReadableStream<Uint8Array> | Uint8Array, open?: (z: Uint8Array) => Promise<Uint8Array>): AsyncGenerator<HandsBlock> {
  let b = new Uint8Array(0)
  for await (const c of source instanceof Uint8Array ? [source] : chunksOf(source)) {
    const q = new Uint8Array(b.length + c.length)
    q.set(b)
    q.set(c, b.length)
    b = q
    while (b.length >= 4) {
      const n = new DataView(b.buffer, b.byteOffset).getUint32(0, true)
      if (b.length < 4 + n) break
      const z = b.subarray(4, 4 + n)
      yield await unpack(open ? await open(z) : z)
      b = b.slice(4 + n)
    }
  }
  if (b.length) throw new Error('hands: the answer was cut')
}

async function unpack(z: Uint8Array): Promise<HandsBlock> {
  const b = await through(z, new DecompressionStream('gzip'))
  const k = new DataView(b.buffer).getUint32(0, true)
  const { error, eyes, shoulders, ...head } = JSON.parse(new TextDecoder().decode(b.subarray(4, 4 + k))) as Omit<HandsBlock, 'at' | keyof Beside> & { error?: unknown } & { [K in keyof Beside]?: unknown }
  if (error) throw apiErrorOf(error)
  const n = head.frames
  let p = 4 + k
  if (b.length !== p + 4 * n * ROWS) throw new Error('hands: a block of the wrong size')
  const one = (): Int16Array => {
    const o = new Int16Array(n * ROWS)
    for (let r = 0; r < ROWS; r++) {
      let v = 0
      let d = 0
      for (let i = 0; i < n; i++) {
        const e = b[p + i] | (b[p + n + i] << 8)
        d = ((d + ((e >>> 1) ^ -(e & 1))) << 16) >> 16
        v = ((v + d) << 16) >> 16
        o[i * ROWS + r] = v
      }
      p += 2 * n
    }
    return o
  }
  const rows = rowsTo(head.from + n) - rowsTo(head.from)
  return { ...head, at: [one(), one()], eyes: rowsIn(eyes, rows), shoulders: rowsIn(shoulders, rows) }
}

/** The rows of a block out of its list; undefined when it has none, or not one for every row (the app before this one kept a single block's in a project file). */
function rowsIn(list: unknown, rows: number): Int32Array | undefined {
  if (!rows || !Array.isArray(list) || list.length !== rows * COLUMNS || !list.every(Number.isSafeInteger)) return undefined
  const o = new Int32Array(rows * COLUMNS)
  for (let c = 0; c < COLUMNS; c++)
    for (let i = 0, v = 0, d = 0; i < rows; i++) o[i * COLUMNS + c] = v += d += list[c * rows + i]
  return o
}

function listOf(o: Int32Array): number[] {
  const rows = o.length / COLUMNS
  return Array.from({ length: o.length }, (_, k) => {
    const c = Math.floor(k / rows), i = k % rows
    const at = (j: number) => (j < 0 ? 0 : o[j * COLUMNS + c])
    return at(i) - 2 * at(i - 1) + at(i - 2)
  })
}

/** The first `kind` whose hands come with a head. */
export const HEAD_SINCE = 2

/** Hands that should have a head and have none for all of their frames. */
export const lacksHead = (m: SongHands): boolean => (m.kind ?? 0) >= HEAD_SINCE && !m.eyes

/** Stretches in order, those that touch made one. */
function joined(all: readonly [number, number][]): [number, number][] {
  const out: [number, number][] = []
  for (const r of [...all].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1]
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else out.push([r[0], r[1]])
  }
  return out
}

/** `list` without what reaches past `end`. */
const upTo = (list: readonly [number, number][], end: number): [number, number][] =>
  list.filter((r) => r[0] < end).map((r) => [r[0], Math.min(r[1], end)])

/**
 * `before` with a block laid in; without `before`, a song's first block. Nothing is blended: an edited part ends where nothing differs any more. The
 * result is a new object with its own numbers, unless `inPlace` (the later blocks of a song that is still arriving).
 */
export function layIn(before: SongHands | null, block: HandsBlock, inPlace = false): SongHands {
  const { at, from, frames, shown, eyes, shoulders, ...said } = block
  // (a song's first block holds no frames: nothing is said of any yet)
  const head = before ? { ...before, ...said } : ({ song: '', ...said } as Head)
  if (head.format !== 1 || !(head.total > 0) || from + frames > head.total) throw new Error('hands: an unknown form')
  const size = head.total * ROWS
  const out: SongHands = inPlace && before && before.at[0].length === size
    ? Object.assign(before, said)
    : {
        ...head,
        shown: before ? before.shown?.map((l) => upTo(l, head.total)) : frames ? undefined : [[], []],
        at: [0, 1].map((h) => {
          const q = new Int16Array(size)
          if (before) q.set(before.at[h].subarray(0, Math.min(before.at[h].length, size)))
          return q
        }) as [Int16Array, Int16Array],
        have: before ? upTo(before.have, head.total) : [],
      }
  for (const h of [0, 1] as const) out.at[h].set(at[h], from * ROWS)
  if (frames) {
    const all = rowsTo(head.total) * COLUMNS, news: Beside = { eyes, shoulders }
    for (const k of BESIDE) {
      const now = news[k], had = before?.[k]
      // (known for every frame that has arrived, or not at all)
      if (!now || (before?.have.length && !had)) {
        out[k] = undefined
        continue
      }
      let rows = had
      if (!rows || rows.length !== all || !inPlace) {
        rows = new Int32Array(all)
        if (had) rows.set(had.subarray(0, all))
      }
      rows.set(now, rowsTo(from) * COLUMNS)
      out[k] = rows
    }
  }
  if (shown) {
    // what the block says of its own frames takes the place of what was said of them before
    const to = from + frames
    out.shown = [0, 1].map((h) => joined([
      ...(out.shown?.[h] ?? (before ? [[0, head.total] as [number, number]] : [])).flatMap(([a, b]): [number, number][] => [[a, Math.min(b, from)], [Math.max(a, to), b]]).filter(([a, b]) => a < b),
      ...shown[h],
    ]))
  }
  if (frames) out.have = joined([...out.have, [from, from + frames]])
  return out
}

/** Has every frame arrived? */
export const isWhole = (m: SongHands): boolean => m.have.length === 1 && m.have[0][0] === 0 && m.have[0][1] >= m.total

/** The whole song in one block, for the project file; `handsBlocks` reads it again. */
export async function packHands(m: SongHands): Promise<Uint8Array> {
  const { at, have: _have, eyes, shoulders, ...head } = m
  const n = head.total
  const h = new TextEncoder().encode(JSON.stringify({ ...head, from: 0, frames: n, eyes: eyes && listOf(eyes), shoulders: shoulders && listOf(shoulders) }))
  const b = new Uint8Array(4 + h.length + 4 * n * ROWS)
  new DataView(b.buffer).setUint32(0, h.length, true)
  b.set(h, 4)
  let p = 4 + h.length
  for (const o of at) {
    for (let r = 0; r < ROWS; r++) {
      let v = 0
      let d = 0
      for (let i = 0; i < n; i++) {
        const e = o[i * ROWS + r] - v
        const c = ((e - d) << 16) >> 16
        const w = (c << 1) ^ (c >> 15)
        b[p + i] = w & 255
        b[p + n + i] = (w >> 8) & 255
        d = e
        v = o[i * ROWS + r]
      }
      p += 2 * n
    }
  }
  const z = await through(b, new CompressionStream('gzip'))
  const q = new Uint8Array(4 + z.length)
  new DataView(q.buffer).setUint32(0, z.length, true)
  q.set(z, 4)
  return q
}

/** What `packHands` wrote. */
export async function unpackHands(bytes: Uint8Array): Promise<SongHands> {
  let m: SongHands | null = null
  for await (const b of handsBlocks(bytes)) m = layIn(m, b, true)
  if (!m || !isWhole(m)) throw new Error('hands: not a whole song')
  return m
}

/** The frame (with its fraction) at the time `t`, in seconds on the clock the notes were sent on. */
export const frameAt = (m: SongHands, t: number): number => (t - m.start / TICKS) * m.fps

/** The stay of hand `h` round frame `x`, as its first and last frame; null = it is not there. A stay that reaches the edge of what has arrived goes on
 *  for all anybody knows: its first frame is then -Infinity, or its last one Infinity. */
export function stayAt(m: SongHands, h: 0 | 1, x: number): [number, number] | null {
  if (!m.shown) return x >= 0 && x <= m.total - 1 ? [0, m.total - 1] : null
  const r = m.shown[h].find((q) => x >= q[0] && x <= q[1] - 1)
  if (!r) return null
  const begun = r[0] > 0 && m.have.some((q) => q[0] === r[0])
  const open = r[1] < m.total && m.have.some((q) => q[1] === r[1])
  return [begun ? -Infinity : r[0], open ? Infinity : r[1] - 1]
}

/** How far a hand is there at frame `x` of its stay: it appears and vanishes by time. An end nobody knows yet (`stayAt`) is none. */
export function thereIn(m: SongHands, stay: readonly [number, number], x: number): number {
  const u = m.fade ? Math.min(1, Math.max(0, Math.min(x - stay[0], stay[1] - x)) / m.fade) : 1
  return u * u * (3 - 2 * u)
}

/** The frames round `x` that have arrived, as the first and the last; null = not yet. */
export function arrivedAt(m: SongHands, x: number): [number, number] | null {
  const r = m.have.find((q) => x >= q[0] && x <= q[1] - 1)
  return r ? [r[0], r[1] - 1] : null
}

/**
 * The numbers of hand `h` (0 left, 1 right) at frame `x`, in mm and degrees: a cubic through the four frames around it, so a pure function of the time that
 * is smooth at any rate. The frames are taken from `within` (first, last).
 */
export function numbersAt(m: SongHands, h: 0 | 1, x: number, within: readonly [number, number], out: Float64Array = new Float64Array(ROWS)): Float64Array {
  const [first, last] = within
  const i = Math.max(first, Math.min(Math.floor(x), last - 1))
  const f = Math.min(1, Math.max(0, x - i))
  const at = (j: number) => Math.min(Math.max(j, first), last) * ROWS
  const o = m.at[h]
  const a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2)
  for (let k = 0; k < ROWS; k++) {
    const p1 = o[b + k]
    let p0 = o[a + k], p2 = o[c + k], p3 = o[d + k]
    if (k >= TURNS && k < ELBOW) {
      // the five turns are angles: the short way round
      p0 -= 3600 * Math.round((p0 - p1) / 3600)
      p2 -= 3600 * Math.round((p2 - p1) / 3600)
      p3 -= 3600 * Math.round((p3 - p1) / 3600)
    }
    out[k] = (p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)))) / 10
  }
  return out
}
