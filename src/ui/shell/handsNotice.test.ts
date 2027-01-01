import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AskedNote } from '../../hands/askedNotes'
import { HandsKeeper } from '../../hands/handsKeeper'
import type { HandsStatus } from '../../hands/handsStatus'
import { HandsRefused, type HandsRequest } from '../../hands/requestHands'
import { ROWS, type HandsBlock } from '../../hands/songHands'
import { StoredHands } from '../../hands/storedHands'
import { blockOf, madeUpEyes, madeUpHands, madeUpShelf } from '../../hands/testHands'
import { HandsNotice, standOf } from './handsNotice'

// The row of the loading island over the real keeper, fed as the app feeds it.

const SEC = 10000
const FRAMES = 6000
const notes = Array.from({ length: 100 }, (_, i): AskedNote => ({ id: i, midi: 60 + (i % 12), on: i * SEC, off: i * SEC + 5000, velocity: 64, hand: -1, finger: 0 }))
const edited = (finger: number) => notes.map((n) => (n.id === 50 ? { ...n, finger } : n))

type Call = { body: HandsRequest; block: (b: HandsBlock) => void; done: () => void; refuse: (e: unknown) => void }
let calls: Call[]
let k: HandsKeeper
let notice: HandsNotice
let seen: boolean[]
let on: boolean
let held: boolean

const status = (): HandsStatus => (k.state.state === 'working' ? { state: 'working', fraction: k.fraction, update: !!k.made } : k.state)
const look = () => notice.set(standOf(on, status(), k), held)
const want = (n: AskedNote[]) => k.want(1, () => n)
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
const pass = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms) }
const answer = async (c = calls[calls.length - 1]) => {
  const m = madeUpHands(FRAMES, { hand: c.body.notes.midi.map(() => 1), finger: c.body.notes.finger.map((f) => f || 1), song: 'song' + calls.length, kind: 2, eyes: madeUpEyes(FRAMES) }, calls.length)
  expect(m.at[0].length).toBeGreaterThanOrEqual(ROWS)
  c.block(c.body.part ? blockOf(m, 100, 200, true) : blockOf(m, 0, FRAMES))
  c.done()
  await flush()
}

const ask = (body: HandsRequest, signal: AbortSignal, block: (b: HandsBlock) => void) => new Promise<void>((done, refuse) => {
  calls.push({ body, block, done, refuse })
  signal.addEventListener('abort', () => refuse(signal.reason))
})

