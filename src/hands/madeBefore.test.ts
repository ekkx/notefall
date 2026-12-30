// Hands made before: found, they are there without a request for them; whatever goes wrong with them, the song is asked for as ever.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HandsRequest } from './requestHands'
import { layIn, packHands, ROWS, type HandsBlock, type SongHands } from './songHands'
import { madeUpHands, refusedWith } from './testHands'

/** a small answer as the server keeps it for these notes, and the name it has there */
const NOTES = { midi: [60, 64], on: [10000, 10000], off: [14800, 15000], velocity: [72, 70], hand: [-1, 1], finger: [0, 1], pinned: [0, 3] }
const NAME = 'c63495ee1794214b2e49e03e539823ea'
const KEPT = 'kAAAAMQt/vL/ymmfLCDlsdabA17ZTYrhikGDU0azcGEnVZKwOXblSGIuz6n9yQH7lmFG9vg8AUulSxUY+5cMfXvYYRvYsN0Y2CtI9KTQ4gEMOo3MuTD5q/XAUnMQjUAXjRG8qtBLrO8pozMc6+ACcw8IWL4wj34SPj7KZgYUjafuYReDo3y2tLkJ0KoMBWTXEH1Ou5YBAAC1tNK0NnVsmljGDDemAx2ud/LLItHmljonBun6a/TREYWPQ+tqDn5vH3OYNMvI5bstjFSBAecan7pLnFSp/HbpIN4kyiVniHl+5ZgXJxqYM/2Pqqf502mlp4VH+VJ+6EPkv1eT04QpyvMD0DuCg8yYj7P7tjfY+h10idMtaVjSQZX1/QJgAcvNPFEM5BA+VoFCP5Jvuc8LF+D166F8tNcE14x7ACiy7FnYSBc14Ya3PMQCINIUV8FgtoLqQje/UPhwRuGS8q+rIqNHc6B+UI34FWgHr8fdfAMrURvS4E1/Ueg2bNLwFVFf0PtCSiIssPrsChfAoDrI/8+RfyAG4gjuaiui3CKMdTDCY1XEPhaikvYywblvPOKXFY0H/hJz+4duHIX7uknhzAIVGc/CzE2q9TOVakBIlC9hf3P/tr+ppHk6BydGNtN++VYhBmoTGEAGlz8ZrFdcec46QMDlpQZclEzM8oCqTzgRsH4pcMSYwxaBWlbbq3Ke+kKxvJapo24re/POYkBV+T8OynFnSwLzjx5rSgmtkwEAAIqD1D3gKUCPSF1ulJ2OfMFioQ1hb1cS9tJqbz9VnWV22ZUl2Y7Il2tJuezcyJGBKeOc6+kXO9YVPtgo5AVgmOiQrmB42Ty9jscx5rKQwicf9LDkTy/AY1n/jJcf1pb2Wl4ec07/DqdO++A9x76IB26NW1kpMklFO46oONlrqFSFafv3CJ5yv7SoqpYNEB1zSKlhzhfQ+edgD40sS9+RDkkTTApP6+XHxTMoVrA5Ra2BxOorWOLL9/WGRKoWgmQsDHA9A/Ap/3vURrHsgEBmgm8/h/uzIgF+Njqfs/olClcY4be2Opdrp4FE/2hLwb1q1vziTunJYUn4oWuR1M2mk1YkN/pbuL8OFyQgemul1LVctzQpTz9Z5y3dnRGXWsP08kBhILc21JwdvA6osOiEsvlwEjezUiKOyQ/QQdqMUvuqalBFX7oO49LRJisg6SPxinyp5lObZVbDZqkFTqw8mIZEEourv564ozWrJopK94AjZZ6DmoawEywocVtih4WolGvShLquS/1qI6Em2Z42an1/Xd5VAAAABGT8PFDutpRMFPQZaj4rUSUxCXgIod5oFed12Eqem35ClrfjZTpjPxwYSPLRRy2Iah0rsNT0bW+riH7tplYmmDXb0z/uCzpigKfPB8RHKsI4u5R+bQ=='
const kept = Uint8Array.from(atob(KEPT), (c) => c.charCodeAt(0))
/** bytes of its last block */
const LAST = (() => { let p = 0; for (;;) { const n = 4 + new DataView(kept.buffer).getUint32(p, true); if (p + n === kept.length) return n; p += n } })()
const song: HandsRequest = { notes: NOTES }
const none = () => refusedWith('HAND_MOTION_NOT_FOUND')

/** what went out: the addresses. `found` answers when hands made before are looked for, `made` a request for hands */
let out: string[] = []
function serve(found: (signal: AbortSignal) => Response | Promise<Response>, made?: () => Response | Promise<Response>) {
  out = []
  vi.stubGlobal('fetch', async (address: string, init: RequestInit) => {
    out.push(address)
    if (init.method !== 'POST') {
      expect([init.body, init.headers, init.credentials]).toEqual([undefined, undefined, 'omit']) // (nothing that makes the browser ask ahead)
      return found(init.signal!)
    }
    return made ? made() : refusedWith('INTERNAL_FAILURE')
  })
}
const whole = async () => new Response((await packHands(madeUpHands(30))) as BodyInit)
const LOOK = `/v1/handMotions/${NAME}`
const ASK = '/v1:computeHandMotion'

let M: typeof import('./requestHands')
beforeEach(async () => { vi.resetModules(); M = await import('./requestHands') })
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.useRealTimers() })
async function ask({ of = song, signal = new AbortController().signal, wanted = (): boolean => true } = {}): Promise<SongHands> {
  let got: SongHands | null = null
  await M.requestHands(of, signal, (b: HandsBlock) => { got = layIn(got, b, true) }, wanted)
  return got!
}

