import { describe, expect, it } from 'vitest'
import { headOf } from './headOfHands'
import { handsBlocks, isWhole, layIn, packHands, unpackHands, type HandsBlock, type SongHands } from './songHands'
import { blockOf, madeUpEyes, madeUpHands } from './testHands'

const LISTS = ['eyes', 'shoulders'] as const
type List = (typeof LISTS)[number]
const song = (total: number, nth = 0): SongHands => ({ ...madeUpHands(total, { start: -5000 }, nth), eyes: madeUpEyes(total, nth), shoulders: madeUpEyes(total, nth + 5) })
const through = async (b: Uint8Array, by: ReadableWritablePair<Uint8Array, BufferSource>) =>
  new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(by)).arrayBuffer())

/** A block of three frames as it comes over the wire, one of its lists changed on the way. */
async function sent(of: List, change: (list: unknown) => unknown): Promise<HandsBlock> {
  const b = await through((await packHands(song(3))).slice(4), new DecompressionStream('gzip'))
  const k = new DataView(b.buffer).getUint32(0, true)
  const head = JSON.parse(new TextDecoder().decode(b.subarray(4, 4 + k)))
  const h = new TextEncoder().encode(JSON.stringify({ ...head, [of]: change(head[of]) }))
  const o = new Uint8Array(4 + h.length + b.length - 4 - k)
  new DataView(o.buffer).setUint32(0, h.length, true)
  o.set(h, 4)
  o.set(b.subarray(4 + k), 4 + h.length)
  const z = await through(o, new CompressionStream('gzip'))
  const q = new Uint8Array(4 + z.length)
  new DataView(q.buffer).setUint32(0, z.length, true)
  q.set(z, 4)
  for await (const r of handsBlocks(q)) return r
  throw new Error('nothing')
}

describe.each(LISTS)('the %s that come with the hands', (k) => {
  const row = (m: SongHands, i: number) => [...m[k]!.subarray(6 * i, 6 * i + 6)]
  it('are the same after writing and reading, and hands without them stay without', async () => {
    const m = song(500)
    expect((await unpackHands(await packHands(m)))[k]).toEqual(m[k])
    expect((await unpackHands(await packHands(madeUpHands(500))))[k]).toBeUndefined()
  })

  it('come in blocks in any order, also where a border lies between two rows', () => {
    const m = song(500)
    let got = layIn(null, blockOf(m, 0, 0), true)
    for (const [from, frames] of [[200, 131], [331, 169], [0, 200]]) got = layIn(got, blockOf(m, from, frames, false), true)
    expect(isWhole(got)).toBe(true)
    expect(got[k]).toEqual(m[k])
  })

  it('take an edited part and leave the rest, and those before, as they were', () => {
    const m = song(500), n = song(530, 1), had = m[k]!.slice()
    const got = layIn(m, blockOf(n, 301, 229, true))
    expect(m[k]).toEqual(had)
    expect(got[k]!.length).toBe(177 * 6)
    expect([row(got, 100), row(got, 101), row(got, 176)]).toEqual([row(m, 100), row(n, 101), row(n, 176)])
  })

  it('are known for every frame or not at all, whatever the other list is', async () => {
    const m = song(500), other = LISTS.find((q) => q !== k)!
    const got = layIn(m, { ...blockOf(m, 300, 100), [k]: undefined })
    expect([got[k], got[other]]).toEqual([undefined, m[other]])
    expect(layIn(madeUpHands(500), blockOf(m, 300, 100))[k]).toBeUndefined()
    expect((await sent(k, (l) => l))[k]).toEqual(song(3)[k])
    for (const bad of [[1, 2], [1, 2, 3, 4, 5, 0.5], 'x', null, undefined]) expect((await sent(k, () => bad))[k]).toBeUndefined()
  })
})

describe('the head', () => {
  it('becomes the way of the camera', () => {
    expect(headOf(madeUpHands(3))).toBeNull()
    const h = headOf({ ...madeUpHands(3, { start: -21010 }), eyes: Int32Array.from([279, -1273, 4981, 2000, -1000, 1500]) })!
    expect([h.fps, h.start]).toEqual([20, -2.101])
    expect(h.eye[0]).toEqual([27.9, -127.3, 498.1])
    // (a head turned 20 degrees to the treble, bent 10 down, its right ear 15 lower: worked out by other code)
    ;[-0.029489, 0.515296, -0.856505].forEach((v, d) => expect(h.forward[0][d]).toBeCloseTo(v, 5))
    ;[0.450475, 0.771777, 0.448812].forEach((v, d) => expect(h.up[0][d]).toBeCloseTo(v, 5))
  })
})