/** (the real one, kept from before the clock is faked) */
const sleep = globalThis.setTimeout

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  calls = []
  seen = []
  on = true
  held = false
  k = new HandsKeeper(ask, 500)
  notice = new HandsNotice(() => k.willFetch(), (s) => seen.push(s))
  k.subscribe(look)
  want(notes)
  await pass(100)
  await answer()
  await pass(1000)
  seen = []
})
afterEach(() => { notice.dispose(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('the first making', () => {
  it('shows after its own wait, with its share, and stays on into an edit made meanwhile', async () => {
    const other = notes.map((n) => ({ ...n, midi: n.midi + 7 }))
    k.want(2, () => other)
    await pass(399)
    expect(seen).toEqual([])
    await pass(1)
    expect(seen).toEqual([true])
    // (nothing has arrived: a bar that runs, not one that stands empty through a long wait)
    expect(standOf(on, status(), k)).toMatchObject({ making: 'first', share: null })
    k.want(2, () => other.map((n) => (n.id === 50 ? { ...n, finger: 3 } : n)))
    await answer()
    await pass(700)
    await answer()
    await pass(1000)
    expect(seen).toEqual([true, false])
  })
})

describe('hands made again', () => {
  it('show from a moment after the edit until the new ones are there, and go with them', async () => {
    want(edited(3))
    await pass(299)
    expect(seen).toEqual([])
    await pass(1)
    expect(seen).toEqual([true])
    await pass(1500)
    expect(standOf(on, status(), k)).toEqual({ making: 'asking', share: null, gone: false })
    await answer()
    expect(seen).toEqual([true, false])
  })

  it('a whole song says how much has arrived', async () => {
    want(notes.map((n) => ({ ...n, midi: n.midi + 1 })))
    await pass(1600)
    expect(seen).toEqual([true])
    const c = calls[1]
    expect(c.body.part).toBeUndefined()
    expect(standOf(on, status(), k).share).toBeNull()
    c.block(blockOf(madeUpHands(FRAMES, { hand: c.body.notes.midi.map(() => 1), finger: c.body.notes.midi.map(() => 1), song: 's' }), 0, 1800))
    expect(standOf(on, status(), k).share).toBeCloseTo(0.3)
  })

  it('nothing for what is there before the wait is over, and nothing for hands there already were', async () => {
    notice.dispose()
    want(edited(3))
    await pass(600)
    await answer()
    await pass(1000)
    seen = []
    want(notes) // undo: the keeper has them
    await pass(1000)
    expect(calls).toHaveLength(2)
    expect(seen).toEqual([])
  })

  it('nothing for an edit whose hands the browser has kept from before', async () => {
    // (the store's own work takes real time: the clock of the row stands meanwhile)
    const real = () => new Promise((ok) => sleep(ok, 10))
    const step = async (ms: number) => { for (let t = 0; t < ms; t += 50) { await pass(50); await real() } }
    const stored = new StoredHands(madeUpShelf())
    const fresh = async () => {
      k = new HandsKeeper(ask, 500)
      k.stored = stored
      k.subscribe(look)
      want(notes)
      await step(100)
      if (k.state.state === 'working') await answer()
      await step(1000)
    }
    await fresh()
    want(edited(3))
    await step(600)
    await answer()
    await step(1000)
    await fresh() // as after the page was opened again: the keeper has nothing but the hands there are
    seen = []
    const asked = calls.length
    want(edited(3))
    await step(2000)
    expect(calls).toHaveLength(asked)
    expect(k.state.state).toBe('ready')
    expect(seen).toEqual([])
    want(edited(4)) // one it has not got
    await step(350)
    expect(seen).toEqual([true])
  })

  it('a quick answer shows nothing', async () => {
    k = new HandsKeeper((body, _signal, block) => new Promise<void>((done, refuse) => { calls.push({ body, block, done, refuse }) }), 100)
    k.subscribe(look)
    want(notes)
    await answer()
    await pass(1000)
    seen = []
    want(edited(3))
    await pass(150)
    await answer()
    await pass(1000)
    expect(seen).toEqual([])
  })

  it('once up it stays a while', async () => {
    want(edited(3))
    await pass(500)
    await answer()
    expect(seen).toEqual([true])
    await pass(399)
    expect(seen).toEqual([true])
    await pass(1)
    expect(seen).toEqual([true, false])
  })

  it('edits one after another are one row, also over a request already out', async () => {
    for (const f of [1, 2, 3, 4]) {
      want(edited(f))
      await pass(400)
    }
    await pass(300)
    want(edited(5)) // while the request for 4 is out
    await answer(calls[1])
    await pass(600)
    expect(calls).toHaveLength(3)
    expect(seen).toEqual([true])
    await answer()
    expect(seen).toEqual([true, false])
  })

  it('an edit on the heels of the new hands leaves the row up, and so does a part that follows a whole song', async () => {
    want(edited(1))
    await pass(520)
    await answer()
    await pass(100) // still up for its least time
    want(edited(2))
    await pass(2000)
    expect(seen).toEqual([true])
    await answer()
    expect(seen).toEqual([true, false])
    seen = []
    want(notes.map((n) => ({ ...n, midi: n.midi + 1 })))
    await pass(1600)
    want(notes.map((n) => ({ ...n, midi: n.midi + 1, finger: n.id === 50 ? 3 : 0 })))
    await pass(600) // gone quiet: the whole song on its way still fits
    await answer()
    expect(calls).toHaveLength(5)
    expect(seen).toEqual([true])
    await answer()
    expect(seen).toEqual([true, false])
  })

  it('not while a drag is under the hand, unless a request is out', async () => {
    held = true
    for (let i = 0; i < 20; i++) {
      want(edited(1 + (i % 5)))
      await pass(100)
    }
    expect(seen).toEqual([])
    held = false
    want(edited(2))
    look()
    await pass(300)
    expect(seen).toEqual([true])
  })

  it('a drag that rests long enough for a request shows it', async () => {
    held = true
    want(edited(3))
    await pass(800)
    expect(calls).toHaveLength(2)
    expect(seen).toEqual([true])
  })

  it('undo while the request is out: one row, gone once the hands of before are taken', async () => {
    want(edited(3))
    await pass(700)
    want(notes)
    await pass(600)
    expect(k.state.state).toBe('ready')
    expect(seen).toEqual([true, false])
  })

  it('a failure takes it down at once', async () => {
    want(edited(3))
    await pass(520)
    for (let i = 1; calls.length > i; i++) { calls[i].refuse(new HandsRefused('limit')); await flush() }
    expect(k.state.state).toBe('error')
    expect(seen).toEqual([true, false])
  })

  it('so do models that do not load', () => {
    expect(standOf(true, { state: 'error', why: 'failed' }, k).gone).toBe(true)
  })

  it('switched off in the middle it goes at once, and nothing comes afterwards', async () => {
    want(edited(3))
    await pass(520)
    on = false
    k.want(1, null)
    expect(seen).toEqual([true, false])
    await pass(5000)
    expect(seen).toEqual([true, false])
  })
})
