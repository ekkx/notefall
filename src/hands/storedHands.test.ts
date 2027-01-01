import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AskedNote } from './askedNotes'
import { StoredHands, type Shelf } from './storedHands'
import { madeUpEyes, madeUpHands, madeUpShelf } from './testHands'

const DAY = 86_400_000
const notes = (n: number): AskedNote[] => Array.from({ length: 40 }, (_, i) => ({ id: i, midi: 60 + (i % 12), on: i * 5000 + n, off: i * 5000 + 4000, velocity: 64, hand: -1, finger: 0 }))
const hands = (nth = 0) => madeUpHands(300, { hand: notes(0).map(() => 1), finger: notes(0).map(() => 2) }, nth)
/** .. and as the server makes them now: with their head, so that nothing asks for them again. */
const headed = (nth = 0) => ({ ...hands(nth), kind: 2, eyes: madeUpEyes(300) })
let shelf: ReturnType<typeof madeUpShelf>
let stored: StoredHands
const later = (days: number) => vi.setSystemTime(Date.now() + days * DAY)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  shelf = madeUpShelf()
  stored = new StoredHands(shelf)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('hands kept in the browser', () => {
  it('come back for the same notes, whatever ids those have now, and for no others', async () => {
    const m = headed()
    await stored.keep(notes(0), m)
    const again = new StoredHands(shelf) // (the page opened anew)
    const found = await again.find(notes(0).map((n) => ({ ...n, id: n.id + 900 })))
    expect(found).toEqual({ old: false, hands: m })
    expect(await again.find(notes(1))).toBeNull()
    // what the user set counts as well
    expect(await again.find(notes(0).map((n) => (n.id === 7 ? { ...n, finger: 4 } : n)))).toBeNull()
  })

  it('hold neither the notes nor a name', async () => {
    await stored.keep(notes(0), hands())
    const [{ entry, bytes }] = shelf.all.values()
    expect(Object.keys(entry).sort()).toEqual(['key', 'kind', 'size', 'used'])
    expect(entry.key).toMatch(/^[0-9a-f]{64}$/)
    const text = new TextDecoder('latin1').decode(await new Response(new Blob([bytes.slice(4)]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
    const head = JSON.parse(text.slice(4, text.indexOf('}') + 1))
    expect(Object.keys(head).sort()).toEqual(['finger', 'format', 'fps', 'frames', 'from', 'hand', 'song', 'start', 'total'])
  })

  it('stay for 30 days since they were last used', async () => {
    await stored.keep(notes(0), hands())
    await stored.keep(notes(1), hands(1))
    later(20)
    expect(await stored.find(notes(0))).not.toBeNull()
    later(20)
    expect(await stored.find(notes(1))).toBeNull()
    expect(await stored.find(notes(0))).not.toBeNull()
    expect(shelf.all.size).toBe(2)
    await stored.tidy()
    expect(shelf.all.size).toBe(1)
    later(31)
    await stored.keep(notes(2), hands(2)) // (a new one makes room as well)
    expect(shelf.all.size).toBe(1)
  })

  it('make room when there are too many, the ones not used for longest first', async () => {
    for (const n of [0, 1, 2]) {
      await stored.keep(notes(n), hands(n))
      later(1)
    }
    for (const q of shelf.all.values()) q.entry.size = 40e6
    await stored.find(notes(0))
    await stored.keep(notes(3), hands(3))
    const there = await Promise.all([0, 1, 2, 3].map(async (n) => !!(await stored.find(notes(n)))))
    expect(there).toEqual([true, false, true, true])
  })

  it('of the edits of a song only the last state, beside the song as it was and other songs', async () => {
    await stored.keep(notes(0), hands())
    await stored.keep(notes(1), hands(1), 5)
    await stored.keep(notes(2), hands(2), 5)
    await stored.keep(notes(3), hands(3), 6)
    const there = await Promise.all([0, 1, 2, 3].map(async (n) => !!(await stored.find(notes(n)))))
    expect(there).toEqual([true, false, true, true])
  })

  it('are old once an answer has shown a newer kind', async () => {
    const old = async (...ns: number[]) => (await Promise.all(ns.map((n) => stored.find(notes(n))))).map((f) => f?.old)
    await stored.keep(notes(0), hands()) // (says nothing of its kind: the oldest)
    expect(await old(0)).toEqual([true]) // (no head)
    expect(await old(0)).toEqual([false])
    await stored.keep(notes(1), { ...hands(1), kind: 1 })
    expect(await old(0, 1)).toEqual([true, true])
    expect(await old(1)).toEqual([false])
    await stored.keep(notes(2), headed(2))
    expect(await old(0, 1, 2)).toEqual([true, true, false])
  })

  it('without the head they should have are old once: what an earlier app kept of an answer with one has none', async () => {
    const m = { ...hands(), kind: 2 }
    const old = async () => (await stored.find(notes(0)))?.old
    await stored.keep(notes(0), m)
    expect(await old()).toBe(true)
    expect(await old()).toBe(false) // (also when that asking never came back)
    await stored.keep(notes(0), m) // (the head failed: the answer has none either)
    expect(await old()).toBe(false)
    await stored.keep(notes(0), { ...m, kind: 3 }) // (of a newer kind: once more)
    expect(await old()).toBe(true)
    expect(await old()).toBe(false)
  })

  it('with their head are not old for that', async () => {
    await stored.keep(notes(0), headed())
    expect(await stored.has(notes(0))).toBe(true)
    expect((await stored.find(notes(0)))?.old).toBe(false)
  })

  describe('of a kind from before the head', () => {
    const m = () => ({ ...hands(), kind: 1 })
    const find = () => stored.find(notes(0))
    beforeEach(() => stored.keep(notes(0), m()))

    it('play at once and are asked for once', async () => {
      expect(await stored.has(notes(0))).toBe(false)
      expect(await find()).toEqual({ old: true, hands: m() })
    })

    it('give way to the ones that come with a head', async () => {
      await find()
      await stored.keep(notes(0), headed(1))
      expect(await find()).toEqual({ old: false, hands: headed(1) })
      expect(await stored.has(notes(0))).toBe(true)
    })

    it('are not asked for at every opening when the answer is of the old kind again', async () => {
      await find()
      await stored.keep(notes(0), m())
      expect((await find())?.old).toBe(false)
      expect(await stored.has(notes(0))).toBe(true)
    })

    it('stay when the server cannot be reached', async () => {
      await find() // (and nothing is kept after it)
      expect(await find()).toEqual({ old: false, hands: m() })
    })
  })

  it('that cannot be read are none, and go', async () => {
    await stored.keep(notes(0), hands())
    for (const q of shelf.all.values()) q.bytes = q.bytes.slice(0, 200)
    expect(await stored.find(notes(0))).toBeNull()
    await vi.waitFor(() => expect(shelf.all.size).toBe(0))
  })
})

describe('a storage that does not work', () => {
  const no = () => Promise.reject(new Error('full'))
  it.each<[string, Shelf | undefined]>([
    ['refuses', { entries: no, read: no, write: no }],
    ['is full', { ...madeUpShelf(), write: no }],
    ['is not there', undefined],
  ])('%s: nothing is found, and nothing goes wrong', async (_how, shelf) => {
    const s = new StoredHands(shelf)
    await s.tidy()
    await s.keep(notes(0), hands())
    expect(await s.find(notes(0))).toBeNull()
  })

  it('never answers: nobody waits for it', async () => {
    const never = () => new Promise<never>(() => {})
    const s = new StoredHands({ entries: never, read: never, write: never }, 30)
    expect(await s.find(notes(0))).toBeNull()
  })

  it('without a way to add the notes up', async () => {
    vi.stubGlobal('crypto', {}) // (a page that is not served safely)
    await stored.keep(notes(0), hands())
    expect(await stored.find(notes(0))).toBeNull()
  })
})
