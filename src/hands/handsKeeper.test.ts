import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AskedNote } from './askedNotes'
import { HandsKeeper } from './handsKeeper'
import { HandsRefused, type HandsRequest } from './requestHands'
import { ROWS, type HandsBlock } from './songHands'
import { StoredHands } from './storedHands'
import { blockOf, madeUpEyes, madeUpHands, madeUpShelf } from './testHands'

const SEC = 10000
const notes = (n = 100): AskedNote[] => Array.from({ length: n }, (_, i) => ({ id: i, midi: 60 + (i % 12), on: i * SEC, off: i * SEC + 5000, velocity: 64, hand: -1, finger: 0 }))
const FRAMES = 6000

type Call = { body: HandsRequest; signal: AbortSignal; block: (b: HandsBlock) => void; wanted: () => boolean; done: () => void; refuse: (e: unknown) => void }
let calls: Call[] = []
const ask = (body: HandsRequest, signal: AbortSignal, block: (b: HandsBlock) => void, wanted: () => boolean) =>
  new Promise<void>((done, refuse) => {
    calls.push({ body, signal, block, wanted, done, refuse })
    signal.addEventListener('abort', () => refuse(signal.reason))
  })
/** (hands without a head are asked for again when they come out of the browser's store) */
let headed: Int32Array | undefined
/** the hands for a request, other ones each time: every note right hand, finger 1 + (its number % 5), unless told */
const hands = (b: HandsRequest) => madeUpHands(FRAMES, { eyes: headed, hand: b.notes.midi.map((_, i) => Math.max(b.notes.hand[i], 0) || 1), finger: b.notes.midi.map((_, i) => b.notes.finger[i] || 1 + (i % 5)), song: 'song' + calls.length }, calls.length)
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
const answer = async (c: Call) => {
  const m = hands(c.body)
  c.block(c.body.part ? { ...blockOf(m, 100, 200, true) } : blockOf(m, 0, FRAMES))
  c.done()
  await flush()
}
let k: HandsKeeper
const want = (n: AskedNote[], song = 1) => k.want(song, () => n)

