import { beforeEach, describe, expect, it, vi } from 'vitest'
import { prepareUserAudio, useUserAudio } from './userAudio'

const store = vi.hoisted(() => ({ settings: { userAudioVolume: 1 }, updateSettings: vi.fn(), markDirty: vi.fn() }))
vi.mock('../store', () => ({ useStore: { getState: () => store } }))

// Each decode waits until the test lets it through.
let decodes: ((ok: boolean) => void)[] = []
class Context {
  decodeAudioData() {
    return new Promise((resolve, reject) =>
      decodes.push((ok) =>
        ok
          ? resolve({ sampleRate: 1000, length: 10, numberOfChannels: 1, duration: 0.01, getChannelData: () => new Float32Array(10) })
          : reject(new Error('refused')),
      ),
    )
  }
}
vi.stubGlobal('window', { AudioContext: Context })

const file = (name: string) => new File([new Uint8Array(4)], name, { type: 'audio/wav' })
const decoding = (n: number) => vi.waitFor(() => expect(decodes.length).toBe(n))

describe('an overtaken audio load', () => {
  beforeEach(() => {
    decodes = []
    useUserAudio.getState().clearFromLoad()
    vi.clearAllMocks()
  })

  it('writes nothing after another project was opened', async () => {
    const load = useUserAudio.getState().setFromFile(file('a.wav'))
    await decoding(1)
    useUserAudio.getState().clearFromLoad()
    decodes[0](true)
    await load
    expect(useUserAudio.getState()).toMatchObject({ fileName: null, buffer: null, loading: false })
    expect(store.markDirty).not.toHaveBeenCalled()
    expect(store.updateSettings).not.toHaveBeenCalled()
  })

  it('leaves the newer file in place', async () => {
    const first = useUserAudio.getState().setFromFile(file('a.wav'))
    await decoding(1)
    const second = useUserAudio.getState().setFromFile(file('b.wav'))
    await decoding(2)
    decodes[1](true)
    await second
    decodes[0](false)
    await first
    expect(useUserAudio.getState()).toMatchObject({ fileName: 'b.wav', error: null })
  })

  it('reads a file without touching the session until it is set', async () => {
    const reading = prepareUserAudio(file('c.wav'))
    await decoding(1)
    decodes[0](true)
    const prepared = await reading
    expect(useUserAudio.getState()).toMatchObject({ fileName: null, loading: false })
    useUserAudio.getState().setPrepared(prepared)
    expect(useUserAudio.getState().fileName).toBe('c.wav')
  })

  it('starts a new file whole at 0, but not a project load', async () => {
    const whole = { userAudioOffsetSec: 0, userAudioTrimStartSec: 0, userAudioTrimEndSec: null }
    const added = useUserAudio.getState().setFromFile(file('d.wav'))
    await decoding(1)
    decodes[0](true)
    await added
    expect(store.updateSettings).toHaveBeenCalledWith(expect.objectContaining(whole))
    vi.clearAllMocks()
    const loaded = useUserAudio.getState().setFromBytes(new ArrayBuffer(4), 'audio/wav', 'e.wav')
    await decoding(2)
    decodes[1](true)
    await loaded
    expect(store.updateSettings).not.toHaveBeenCalled()
  })
})
