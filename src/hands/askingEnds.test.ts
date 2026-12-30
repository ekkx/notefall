import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AskedNote } from './askedNotes'
import { packHands, TICKS } from './songHands'
import { madeUpHands, refusedWith } from './testHands'

// (no hands were made before: `madeBefore.test.ts`)
vi.mock('./madeBefore', () => ({ handsMadeBefore: async function* () { throw new Error('none') } }))

// Whatever the line or the server does, asking ends: the real keeper and the real request, every request counted, and when the user is told.

const notes = Array.from({ length: 100 }, (_, i): AskedNote => ({ id: i, midi: 60 + (i % 12), on: i * TICKS, off: i * TICKS + 5000, velocity: 64, hand: -1, finger: 0 }))
const edit = notes.map((n) => (n.id === 50 ? { ...n, finger: 3 } : n))

/** every request fails `after` seconds, as a browser says a line has failed; `answer` instead: that answer at once */
async function run(of: 'song' | 'edit', after: number, answer?: () => Response) {
  vi.resetModules()
  const { HandsKeeper } = await import('./handsKeeper')
  const at: number[] = []
  let good = of === 'edit'
  const bytes = await packHands({ ...madeUpHands(6000, { hand: notes.map(() => 1), finger: notes.map(() => 1), song: 's' }) })
  const began = () => performance.now()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  vi.stubGlobal('fetch', (_address: string, { signal }: RequestInit) => {
    if (good) return Promise.resolve(new Response(bytes as BodyInit))
    at.push(began())
    if (answer) return Promise.resolve(answer())
    return new Promise((_ok, no) => {
      const id = setTimeout(() => no(new TypeError('Failed to fetch')), after * 1000)
      signal!.addEventListener('abort', () => { clearTimeout(id); no(signal!.reason) })
    })
  })
  const k = new HandsKeeper()
  let told: number | null = null
  let start = began()
  k.subscribe(() => { if (k.state.state === 'error') told ??= (began() - start) / 1000 })
  k.want(1, () => notes)
  if (of === 'edit') {
    await vi.waitFor(() => expect(k.state.state).toBe('ready'))
    good = false
    start = began()
    k.want(1, () => edit)
  }
  await vi.advanceTimersByTimeAsync(3_600_000)
  vi.useRealTimers()
  return { requests: at.length, told: told === null ? null : Math.round(told), state: k.state.state }
}

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('asking ends', () => {
  // seconds a failure takes; then for a song and for an edit: requests in an hour, and after how many seconds the user is told
  it.each([
    [1, 2, 13, 4, 16],
    [9, 2, 29, 4, 48],
    [21, 1, 21, 2, 43],
    [50, 1, 50, 2, 101],
    [60, 1, 60, 2, 121],
    [75, 1, 75, 2, 151],
    [110, 1, 110, 2, 221],
  ])('a line that fails after %i s', async (after, songs, songTold, edits, editTold) => {
    expect(await run('song', after)).toEqual({ requests: songs, told: songTold, state: 'error' })
    expect(await run('edit', after)).toEqual({ requests: edits, told: editTold, state: 'error' })
  })

  it.each([['with a time', 'SERVER_BUSY', 1], ['with next to none', 'SERVER_BUSY', 0.001]])('a server that is busy for ever, %s', async (_how, reason, retry) => {
    for (const of of ['song', 'edit'] as const) {
      const r = await run(of, 0, () => refusedWith(reason, retry))
      expect(r.state).toBe('error')
      expect(r.requests).toBeLessThanOrEqual(10)
      expect(r.told).toBeLessThanOrEqual(41)
    }
  })
})
