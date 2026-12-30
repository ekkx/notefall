import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HandsRequest } from './requestHands'
import { refusedWith } from './testHands'

// (no hands were made before: `madeBefore.test.ts`)
vi.mock('./madeBefore', () => ({ handsMadeBefore: async function* () { throw new Error('none') } }))
vi.mock('../turnstile', () => ({ quietCheck: vi.fn(async () => 'passed') }))

const body: HandsRequest = { notes: { midi: [60], on: [0], off: [1], velocity: [1], hand: [-1], finger: [0], pinned: [0] } }
const refused = (reason: string) => refusedWith(reason)
const enough = () => refused('SONG_TOO_LONG') // (an answer that ends the request without hands)

/** a server that gives out sessions of `minutes`, and answers the requests one after the other */
function serve(minutes: number, ...answers: Response[]) {
  const calls: { address: string; token: string | null; body: Record<string, unknown> }[] = []
  let n = 0
  vi.stubGlobal('fetch', async (address: string, init: RequestInit) => {
    calls.push({ address, token: new Headers(init.headers).get('authorization'), body: JSON.parse(init.body as string) })
    if (address === '/v1:generateAccessToken') return Response.json({ accessToken: `t${++n}`, ttl: `${minutes * 60}s` })
    return answers.shift() ?? enough()
  })
  return calls
}
const paths = (calls: { address: string; token: string | null }[]) => calls.map((c) => (c.address === '/v1:generateAccessToken' ? 'session' : c.token))

