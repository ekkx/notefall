import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMuxer } from './muxer'
import { addAacPrimingInfo, addAacPrimingInfoInReserve, type AacTiming } from './mp4AudioPriming'
import { writeBeforeClose, type ExportSink } from './sink'
import type { VideoCodecConfig } from './types'

// The files are made by the real muxer (both layouts) from stand-in encoder chunks, so a mediabunny upgrade that
// changes what it writes fails here.

class Chunk {
  constructor(
    readonly type: 'key' | 'delta',
    readonly timestamp: number,
    readonly duration: number,
    private data: Uint8Array,
  ) {}
  get byteLength() {
    return this.data.byteLength
  }
  copyTo(out: Uint8Array) {
    out.set(this.data)
  }
}

beforeAll(() => {
  vi.stubGlobal('EncodedVideoChunk', class extends Chunk {})
  vi.stubGlobal('EncodedAudioChunk', class extends Chunk {})
})
afterEach(() => vi.restoreAllMocks())

/** An instance of the stubbed WebCodecs class (the muxer checks for it). */
function encoded<T extends 'EncodedVideoChunk' | 'EncodedAudioChunk'>(kind: T, ...args: ConstructorParameters<typeof Chunk>) {
  const Stub = (globalThis as unknown as Record<T, typeof Chunk>)[kind]
  return new Stub(...args) as unknown as InstanceType<(typeof globalThis)[T]>
}

const RATE = 48000
const TIMING: AacTiming = { priming: 2112, samples: 46000, sampleRate: RATE }
const PACKETS = 48 // 49152 samples: priming, the sound and some padding
const config: VideoCodecConfig = {
  container: 'mp4',
  ext: 'mp4',
  mime: 'video/mp4',
  audioCodec: 'mp4a.40.2',
  muxVideoCodec: 'avc',
  muxAudioCodec: 'aac',
}

/** A sink that keeps what is written to it, as a file would. */
function memorySink() {
  let file = new Uint8Array(0)
  let closed = false
  const writes: number[] = []
  const writable = new WritableStream<{ data: Uint8Array; position: number }>({
    write: ({ data, position }) => {
      expect(closed).toBe(false)
      writes.push(position)
      if (position + data.length > file.length) {
        const grown = new Uint8Array(position + data.length)
        grown.set(file)
        file = grown
      }
      file.set(data, position)
    },
    close: () => {
      closed = true
    },
  })
  const sink: ExportSink = {
    kind: 'file',
    fileName: 'x.mp4',
    writable: writable as unknown as WritableStream<never>,
    finished: async () => null,
    discard: async () => {},
    release: () => {},
  }
  return { sink, bytes: () => file, closed: () => closed, writes }
}

async function mux(sink: ExportSink | null, timing?: AacTiming, sound = true): Promise<Blob | null> {
  const muxer = await createMuxer({
    config,
    fps: 30,
    audio: sound ? { sampleRate: RATE, bitrateKbps: 192 } : null,
    sink,
    maxVideoPackets: 30,
    audioSeconds: 1,
  })
  const avcC = new Uint8Array([1, 0x42, 0, 0x1f, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0, 0x1f, 1, 0, 2, 0x68, 0xce])
  for (let i = 0; i < 30; i++) {
    const data = new Uint8Array([0, 0, 0, 6, i ? 0x41 : 0x65, i, 2, 3, 4, 5])
    const chunk = encoded('EncodedVideoChunk', i ? 'delta' : 'key', Math.round((i * 1e6) / 30), 33333, data)
    muxer.addVideoChunk(chunk, i ? undefined : { decoderConfig: { codec: 'avc1.42001f', codedWidth: 64, codedHeight: 64, description: avcC } })
  }
  if (sound) {
    for (let i = 0; i < PACKETS; i++) {
      const data = new Uint8Array(20).fill(i + 1)
      const chunk = encoded('EncodedAudioChunk', 'key', Math.round((i * 1024 * 1e6) / RATE), Math.round((1024 * 1e6) / RATE), data)
      muxer.addAudioChunk(chunk, i ? undefined : { decoderConfig: { codec: 'mp4a.40.2', sampleRate: RATE, numberOfChannels: 2, description: new Uint8Array([0x11, 0x90]) } })
    }
  }
  return muxer.finalize(timing)
}

// ───────── reading the result ─────────

type Box = { type: string; start: number; size: number; children: Box[] }
const CONTAINERS = ['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts']

