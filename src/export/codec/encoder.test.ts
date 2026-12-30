import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UserError } from '../errors'
import { encoderSetting, h264Settings, workingVideoConfig } from './encoderChoice'
import { watchEncoder } from './encoderWatch'

/** How an encoder behaves with a config: ms from a frame's turn to its output, and how many frames it holds before it gives the first back. */
type Behaviour = { ms: number; holds?: number; givesAtMost?: number; drops?: boolean; fails?: boolean; supported?: boolean }
let behaviour: (c: VideoEncoderConfig) => Behaviour = () => ({ ms: 1 })
let made: FakeEncoder[] = []

/** Like Safari's: only `busy` frames are handed to the encoder at a time, the rest and the flush wait in the queue. */
class FakeEncoder {
  static busy = 4
  static isConfigSupported = async (c: VideoEncoderConfig) => ({ supported: behaviour(c).supported !== false })
  encodeQueueSize = 0
  state = 'unconfigured'
  config!: VideoEncoderConfig
  private inside = 0
  private seen = 0
  private given = 0
  private flushes: (() => void)[] = []
  constructor(private init: { output: (c: unknown) => void; error: (e: Error) => void }) {
    made.push(this)
  }
  configure(c: VideoEncoderConfig) {
    this.config = c
    this.state = 'configured'
    if (behaviour(c).fails) setTimeout(() => this.init.error(new Error('no')), 5)
  }
  encode() {
    this.encodeQueueSize++
    this.turn()
  }
  flush() {
    return new Promise<void>((ok) => {
      this.flushes.push(ok)
      this.turn()
    })
  }
  close() {
    this.state = 'closed'
  }
  private turn() {
    const b = behaviour(this.config)
    while (this.encodeQueueSize > 0 && this.inside < FakeEncoder.busy) {
      this.encodeQueueSize--
      this.inside++
      this.seen++
      if (this.seen <= (b.holds ?? 0) || this.given >= (b.givesAtMost ?? Infinity)) continue
      this.given++
      setTimeout(() => {
        if (this.state === 'closed') return
        this.inside--
        if (!b.drops || this.seen % 7) this.init.output({})
        this.turn()
      }, b.ms * this.inside)
    }
    if (this.encodeQueueSize === 0 && this.inside === 0) for (const ok of this.flushes.splice(0)) ok()
  }
}

/** Runs the faked clock next to the real event loop until `p` is settled; returns how long that took on it. */
async function settle<T>(p: Promise<T>, step = 50): Promise<{ took: number; value?: T; error?: unknown }> {
  const t0 = performance.now()
  let done: { value?: T; error?: unknown } | null = null
  p.then((value) => (done = { value }), (error) => (done = { error }))
  while (!done) {
    await new Promise((r) => setImmediate(r))
    vi.advanceTimersByTime(step)
  }
  return { took: performance.now() - t0, ...(done as object) }
}

const high = (width: number): VideoEncoderConfig => ({ codec: 'avc1.640029', width, height: 1080, bitrate: 1e6, framerate: 60, avc: { format: 'avc' } })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })
  made = []
  behaviour = () => ({ ms: 1 })
  class Picture {
    close() {}
  }
  vi.stubGlobal('VideoEncoder', FakeEncoder)
  vi.stubGlobal('VideoFrame', Picture)
  vi.stubGlobal('OffscreenCanvas', class { getContext = () => ({ fillRect() {} }) })
  vi.stubGlobal('navigator', { vendor: 'Apple Computer, Inc.' })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// (the choice is kept per size: every test takes a size of its own)
