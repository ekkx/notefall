import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('../usage', () => ({ track: vi.fn(), trackOnce: vi.fn(), markSettingsChanged: vi.fn() }))
vi.mock('../hands/handsSoon', () => ({ handsSoon: () => {} }))
vi.mock('./smoothRelease', () => ({}))
vi.mock('./startContext', () => ({ startAudioContext: () => {} }))
vi.mock('./click', () => ({ scheduleCountIn: () => ({ cancel: () => {} }) }))

import { useStore } from '../store'
import { audioEngine } from './engine'
import { pauseSong, playSong } from './playback'
import { toggleRecord } from './recordControl'

const song = { name: 'one', duration: 4, notes: [], pedals: [], tracks: [] }
const now = () => useStore.getState()
const state = () => [audioEngine.isPlaying(), now().transport]

// The samples arrive when the test says so: until then every start of playback waits.
let arrive: () => void
beforeEach(() => {
  const samples = new Promise<void>((done) => (arrive = done))
  vi.spyOn(audioEngine, 'init').mockImplementation(() => samples)
  vi.spyOn(audioEngine, 'isReady').mockReturnValue(false)
  now().setSong(song)
  now().setLoadStatus({ state: 'idle' })
  now().setTransport('stopped')
  now().setCountInEnabled(false)
  audioEngine.loadSong(song)
})

it('Play that waited for the samples starts when they are there', async () => {
  const play = playSong()
  arrive()
  await play
  expect(state()).toEqual([true, 'playing'])
  pauseSong()
})

it('an export takes it back, while it runs and after it', async () => {
  const play = playSong()
  audioEngine.beginExportPlayback()
  const startExport = vi.spyOn(audioEngine, 'play')
  arrive()
  await play
  expect([startExport.mock.calls.length, now().transport]).toEqual([0, 'stopped'])
  audioEngine.endExportPlayback()
  expect(state()).toEqual([false, 'stopped'])
  startExport.mockRestore()
})

it('a take takes it back', async () => {
  const started = vi.fn()
  const off = useStore.subscribe((s) => void (s.transport === 'playing' && started()))
  const play = playSong()
  const take = toggleRecord()
  arrive()
  await Promise.all([play, take])
  off()
  expect([started.mock.calls.length, ...state()]).toEqual([0, false, 'stopped'])
  await toggleRecord()
})

it('another song takes it back', async () => {
  const play = playSong()
  const other = { ...song, name: 'two' }
  now().setSong(other)
  audioEngine.loadSong(other)
  arrive()
  await play
  expect(state()).toEqual([false, 'stopped'])
})

it('so does a pause, as when the hand video setup opens', async () => {
  const play = playSong()
  pauseSong()
  arrive()
  await play
  expect(state()).toEqual([false, 'paused'])
})
