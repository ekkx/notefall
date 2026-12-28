import { beforeEach, describe, expect, it, vi } from 'vitest'
import { serializeMidi } from '../midi/serialize'
import type { ParsedSong } from '../midi/types'
import { useStore } from '../store'
import { openProject } from './actions'
import { openDroppedFile } from './dropFile'

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(async (_o: { message: string }) => true),
  track: vi.fn(),
  picked: null as null | { file: File; ref: { name: string; handle: null } },
}))
vi.mock('../ui/confirm', () => ({ showConfirm: mocks.confirm, showAlert: vi.fn() }))
vi.mock('../usage', () => ({ track: mocks.track, trackOnce: vi.fn(), markSettingsChanged: vi.fn(), markLivePlay: vi.fn() }))
vi.mock('../audio/engine', () => ({ audioEngine: { loadSong: vi.fn(), unloadSong: vi.fn(), updateSong: vi.fn() } }))
vi.mock('./io', async (real) => ({ ...(await real<typeof import('./io')>()), showOpen: async () => mocks.picked }))

const song = (name: string): ParsedSong => ({
  name,
  duration: 1,
  notes: [{ id: 0, midi: 60, time: 0, duration: 1, velocity: 0.5, track: 0 }],
  pedals: [],
  tracks: [{ name: 'Piano', hasNotes: true }],
})
const midi = () => new File([serializeMidi(song('x'))], 'Other piece.mid')
const drop = () => openDroppedFile('Other piece.mid', async () => midi(), null)
const fromMenu = () => {
  mocks.picked = { file: midi(), ref: { name: 'Other piece.mid', handle: null } }
  return openProject()
}
const session = () => {
  const s = useStore.getState()
  return { song: s.song?.name, projectName: s.projectName, file: s.currentFile?.name ?? null, dirty: s.dirty }
}

/** A demo (no file) or a project (with one), as `loadProject` leaves it. */
const open = (name: string, file: string | null) =>
  useStore.getState().loadProject(useStore.getState().settings, song(name), file ? { name: file, handle: null } : null, name)

beforeEach(() => {
  mocks.confirm.mockClear()
  mocks.confirm.mockResolvedValue(true)
  mocks.track.mockClear()
})

describe('a MIDI dropped on the window', () => {
  it('asks over unsaved work, in the words of File > Open, and keeps everything on Cancel', async () => {
    open('My piece', 'My piece.nfz')
    useStore.getState().markDirty()
    mocks.confirm.mockResolvedValue(false)
    await fromMenu()
    const asked = mocks.confirm.mock.calls[0][0]
    mocks.confirm.mockClear()
    const before = useStore.getState()
    expect(await drop()).toBeNull()
    expect(mocks.confirm).toHaveBeenCalledWith(asked)
    expect(useStore.getState().song).toBe(before.song)
    expect(session()).toEqual({ song: 'My piece', projectName: 'My piece', file: 'My piece.nfz', dirty: true })
    expect(mocks.track).not.toHaveBeenCalled()
  })

  it('does not ask when nothing would be lost', async () => {
    open('A demo', null)
    await drop()
    expect(mocks.confirm).not.toHaveBeenCalled()
  })

  it.each([
    ['a demo', () => open('A demo', null)],
    ['a changed demo', () => (open('A demo', null), useStore.getState().markDirty())],
    ['a project', () => open('My piece', 'My piece.nfz')],
    ['an empty app', () => (useStore.getState().setSong(null), useStore.setState({ projectName: '', currentFile: null }))],
  ])('leaves %s as File > Open does', async (_, before) => {
    before()
    await fromMenu()
    const menu = session()
    before()
    await drop()
    expect(session()).toEqual(menu)
  })

  it('takes the title of the file over a demo', async () => {
    open('A demo', null)
    await drop()
    expect(session().projectName).toBe('Other piece')
  })

  it('leaves a project file unsaved, which still holds the old song, however the MIDI came in', async () => {
    for (const load of [drop, fromMenu]) {
      open('My piece', 'My piece.nfz')
      await load()
      expect(session()).toMatchObject({ projectName: 'My piece', file: 'My piece.nfz', dirty: true })
    }
  })

  it('is counted once, as a drop', async () => {
    open('A demo', null)
    await drop()
    expect(mocks.track.mock.calls.filter((c) => c[0] === 'song_opened').map((c) => c[1].source)).toEqual(['drop'])
  })

  it('says so when the file cannot be read', async () => {
    const failure = await openDroppedFile('bad.mid', async () => new File(['no'], 'bad.mid'), null)
    expect(failure?.title).toBeTruthy()
  })
})
