import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { packHands } from '../hands/songHands'
import { madeUpHands, type Sent } from '../hands/testHands'
import { addNote, deleteNotes, moveNotes } from '../midi/edit'
import { parseMidi } from '../midi/parse'
import { END, smf, tempo, text, track, type Raw } from '../midi/smfFixture'
import { buildSpeedMap } from '../midi/speedMap'
import type { ParsedSong } from '../midi/types'

const saved = vi.hoisted(() => ({ blob: null as Blob | null }))
vi.mock('../usage', () => ({ track: vi.fn(), trackOnce: vi.fn(), markSettingsChanged: vi.fn(), markLivePlay: vi.fn() }))
vi.mock('../audio/engine', () => ({ audioEngine: { loadSong: vi.fn(), unloadSong: vi.fn(), updateSong: vi.fn(), currentSongTime: () => 0 } }))
vi.mock('./io', async (real) => ({ ...(await real<typeof import('./io')>()), showSaveAs: async (_: string, blob: Blob) => { saved.blob = blob; return null } }))

import { askedOf, keeper } from '../hands/serverHands'
import { useStore } from '../store'
import { openProjectFromFile, saveProjectAs } from './actions'

const asked: Sent[] = []
/** Hands.tsx is there: the hands of the song as it stands are wanted */
const show = async () => {
  const { song, songLoadId, settings } = useStore.getState()
  keeper.want(songLoadId, () => askedOf(song!, settings, buildSpeedMap(settings.midiSpeedAutomation)))
  await keeper.settled()
}
const reopen = () => openProjectFromFile(new File([saved.blob!], 'x.nfz'))

/** times that are on no step of a file, notes drawn in the app, one beyond the song's end */
function song(): ParsedSong {
  const notes = Array.from({ length: 120 }, (_, i) => ({ id: i, midi: 45 + ((i * 7) % 30), time: i * 0.31337, duration: 0.2513, velocity: 0.5 + (i % 9) / 20, track: i % 2 }))
  const s: ParsedSong = { name: 'x', duration: 38, notes, pedals: [], tracks: [{ name: 'a', hasNotes: true }, { name: 'b', hasNotes: true }] }
  return [3.01234, 20.4321, 39.12345].reduce((q, t) => addNote(q, 90, t, 0.5, 0.7, 0).song, s)
}

const SECRET = 'Words that are in the file'
/** a file from outside with tempos of its own and ticks far apart, and words in it */
async function opened(): Promise<ParsedSong> {
  const tempos = track(...Array.from({ length: 12 }, (_, i): Raw => [i ? 96 : 0, ...tempo(61 + ((i * 37) % 90))]), END)
  const part = (key: number) => track([0, ...text(3, SECRET)], ...Array.from({ length: 60 }, (_, i): Raw[] => [[i % 3, 0x90, key + ((i * 7) % 20), 1 + i], [9 + (i % 5), ...text(5, SECRET)], [1, 0x80, key + ((i * 7) % 20), 0]]).flat(), END)
  return parseMidi(smf(1, [tempos, part(45), part(70)], 24), 'x')
}
const edited = (s: ParsedSong) => moveNotes(deleteNotes(addNote(s, 90, 3.01234, 0.5, 0.7, 0).song, [5]), [3, 40, 41], 0.1234, 2)

beforeEach(async () => {
  asked.length = 0
  saved.blob = null
  vi.stubGlobal('__APP_VERSION__', 'x')
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as Sent
    asked.push(body)
    const n = body.notes.pitches.length
    return new Response((await packHands(madeUpHands(300 + asked.length, { hand: body.notes.pitches.map((m) => +(m >= 60)), finger: Array(n).fill(2) }))) as BodyInit)
  })
})

