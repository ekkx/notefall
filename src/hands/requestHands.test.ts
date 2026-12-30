import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HandsRequest } from './requestHands'
import { packHands } from './songHands'
import { madeUpHands, refusedWith } from './testHands'

// (hands made before have a test of their own; here there are none)
vi.mock('./madeBefore', () => ({ handsMadeBefore: async function* () { throw new Error('none') } }))

const body: HandsRequest = { notes: { midi: [60], on: [0], off: [1], velocity: [1], hand: [-1], finger: [0], pinned: [0] } }
const part: HandsRequest = { ...body, part: { from: 0, to: 1 }, song: 'x' }
const no = refusedWith
const inOneHour = 3600
/** timers, the time of day and the clock that nobody can set */
const fakeTime = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
/** `until` of a refusal is so many seconds from now */
const near = (until: string | undefined, s: number) => expect(Math.abs(Date.parse(until!) - Date.now() - s * 1000)).toBeLessThan(2000)
const serve = (...answers: Response[]) => {
  const f = vi.fn(async (_address: string, _init: RequestInit) => { const r = answers.shift(); if (!r) throw new TypeError('no line'); return r })
  vi.stubGlobal('fetch', f)
  return f
}
const hands = async (n: number) => new Response((await packHands(madeUpHands(n))) as BodyInit)

let M: typeof import('./requestHands')
beforeEach(async () => { vi.resetModules(); M = await import('./requestHands') }) // (what the server said is remembered)
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })
const ask = (o: { of?: HandsRequest; signal?: AbortSignal; block?: (n: number) => void; wanted?: () => boolean } = {}) =>
  M.requestHands(o.of ?? body, o.signal ?? new AbortController().signal, (b) => o.block?.(b.frames), o.wanted ?? (() => true))