/** Every box, checking that each fills its parent exactly. */
function walk(b: Uint8Array, start = 0, end = b.length): Box[] {
  const v = new DataView(b.buffer, b.byteOffset)
  const boxes: Box[] = []
  let at = start
  while (at < end) {
    let size = v.getUint32(at)
    const type = String.fromCharCode(...b.subarray(at + 4, at + 8))
    const header = size === 1 ? 16 : 8
    if (size === 1) size = Number(v.getBigUint64(at + 8))
    expect(size).toBeGreaterThanOrEqual(8)
    boxes.push({ type, start: at, size, children: CONTAINERS.includes(type) ? walk(b, at + header, at + size) : [] })
    at += size
  }
  expect(at).toBe(end)
  return boxes
}
const find = (boxes: Box[], type: string): Box[] => boxes.flatMap((x) => [...(x.type === type ? [x] : []), ...find(x.children, type)])
const u32 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset).getUint32(at)

/** The first bytes of every chunk, found through the chunk offset tables. */
function chunkStarts(b: Uint8Array): string[] {
  const tree = walk(b)
  return [...find(tree, 'stco'), ...find(tree, 'co64')].flatMap((box) =>
    Array.from({ length: u32(b, box.start + 12) }, (_, i) => {
      const at = box.type === 'co64' ? Number(new DataView(b.buffer, b.byteOffset).getBigUint64(box.start + 16 + 8 * i)) : u32(b, box.start + 16 + 4 * i)
      return b.subarray(at, at + 12).join()
    }),
  )
}

function expectPrimed(b: Uint8Array): void {
  const tree = walk(b)
  expect(find(tree, 'edts')).toHaveLength(1)
  const [edts] = find(tree, 'edts')
  // edts > elst: version/flags, count, segment duration, media time, rate
  const at = edts.start + 8
  expect([u32(b, at + 12), u32(b, at + 20)]).toEqual([1, TIMING.priming])
  const movieScale = u32(b, find(tree, 'mvhd')[0].start + 20)
  expect(u32(b, at + 16) / movieScale).toBeCloseTo(TIMING.samples / RATE, 3)
  const [sgpd] = find(tree, 'sgpd')
  const [sbgp] = find(tree, 'sbgp')
  expect(sgpd.size).toBe(26)
  expect([...b.subarray(sgpd.start + 24, sgpd.start + 26)]).toEqual([0xff, 0xff])
  expect([u32(b, sbgp.start + 20), u32(b, sbgp.start + 24)]).toEqual([PACKETS, 1])
}

const bytesOf = async (blob: Blob | null) => new Uint8Array(await blob!.arrayBuffer())

describe('AAC priming, file held in memory', () => {
  it('adds the edit list and the roll group, and moves the chunk offsets with the media', async () => {
    const plain = await bytesOf(await mux(null))
    const primed = await bytesOf(await mux(null, TIMING))
    expectPrimed(primed)
    expect(primed.length).toBeGreaterThan(plain.length)
    expect(chunkStarts(primed)).toEqual(chunkStarts(plain))
  })

  it('leaves a file without AAC timing as the muxer wrote it', async () => {
    const bytes = await bytesOf(await mux(null))
    expect(find(walk(bytes), 'edts')).toHaveLength(0)
    expect(find(walk(bytes), 'sgpd')).toHaveLength(0)
  })

  it('patches 64-bit chunk offsets too', async () => {
    const wide = toCo64(await bytesOf(await mux(null)))
    expect(find(walk(wide), 'co64')).toHaveLength(2)
    const parts = addAacPrimingInfo(wide.buffer, TIMING)!
    const primed = await bytesOf(new Blob(parts))
    expectPrimed(primed)
    expect(chunkStarts(primed)).toEqual(chunkStarts(wide))
  })

  it('refuses what it was not written for', async () => {
    const plain = await bytesOf(await mux(null))
    const primed = await bytesOf(await mux(null, TIMING))
    const silent = await bytesOf(await mux(null, undefined, false))
    expect(addAacPrimingInfo(primed.buffer, TIMING)).toBeNull()
    expect(addAacPrimingInfo(silent.buffer, TIMING)).toBeNull()
    expect(addAacPrimingInfo(plain.slice(0, plain.length - 100).buffer, TIMING)).toBeNull()
    expect(addAacPrimingInfo(new Uint8Array(400).map((_, i) => i % 251).buffer, TIMING)).toBeNull()
    expect(addAacPrimingInfo(plain.slice().buffer, { ...TIMING, priming: 1e7 })).toBeNull()
  })
})

