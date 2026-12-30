import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NoteEvent, ParsedSong } from '../midi/types'
import { packHands, ROWS, type SongHands } from './songHands'
import { fromBefore, madeUpHands, refusedWith, type Sent } from './testHands'
import type { HandPose } from './types'

const track = vi.hoisted(() => vi.fn())
vi.mock('../usage', () => ({ track, markSettingsChanged: vi.fn() }))
vi.mock('../audio/engine', () => ({ audioEngine: { currentSongTime: () => 0 } }))

import { buildSpeedMap } from '../midi/speedMap'
import { columnsOf } from './askedNotes'
import { useStore } from '../store'
import { effectiveHand, useAutoHands } from './effectiveHands'
import { handsSettled } from './handsStatus'
import { handsWanted } from './loadedUsage'
import { askedOf, colorByMade, keeper, posesAt } from './serverHands'

/** what was asked for; `held` = the answers wait until they are let go */
let asked: { body: Sent; go: () => void }[] = []
let held = false
/** the reason every request is refused with */
let refuse: string | null = null
/** seconds of the answer before the clock of the notes begins */
let lead = 0
/** what the answers say besides */
let says: Partial<SongHands> = {}
let opened = 0
/** a song not opened before */
const open = () => {
  opened++
  const notes = Array.from({ length: 100 }, (_, i): NoteEvent => ({ id: i, midi: 48 + (i % 24), time: i / 4 + opened / 50, duration: 0.2, velocity: 0.5, track: 0 }))
  const song: ParsedSong = { name: 'x', duration: 100, notes, pedals: [], tracks: [] }
  useStore.getState().setSong(song)
}
/** as Hands.tsx does while the hands show */
const show = () => {
  const { song, songLoadId, settings } = useStore.getState()
  keeper.want(songLoadId, song && (() => askedOf(song, settings, buildSpeedMap(settings.midiSpeedAutomation))))
}
const edit = (f: (n: NoteEvent) => NoteEvent) => useStore.setState(({ song }) => ({ song: { ...song!, notes: song!.notes.map(f) } }))

beforeEach(async () => {
  asked = []
  held = false
  refuse = null
  lead = 0
  says = {}
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as Sent
    await new Promise<void>((go) => { asked.push({ body, go }); if (!held) go() })
    if (refuse) return refusedWith(refuse)
    const made = madeUpHands(1600, { start: Math.round(-lead * 10_000), shown: [[[0, 1600]], [[0, 1600]]], hand: body.notes.pitches.map((m) => +(m >= 60)), finger: body.notes.pitches.map(() => 2), ...says })
    return new Response((await packHands(made)) as BodyInit)
  })
})

describe('the hands drawn', () => {
  it('are those of the loaded song: none without one, the same again when it comes back', async () => {
    open()
    show()
    await keeper.settled()
    expect(posesAt(5)).toMatchObject({ playing: true, L: {}, R: {} })
    const { song } = useStore.getState()
    useStore.getState().setSong(null) // a take is being recorded
    show()
    expect(posesAt(5)).toEqual({ playing: false, L: null, R: null })
    useStore.getState().setSong(song) // .. and was called off
    show()
    expect(posesAt(5)).toMatchObject({ playing: true, L: {}, R: {} })
    await keeper.settled()
    expect(asked).toHaveLength(1)
  })
})

it('are counted as there when a frame draws them, not when their numbers arrive', async () => {
  const counted = () => track.mock.calls.filter(([name]) => name === 'hands_loaded').map(([, p]) => p.outcome)
  open()
  handsWanted()
  track.mockClear()
  show()
  await keeper.settled()
  expect(counted()).toEqual([])
  posesAt(5)
  posesAt(5.1)
  expect(counted()).toEqual(['ok'])
})

describe('the hands of the notes, by the hands made for the song', () => {
  const byId = (id: number) => { const { song } = useStore.getState(); return effectiveHand(song!, song!.notes.find((n) => n.id === id)!, 'auto', useAutoHands.getState()) }
  const add = (id: number) => useStore.setState(({ song }) => ({ song: { ...song!, notes: [...song!.notes, { ...song!.notes[50], id, time: 90 + id / 100 }] } }))

  it('are there as soon as the hands are, and for notes added since', async () => {
    useAutoHands.setState({ tracks: null, hands: null, made: false })
    open()
    show()
    await keeper.settled()
    expect(useAutoHands.getState().made).toBe(true)
    expect([0, 11, 12, 23].map(byId)).toEqual(['L', 'L', 'R', 'R'])
    keeper.want(useStore.getState().songLoadId, null)
    add(500)
    colorByMade()
    expect(byId(500)).toBeDefined()
    expect(useAutoHands.getState().made).toBe(true)
  })

  it('are left to the plan once most of the notes are elsewhere', async () => {
    open()
    show()
    await keeper.settled()
    keeper.want(useStore.getState().songLoadId, null) // (hidden: no new hands will come)
    useStore.setState(({ settings }) => ({ settings: { ...settings, transpose: 2 } }))
    add(501)
    colorByMade()
    expect(useAutoHands.getState().made).toBe(false)
    useStore.setState(({ settings }) => ({ settings: { ...settings, transpose: 0 } }))
  })
})