describe('the request', () => {
  it('gives on the blocks, and sends what it was given', async () => {
    const f = serve(await hands(30))
    const got: number[] = []
    await ask({ block: (n) => got.push(n) })
    expect(got).toEqual([30])
    const [address, init] = f.mock.calls[0]
    expect(address).toBe('/v1:computeHandMotion')
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit' })
    expect(JSON.parse(init.body as string)).toEqual({ motionFormat: 'BLOCKS_1', notes: { pitches: [60], startOffsetsMicros: [0], endOffsetsMicros: [100], velocities: [1], hands: [0], fingers: [0], pins: [0] } })
  })
  it('says where the playhead is, or what an edit builds on, in the units of the API', async () => {
    const f = serve(await hands(3), await hands(3))
    const notes = { midi: [60, 62], on: [10_000, 412_000], off: [14_800, 419_001], velocity: [1, 2], hand: [0, 1], finger: [1, 5], pinned: [3, 0] }
    await ask({ of: { notes, at: 1_290_000 } })
    await ask({ of: { notes, part: { from: 412_000, to: 419_001 }, song: 'abc' } })
    const [whole, edit] = f.mock.calls.map(([, init]) => JSON.parse(init.body as string))
    expect(whole).toEqual({ motionFormat: 'BLOCKS_1', notes: { pitches: [60, 62], startOffsetsMicros: [1_000_000, 41_200_000], endOffsetsMicros: [1_480_000, 41_900_100], velocities: [1, 2], hands: [1, 2], fingers: [1, 5], pins: [3, 0] }, playbackOffsetMicros: 129_000_000 })
    expect(edit).toEqual({ ...whole, playbackOffsetMicros: undefined, edit: { startOffsetMicros: 41_200_000, endOffsetMicros: 41_900_100, songToken: 'abc' } })
  })
  it('asks a busy server again', async () => {
    const f = serve(no('SERVER_BUSY', 0.01), await hands(3))
    await ask()
    expect(f).toHaveBeenCalledTimes(2)
  })
  it.each([
    ['as often as it takes', 7, 3, 8, true],
    ['but not for ever', 99, 3, 10, false],
    ['nor for longer than people wait', 99, 9, 5, false],
  ])('asks a busy server again, %s', async (_how, busy, retry, sent, there) => {
    const f = serve(...Array.from({ length: busy }, () => no('SERVER_BUSY', retry)), await hands(3))
    const said = vi.fn()
    fakeTime()
    ask().then(() => said('there'), (e) => said(e.word))
    // (nothing is said while it is being asked)
    await vi.advanceTimersByTimeAsync((sent - 1) * retry * 1000 - 100)
    expect(said).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60_000)
    vi.useRealTimers()
    await vi.waitFor(() => expect(said).toHaveBeenCalledWith(there ? 'there' : 'busy'))
    expect(f).toHaveBeenCalledTimes(sent)
  })
  it('never waits longer than people do: a server busy for an hour is an error at once, for the next request too, and after the hour it is asked again', async () => {
    const f = serve(no('SOMETHING_NEW', inOneHour, 'UNAVAILABLE'), await hands(3))
    fakeTime()
    const ends = async (o = {}) => { const said = vi.fn(); ask(o).then(() => said('there'), (e) => said(e.word)); await vi.advanceTimersByTimeAsync(100); return said.mock.calls[0]?.[0] }
    expect(await ends()).toBe('busy')
    expect(await ends({ of: part })).toBe('busy')
    expect(f).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(inOneHour * 1000)
    vi.useRealTimers()
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 2 * inOneHour * 1000)
    await ask()
    expect(f).toHaveBeenCalledTimes(2)
  })
  it('waits for a busy server as long as it said, though the clock of the computer is set back meanwhile', async () => {
    const f = serve(no('SERVER_BUSY', 3), await hands(3))
    fakeTime()
    const first = new AbortController()
    ask({ signal: first.signal }).catch(() => {})
    await vi.advanceTimersByTimeAsync(100)
    vi.setSystemTime(Date.now() - 24 * inOneHour * 1000)
    first.abort() // (the notes have changed: another request takes over the wait)
    const said = vi.fn()
    ask().then(() => said('there'), (e) => said(e.word))
    await vi.advanceTimersByTimeAsync(2800)
    expect(f).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    vi.useRealTimers()
    await vi.waitFor(() => expect(said).toHaveBeenCalledWith('there'))
    expect(f).toHaveBeenCalledTimes(2)
  })
  it('asks a busy server nothing before the time it gave, also when the notes have changed since', async () => {
    const f = serve(no('SERVER_BUSY', 0.2), await hands(3))
    const stop = new AbortController()
    const since = performance.now()
    const first = ask({ signal: stop.signal })
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1))
    stop.abort()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    await ask()
    expect(performance.now() - since).toBeGreaterThan(190)
    expect(f).toHaveBeenCalledTimes(2)
  })
  it.each([
    ['ACCESS_TOKEN_INVALID', 'check'], ['CHECK_FAILED', 'check'], ['SONG_LIMIT_EXCEEDED', 'limit', 'songs'], ['MUSIC_LIMIT_EXCEEDED', 'limit', 'minutes'], ['EDIT_LIMIT_EXCEEDED', 'limit', 'edits'],
    ['BROWSER_LIMIT_EXCEEDED', 'limit'], ['SERVICE_PAUSED', 'closed'], ['SONG_TOO_LONG', 'too_long'], ['TOO_MANY_NOTES', 'too_many'], ['NOTES_TOO_DENSE', 'too_dense'], ['NOTES_OVERLAP', 'overlap'],
    ['INVALID_REQUEST', 'bad_request'], ['EDIT_OUTDATED', 'again'], ['VERSION_ENDED', 'reload'], ['INTERNAL_FAILURE', 'failed'],
  ])('%s is `%s`', async (reason, word, of?: string) => {
    serve(no(reason, 0))
    await expect(ask()).rejects.toMatchObject({ word, of })
  })
  it('goes by the status when the reason is newer than the page, and by nothing else', async () => {
    for (const [status, word] of [['RESOURCE_EXHAUSTED', 'limit'], ['ABORTED', 'again'], ['UNAUTHENTICATED', 'check'], ['INTERNAL', 'failed'], ['toString', 'failed'], ['', 'failed']]) {
      serve(no('SOMETHING_NEW', undefined, status))
      await expect(ask()).rejects.toMatchObject({ word, until: undefined })
    }
    const f = serve(no('SOMETHING_NEW', 0.01, 'UNAVAILABLE'), await hands(3))
    await ask()
    expect(f).toHaveBeenCalledTimes(2)
    for (const said of ['<html>', '{}', 'null', '{"error":"limit"}', '{"error":{"details":{}}}', '{"error":{"details":[null,7]}}']) {
      serve(new Response(said, { status: 502 }))
      await expect(ask()).rejects.toMatchObject({ word: 'failed' })
    }
  })
  it('an error in the middle of an answer: what came before it stays, and it is that error', async () => {
    const [error] = [((await no('SERVICE_PAUSED', 60).json()) as { error: object }).error]
    const head = new TextEncoder().encode(JSON.stringify({ from: 0, frames: 0, error }))
    const z = new Uint8Array(await new Response(new Blob([new Uint8Array(Uint32Array.of(head.length).buffer), head]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())
    serve(new Response(new Blob([(await packHands(madeUpHands(30))) as BlobPart, new Uint8Array(Uint32Array.of(z.length).buffer), z])))
    const got: number[] = []
    const e = await ask({ block: (n) => got.push(n) }).catch((e) => e)
    expect([got, e.word]).toEqual([[30], 'closed'])
    near(e.until, 60)
  })
  it('after a refusal with a time nothing of that kind goes out before it; the other kind does', async () => {
    const f = serve(no('EDIT_LIMIT_EXCEEDED', inOneHour), no('SERVICE_PAUSED', inOneHour), await hands(3))
    const { until } = await ask({ of: part }).catch((e) => e)
    near(until, inOneHour)
    await expect(ask({ of: part })).rejects.toMatchObject({ word: 'limit', until, of: 'edits' })
    expect(f).toHaveBeenCalledTimes(1)
    await expect(ask()).rejects.toMatchObject({ word: 'closed' })
    await expect(ask()).rejects.toMatchObject({ word: 'closed' })
    expect(f).toHaveBeenCalledTimes(2)
    vi.useFakeTimers({ now: Date.now() + inOneHour * 1000 + 1, toFake: ['Date'] })
    await ask()
    expect(f).toHaveBeenCalledTimes(3)
  })
  it('too much music for the day in one part says nothing of the next part, and in a song nothing of a shorter one', async () => {
    const minutes = () => no('MUSIC_LIMIT_EXCEEDED', inOneHour)
    const song = (seconds: number): HandsRequest => ({ ...body, notes: { ...body.notes, on: [50_000], off: [50_000 + seconds * 10_000] } })
    const f = serve(minutes(), await hands(3), minutes(), await hands(3), minutes())
    await expect(ask({ of: part })).rejects.toMatchObject({ of: 'minutes' })
    await ask({ of: part })
    await expect(ask({ of: song(100) })).rejects.toMatchObject({ of: 'minutes' })
    for (const s of [100, 101]) await expect(ask({ of: song(s) })).rejects.toMatchObject({ of: 'minutes' })
    expect(f).toHaveBeenCalledTimes(3)
    await ask({ of: song(30) })
    await expect(ask({ of: song(60) })).rejects.toMatchObject({ of: 'minutes' })
    await expect(ask({ of: song(80) })).rejects.toMatchObject({ of: 'minutes' })
    expect(f).toHaveBeenCalledTimes(5)
  })
  it.each([['and is there', 1, 'there'], ['and fails', 2, 'failed']])('no answer at all: asked once more after 11 s, nothing said meanwhile, %s', async (_how, silent, end) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const there = await hands(3)
    const f = vi.fn(async () => { if (f.mock.calls.length <= silent) throw new TypeError('Failed to fetch'); return there })
    vi.stubGlobal('fetch', f)
    const said = vi.fn()
    fakeTime()
    ask().then(() => said('there'), (e) => said(e.word))
    await vi.advanceTimersByTimeAsync(10_900)
    expect([f.mock.calls.length, said.mock.calls.length]).toEqual([1, 0])
    await vi.advanceTimersByTimeAsync(200)
    vi.useRealTimers()
    await vi.waitFor(() => expect(said).toHaveBeenCalledWith(end))
    expect(f).toHaveBeenCalledTimes(2)
  })
  it('.. once only: what is asked right after does not wait again, until something has answered or a minute has passed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const f = serve()
    const said: string[] = []
    fakeTime()
    const go = () => { void ask().catch((e) => said.push(e.word)) }
    const sent = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); return [f.mock.calls.length, said.length] }
    go()
    expect(await sent(11_100)).toEqual([2, 1])
    go() // the keeper's own further tries
    expect(await sent(10)).toEqual([3, 2])
    go()
    expect(await sent(10)).toEqual([4, 3])
    await vi.advanceTimersByTimeAsync(60_000)
    go()
    expect(await sent(10_000)).toEqual([5, 3])
    expect(await sent(1_100)).toEqual([6, 4])
  })
  it('.. and dropped during the wait it asks no more; what comes in its place goes out when the wait is over, alone', async () => {
    const there = await hands(3)
    const f = vi.fn(async () => { if (f.mock.calls.length === 1) throw new TypeError('Failed to fetch'); return there })
    vi.stubGlobal('fetch', f)
    fakeTime()
    const stop = new AbortController()
    const dropped = ask({ signal: stop.signal }).catch((e) => e.name)
    await vi.advanceTimersByTimeAsync(3_000)
    stop.abort()
    expect(await dropped).toBe('AbortError')
    const next = ask()
    await vi.advanceTimersByTimeAsync(7_900)
    expect(f).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    vi.useRealTimers()
    await next
    expect(f).toHaveBeenCalledTimes(2)
  })
  it('.. nor when nobody looks at the hands by then', async () => {
    const f = serve()
    fakeTime()
    let wanted = true
    const p = ask({ wanted: () => wanted }).catch((e) => e.word)
    await vi.advanceTimersByTimeAsync(3_000)
    wanted = false
    await vi.advanceTimersByTimeAsync(9_000)
    expect(await p).toBe('unwanted')
    expect(f).toHaveBeenCalledTimes(1)
  })
  it('.. but it is an error at once when the browser is offline', async () => {
    const f = serve()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('navigator', { onLine: false })
    await expect(ask()).rejects.toMatchObject({ word: 'offline' })
    expect(f).toHaveBeenCalledTimes(1)
  })
  it('can be stopped', async () => {
    const stop = new AbortController()
    serve(no('SERVER_BUSY', 30))
    const p = ask({ signal: stop.signal })
    setTimeout(() => stop.abort(), 5)
    await expect(p).rejects.toMatchObject({ name: 'AbortError' })
  })
  it('sends nothing more once nobody looks at the hands', async () => {
    const f = serve(no('SERVER_BUSY', 0.1), await hands(3))
    let wanted = true
    const p = ask({ wanted: () => wanted })
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1))
    wanted = false
    await expect(p).rejects.toMatchObject({ word: 'unwanted' })
    expect(f).toHaveBeenCalledTimes(1)
  })
})

describe('a line that goes silent', () => {
  /** an answer that never comes (null), or one that stops after these bytes and stays open; it ends only as the request's own signal says */
  const stall = (bytes: Uint8Array | null) =>
    vi.stubGlobal('fetch', (_address: string, { signal }: RequestInit) =>
      new Promise<Response>((ok, refuse) => {
        signal!.addEventListener('abort', () => refuse(signal!.reason))
        if (bytes) ok(new Response(new ReadableStream({ start(c) { c.enqueue(bytes); signal!.addEventListener('abort', () => c.error(signal!.reason)) } })))
      }))
  it.each([['before the answer', null, 110], ['within it', packHands(madeUpHands(30)), 25]])('%s is given up, but not at once', async (_name, bytes, seconds) => {
    stall(await bytes)
    vi.useFakeTimers()
    const end = vi.fn()
    const got = vi.fn()
    ask({ block: got }).catch((e) => end(e.word))
    if (await bytes) await vi.waitFor(() => expect(got).toHaveBeenCalled())
    await vi.advanceTimersByTimeAsync(seconds * 1000)
    expect(end).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(end).toHaveBeenCalledWith('silent')
  })
})
