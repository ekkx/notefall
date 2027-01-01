import type { RootState } from '@react-three/fiber'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resetActiveClock, setActiveClock } from '../audio/clock'
import { rehearsal } from '../hands/warmHands'
import { setExporting } from './previewQuality'
import { aside, hands, isMade, makeWall, needsMaking, wallIn, wallLacks, wallSettled } from './wallMade'

/** Each making under way: how it ends is said by the test. */
let runs: { alive: () => boolean; end: (why: string | null) => void; ways: ((frame: () => void) => void)[] }[] = []
vi.mock('./unseenFrames', () => ({
  drawAhead: (_: unknown, alive: () => boolean, ways: (typeof runs)[0]['ways']) => new Promise<string | null>((end) => runs.push({ alive, end, ways })),
}))
vi.mock('../audio/engine', () => ({ audioEngine: { currentSongTime: () => 0 } }))
const state = { gl: { getContext: () => ({ isContextLost: () => false }) } } as unknown as RootState
vi.mock('./exportBridge', () => ({ getR3FState: () => state }))
const get = () => state
const turn = () => new Promise((go) => setTimeout(go))

let off: (() => void)[] = []
const part = (is: Parameters<typeof needsMaking>[1] = 'hand') => {
  const p = {}
  off.push(needsMaking(p, is))
  return p
}
beforeEach(() => {
  runs = []
  hands.made = true
})
afterEach(() => {
  off.forEach((f) => f())
  off = []
  setExporting(false)
  resetActiveClock()
  vi.restoreAllMocks()
})

it('nothing of it is drawn before it is made, but in the frame that nobody sees; then it comes in softly', async () => {
  let wall = 5
  setActiveClock({ now: () => wall })
  const keys = part('edge')
  const made = makeWall(get, () => true)
  expect([isMade(keys), wallIn()]).toEqual([false, 0])
  let there: unknown[] = []
  runs[0].ways[0](() => (there = [aside.on, isMade(keys), wallIn()]))
  expect(there).toEqual([true, true, 1])
  expect([aside.on, isMade(keys), wallIn()]).toEqual([false, false, 0])
  runs[0].end(null)
  await made
  expect([isMade(keys), wallIn(), wallLacks()]).toEqual([true, 0, false])
  wall += 0.25
  expect(wallIn()).toBeCloseTo(0.5)
  // (an export's clock is another one: there it is whole at once)
  setActiveClock({ now: () => 0 })
  expect(wallIn()).toBe(1)
})

it('the edge is made with the notes lying, and all that only raised notes need stays out of it until they are', async () => {
  const pose = (run: number) => {
    let deg = -1
    runs[run].ways[0](() => (deg = aside.deg))
    return deg
  }
  part('edge')
  let made = makeWall(get, () => true)
  expect(pose(0)).toBe(0)
  runs[0].end(null)
  await made
  const light = part('raised'), mirror = part('mirror')
  expect([wallIn('raised'), wallLacks()]).toEqual([0, true])
  made = makeWall(get, () => true)
  expect(pose(1)).toBe(90)
  runs[1].end(null)
  await made
  setActiveClock({ now: () => 0 })
  expect([wallIn('edge'), wallIn('raised'), isMade(light), isMade(mirror)]).toEqual([1, 1, true, true])
})

it('what came meanwhile, and what was stopped, is made the next time', async () => {
  const keys = part('edge')
  let alive = true
  const first = makeWall(get, () => alive)
  const hand = part()
  alive = false
  runs[0].end(null)
  await first
  expect([isMade(keys), wallLacks()]).toEqual([false, true])
  const second = makeWall(get, () => true), third = makeWall(get, () => true)
  runs[1].end(null)
  await Promise.all([second, third])
  expect([isMade(keys), isMade(hand), runs.length]).toEqual([true, true, 2])
})

it('the wall does not wait for the hands; what goes over them is made once they can be drawn', async () => {
  hands.made = false
  const keys = part('edge'), hand = part(), made = makeWall(get, () => true)
  let shown: unknown
  runs[0].ways[0](() => (shown = rehearsal.of))
  runs[0].end(null)
  await made
  expect([isMade(keys), isMade(hand), wallLacks(), shown, runs[0].ways.length]).toEqual([true, false, false, null, 1])
  hands.made = true
  expect(wallLacks()).toBe(true)
  const rest = makeWall(get, () => true)
  runs[1].ways[0](() => (shown = rehearsal.of))
  runs[1].end(null)
  await rest
  expect([isMade(hand), shown]).toEqual([true, 'plain'])
})

it('what the driver cannot make stays away, and nobody asks again', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const keys = part('edge'), made = makeWall(get, () => true)
  runs[0].end('keys: why')
  await made
  expect([isMade(keys), wallIn(), wallLacks(), warn.mock.calls.length]).toEqual([false, 0, false, 1])
})

it('an export waits for it, whoever has it made, and not when nothing is lacking', async () => {
  await wallSettled()
  part('edge')
  void makeWall(get, () => true)
  const done = vi.fn()
  void wallSettled().then(done)
  await turn()
  expect(done).not.toHaveBeenCalled()
  runs[0].end(null)
  await turn()
  expect([done.mock.calls.length, runs.length]).toEqual([1, 1])
})

it('a new canvas begins without it, also when the old one leaves later', async () => {
  part('edge')
  const made = makeWall(get, () => true)
  runs[0].end(null)
  await made
  part('edge')
  expect(wallIn()).toBe(0)
  off.shift()!()
  expect([wallIn(), wallLacks()]).toEqual([0, true])
})