describe('hands that could not be made', () => {
  it('are missing round every edited place; the ones there were dissolve where they are, playing on, and come back so', async () => {
    open()
    show()
    await keeper.settled()
    const on = (id: number) => useStore.getState().song!.notes[id].time
    const before = [0.9, 0.4].map((d) => posesAt(on(20) - 1 - d))
    refuse = 'NOTES_TOO_DENSE'
    edit((n) => ([20, 72].includes(n.id) ? { ...n, finger: 4 } : n))
    show()
    await keeper.settled()
    expect(keeper.state).toMatchObject({ state: 'error', why: 'too_dense' })
    for (const id of [20, 72]) expect(posesAt(on(id))).toMatchObject({ L: null, R: null })
    for (const t of [1, (on(20) + on(72)) / 2, on(72) + 3]) expect(posesAt(t)).toMatchObject({ L: { there: 1 }, R: { there: 1 } })
    // before the place: still whole, then half there, and nowhere else than without the hole
    expect(posesAt(on(20) - 1.9)).toEqual(before[0])
    const half = (p: HandPose | null) => ({ ...p, there: expect.closeTo(0.5, 1) })
    expect(posesAt(on(20) - 1.4)).toEqual({ ...before[1], L: half(before[1].L), R: half(before[1].R) })
    // no step on either side
    for (const edge of [on(20) - 1, on(20) + 0.2 + 1]) for (const d of [-0.004, 0.004]) expect(posesAt(edge + d).L?.there ?? 0).toBeLessThan(0.001)
  })
})

it('appear and vanish by time, each hand on its own', async () => {
  says = { fade: 24, shown: [[[0, 1600]], [[60, 660], [900, 1600]]] }
  open()
  show()
  await keeper.settled()
  const at = (frame: number) => { const { L, R } = posesAt(frame / 60); return [L?.there ?? null, R?.there ?? null].map((v) => v && +v.toFixed(3)) }
  expect([0, 12, 24, 60, 72, 84, 300, 635, 647, 659, 700, 912, 924].map((f) => [f, ...at(f)])).toEqual([
    [0, null, null], [12, 0.5, null], [24, 1, null], [60, 1, null], [72, 1, 0.5], [84, 1, 1], [300, 1, 1], [635, 1, 1], [647, 1, 0.5], [659, 1, null], [700, 1, null], [912, 1, 0.5], [924, 1, 1],
  ])
})

describe('the seconds before the first strike', () => {
  it('belong to the answer, however long they are: from the start of the clip and before it the hands are on their way', async () => {
    lead = 3.6
    open()
    show()
    await keeper.settled()
    const { hands } = keeper.madeFor(useStore.getState().songLoadId)!
    const wristAt = (t: number) => { const p = posesAt(t).R; return p && Math.round(p.wrist[0] * 1000) }
    const inAnswer = (t: number) => Math.round(hands.at[1][Math.round((t - hands.start / 10_000) * 60) * ROWS])
    for (const t of [0, -2, -3.5, 4]) expect([t, wristAt(t)]).toEqual([t, inAnswer(t)])
    // a jump to before all of it: hands of the song, but none there
    expect(posesAt(-3.7)).toMatchObject({ L: null, R: null, playing: true })
    // the playhead stood before the notes: nothing is said of it
    expect(asked[0].body.playbackOffsetMicros).toBeUndefined()
  })

  it('stay with the hands when a part is laid in', async () => {
    lead = 3.6
    open()
    show()
    await keeper.settled()
    const { start, total } = keeper.madeFor(useStore.getState().songLoadId)!.hands
    const early = posesAt(-1)
    edit((n) => (n.id === 40 ? { ...n, finger: 4 } : n))
    show()
    await keeper.settled()
    expect(asked[1].body.edit).toBeDefined()
    expect(keeper.madeFor(useStore.getState().songLoadId)!.hands).toMatchObject({ start, total })
    expect(posesAt(-1)).toEqual(early)
  })
})

describe('an export', () => {
  it('waits for hands made before as for any others, and they are the ones it gets', async () => {
    open()
    const { song, settings } = useStore.getState()
    const notes = columnsOf(askedOf(song!, settings, buildSpeedMap(settings.midiSpeedAutomation)))
    let come = (_: Response) => {}
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => { expect(init.method).toBeUndefined(); return new Promise<Response>((ok) => { come = ok }) })
    show()
    const ready = vi.fn()
    void handsSettled().then(ready)
    await new Promise((ok) => setTimeout(ok, 50))
    expect(ready).not.toHaveBeenCalled()
    come(new Response((await fromBefore(madeUpHands(1500, { hand: notes.midi.map(() => 1), finger: notes.midi.map(() => 3) }), notes)) as BodyInit))
    await vi.waitFor(() => expect(ready).toHaveBeenCalled())
    expect([keeper.state.state, keeper.made!.hands.total]).toEqual(['ready', 1500])
  })
  it('waits also for the edit made while the song was still on its way', async () => {
    open()
    held = true
    show()
    edit((n) => (n.id === 50 ? { ...n, finger: 4 } : n))
    show()
    const ready = vi.fn()
    void handsSettled().then(ready)
    await new Promise((ok) => setTimeout(ok, 700)) // (the edit has gone quiet)
    asked[0].go()
    await vi.waitFor(() => expect(asked).toHaveLength(2))
    await new Promise((ok) => setTimeout(ok, 50))
    expect(asked[1].body.edit).toBeDefined()
    expect(ready).not.toHaveBeenCalled()
    asked[1].go()
    await vi.waitFor(() => expect(ready).toHaveBeenCalled())
    expect(keeper.state.state).toBe('ready')
  })
})