it('are found by the notes and read with them, all of them, and no notes go out', async () => {
  serve(() => new Response(kept))
  const got = await ask()
  expect(out).toEqual([LOOK])
  expect(got).toMatchObject({ format: 1, kind: 1, start: -5000, total: 4, hand: [0, 1], finger: [2, 1], song: 'string', shown: [[[0, 4]], [[0, 1]]], have: [[0, 4]] })
  const numbers = (h: 0 | 1, i: number) => got.at[h].slice(i * ROWS, i * ROWS + 3)
  expect([0, 1, 2, 3].map((i) => [...numbers(0, i)])).toEqual([[1, 2, 3], [2, 4, 6], [3, 4, 5], [6, 8, 10]])
  expect([...numbers(1, 1)]).toEqual([144, 146, 148])
})
it('the playhead changes nothing; a note, a hand or a finger does', async () => {
  serve(none, whole)
  await ask({ of: { ...song, at: 12_000 } })
  expect(out).toEqual([LOOK, ASK])
  for (const other of [{ midi: [60, 65] }, { off: [14800, 15001] }, { hand: [-1, 0] }, { finger: [0, 2] }, { velocity: [72, 71] }]) {
    serve(none, whole)
    await ask({ of: { notes: { ...NOTES, ...other } } })
    expect(out[0]).toMatch(/^\/v1\/handMotions\/[0-9a-f]{32}$/)
    expect(out[0]).not.toBe(LOOK)
  }
})
it('an edited part looks for nothing', async () => {
  serve(none, whole)
  await ask({ of: { ...song, part: { from: 0, to: 1 }, song: 'x' } })
  expect(out).toEqual([ASK])
})
it.each<[string, () => Response | Promise<Response>]>([
  ['none are there', none],
  ['the server does not know of such things yet', () => refusedWith('METHOD_NOT_FOUND')],
  ['it has an error', () => refusedWith('INTERNAL_FAILURE')],
  ['the line breaks', () => { throw new TypeError('Failed to fetch') }],
  ['they were cut in the middle of a block', () => new Response(kept.slice(0, 600))],
  ['.. or after one', () => new Response(kept.slice(0, 4 + kept[0]))],
  ['they are damaged', () => new Response(kept.map((x, i) => (i === 500 ? x ^ 1 : x)))],
  ['they are empty', () => new Response(new Uint8Array())],
  ['they are something else', () => new Response('<html>')],
])('%s: the song is asked for', async (_what, found) => {
  serve(found, whole)
  const got = await ask()
  expect(out).toEqual([LOOK, ASK])
  expect(got).toMatchObject({ total: 30, have: [[0, 30]], song: 'x' })
})
it('hands that come to an end with frames missing are not taken', async () => {
  const first = kept.slice(0, 4 + new DataView(kept.buffer).getUint32(0, true))
  serve(() => new Response(new Blob([first, kept.slice(-LAST)])), whole)
  expect((await ask()).total).toBe(30)
  expect(out).toEqual([LOOK, ASK])
})
it('no answer: the song is asked for after 3 s, no later', async () => {
  serve((signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('aborted')))), whole)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const got = ask()
  while (!out.length) await new Promise((ok) => setImmediate(ok))
  await vi.advanceTimersByTimeAsync(2900)
  expect(out).toEqual([LOOK])
  await vi.advanceTimersByTimeAsync(200)
  vi.useRealTimers()
  expect((await got).total).toBe(30)
  expect(out).toEqual([LOOK, ASK])
})
it('no more songs for today, or the server paused: what is there comes all the same, and nothing else goes out', async () => {
  serve(none, () => refusedWith('SONG_LIMIT_EXCEEDED', 3600))
  await expect(ask()).rejects.toMatchObject({ word: 'limit' })
  serve(() => new Response(kept))
  expect((await ask()).total).toBe(4)
  serve(none)
  await expect(ask()).rejects.toMatchObject({ word: 'limit' })
  expect(out).toEqual([LOOK])
})
it('nobody looks at the hands: nothing goes out; called off while they are looked for: nothing follows', async () => {
  serve(none, whole)
  await expect(ask({ wanted: () => false })).rejects.toMatchObject({ word: 'unwanted' })
  expect(out).toEqual([])
  const stop = new AbortController()
  serve((signal) => new Promise((_, no) => { signal.addEventListener('abort', () => no(signal.reason)); stop.abort() }), whole)
  await expect(ask({ signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' })
  let wanted = true
  serve(() => { wanted = false; return none() }, whole)
  await expect(ask({ wanted: () => wanted })).rejects.toMatchObject({ word: 'unwanted' })
  expect(out).toEqual([LOOK])
})

const session = vi.hoisted(() => ({ token: null as null | (() => Promise<string>) }))
vi.mock('./session', () => ({ sessionToken: async () => session.token?.() ?? null, serverIsReady: () => {}, dropSession: () => {} }))
afterEach(() => { session.token = null })
it('the token is fetched meanwhile: a song that is not there waits for the longer of the two; a check that fails does not matter where hands are found', async () => {
  let asked = 0
  session.token = () => { asked++; return new Promise((ok) => setTimeout(() => ok('t'), 150)) }
  serve(() => new Promise((ok) => setTimeout(() => ok(none()), 150)), whole)
  const t = performance.now()
  await ask()
  expect(performance.now() - t).toBeLessThan(280)
  expect(asked).toBe(1)
  session.token = () => Promise.reject(new Error('blocked'))
  serve(() => new Response(kept))
  expect((await ask()).total).toBe(4)
  // (and where none are found it is the error it was, told once, and the next request tries anew)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  serve(none, whole)
  await expect(ask()).rejects.toMatchObject({ word: 'failed' })
  session.token = async () => 't'
  expect((await ask()).total).toBe(30)
})