describe('the session', () => {
  let ask: (signal?: AbortSignal) => Promise<unknown>
  let wanted: boolean
  let kept: Map<string, string>
  beforeEach(async () => {
    vi.resetModules()
    vi.stubEnv('VITE_HANDS_CHECK_KEY', 'key')
    wanted = true
    kept = new Map()
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) })
    const { requestHands } = await import('./requestHands')
    ask = (signal = new AbortController().signal) => requestHands(body, signal, () => {}, () => wanted).catch((e) => e.word ?? e.name)
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers() })

  it('is fetched once and used again', async () => {
    const calls = serve(60)
    expect(await Promise.all([ask(), ask()])).toEqual(['too_long', 'too_long'])
    await ask()
    expect(paths(calls)).toEqual(['session', 'Bearer t1', 'Bearer t1', 'Bearer t1'])
    expect(Object.keys(calls[0].body)).toEqual(['checkToken', 'browserId'])
    expect(calls[0].body.browserId).toMatch(/^[0-9a-f]{32}$/)
    expect([...kept.values()]).toEqual([calls[0].body.browserId])
  })
  it('is renewed once, without a word, when the server no longer takes it', async () => {
    const calls = serve(60, refused('ACCESS_TOKEN_INVALID'))
    expect(await ask()).toBe('too_long')
    expect(paths(calls)).toEqual(['session', 'Bearer t1', 'session', 'Bearer t2'])
    const more = serve(60, refused('ACCESS_TOKEN_INVALID'), refused('ACCESS_TOKEN_INVALID'))
    expect(await ask()).toBe('check')
    expect(paths(more)).toEqual(['Bearer t2', 'session', 'Bearer t1'])
  })
  it('is renewed in the background near its end, and waited for at its end', async () => {
    const calls = serve(5)
    await ask()
    await ask()
    await vi.waitFor(() => expect(paths(calls)).toEqual(['session', 'Bearer t1', 'session', 'Bearer t1']))
    const end = serve(0.5)
    vi.useFakeTimers({ now: Date.now() + 10 * 60_000, toFake: ['Date'] })
    await ask()
    expect(paths(end)).toEqual(['session', 'Bearer t1'])
  })
  it("gives on the server's word when there is none to be had", async () => {
    vi.stubGlobal('fetch', async () => refused('SERVICE_PAUSED'))
    expect(await ask()).toBe('closed')
  })
  it('can be stopped while the check runs', async () => {
    const { quietCheck } = await import('../turnstile')
    vi.mocked(quietCheck).mockImplementationOnce(() => new Promise(() => {}))
    serve(60)
    const stop = new AbortController()
    setTimeout(() => stop.abort(), 5)
    expect(await ask(stop.signal)).toBe('AbortError')
  })
  it.each<[string, number, string[], () => Response[]]>([
    ['the first', 60, [], () => []],
    ['a renewal in the background', 5, ['session', 'Bearer t1'], () => [enough()]],
    ['one in place of a token no longer taken', 60, ['session', 'Bearer t1', 'Bearer t1'], () => [enough(), refused('ACCESS_TOKEN_INVALID')]],
  ])('%s is not asked for when the hands are switched off while the check runs', async (_which, minutes, sent, answers) => {
    const { quietCheck } = await import('../turnstile')
    const calls = serve(minutes, ...answers())
    if (sent.length) await ask()
    vi.mocked(quietCheck).mockImplementationOnce(async () => { wanted = false; return 'late' })
    await ask()
    await new Promise((ok) => setTimeout(ok, 5))
    expect(paths(calls)).toEqual(sent)
  })
  it('that waits for a check without end is given up', async () => {
    const { quietCheck } = await import('../turnstile')
    vi.mocked(quietCheck).mockImplementationOnce(() => new Promise(() => {}))
    serve(60)
    vi.useFakeTimers()
    const end = vi.fn()
    void ask().then(end)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(end).toHaveBeenCalledWith('silent')
  })
  it('that does not come is given up', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const late = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(late.signal)
    vi.stubGlobal('fetch', (_: string, { signal }: RequestInit) => new Promise((_ok, no) => signal?.addEventListener('abort', () => no(signal.reason))))
    setTimeout(() => late.abort(), 5)
    expect(await ask()).toBe('failed')
  })
  it('is not asked for in a build without the key', async () => {
    vi.stubEnv('VITE_HANDS_CHECK_KEY', '')
    const calls = serve(60)
    await ask()
    expect(paths(calls)).toEqual([null])
  })

  describe('before hands are asked for', () => {
    let soon: (sure?: () => boolean) => void
    const quiet = () => new Promise((ok) => setTimeout(ok, 5))
    beforeEach(async () => {
      const { expectHands } = await import('./session')
      soon = (sure = () => true) => expectHands(() => { if (!wanted) throw new Error('off') }, sure)
    })
    it('the server is told once, and the request takes the token that brought', async () => {
      const calls = serve(60)
      soon(); soon()
      await ask()
      soon()
      await quiet()
      expect(paths(calls)).toEqual(['session', 'Bearer t1'])
      expect(calls[0].body).toEqual({ checkToken: 'passed', browserId: expect.any(String), handMotionExpected: true })
    })
    it('also with a token that is still good, and again only after a while', async () => {
      const calls = serve(600)
      await ask()
      soon()
      await quiet()
      await ask()
      expect(paths(calls)).toEqual(['session', 'Bearer t1', 'session', 'Bearer t2'])
      soon()
      vi.useFakeTimers({ now: Date.now() + 10 * 60_000 + 1, toFake: ['Date'] })
      soon()
      await quiet()
      expect(paths(calls).slice(4)).toEqual(['session'])
    })
    it('not while the hands are off, nor when they will not be asked for, nor just after hands were made', async () => {
      const { serverIsReady } = await import('./session')
      const calls = serve(60)
      wanted = false
      soon()
      wanted = true
      soon(() => false)
      serverIsReady()
      soon()
      await quiet()
      expect(calls).toEqual([])
    })
    it('a failure is not said, and the request gets a token of its own', async () => {
      const { quietCheck } = await import('../turnstile')
      vi.mocked(quietCheck).mockImplementationOnce(async () => { throw new Error('turnstile') })
      const calls = serve(60)
      soon()
      expect(await ask()).toBe('too_long')
      expect(paths(calls)).toEqual(['session', 'Bearer t1'])
      expect(calls[0].body.handMotionExpected).toBeUndefined()
    })
  })
})