describe('AAC priming, streamed with reserved header space', () => {
  it('writes the header into the reserved space: same length, media and chunk offsets untouched', async () => {
    const without = memorySink()
    await mux(without.sink)
    const file = memorySink()
    await mux(file.sink, TIMING)
    const plain = without.bytes()
    const primed = file.bytes()
    expect(file.closed()).toBe(true)
    expectPrimed(primed)
    expect(primed.length).toBe(plain.length)
    const [, moovA, freeA, mdatA] = walk(plain)
    const [, moovB, freeB, mdatB] = walk(primed)
    expect([moovA.type, freeA.type, mdatA.type]).toEqual(['moov', 'free', 'mdat'])
    expect([moovB.type, freeB.type, mdatB.type]).toEqual(['moov', 'free', 'mdat'])
    expect(mdatB.start).toBe(mdatA.start)
    expect(moovB.size - moovA.size).toBe(freeA.size - freeB.size)
    expect(primed.subarray(mdatB.start)).toEqual(plain.subarray(mdatA.start))
    for (const type of ['stco', 'co64']) {
      const tables = (b: Uint8Array) => find(walk(b), type).map((x) => b.subarray(x.start, x.start + x.size).join())
      expect(tables(primed)).toEqual(tables(plain))
    }
    // the second header goes where the first one is, as the last write
    expect(file.writes.at(-1)).toBe(moovB.start)
  })

  it('needs the leftover space to be nothing or a whole free box', async () => {
    const file = memorySink()
    await mux(file.sink)
    const bytes = file.bytes()
    const [, moov, free] = walk(bytes)
    const head = bytes.slice(moov.start, free.start + 8)
    const fits = addAacPrimingInfoInReserve(head, moov.start, TIMING)!
    const added = fits.length - 8 - moov.size
    const withSpace = (space: number) => {
      const h = head.slice()
      new DataView(h.buffer).setUint32(moov.size, space)
      // chunk offsets must still lie behind the reserved space, which only shrank here
      return addAacPrimingInfoInReserve(h, moov.start, TIMING)
    }
    expect(withSpace(added)!.length).toBe(moov.size + added)
    expect(withSpace(added + 8)!.length).toBe(moov.size + added + 8)
    expect(withSpace(added + 7)).toBeNull()
    expect(withSpace(added - 1)).toBeNull()
  })

  it('refuses a head that is not moov and free, or offsets inside the header', async () => {
    const file = memorySink()
    await mux(file.sink)
    const bytes = file.bytes()
    const [, moov, free] = walk(bytes)
    const head = bytes.slice(moov.start, free.start + 8)
    expect(addAacPrimingInfoInReserve(head.slice(0, moov.size), moov.start, TIMING)).toBeNull()
    expect(addAacPrimingInfoInReserve(bytes.slice(0, 500), 0, TIMING)).toBeNull()
    expect(addAacPrimingInfoInReserve(head, bytes.length, TIMING)).toBeNull()
  })

  it('leaves the file as written, with a warning, when the header cannot take it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const without = memorySink()
    await mux(without.sink)
    const file = memorySink()
    await mux(file.sink, { ...TIMING, priming: 1e7 })
    expect(file.bytes().length).toBe(without.bytes().length)
    expect(find(walk(file.bytes()), 'edts')).toHaveLength(0)
    expect(warn).toHaveBeenCalledTimes(1)
  })
})

describe('writeBeforeClose', () => {
  it('writes last, and a failed write fails the close', async () => {
    const seen: string[] = []
    const ok = writeBeforeClose(new WritableStream<string>({ write: (c) => void seen.push(c), close: () => void seen.push('closed') }), () => 'last').getWriter()
    await ok.write('first')
    await ok.close()
    expect(seen).toEqual(['first', 'last', 'closed'])
    const closed = vi.fn()
    const full = writeBeforeClose(new WritableStream<string>({ write: () => Promise.reject(new Error('disk full')), close: closed }), () => 'last').getWriter()
    await expect(full.close()).rejects.toThrow('disk full')
    expect(closed).not.toHaveBeenCalled()
  })

  it('writes nothing on abort', async () => {
    const last = vi.fn(() => 'last')
    await writeBeforeClose(new WritableStream<string>(), last).abort()
    expect(last).not.toHaveBeenCalled()
  })
})

/** The same file with 64-bit chunk offset tables (the muxer only writes those past 4 GB). */
function toCo64(file: Uint8Array): Uint8Array<ArrayBuffer> {
  const [, moov] = walk(file)
  const added = find([moov], 'stco').reduce((n, box) => n + 4 * u32(file, box.start + 12), 0)
  const build = (box: Box): number[] => {
    if (box.type === 'stco') {
      const count = u32(file, box.start + 12)
      const out = new DataView(new ArrayBuffer(16 + 8 * count))
      out.setUint32(0, 16 + 8 * count)
      out.setUint32(4, 0x636f3634) // 'co64'
      out.setUint32(12, count)
      for (let i = 0; i < count; i++) out.setBigUint64(16 + 8 * i, BigInt(u32(file, box.start + 16 + 4 * i) + added))
      return [...new Uint8Array(out.buffer)]
    }
    if (!box.children.length) return [...file.subarray(box.start, box.start + box.size)]
    const body = box.children.flatMap(build)
    const out = new DataView(new ArrayBuffer(8))
    out.setUint32(0, 8 + body.length)
    return [...new Uint8Array(out.buffer).subarray(0, 4), ...file.subarray(box.start + 4, box.start + 8), ...body]
  }
  return new Uint8Array([...file.subarray(0, moov.start), ...build(moov), ...file.subarray(moov.start + moov.size)])
}