beforeEach(() => {
  headed = undefined
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  calls = []
  k = new HandsKeeper(ask, 500)
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('asking for the hands', () => {
  it('a project without a song, opened while hands are being made, leaves none being made', async () => {
    want(notes())
    expect(k.state.state).toBe('working')
    k.open(2, Promise.resolve(null))
    await flush()
    expect([k.state.state, k.busy(), calls[0].signal.aborted]).toEqual(['idle', false, true])
  })

  it('a new song at once, shown from the first block', async () => {
    want(notes())
    expect(calls).toHaveLength(1)
    expect(calls[0].body.part).toBeUndefined()
    const m = hands(calls[0].body)
    calls[0].block(blockOf(m, 0, 1800))
    expect(k.coming?.hands.have).toEqual([[0, 1800]])
    expect(k.state.state).toBe('working')
    expect(k.fraction).toBeCloseTo(0.3)
    calls[0].block(blockOf(m, 1800, FRAMES - 1800, false))
    calls[0].done()
    await flush()
    expect(k.coming).toBeNull()
    expect(k.made?.hands.total).toBe(FRAMES)
    expect(k.state.state).toBe('ready')
  })

  it('sends the notes, where the playhead is, and nothing else', async () => {
    k.playhead = () => 42 * SEC
    want(notes())
    await answer(calls[0])
    want(notes().filter((q) => q.id !== 50))
    vi.advanceTimersByTime(600)
    const sent = calls.map(({ body }) => [Object.keys(body).sort(), Object.keys(body.notes).sort()])
    const columns = ['finger', 'hand', 'midi', 'off', 'on', 'pinned', 'velocity']
    expect(sent).toEqual([[['at', 'notes'], columns], [['notes', 'part', 'song'], columns]])
    // whole numbers, a column a kind
    for (const { body } of calls) for (const c of Object.values(body.notes)) expect(c.every(Number.isInteger) && c.length === body.notes.midi.length).toBe(true)
  })

  it('edits in a row are one request for a part, and the hands before stay until it is there', async () => {
    const n = notes()
    want(n)
    await answer(calls[0])
    const before = k.made
    for (const finger of [1, 2, 3]) {
      want(n.map((q) => (q.id === 50 ? { ...q, finger } : q)))
      vi.advanceTimersByTime(300)
    }
    expect(calls).toHaveLength(1)
    vi.advanceTimersByTime(300)
    expect(calls).toHaveLength(2)
    const { body } = calls[1]
    expect(body.part).toEqual({ from: 50 * SEC, to: 50 * SEC + 5000 })
    expect(body.song).toBe(before!.hands.song)
    expect(body.notes.finger[49]).toBe(before!.hands.finger[49])
    expect(body.notes.finger[50]).toBe(3)
    expect(body.notes.pinned.filter(Boolean)).toEqual([2])
    expect(k.made).toBe(before)
    await answer(calls[1])
    expect(k.made).not.toBe(before)
    expect(k.state.state).toBe('ready')
  })

  it('knows while an edit is still going on whether it will ask: not for hands there are, nor while it asks', async () => {
    const n = notes()
    expect(k.willAsk()).toBe(false)
    want(n)
    expect(k.willAsk()).toBe(false)
    await answer(calls[0])
    want(n)
    expect(k.willAsk()).toBe(false)
    const edited = n.filter((q) => q.id !== 20)
    want(edited)
    expect(k.willAsk()).toBe(true)
    vi.advanceTimersByTime(600)
    expect(k.willAsk()).toBe(false)
    await answer(calls[1])
    want(n)
    expect(k.willAsk()).toBe(false)
    k.want(1, null)
    expect(k.willAsk()).toBe(false)
  })

  it('undo and redo ask for nothing', async () => {
    const n = notes()
    const edited = n.filter((q) => q.id !== 20)
    want(n)
    await answer(calls[0])
    const first = k.made!.hands
    want(edited)
    vi.advanceTimersByTime(600)
    await answer(calls[1])
    want(n)
    vi.advanceTimersByTime(600)
    expect(k.made!.hands).toBe(first)
    want(edited)
    vi.advanceTimersByTime(600)
    expect(calls).toHaveLength(2)
  })

  it('nothing while nobody looks; then once for all that changed', async () => {
    const n = notes()
    want(n)
    await answer(calls[0])
    k.want(1, null)
    vi.advanceTimersByTime(5000)
    expect(calls).toHaveLength(1)
    want(n.filter((q) => q.id !== 20 && q.id !== 30))
    vi.advanceTimersByTime(600)
    expect(calls).toHaveLength(2)
    expect(calls[1].body.part).toEqual({ from: 20 * SEC, to: 30 * SEC + 5000 })
  })

  it('a request under way when the hands are switched off ends soon, and none follows it', async () => {
    want(notes())
    calls[0].block(blockOf(hands(calls[0].body), 0, 1800))
    expect(calls[0].wanted()).toBe(true)
    k.want(1, null)
    expect(calls[0].wanted()).toBe(false)
    vi.advanceTimersByTime(1100)
    expect(calls[0].signal.aborted).toBe(true)
    await k.settled()
    vi.advanceTimersByTime(60_000)
    k.again()
    await flush()
    expect(calls).toHaveLength(1)
    expect(k.state.state).toBe('idle')
    // on again: from what has arrived
    want(notes())
    expect(calls).toHaveLength(2)
    expect(k.coming?.hands.have).toEqual([[0, 1800]])
  })

  it('an answer that breaks off after the hands were switched off is not asked for again', async () => {
    want(notes())
    calls[0].block(blockOf(hands(calls[0].body), 0, 1800))
    k.want(1, null)
    calls[0].refuse(new HandsRefused('failed'))
    await flush()
    vi.advanceTimersByTime(60_000)
    expect(calls).toHaveLength(1)
    expect(k.state.state).toBe('idle')
  })

  it('a part the server cannot lay in is not asked for as a whole once the hands are off', async () => {
    const n = notes()
    want(n)
    await answer(calls[0])
    want(n.filter((q) => q.id !== 50))
    vi.advanceTimersByTime(600)
    k.want(1, null)
    calls[1].refuse(new HandsRefused('again'))
    await flush()
    expect(calls).toHaveLength(2)
  })

  it('hands taken away for a moment, as by a look switch, keep the request', async () => {
    want(notes())
    k.want(1, null)
    vi.advanceTimersByTime(400)
    want(notes())
    await answer(calls[0])
    vi.advanceTimersByTime(5000)
    expect(calls).toHaveLength(1)
    expect(k.state.state).toBe('ready')
    // one that had to send something in that moment gave up: it starts anew
    want(notes(40).map((q) => ({ ...q, midi: q.midi + 1 })), 2)
    k.want(2, null)
    calls[1].refuse(new HandsRefused('unwanted'))
    await flush()
    expect(calls).toHaveLength(2)
    want(notes(40).map((q) => ({ ...q, midi: q.midi + 1 })), 2)
    expect(calls).toHaveLength(3)
    // also when they are back by the time that is heard
    calls[2].refuse(new HandsRefused('unwanted'))
    await flush()
    expect(calls).toHaveLength(4)
    expect(k.state.state).toBe('working')
  })

  it('another song drops the hands and the request for the last one', async () => {
    want(notes())
    want(notes(40).map((q) => ({ ...q, midi: q.midi + 1, on: q.on + 700, off: q.off + 700 })), 2)
    expect(calls).toHaveLength(2)
    expect(calls[0].signal.aborted).toBe(true)
    expect(k.made).toBeNull()
    await flush()
    expect(k.state.state).toBe('working')
  })

  it('the same song loaded once more keeps them', async () => {
    want(notes())
    await answer(calls[0])
    want(notes(), 2)
    vi.advanceTimersByTime(600)
    expect(calls).toHaveLength(1)
    expect(k.madeFor(2)).not.toBeNull()
  })

  it('an edit while the song is still coming waits for it and follows as a part', async () => {
    const n = notes()
    want(n)
    want(n.filter((q) => q.id !== 20))
    vi.advanceTimersByTime(600)
    expect(calls).toHaveLength(1)
    await answer(calls[0])
    expect(calls).toHaveLength(2)
    expect(calls[1].body.part).toBeDefined()
  })

  it('another speed is a new song: nothing is kept but what the user set', async () => {
    const n = notes().map((q) => (q.id === 3 ? { ...q, hand: 0 } : q))
    want(n)
    await answer(calls[0])
    // .. asked for once it has stood for a while, since every time counts
    for (const by of [1.5, 1.7, 2]) {
      want(n.map((q) => ({ ...q, on: q.on / by, off: q.off / by })))
      vi.advanceTimersByTime(1400)
    }
    expect(calls).toHaveLength(1)
    vi.advanceTimersByTime(200)
    expect(calls).toHaveLength(2)
    expect(calls[1].body.part).toBeUndefined()
    expect(calls[1].body.notes.pinned.filter(Boolean)).toEqual([1])
  })

  it('a part that does not fit is asked for as a whole, the notes far from the edit pinned as they are', async () => {
    const n = notes()
    want(n)
    await answer(calls[0])
    want(n.filter((q) => q.id !== 50))
    vi.advanceTimersByTime(600)
    calls[1].refuse(new HandsRefused('again'))
    await flush()
    expect(calls).toHaveLength(3)
    const { notes: sent, part } = calls[2].body
    expect(part).toBeUndefined()
    expect(sent.pinned.slice(0, 45).every((p) => p === 3)).toBe(true)
    expect(sent.pinned.slice(47, 53).every((p) => p === 0)).toBe(true)
  })

  it('what could not be made leaves the hands there were, with a hole round the edit', async () => {
    const n = notes()
    want(n)
    await answer(calls[0])
    want(n.filter((q) => q.id !== 50))
    vi.advanceTimersByTime(600)
    calls[1].refuse(new HandsRefused('limit', 0, '2030-01-01T00:00:00Z', 'edits'))
    await flush()
    expect(k.state).toMatchObject({ state: 'error', why: 'limit', of: 'edits' })
    expect(k.made).not.toBeNull()
    expect(k.holes).toEqual([{ from: 50 * SEC, to: 50 * SEC + 5000 }])
    k.again()
    expect(calls).toHaveLength(3)
    await answer(calls[2])
    expect(k.holes).toEqual([])
  })

  it('.. and a hole of its own round every place, open until hands are made again', async () => {
    const n = notes()
    want(n)
    await answer(calls[0])
    const refuse = async (c: Call) => { c.refuse(new HandsRefused('limit', 0, '2030-01-01T00:00:00Z', 'edits')); await flush() }
    const at = (...s: number[]) => s.map((t) => ({ from: t * SEC, to: t * SEC + 5000 }))
    want(n.filter((q) => q.id !== 10))
    vi.advanceTimersByTime(600)
    await refuse(calls[1])
    const states: number[] = []
    k.subscribe(() => states.push(k.holes.length))
    want(n.filter((q) => ![10, 40, 41].includes(q.id)))
    vi.advanceTimersByTime(600)
    expect([k.state.state, k.holes]).toEqual(['working', at(10)])
    await refuse(calls[2])
    // (changes near each other are one place)
    expect(k.holes).toEqual([...at(10), { from: 40 * SEC, to: 41 * SEC + 5000 }])
    expect(states.every((h) => h > 0)).toBe(true)
    k.again()
    await answer(calls[3])
    expect(k.holes).toEqual([])
  })

  describe('a part with too much new music for the day', () => {
    const minutes = () => new HandsRefused('limit', 0, new Date(Date.now() + 3600_000).toISOString(), 'minutes')
    /** a passage put in at 20 s, and it is refused */
    const passage = Array.from({ length: 20 }, (_, i): AskedNote => ({ id: 200 + i, midi: 90, on: 20 * SEC + i * 2000 + 500, off: 20 * SEC + i * 2000 + 1500, velocity: 80, hand: -1, finger: 0 }))
    const place = { from: 20 * SEC + 500, to: 20 * SEC + 19 * 2000 + 1500 }
    const by = (l: AskedNote[]) => l.sort((a, b) => a.on - b.on)
    const quiet = async () => { vi.advanceTimersByTime(600); await flush() }
    const finger = (n: AskedNote[], id: number, f = 5) => n.map((q) => (q.id === id ? { ...q, finger: f } : q))
    let n: AskedNote[]
    beforeEach(async () => {
      want(notes())
      await answer(calls[0])
      want((n = by([...notes(), ...passage])))
      await quiet()
      calls[1].refuse(minutes())
      await flush()
    })

    it('shuts that place alone: every other edit is asked for once, without it', async () => {
      expect([calls.length, k.state, k.holes]).toMatchObject([2, { state: 'error', why: 'limit', of: 'minutes' }, [place]])
      const first = k.state
      for (const [i, id] of [70, 25].entries()) { // (also near it)
        want((n = finger(n, id)))
        await quiet()
        expect(calls).toHaveLength(3 + i)
        const { body } = calls[2 + i]
        expect(body.part).toEqual({ from: id * SEC, to: id * SEC + 5000 })
        expect(body.notes.midi).not.toContain(90)
        expect(k.holes).toEqual([place])
        const seen: string[] = []
        const off = k.subscribe(() => seen.push(k.state.state))
        await answer(calls[2 + i])
        off()
        // the place stays open, for the same reason as before
        expect([k.holes, k.state]).toEqual([[place], first])
        expect(seen).not.toContain('ready')
        expect(k.made!.hands.finger[k.made!.notes.findIndex((q) => q.id === id)]).toBe(5)
      }
      // nothing for the place itself, nor for an undo and redo beside it
      want((n = finger(n, 205)))
      await quiet()
      const before = n
      want(finger(n, 25, 0))
      await quiet()
      want(before)
      await quiet()
      expect(calls).toHaveLength(4)
    })

    it('opens the place again when the passage is taken back', async () => {
      want(notes())
      await quiet()
      expect([calls.length, k.state.state, k.holes]).toEqual([2, 'ready', []])
      want(finger(notes(), 22))
      await quiet()
      expect(calls).toHaveLength(3)
      expect(calls[2].body.part).toEqual({ from: 22 * SEC, to: 22 * SEC + 5000 })
      await answer(calls[2])
      expect([k.state.state, k.holes]).toEqual(['ready', []])
    })

    it('.. whatever comes there next, also the same once more', async () => {
      want(notes())
      await quiet()
      want(n)
      await quiet()
      expect(calls).toHaveLength(3)
      expect(calls[2].body.part).toEqual(place)
    })

    it('.. and whenever the song stands as hands there are, also earlier ones', async () => {
      want(finger(notes(), 60, 1))
      await quiet()
      await answer(calls[2])
      want(finger(notes(), 60, 2))
      await quiet()
      calls[3].refuse(minutes())
      await flush()
      want(notes()) // (twice undone)
      await quiet()
      expect([calls.length, k.state.state]).toEqual([4, 'ready'])
      want(finger(notes(), 60, 3))
      await quiet()
      expect(calls).toHaveLength(5)
    })

    it('.. also when only the passage goes and an edit there stays, at once or later', async () => {
      want(finger(notes(), 22))
      await quiet()
      expect(calls[2].body.part).toEqual({ from: 22 * SEC, to: 22 * SEC + 5000 })
    })

    it('asks once more for a passage made shorter', async () => {
      const shorter = (m: number) => by([...notes(), ...passage.slice(0, m)])
      want(shorter(8))
      await quiet()
      expect(calls).toHaveLength(3)
      expect(calls[2].body.part).toEqual({ from: place.from, to: passage[7].off })
      calls[2].refuse(minutes())
      await flush()
      expect([k.state.state, k.holes]).toEqual(['error', [{ from: place.from, to: passage[7].off }]])
      // as many notes, in another way: not again
      want(finger(shorter(8), 203))
      await quiet()
      expect(calls).toHaveLength(3)
      want(shorter(3))
      await quiet()
      await answer(calls[3])
      expect([k.state.state, k.holes]).toEqual(['ready', []])
    })

    it('asks for the place again after the time given', async () => {
      want((n = finger(n, 70)))
      await quiet()
      await answer(calls[2])
      vi.setSystemTime(Date.now() + 3700_000)
      k.again()
      expect(calls).toHaveLength(4)
      expect(calls[3].body.part).toEqual(place) // (.. and not for 70, which has its hands)
      await answer(calls[3])
      expect([k.state.state, k.holes]).toEqual(['ready', []])
    })

    it('does not take a small edit sent along with it: that is asked for on its own', async () => {
      calls = []
      k = new HandsKeeper(ask, 500)
      want(notes())
      await answer(calls[0])
      want(finger(n, 70))
      await quiet()
      expect(calls[1].body.part).toEqual({ from: place.from, to: 70 * SEC + 5000 })
      calls[1].refuse(minutes())
      await flush()
      expect(calls).toHaveLength(3)
      expect(calls[2].body.part).toEqual({ from: 70 * SEC, to: 70 * SEC + 5000 })
      await answer(calls[2])
      expect([k.state.state, k.holes]).toEqual(['error', [place]])
    })
  })

  describe('a part that fails', () => {
    const quiet = async () => { vi.advanceTimersByTime(600); await flush() }
    const fingers = (...ids: number[]) => notes().map((q) => (ids.includes(q.id) ? { ...q, finger: 5 } : q))
    const span = (id: number) => ({ from: id * SEC, to: id * SEC + 5000 })
    const fail = async (word: 'failed' | 'silent' | 'limit' = 'failed') => {
      calls[calls.length - 1].refuse(new HandsRefused(word, 0, word === 'limit' ? new Date(Date.now() + 3600_000).toISOString() : undefined, word === 'limit' ? 'songs' : undefined))
      await flush()
    }
    const last = () => calls[calls.length - 1].body
    /** what every request was for: the notes of a part, or the whole song */
    const asked = () => calls.slice(1).map(({ body: { part } }) => (part ? (part.to - 5000 === part.from ? part.from / SEC : `${part.from / SEC}-${(part.to - 5000) / SEC}`) : 'song'))
    beforeEach(async () => {
      want(notes())
      await answer(calls[0])
    })

    it('is asked for once more, then the whole song in its stead with the fingering there is, and nothing is said', async () => {
      const seen = new Set<string>()
      k.subscribe(() => seen.add(k.state.state))
      want(fingers(50))
      await quiet()
      await fail()
      await fail()
      expect(asked()).toEqual([50, 50, 'song'])
      expect(last().notes.pinned.slice(0, 45).every((p) => p === 3)).toBe(true)
      expect(seen).toEqual(new Set(['ready', 'working']))
      await answer(calls[3])
      expect([k.state.state, k.holes, k.made!.hands.finger[50]]).toEqual(['ready', [], 5])
      // the same place has that once
      want(fingers(50).filter((q) => q.id !== 50))
      await quiet()
      await fail()
      await fail()
      expect(asked()).toEqual([50, 50, 'song', 50, 50])
      expect([k.state, k.holes]).toMatchObject([{ state: 'error', why: 'failed' }, [span(50)]])
    })

    it('when the whole song fails too: it is said, and other edits go without the place', async () => {
      want(fingers(50))
      await quiet()
      for (let i = 0; i < 3; i++) await fail()
      expect([asked(), k.state, k.holes]).toMatchObject([[50, 50, 'song'], { state: 'error', why: 'failed' }, [span(50)]])
      want(fingers(50, 53)) // (near it)
      await quiet()
      expect(last().part).toEqual(span(53))
      expect([last().notes.finger[50], last().notes.finger[53]]).toEqual([1, 5])
      await answer(calls[4])
      // hands are made again: the place gets one more go, by itself, and no second song
      expect(asked()).toEqual([50, 50, 'song', 53, 50])
      expect(k.holes).toEqual([span(50)])
      await fail()
      await fail()
      expect(asked()).toEqual([50, 50, 'song', 53, 50, 50])
      want(fingers(50, 53, 80))
      await quiet()
      await answer(calls[7])
      expect(asked()).toEqual([50, 50, 'song', 53, 50, 50, 80])
      expect([k.state, k.holes]).toMatchObject([{ state: 'error', why: 'failed' }, [span(50)]])
      // something else there, or the user's word: asked for again
      want(fingers(50, 53, 80).filter((q) => q.id !== 50))
      await quiet()
      await fail()
      await fail()
      k.again()
      await answer(calls[calls.length - 1])
      expect(asked().slice(7)).toEqual([50, 50, 50])
      expect([k.state.state, k.holes]).toEqual(['ready', []])
    })

    it('a server that makes nothing gets one whole song a place, and the places come back one by one', async () => {
      const ids = [10, 90, 50]
      for (let i = 1; i <= 3; i++) {
        want(fingers(...ids.slice(0, i)))
        await quiet()
        for (let j = 0; j < 3; j++) await fail()
      }
      expect(asked()).toEqual([10, 10, 'song', 90, 90, 'song', 50, 50, 'song'])
      expect(k.holes).toEqual([10, 50, 90].map(span))
      k.again()
      for (let i = 10; i < 13; i++) await answer(calls[i])
      expect(asked().slice(9)).toEqual([10, 90, 50])
      expect([k.state.state, k.holes]).toEqual(['ready', []])
    })

    it('silent: the whole song at once', async () => {
      want(fingers(50))
      await quiet()
      await fail('silent')
      await fail('silent')
      expect([asked(), k.state]).toMatchObject([[50, 'song'], { state: 'error', why: 'failed' }])
    })

    it('with no whole song left for the day: the place waits, other edits do not', async () => {
      want(fingers(50))
      await quiet()
      await fail()
      await fail()
      await fail('limit')
      expect(k.state).toMatchObject({ state: 'error', why: 'limit' })
      want(fingers(50, 80))
      await quiet()
      expect(last().part).toEqual(span(80))
      await answer(calls[4])
      // a part costs no song: it gets its one more go
      expect([asked(), k.holes]).toEqual([[50, 50, 'song', 80, 50], [span(50)]])
      await answer(calls[5])
      expect([k.state.state, k.holes]).toEqual(['ready', []])
    })

    it('an edit too wide for a part is not carried along either', async () => {
      want(fingers(5, 95))
      await quiet()
      await fail()
      expect([asked(), k.state.state]).toEqual([['song'], 'error'])
      want(fingers(5, 95, 50))
      await quiet()
      await answer(calls[2])
      expect([asked(), k.holes]).toEqual([['song', 50], [span(5), span(95)]])
    })
  })

  it('an answer that ends too early is an error', async () => {
    want(notes())
    // with nothing arrived: an error at once
    calls[0].done()
    await flush()
    expect(calls).toHaveLength(1)
    expect(k.state).toMatchObject({ state: 'error', why: 'failed' })
    expect(k.coming).toBeNull()
  })

  it('hands from the project file need no request', async () => {
    const n = notes()
    const file = { notes: n.map((q) => ({ ...q, id: -q.id - 1, on: q.on + 5 })), hands: madeUpHands(FRAMES, { hand: n.map(() => 1), finger: n.map(() => 2) }) }
    k.open(3, Promise.resolve(file))
    want(n, 3)
    await flush()
    expect(calls).toHaveLength(0)
    expect(k.state.state).toBe('ready')
    expect(k.made!.notes.map((q) => q.id)).toEqual(n.map((q) => q.id))
    // unreadable ones do
    k.open(4, Promise.reject(new Error('x')))
    want(notes(30).map((q) => ({ ...q, midi: q.midi + 1 })), 4)
    await flush()
    expect(calls).toHaveLength(1)
  })

  it('hands saved without the head they should have stay as they are; their first edit asks for the whole song, once', async () => {
    const n = notes()
    // (whether the first and the second edit ask for a part; a part answered without a head takes the head there was with it)
    for (const [kind, eyes, first, second] of [[2, undefined, false, true], [2, madeUpEyes(FRAMES), true, false], [1, undefined, true, true]] as const) {
      calls = []
      k = new HandsKeeper(ask, 500)
      k.open(3, Promise.resolve({ notes: n, hands: madeUpHands(FRAMES, { hand: n.map(() => 1), finger: n.map(() => 2), kind, eyes }) }))
      want(n, 3)
      await flush()
      expect(calls).toHaveLength(0)
      const edit = async (gone: number[]) => {
        want(n.filter((q) => !gone.includes(q.id)), 3)
        vi.advanceTimersByTime(600)
        await flush()
      }
      await edit([50])
      expect(!!calls[0].body.part).toBe(first)
      await answer(calls[0]) // (an answer without a head)
      await edit([50, 60])
      expect(!!calls[1].body.part).toBe(second)
    }
  })

  it('a project opened sends nothing more of the song before, whether or not it brings hands', async () => {
    const other = notes(40).map((q) => ({ ...q, midi: q.midi + 1 }))
    const file = { notes: other, hands: madeUpHands(FRAMES, { hand: other.map(() => 1), finger: other.map(() => 2) }) }
    for (const [i, hands] of [null, file].entries()) {
      calls = []
      k = new HandsKeeper(ask, 500)
      want(notes())
      calls[0].refuse(new HandsRefused('failed'))
      await flush()
      // the file is read before anybody asks for the new song's hands
      k.open(2, Promise.resolve(hands))
      await flush()
      expect(calls).toHaveLength(1)
      want(other, 2)
      vi.advanceTimersByTime(600)
      await flush()
      expect(calls.slice(1).map((c) => c.body.notes.midi.length)).toEqual(i ? [] : [40])
      expect(k.state.state).toBe(i ? 'ready' : 'working')
    }
  })

  it('tells when it has settled', async () => {
    const done = vi.fn()
    want(notes())
    void k.settled().then(done)
    await flush()
    expect(done).not.toHaveBeenCalled()
    await answer(calls[0])
    expect(done).toHaveBeenCalled()
    want(notes().filter((q) => q.id !== 4))
    const later = vi.fn()
    void k.settled().then(later)
    await flush()
    expect(later).not.toHaveBeenCalled()
    k.want(1, null)
    await flush()
    expect(later).toHaveBeenCalled()
  })

  it('hands for another speed do not fit any more, the moment it is told; those of an edit do', async () => {
    const n = notes()
    want(n)
    await answer(calls[0])
    want(n.filter((q) => q.id !== 50).map((q) => (q.id < 60 ? { ...q, hand: 0, velocity: 90 } : q)))
    expect(k.fits(k.made!)).toBe(true)
    want(n.map((q) => ({ ...q, on: q.on * 2, off: q.off * 2 })))
    expect(k.fits(k.made!)).toBe(false)
    vi.advanceTimersByTime(1600)
    // the new ones fit as they come; a transposition after that, and they do not either
    calls[1].block(blockOf(hands(calls[1].body), 0, 1800))
    expect(k.fits(k.coming!)).toBe(true)
    expect(k.fits(k.made!)).toBe(false)
    want(n.map((q) => ({ ...q, midi: q.midi + 1, on: q.on * 2, off: q.off * 2 })))
    expect(k.fits(k.coming!)).toBe(false)
    want(n)
    expect(k.fits(k.made!)).toBe(true)
  })

  it('a whole song is asked for from the playhead, a part is not', async () => {
    const n = notes()
    k.playhead = () => 42 * SEC
    want(n)
    expect(calls[0].body.at).toBe(42 * SEC)
    await answer(calls[0])
    want(n.filter((q) => q.id !== 50))
    vi.advanceTimersByTime(600)
    expect(calls[1].body.part).toBeDefined()
    expect(calls[1].body.at).toBeUndefined()
    k.playhead = () => -5
    k.want(2, () => n.map((q) => ({ ...q, midi: q.midi + 1, on: q.on + 700, off: q.off + 700 })))
    expect(calls[2].body.at).toBeUndefined()
  })

  it('an answer that breaks off leaves what has arrived and asks again', async () => {
    want(notes())
    const m = hands(calls[0].body)
    calls[0].block(blockOf(m, 0, 1800))
    for (let i = 0; i < 2; i++) {
      calls[i].refuse(new HandsRefused('failed'))
      await flush()
      expect(calls).toHaveLength(i + 2)
      expect(k.coming?.hands.have).toEqual([[0, 1800]])
      expect(k.state.state).toBe('working')
    }
    calls[2].refuse(new HandsRefused('failed'))
    await flush()
    expect(calls).toHaveLength(3)
    expect(k.state.state).toBe('error')
    expect(k.coming?.hands.have).toEqual([[0, 1800]])
    k.again()
    calls[3].block(blockOf(m, 1800, FRAMES - 1800, false))
    calls[3].done()
    await flush()
    expect(k.state.state).toBe('ready')
    expect(k.coming).toBeNull()
  })

  it('an answer that goes silent is asked for once more, not twice', async () => {
    want(notes())
    const m = hands(calls[0].body)
    calls[0].block(blockOf(m, 0, 1800))
    calls[0].refuse(new HandsRefused('silent'))
    await flush()
    expect(calls).toHaveLength(2)
    calls[1].refuse(new HandsRefused('silent'))
    await flush()
    expect(calls).toHaveLength(2)
    expect(k.state).toMatchObject({ state: 'error', why: 'failed' })
    expect(k.coming?.hands.have).toEqual([[0, 1800]])
  })

  it('a part in two blocks is laid in whole', async () => {
    const n = notes()
    want(n)
    await answer(calls[0])
    want(n.filter((q) => q.id !== 50))
    vi.advanceTimersByTime(600)
    const m = hands(calls[1].body)
    calls[1].block(blockOf(m, 100, 200, true))
    calls[1].block(blockOf(m, 300, 200, false))
    calls[1].done()
    await flush()
    expect(k.made!.hands.at[1].slice(100 * ROWS, 500 * ROWS)).toEqual(m.at[1].slice(100 * ROWS, 500 * ROWS))
  })
})

describe('hands kept from an earlier visit', () => {
  /** (the disk takes real time) */
  const settled = () => k.settled()
  const visit = (shelf = madeUpShelf()) => {
    vi.useRealTimers()
    k = new HandsKeeper(ask, 20)
    k.stored = new StoredHands(shelf)
    headed = madeUpEyes(FRAMES)
    calls = []
    return shelf
  }
  const answered = async (i: number) => { await vi.waitFor(() => expect(calls).toHaveLength(i + 1)); await answer(calls[i]) }
  /** another song's hands, of a newer kind, lie there as well */
  const newerIn = (shelf: ReturnType<typeof visit>) => shelf.all.set('other', { entry: { key: 'other', kind: 1, size: 1, used: Date.now() }, bytes: new Uint8Array(1) })
  /** the store once `n` are in it */
  const kept = (shelf: ReturnType<typeof visit>, n: number) => vi.waitFor(() => expect(shelf.all.size).toBe(n))

  it('play at once when the song is opened again: nothing is asked for', async () => {
    const shelf = visit()
    want(notes())
    expect(k.busy()).toBe(true) // (an export waits)
    await answered(0)
    const first = k.made!.hands
    await kept(shelf, 1)
    visit(shelf)
    const states: string[] = []
    k.subscribe(() => states.push(k.state.state))
    want(notes())
    await settled()
    expect(calls).toHaveLength(0)
    expect(k.made!.hands).toEqual(first)
    expect(new Set(states)).toEqual(new Set(['idle', 'ready']))
    // other notes are asked for
    want(notes(99))
    await vi.waitFor(() => expect(calls).toHaveLength(1))
  })

  it('play after an edit as well, and what is not there is asked for', async () => {
    const n = notes(), edited = n.filter((q) => q.id !== 20)
    const shelf = visit()
    want(n)
    await answered(0)
    want(edited)
    await answered(1)
    await kept(shelf, 2)
    visit(shelf)
    want(n)
    await settled()
    want(edited)
    await settled()
    expect(calls).toHaveLength(0)
    want(n.filter((q) => q.id !== 60))
    await answered(0)
    expect(calls[0].body.part).toBeDefined()
  })

  it('of an older kind play until new ones are there, which are asked for without a word', async () => {
    const shelf = visit()
    want(notes())
    await answered(0)
    const old = k.made!.hands
    await kept(shelf, 1)
    newerIn(shelf)
    visit(shelf)
    want(notes())
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].body.part).toBeUndefined()
    expect(k.made!.hands).toEqual(old)
    calls.push(calls[0]) // (made-up answers go by the number of calls)
    calls[0].block({ ...blockOf(hands(calls[0].body), 0, FRAMES), kind: 1 })
    calls[0].done()
    await flush()
    expect(k.made!.hands).not.toEqual(old)
    expect(k.state.state).toBe('ready')
    // (this answer said the newer kind: the next time nothing is asked for)
    await vi.waitFor(() => expect([...shelf.all.values()].map((q) => q.entry.kind)).toEqual([1, 1]))
    visit(shelf)
    want(notes())
    await settled()
    expect(calls).toHaveLength(0)
  })

  it('of an older kind stay when no new ones are to be had, and the user is not told', async () => {
    const shelf = visit()
    want(notes())
    await answered(0)
    const old = k.made!.hands
    await kept(shelf, 1)
    newerIn(shelf)
    visit(shelf)
    const states: string[] = []
    k.subscribe(() => states.push(k.state.state))
    want(notes())
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    calls[0].refuse(new HandsRefused('limit', 0, new Date(Date.now() + 1e7).toISOString(), 'songs'))
    await settled()
    expect(states).not.toContain('error')
    expect([k.state.state, k.holes, calls.length]).toEqual(['ready', [], 1])
    expect(k.made!.hands).toEqual(old)
  })

  it('are not looked for when the project brings its own, nor is anything asked for when nobody looks any more', async () => {
    const shelf = visit()
    const find = vi.spyOn(k.stored!, 'find')
    const own = { notes: notes(), hands: madeUpHands(FRAMES) }
    k.open(1, Promise.resolve(own))
    want(notes())
    await settled()
    expect(k.made!.hands).toBe(own.hands)
    expect(find).not.toHaveBeenCalled()
    expect(shelf.all.size).toBe(0)
    want(notes(50), 2)
    k.want(2, null)
    await settled()
    expect(find).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(0)
  })
})
