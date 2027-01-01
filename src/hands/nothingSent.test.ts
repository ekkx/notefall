// While the hands are off nothing leaves the browser for them: no notes, no check, no notice, not even a line to the server. The switch is the only door: one
// test a way in, and each looks again with the hands on, or it would prove nothing.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ParsedSong } from '../midi/types'

/** everything that went out, or began to */
const left = vi.hoisted(() => [] as string[])
vi.mock('../usage', () => ({ track: vi.fn(), trackOnce: vi.fn(), markSettingsChanged: vi.fn(), markLivePlay: vi.fn() }))
vi.mock('../audio/engine', () => ({ audioEngine: { isReady: () => true, loadSong: vi.fn(), unloadSong: vi.fn(), updateSong: vi.fn(), stop: vi.fn(), dropPendingStart: vi.fn(), currentSongTime: () => 0 } }))
vi.mock('../audio/click', () => ({ scheduleCountIn: () => ({ cancel: () => {} }) }))
vi.mock('../transcribe/client', () => ({ transcribeAudio: async () => song() }))
vi.mock('../turnstile', () => ({ quietCheck: async () => { left.push('check'); return 'passed' } }))
vi.mock('../api', async (real) => ({ ...(await real<typeof import('../api')>()), openApiLine: () => { left.push('line') } }))

import { toggleRecord } from '../audio/recordControl'
import { buildSpeedMap } from '../midi/speedMap'
import { convertToMidi } from '../projects/actions'
import { defaultSettings, useStore } from '../store'
import { getHandsStatus } from './handsStatus'
import { columnsOf } from './askedNotes'
import { askedOf, handsForFile, handsFromFile, keeper } from './serverHands'
import { setHandsEnabled } from './setHandsEnabled'
import { sessionToken } from './session'
import { packHands } from './songHands'
import { StoredHands } from './storedHands'
import { fromBefore, madeUpHands, madeUpShelf, refusedWith, type Sent } from './testHands'

/** what the server has from before for whatever is looked for; null = nothing */
let found: Uint8Array | null = null
let nth = 0
/** a song not seen before */
function song(): ParsedSong {
  nth++
  return { name: 'x', duration: 60, pedals: [], tracks: [], notes: Array.from({ length: 60 }, (_, i) => ({ id: i, midi: 48 + (i % 24), time: i + nth / 50, duration: 0.5, velocity: 0.5, track: 0 })) }
}
/** as Hands.tsx: the hands are wanted while they are on */
const show = async () => {
  const { song, songLoadId, settings } = useStore.getState()
  keeper.want(songLoadId, song && settings.handsEnabled ? () => askedOf(song, settings, buildSpeedMap(settings.midiSpeedAutomation)) : null)
  await keeper.settled()
  await new Promise((ok) => setTimeout(ok, 20))
}
const load = (handsEnabled: boolean) => useStore.getState().loadProject({ ...defaultSettings, handsEnabled }, song(), null, 'x')

beforeEach(() => {
  vi.stubEnv('VITE_HANDS_CHECK_KEY', 'key')
  // (a day later each time: what one test asked for is forgotten in the next)
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ++nth * 86_400_000 })
  vi.stubGlobal('fetch', async (address: string, init: RequestInit) => {
    left.push(address.replace(/[0-9a-f]{32}$/, '…'))
    if (init.method !== 'POST') return found ? new Response(found as BodyInit) : refusedWith('HAND_MOTION_NOT_FOUND')
    if (address.endsWith('Token')) return Response.json({ accessToken: 't', ttl: '3600s' })
    const { notes } = JSON.parse(init.body as string) as Sent
    return new Response((await packHands(madeUpHands(3600, { hand: notes.pitches.map((m) => +(m >= 60)), finger: notes.pitches.map(() => 2) }))) as BodyInit)
  })
  left.length = 0
  found = null
})
afterEach(() => { useStore.getState().setSong(null); keeper.want(-1, null); vi.useRealTimers() })

/** nothing has gone out; the switch, and everything does */
async function onlyWithTheSwitch() {
  expect(left).toEqual([])
  setHandsEnabled(true)
  await show()
  expect([...left].sort()).toEqual(['/v1/handMotions/…', '/v1:computeHandMotion', '/v1:generateAccessToken', 'check', 'line'])
  expect(left.at(-1)).toBe('/v1:computeHandMotion')
  expect(getHandsStatus().state).toBe('ready')
}

