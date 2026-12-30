import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AskedNote } from './hands/askedNotes'

// (no hands were made before: `hands/madeBefore.test.ts`)
vi.mock('./hands/madeBefore', () => ({ handsMadeBefore: async function* () { throw new Error('none') } }))

// The check before hands are asked for, with the real keeper, request and session: whatever the script or the check does, how many are made, and when the
// person is told what. Only the page around them is made up.

type Script = 'there' | 'never' | 'after 20 s' | 'refused' | 'empty' | 'fails slowly' | 'refused, line down'
type Check = 'passes' | 'fails' | 'fails once' | 'never answers'

const notes: AskedNote[] = [{ id: 0, midi: 60, on: 0, off: 5000, velocity: 64, hand: -1, finger: 0 }]

/** `ahead`: the notice goes out first, as after an edit; `off`: the hands are switched off after so many seconds */
async function run(script: Script, check: Check = 'passes', { ahead = false, off = Infinity } = {}) {
  vi.resetModules()
  const n = { scripts: 0, checks: 0, sessions: 0, requests: 0 }
  const win: { turnstile?: unknown } = {}
  const widgets = {
    render: (_el: unknown, o: { callback: (t: string) => void; 'error-callback': () => void }) => {
      const nth = ++n.checks
      if (check === 'passes' || (check === 'fails once' && nth > 1)) setTimeout(() => o.callback('passed'), 100)
      else if (check !== 'never answers') setTimeout(o['error-callback'], 100)
      return 'w' + nth
    },
    remove: () => {},
  }
  const element = () => ({ remove: () => {}, onload: () => {}, onerror: () => {} })
  vi.stubGlobal('window', win)
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  vi.stubGlobal('document', {
    createElement: element,
    body: { appendChild: <T>(el: T) => el },
    head: {
      appendChild: (el: ReturnType<typeof element> & { src?: string; rel?: string }) => {
        if (!el.src) return el // (the line opened ahead)
        n.scripts++
        const arrive = () => { win.turnstile = widgets; el.onload() }
        if (script === 'there') setTimeout(arrive, 100)
        if (script === 'after 20 s') setTimeout(arrive, 20_000)
        if (script === 'refused' || script === 'refused, line down') setTimeout(() => el.onerror(), 10)
        if (script === 'fails slowly') setTimeout(() => el.onerror(), 2000)
        if (script === 'empty') setTimeout(() => el.onload(), 10)
        return el
      },
    },
  })
  vi.stubGlobal('fetch', async (address: string) => {
    if (address === '/favicon.svg') {
      if (script === 'refused, line down') throw new TypeError('no line')
      return new Response(null)
    }
    if (address.endsWith('Token')) { n.sessions++; return Response.json({ accessToken: 't', ttl: '3600s' }) }
    n.requests++
    return Response.json({ error: { status: 'INVALID_ARGUMENT', details: [{ '@type': 'x/google.rpc.ErrorInfo', reason: 'SONG_TOO_LONG' }] } }, { status: 400 })
  })
  const { HandsKeeper } = await import('./hands/handsKeeper')
  const k = new HandsKeeper()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  const start = performance.now()
  let told: [number, string] | null = null
  k.subscribe(() => { if (k.state.state === 'error') told ??= [Math.round((performance.now() - start) / 1000), k.state.why + (k.state.of ? ' ' + k.state.of : '')] })
  if (ahead) {
    const { expectHands } = await import('./hands/session')
    expectHands(() => {}, () => true)
  }
  k.want(1, () => notes)
  if (off !== Infinity) setTimeout(() => k.want(1, null), off * 1000)
  await vi.advanceTimersByTimeAsync(3_600_000)
  vi.useRealTimers()
  // (the answer that ends it, `too_long`, says the check let it through)
  return { ...n, told }
}

beforeEach(() => { vi.stubEnv('VITE_HANDS_CHECK_KEY', 'key'); vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

// script, check; then scripts, checks, sessions, requests of hands in an hour, and after how many seconds the person is told what
it.each<[Script, Check, number, number, number, number, [number, string]]>([
  ['there', 'passes', 1, 1, 1, 1, [0, 'too_long']],
  ['never', 'passes', 2, 0, 0, 0, [30, 'check_script']],
  ['after 20 s', 'passes', 2, 1, 1, 1, [20, 'too_long']],
  ['refused', 'passes', 2, 0, 0, 0, [0, 'check_script blocked']],
  ['empty', 'passes', 2, 0, 0, 0, [0, 'check_script blocked']],
  ['fails slowly', 'passes', 2, 0, 0, 0, [4, 'check_script']],
  ['refused, line down', 'passes', 2, 0, 0, 0, [0, 'check_script']],
  ['there', 'fails once', 1, 2, 1, 1, [0, 'too_long']],
  ['there', 'fails', 1, 2, 0, 0, [0, 'check']],
  ['there', 'never answers', 1, 2, 0, 0, [60, 'check']],
])('script %s, check %s', async (script, check, scripts, checks, sessions, requests, told) => {
  expect(await run(script, check)).toEqual({ scripts, checks, sessions, requests, told })
})

it.each<[Script, Check, number, number, [number, string]]>([
  ['never', 'passes', 2, 0, [30, 'check_script']],
  ['there', 'never answers', 1, 2, [60, 'check']],
  ['refused', 'passes', 2, 0, [0, 'check_script blocked']],
])('what the notice ahead has tried, the request does not try again: script %s, check %s', async (script, check, scripts, checks, told) => {
  expect(await run(script, check, { ahead: true })).toMatchObject({ scripts, checks, told })
})

it('hands switched off while the script is waited for: it is not fetched again', async () => {
  expect(await run('never', 'passes', { off: 5 })).toMatchObject({ scripts: 1, checks: 0, sessions: 0, told: null })
})

it('a script that was refused is asked for anew when the person tries again', async () => {
  await run('refused')
  const { quietCheck } = await import('./turnstile')
  await expect(quietCheck('key', 'hands', () => {})).rejects.toMatchObject({ stage: 'script', blocked: true })
})