describe('the settings an H.264 export runs with', () => {
  it('are the usual ones when the encoder gives its frames back, also when it is slow', async () => {
    expect((await settle(workingVideoConfig(high(100)))).value).toEqual(high(100))
    behaviour = () => ({ ms: 1000 })
    expect((await settle(workingVideoConfig(high(102)))).value).toEqual(high(102))
    expect(made.map((e) => e.state)).toEqual(['closed', 'closed'])
  })
  it('are the next ones when it takes frames and never answers', async () => {
    behaviour = (c) => (c.codec === 'avc1.640029' ? { ms: 1, holds: 1e9 } : { ms: 1 })
    const first = await settle(workingVideoConfig(high(104)))
    expect(first.value!.codec).toBe('avc1.42E029')
    expect(first.took).toBeLessThan(10_000)
    // known from then on, with the bitrate asked for
    const again = await settle(workingVideoConfig({ ...high(104), bitrate: 5 }))
    expect(again.value).toMatchObject({ codec: 'avc1.42E029', bitrate: 5 })
    expect(made).toHaveLength(2)
  })
  it('are the next ones when it stalls after a few frames, holds more than it is given, drops some, or fails', async () => {
    const bad: Behaviour[] = [{ ms: 1, givesAtMost: 3 }, { ms: 1, holds: 16 }, { ms: 1, drops: true }, { ms: 1, fails: true, holds: 1e9 }, { ms: 1, supported: false }]
    for (const [i, b] of bad.entries()) {
      behaviour = (c) => (c.codec === 'avc1.640029' && !c.latencyMode ? b : { ms: 1 })
      expect((await settle(workingVideoConfig(high(110 + 2 * i)))).value!.codec).toBe('avc1.42E029')
    }
    behaviour = (c) => (c.latencyMode ? { ms: 1 } : { ms: 1, holds: 1e9 })
    expect((await settle(workingVideoConfig(high(130)))).value).toEqual({ ...high(130), latencyMode: 'realtime' })
  })
  it('stay the usual ones when nothing works, and are tried again the next time', async () => {
    behaviour = () => ({ ms: 1, holds: 1e9 })
    expect((await settle(workingVideoConfig(high(132)))).value).toEqual(high(132))
    behaviour = () => ({ ms: 1 })
    expect((await settle(workingVideoConfig(high(132)))).value).toEqual(high(132))
    expect(made).toHaveLength(4)
  })
  it('are not tried outside Safari, nor for another codec', async () => {
    await workingVideoConfig({ ...high(134), codec: 'vp09.00.41.08' })
    vi.stubGlobal('navigator', { vendor: 'Google Inc.' })
    expect(await workingVideoConfig(high(134))).toEqual(high(134))
    expect(made).toHaveLength(0)
  })
  it('have a name each for the usage event', () => {
    expect(h264Settings(high(1)).map(encoderSetting)).toEqual(['usual', 'baseline', 'realtime'])
    expect(encoderSetting({ ...high(1), codec: 'vp09.00.41.08' })).toBe('usual')
  })
  it('keep the level', () => {
    expect(h264Settings({ ...high(1), codec: 'avc1.640033' }).map((c) => c.codec)).toEqual(['avc1.640033', 'avc1.42E033', 'avc1.640033'])
  })
})

/** What an export does: `frames` frames through the encoder with the watch, then the flush. */
async function run(frames: number, b: Behaviour, each: () => void = () => {}) {
  behaviour = () => b
  const encoder = new FakeEncoder({ output: () => watch.alive(), error: () => {} })
  const watch = watchEncoder(() => encoder)
  encoder.configure(high(1))
  for (let n = 0; n < frames; n++) {
    await watch.room(each)
    encoder.encode()
  }
  await watch.flush()
}

describe('waiting for the encoder during an export', () => {
  const stalled = (r: { error?: unknown }) => r.error instanceof UserError && r.error.reason === 'encoder_stalled'
  it('ends with a reason when nothing comes back, from the first frame on or later', async () => {
    for (const b of [{ ms: 1, holds: 1e9 }, { ms: 1, givesAtMost: 30 }]) {
      const r = await settle(run(100, b), 200)
      expect(stalled(r)).toBe(true)
      expect(r.took).toBeGreaterThan(55_000)
      expect(r.took).toBeLessThan(70_000)
    }
  })
  it('ends as well when it is the flush that never comes', async () => {
    expect(stalled(await settle(run(3, { ms: 1, holds: 1e9 }), 200))).toBe(true)
  })
  it('goes on with an encoder that is only slow', async () => {
    const r = await settle(run(40, { ms: 5000 }), 250)
    expect(r.error).toBeUndefined()
    expect(r.took).toBeGreaterThan(100_000)
  })
  it('does not count time in which the page itself stood still', async () => {
    const encoder = { encodeQueueSize: 9, flush: async () => {} }
    let polls = 0
    // ten minutes asleep, thirty times
    const wait = watchEncoder(() => encoder).room(() => { if (++polls === 30) encoder.encodeQueueSize = 0 })
    expect((await settle(wait, 600_000)).error).toBeUndefined()
  })
  it('ends at once when the export is cancelled', async () => {
    const r = await settle(run(100, { ms: 1, holds: 1e9 }, () => { throw new Error('cancelled') }))
    expect((r.error as Error).message).toBe('cancelled')
  })
})