describe('a project saved with its hands', () => {
  it.each([
    ['as it is', {}],
    ['at a slow speed', { midiSpeedAutomation: [{ time: 0, value: 0.1 }] }],
    ['trimmed', { midiTrimStartSec: 5.4321, midiTrimEndSec: 30.1234 }],
    ['with two tracks taken as the hands', { handsSource: 'tracks' as const }],
  ])('opens with them, without a request: %s', async (_how, more) => {
    const { settings } = useStore.getState()
    useStore.getState().loadProject({ ...settings, midiSpeedAutomation: [], midiTrimStartSec: 0, midiTrimEndSec: null, handsSource: 'auto', ...more }, song(), null, 'x')
    await show()
    expect(asked).toHaveLength(1)
    const before = keeper.made!.hands
    await saveProjectAs()
    // another song in between
    useStore.getState().setSong({ ...song(), notes: song().notes.slice(0, 20) })
    await show()
    expect(asked).toHaveLength(2)
    expect((await reopen()).kind).toBe('ok')
    await show()
    expect(asked).toHaveLength(2)
    expect(keeper.state.state).toBe('ready')
    const now = keeper.madeFor(useStore.getState().songLoadId)!.hands
    expect(now).not.toBe(before)
    expect({ ...now, at: null }).toEqual({ ...before, at: null })
    expect(now.at).toEqual(before.at)
  })

  it.each([
    ['as it was opened', async () => opened()],
    ['edited', async () => edited(await opened())],
    ['by the app before it kept the file', async () => ({ ...edited(await opened()), source: undefined })],
  ])('a MIDI file from outside opens with them too, however often it is saved: %s', async (_how, make) => {
    const s = await make()
    useStore.getState().loadProject({ ...useStore.getState().settings, midiSpeedAutomation: [], midiTrimStartSec: 0, midiTrimEndSec: null, handsSource: 'auto' }, s, null, 'x')
    await show()
    expect(asked).toHaveLength(1)
    const before = keeper.made!.hands
    for (let i = 0; i < 2; i++) {
      await saveProjectAs()
      useStore.getState().setSong(null)
      keeper.want(-1, null)
      expect((await reopen()).kind).toBe('ok')
      await show()
      expect(useStore.getState().song!.source === undefined).toBe(s.source === undefined)
      expect(asked).toHaveLength(1)
      expect(keeper.madeFor(useStore.getState().songLoadId)!.hands.at).toEqual(before.at)
    }
  })

  it('a MIDI file from outside is asked for by its notes alone: nothing of the file goes out', async () => {
    const bodies: string[] = []
    const answer = fetch
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => { bodies.push(url + (init.body ?? '')); return answer(url, init) })
    useStore.getState().setSong(edited(await opened()))
    await show()
    useStore.getState().applySongEdit((q) => moveNotes(q, [7], 0.3, 0), 'move')
    await show()
    const sent = bodies.filter((b) => b.includes('pitches')).map((b) => JSON.parse(b.slice(b.indexOf('{'))))
    expect(sent).toHaveLength(2)
    for (const { notes, edit: _e, playbackOffsetMicros: _p, motionFormat: _m, ...rest } of sent) {
      expect(rest).toEqual({})
      expect(Object.keys(notes).sort()).toEqual(['endOffsetsMicros', 'fingers', 'hands', 'pins', 'pitches', 'startOffsetsMicros', 'velocities'])
      for (const column of Object.values(notes) as unknown[][]) {
        expect(column).toHaveLength(notes.pitches.length)
        expect(column.every((v) => typeof v === 'number')).toBe(true)
      }
    }
    for (const b of bodies) expect(b).not.toContain(SECRET)
  })

  it('is saved without them when they cannot be packed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    useStore.getState().setSong(song())
    await show()
    const real = CompressionStream
    vi.stubGlobal('CompressionStream', class { constructor() { throw new RangeError('no memory') } })
    await saveProjectAs()
    vi.stubGlobal('CompressionStream', real)
    expect(saved.blob).not.toBeNull()
    useStore.getState().setSong(null)
    expect((await reopen()).kind).toBe('ok')
    expect(useStore.getState().song!.notes).toHaveLength(song().notes.length)
  })
})

it('a project from before opens without its hands, and settings nobody knows any more are dropped', async () => {
  useStore.getState().setSong(song())
  await show()
  await saveProjectAs()
  const zip = unzipSync(new Uint8Array(await saved.blob!.arrayBuffer()))
  delete zip['assets/hands.bin']
  const { handsRef, ...manifest } = JSON.parse(strFromU8(zip['manifest.json']))
  expect(handsRef).toBe('hands.bin')
  manifest.settings = { ...manifest.settings, handsEnabled: true, handsBrightness: 1.5, handsLongGone: 3 }
  zip['manifest.json'] = strToU8(JSON.stringify(manifest))
  saved.blob = new Blob([zipSync(zip) as BlobPart])
  useStore.getState().setSong({ ...song(), notes: song().notes.slice(0, 20) }) // (another song in between)
  await show()
  asked.length = 0
  expect((await reopen()).kind).toBe('ok')
  const { settings } = useStore.getState()
  expect(settings).toMatchObject({ handsEnabled: true, handsBrightness: 1.5 })
  expect(settings).not.toHaveProperty('handsLongGone')
  await show()
  expect(asked).toHaveLength(1)
})