it('a song or project that opens', async () => {
  load(false)
  await show()
  await onlyWithTheSwitch()
})
it('an edit, a speed, another pitch', async () => {
  load(false)
  await show()
  useStore.setState(({ song: s, settings }) => ({ song: { ...s!, notes: s!.notes.slice(1) }, settings: { ...settings, transpose: 1, midiSpeedAutomation: [{ time: 0, value: 1.2 }] } }))
  await show()
  await onlyWithTheSwitch()
})
it('hands switched off while they are on their way', async () => {
  load(true)
  const on = show()
  setHandsEnabled(false)
  await Promise.all([on, show()])
  left.length = 0
  useStore.setState(({ song: s }) => ({ song: { ...s!, notes: s!.notes.slice(1) } }))
  await show()
  expect(left).toEqual([])
})
it('a song that somebody has opened before: its hands come, and its notes stay here', async () => {
  load(false)
  const { song: s, settings } = useStore.getState()
  const notes = columnsOf(askedOf(s!, settings, buildSpeedMap(settings.midiSpeedAutomation)))
  found = await fromBefore(madeUpHands(3600, { hand: notes.midi.map(() => 1), finger: notes.midi.map(() => 2) }), notes)
  await show()
  expect(left).toEqual([])
  setHandsEnabled(true)
  await show()
  expect(getHandsStatus().state).toBe('ready')
  expect([...left].sort()).toEqual(['/v1/handMotions/…', '/v1:generateAccessToken', 'check', 'line'])
})
it('hands that nobody looks at any more when it is time to begin', async () => {
  await expect(sessionToken(() => { throw new Error('switched off') })).rejects.toThrow('switched off')
  expect(left).toEqual([])
})
it('a song opened with the hands on has them at once', async () => {
  load(true)
  await show()
  expect(left.at(-1)).toBe('/v1:computeHandMotion')
  expect(getHandsStatus().state).toBe('ready')
})
it('a project with its hands plays them without a request, on or off; the first edit that needs new ones asks', async () => {
  load(true)
  await show()
  const file = await handsForFile(useStore.getState().songLoadId)
  left.length = 0
  const { song: same, settings } = useStore.getState()
  useStore.getState().loadProject(settings, same!, null, 'y')
  handsFromFile(file)
  await show()
  expect([left, getHandsStatus().state, keeper.holes]).toEqual([[], 'ready', []])
  useStore.setState(({ song: s }) => ({ song: { ...s!, notes: s!.notes.map((n) => (n.id === 30 ? { ...n, midi: n.midi + 1 } : n)) } }))
  await show()
  expect(left.at(-1)).toBe('/v1:computeHandMotion')
})
it('a song whose hands are still in this browser plays with them, and nothing goes out', async () => {
  const shelf = madeUpShelf()
  keeper.stored = new StoredHands(shelf)
  load(true)
  await show()
  await vi.waitFor(() => expect(shelf.all.size).toBe(1))
  const { song: same, settings } = useStore.getState()
  load(false) // (another one in between)
  await show()
  left.length = 0
  useStore.getState().loadProject(settings, { ...same!, name: 'y' }, null, 'y')
  await show()
  expect([left, getHandsStatus().state]).toEqual([[], 'ready'])
  keeper.stored = null
})
it('a take', async () => {
  load(false)
  await show()
  await toggleRecord()
  await new Promise((ok) => setTimeout(ok, 20))
  expect(left).toEqual([])
  await toggleRecord() // (called off)
  setHandsEnabled(true)
  left.length = 0
  await toggleRecord()
  await vi.waitFor(() => expect(left).toEqual(['line', 'check', '/v1:generateAccessToken']))
  await toggleRecord()
})
it('a conversion', async () => {
  useStore.getState().loadProject({ ...defaultSettings, handsEnabled: false }, { ...song(), notes: [] }, null, 'x')
  const convert = () => { useStore.setState({ dirty: false }); return convertToMidi(new File(['x'], 'x.wav', { type: 'audio/wav' }), 'audio') }
  await convert()
  await new Promise((ok) => setTimeout(ok, 20))
  expect(left).toEqual([])
  setHandsEnabled(true)
  await convert()
  await vi.waitFor(() => expect(left).toEqual(['line', 'check', '/v1:generateAccessToken']))
})
