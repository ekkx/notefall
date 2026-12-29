import { describe, expect, it } from 'vitest'
import { arrivedAt, frameAt, handsBlocks, isWhole, layIn, numbersAt, packHands, ROWS, stayAt, thereIn, unpackHands, type HandsBlock, type SongHands } from './songHands'
import { blockOf, madeUpHands, madeUpX } from './testHands'

const stream = (b: Uint8Array, size: number) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < b.length; i += size) c.enqueue(b.slice(i, i + size))
      c.close()
    },
  })
const read = async (s: ReadableStream<Uint8Array> | Uint8Array) => {
  let m: SongHands | null = null
  for await (const b of handsBlocks(s)) m = layIn(m, b, true)
  return m!
}

/** An answer as the server's own code writes it: one block of made-up numbers, 2 hands x 3 frames. */
const WIRE =
  'WwIAAB+LCAAAAAAAABNrZ2BgqFZKK8rPVbIy0AEyEnNTi5WsjIHM/KLcxBIlK0MgswAoZAaULi5JLAIK6ZoaGAB5JfkliTlgtRmJeSlKVtEGOoY6uoaxQA2ZeempRUARU6CIAVCgOCO/PA/IjwaqMY6N1YmONtQxio0FyeTnpStZKRUr1cq7uPj5MTDIOwOdxKDiAiQes7kwMTOceOnMysqw+pwLBwfDieYOILvfp52bmyFCuENQkGG10BkOToaIvaeBbOasM1JSDBPYBbi5GeVn8IuLMW5QF1BSYiyWC+HjZ3wxMVhGljGaLURbhzGie4agAOP6J9OVFBk5rGeYGDNaa90REWWsSL2tocm4edEdG1tGBX4FcTEmewN5PV2mBH8FV6BbzFKkpJk4LJNNTJm47VL8/JleTF4hI810vma5pQXTjuQVYaFMp53eyCsyzeB9be/IlHzrTXwC0wZxAyVF5vgT+q7OzALlBhlpzJP9SlTVmTUeFnv7MO8uKykoYq6YvUNDjfm9yPYAf+aM7h2V5czRUX+0dZl3bP0dFsEsLPSnqYXZQd5BT4elPsE+JorlwHyHrg4W5bQWQ2MWj87mpBSW7HUtk6eycCw+YWLIwr/meEYqi8TmE3Nmsrwu4jGzZL0Ry51bwHrYi2fJctYL6gGW5qzzf/gXF7AWHA9Yu4rV4zEDLw/D2V3qwDCf067ByMiQGabOxMRgoazBzMzAeY6BnY3h/hcGfn6GWWsZgOJKf138fBmYFEExxaQ0GlODJaZKvBnY2Rk2LwDF1E8vBgZGBgCIrkXg3wMAAA=='
/** .. and what is in it: the left hand's first frame, the right one's last */
const FIRST = [-10000, 0, 0, -370, 740, -1110, 740, -1480, 2220, -1110, 2220, -3330, 1480, -2960, 4440, -1850, 3700, -5550, 2220, -4440, 6660, -2590, 5180, -7770, 2960, -5920, 8880, -3330, 6660, -9990, 3700, -7400, 11100, -4070, 8140, -12210, 4440, -8880, 13320, -4810, 9620, -14430, 5180, -10360, 15540, -5550, 11100, -16650, 5920, -11840, 17760, -6290, 12580, -18870, 6660, -13320, 19980, -7030, 14060, -21090, 7400, -14800, 22200, 1700, -103, 206, -309, 412, -901, -2032, 333]
const LAST = [10071, -65, 71, -302, 672, -1042, 876, -1616, 2356, -906, 2016, -3126, 1752, -3232, 4712, -1510, 3360, -5210, 2628, -4848, 7068, -2114, 4704, -7294, 3504, -6464, 9424, -2718, 6048, -9378, 4380, -8080, 11780, -3322, 7392, -11462, 5256, -9696, 14136, -3926, 8736, -13546, 6132, -11312, 16492, -4530, 10080, -15630, 7008, -12928, 18848, -5134, 11424, -17714, 7884, -14544, 21204, -5738, 12768, -19798, 8760, -16160, 23560, 1800, -143, 246, -349, 452, 994, -2030, -45]

describe('the hands of a song', () => {
  const song = madeUpHands(500, { start: -5000, hand: [0, 1], finger: [5, 1] })

  it('are the same after writing and reading, however the bytes arrive', async () => {
    const bytes = await packHands(song)
    for (const size of [1000, 7, bytes.length]) {
      const m = await read(stream(bytes, size))
      expect(m.at).toEqual(song.at)
      expect([m.total, m.start, m.hand, m.finger, m.song]).toEqual([500, -5000, [0, 1], [5, 1], 'x'])
      expect(isWhole(m)).toBe(true)
    }
    expect((await unpackHands(bytes)).at).toEqual(song.at)
  })

  it('are read as the server writes them, and written so', async () => {
    const m = await read(Uint8Array.from(atob(WIRE), (c) => c.charCodeAt(0)))
    const { at, have, ...head } = m
    expect(head).toEqual({ format: 1, fps: 60, start: -5000, total: 3, hand: [0, 1, -1], finger: [5, 1, 0], shown: [[[0, 3]], [[1, 2]]], song: 's' })
    expect(have).toEqual([[0, 3]])
    expect([Array.from(at[0].slice(0, ROWS)), Array.from(at[1].slice(2 * ROWS))]).toEqual([FIRST, LAST])
    // (the packing may differ, and the order of the head: what is in it may not)
    const inside = async (b: Uint8Array) => {
      const raw = new Uint8Array(await new Response(new Blob([b.slice(4)]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
      return raw.slice(4 + new DataView(raw.buffer).getUint32(0, true))
    }
    expect(await inside(await packHands(m))).toEqual(await inside(Uint8Array.from(atob(WIRE), (c) => c.charCodeAt(0))))
  })

  it('that were cut on the way are an error', async () => {
    const bytes = await packHands(song)
    await expect(read(bytes.slice(0, -9))).rejects.toThrow()
    await expect(read(new Uint8Array([1, 2]))).rejects.toThrow()
  })

  it('come in blocks, and what has not arrived is known', () => {
    let m = layIn(null, blockOf(song, 0, 200))
    expect(m.have).toEqual([[0, 200]])
    expect(arrivedAt(m, 100)).toEqual([0, 199])
    expect(arrivedAt(m, 199.5)).toBeNull()
    m = layIn(m, blockOf(song, 200, 300, false), true)
    expect(m.have).toEqual([[0, 500]])
    expect(m.at).toEqual(song.at)
  })

  it('take an edited part, and leave the hands before as they were', () => {
    const other = madeUpHands(520, { hand: [1, 1], finger: [2, 1] }, 1)
    const old = song.at[1].slice()
    const m = layIn(song, { ...blockOf(other, 300, 220, true) })
    expect(m.total).toBe(520)
    expect(isWhole(m)).toBe(true)
    expect(m.hand).toEqual([1, 1])
    expect(m.at[1].slice(0, 300 * ROWS)).toEqual(song.at[1].slice(0, 300 * ROWS))
    expect(m.at[1].slice(300 * ROWS)).toEqual(other.at[1].slice(300 * ROWS))
    expect(song.at[1]).toEqual(old)
  })

  it('go smoothly through the frames, the same at every asking', () => {
    const at = (x: number) => numbersAt(song, 1, x, [0, 499])
    expect(at(40)[0]).toBeCloseTo(song.at[1][40 * ROWS] / 10, 9)
    expect(frameAt(song, 0)).toBeCloseTo(30, 9)
    // between two frames within a hair of the course they were taken from
    expect(at(40.5)[0]).toBeCloseTo(madeUpX(1, 40.5), 1)
    expect(Array.from(at(77.31))).toEqual(Array.from(at(77.31)))
    // nothing from beyond the stretch
    expect(numbersAt(song, 1, 99, [0, 99])[0]).toBeCloseTo(song.at[1][99 * ROWS] / 10, 9)
  })

  it('turn the short way round', () => {
    const m = madeUpHands(4)
    ;[1790, 1799, -1795, -1790].forEach((v, i) => { m.at[1][i * ROWS + 63] = v })
    const v = numbersAt(m, 1, 1.5, [0, 3])[63]
    expect(Math.abs(Math.abs(v) - 180)).toBeLessThan(1)
  })

  it('are there only while they are shown', () => {
    const m = madeUpHands(300, { shown: [[[10, 100], [200, 300]], []] })
    expect(stayAt(m, 0, 50)).toEqual([10, 99])
    expect(stayAt(m, 0, 150)).toBeNull()
    expect(stayAt(m, 1, 50)).toBeNull()
    expect(stayAt(madeUpHands(300), 1, 50)).toEqual([0, 299])
    expect(stayAt(madeUpHands(300), 1, -1)).toBeNull()
  })

  it('appear and vanish within a stay, however short it is, but not where nobody knows its end', () => {
    const m = madeUpHands(300, { fade: 24 })
    expect([10, 22, 34, 87, 99].map((x) => thereIn(m, [10, 99], x))).toEqual([0, 0.5, 1, 0.5, 0])
    expect([10, 16, 22].map((x) => +thereIn(m, [10, 22], x).toFixed(3))).toEqual([0, 0.156, 0])
    expect([0, 299].map((x) => thereIn(m, [-Infinity, Infinity], x))).toEqual([1, 1])
    expect(thereIn(madeUpHands(300), [10, 99], 10)).toBe(1)
  })

  it('are there as each block says for its own frames; a stay that reaches the end of what has arrived goes on', () => {
    const m = madeUpHands(500, { shown: [[[10, 260], [400, 500]], [[0, 200]]] })
    let got = layIn(null, blockOf(m, 0, 200))
    expect(got.song).toBe('')
    expect(got.shown).toEqual([[[10, 200]], [[0, 200]]])
    expect(stayAt(got, 0, 100)).toEqual([10, Infinity])
    got = layIn(got, blockOf(m, 200, 300, false), true)
    expect([got.shown, got.song]).toEqual([m.shown, 'x'])
    expect(stayAt(got, 0, 100)).toEqual([10, 259])
    expect(stayAt(got, 1, 100)).toEqual([0, 199])
    expect(stayAt(got, 0, 450)).toEqual([400, 499])
  })

  it('take what an edited part says of its frames in place of what was said before, and keep the rest', () => {
    const before = madeUpHands(500, { shown: [[[10, 100], [200, 300], [450, 500]], [[0, 500]]] })
    const after = madeUpHands(480, { shown: [[[10, 100], [120, 130], [220, 300], [450, 480]], [[0, 480]]] })
    const m = layIn(before, blockOf(after, 90, 180, true))
    // beyond the part the old stays hold, cut to the song's new length
    expect(m.shown).toEqual([[[10, 100], [120, 130], [220, 300], [450, 480]], [[0, 480]]])
    expect(before.shown![0]).toEqual([[10, 100], [200, 300], [450, 500]])
  })

  it('come in any order: the song first, without frames, the string last', () => {
    const m = madeUpHands(500, { shown: [[[10, 490]], [[0, 500]]] })
    const bare = (b: HandsBlock) => ({ from: b.from, frames: b.frames, at: b.at, ...(b.frames ? { shown: b.shown } : {}) })
    const { at: _at, have: _have, shown: _shown, song: _song, ...head } = m
    const none = [new Int16Array(0), new Int16Array(0)] as [Int16Array, Int16Array]
    let got = layIn(null, { ...head, from: 0, frames: 0, at: none })
    expect([got.have, got.shown, got.song]).toEqual([[], [[], []], ''])
    got = layIn(got, bare(blockOf(m, 200, 300, false)), true)
    // where it begins is not known to be where the hand comes in
    expect([stayAt(got, 0, 250), stayAt(got, 1, 250)]).toEqual([[-Infinity, 489], [-Infinity, 499]])
    got = layIn(got, bare(blockOf(m, 0, 200, false)), true)
    got = layIn(got, { from: 0, frames: 0, at: none, song: 'x' }, true)
    expect([got.at, got.shown, got.song]).toEqual([m.at, m.shown, 'x'])
    expect(stayAt(got, 0, 250)).toEqual([10, 489])
    expect(isWhole(got)).toBe(true)
  })
})
