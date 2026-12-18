import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DecodePriority, SampleStore } from './sampleStore'

/** A decode the test controls: each call is recorded and settles when the test says so. */
function makeContext(opts: { sampleRate?: number; bytesPerFile?: number | ((name: string) => number); manual?: boolean } = {}) {
  const sampleRate = opts.sampleRate ?? 48000
  const calls: { name: string; resolve: () => void; reject: (e: unknown) => void }[] = []
  const decodeAudioData = vi.fn((data: ArrayBuffer) => {
    // the encoded "file" is its own name (utf-8), so the fake knows what it decodes
    const name = new TextDecoder().decode(data)
    const bytes = typeof opts.bytesPerFile === 'function' ? opts.bytesPerFile(name) : (opts.bytesPerFile ?? 1000)
    const buffer = { length: bytes / 4, numberOfChannels: 1, sampleRate, name } as unknown as AudioBuffer
    return new Promise<AudioBuffer>((resolve, reject) => {
      const call = { name, resolve: () => resolve(buffer), reject }
      if (opts.manual) calls.push(call)
      else call.resolve()
    })
  })
  const context = { sampleRate, decodeAudioData } as unknown as BaseAudioContext
  return { context, calls, decodeAudioData }
}

const enc = (name: string) => new TextEncoder().encode(name).buffer as ArrayBuffer

function store(names: string[], o: Parameters<typeof makeContext>[0] & { budgetBytes?: number; permanent?: string[]; donor?: SampleStore } = {}) {
  const ctx = makeContext(o)
  const s = new SampleStore({ context: ctx.context, budgetBytes: o.budgetBytes, permanent: o.permanent, donor: o.donor })
  for (const n of names) s.setEncoded(n, enc(n))
  return { s, ...ctx }
}

const names = (n: number) => Array.from({ length: n }, (_, i) => `n${i}`)

describe('SampleStore decoding', () => {
  it('decodes a requested file once and reports its size', async () => {
    const { s, decodeAudioData } = store(['a'])
    await s.ensure(['a'])
    expect(s.isResident('a')).toBe(true)
    expect(s.stats.residentBytes).toBe(1000)
    expect(s.stats.decoded).toBe(1)
    await s.ensure(['a'])
    expect(decodeAudioData).toHaveBeenCalledTimes(1)
  })

  it('de-duplicates concurrent requests for one file into one decode', async () => {
    const { s, decodeAudioData, calls } = store(['a'], { manual: true })
    const p1 = s.ensure(['a'])
    const p2 = s.ensure(['a'], DecodePriority.Urgent)
    expect(decodeAudioData).toHaveBeenCalledTimes(1)
    calls[0].resolve()
    await Promise.all([p1, p2])
    expect(s.stats.decoded).toBe(1)
    expect(decodeAudioData).toHaveBeenCalledTimes(1)
  })

  it('decodes a copy, keeping the encoded file intact', async () => {
    const { s } = store(['a'])
    await s.ensure(['a'])
    expect(s.hasEncoded('a')).toBe(true)
    expect(s.stats.encodedBytes).toBe(1)
  })

  it('runs at most 3 decodes at once and starts the most urgent waiting one first', async () => {
    const { s, calls } = store(names(6), { manual: true })
    const bg = s.ensure(['n0', 'n1', 'n2'], DecodePriority.Background)
    const rest = s.ensure(['n3', 'n4'], DecodePriority.Background)
    const urgent = s.ensure(['n5'], DecodePriority.Urgent)
    expect(calls.map((c) => c.name)).toEqual(['n0', 'n1', 'n2'])
    calls[0].resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    // the freed slot goes to the urgent one, not the older background ones
    expect(calls.map((c) => c.name)).toEqual(['n0', 'n1', 'n2', 'n5'])
    for (const c of calls) c.resolve()
    for (let i = 0; i < 10; i++) {
      await Promise.resolve()
      for (const c of calls) c.resolve()
    }
    await Promise.all([bg, rest, urgent])
    expect(s.stats.decoded).toBe(6)
  })

  it('raises the priority of a queued (not started) name when asked more urgently', async () => {
    const { s, calls } = store(names(5), { manual: true })
    void s.ensure(['n0', 'n1', 'n2'], DecodePriority.Background)
    void s.ensure(['n3'], DecodePriority.Background)
    void s.ensure(['n4'], DecodePriority.Background)
    void s.ensure(['n4'], DecodePriority.Urgent)
    calls[0].resolve()
    for (let i = 0; i < 5; i++) await Promise.resolve()
    expect(calls[3].name).toBe('n4')
  })

  it('a failed decode resolves the wait and leaves the file non-resident', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { s, calls } = store(['a'], { manual: true })
    const p = s.ensure(['a'])
    calls[0].reject(new Error('bad'))
    await p
    expect(s.isResident('a')).toBe(false)
    expect(s.stats.queueLength).toBe(0)
    warn.mockRestore()
  })

  it('ignores names it has no encoded file for', async () => {
    const { s, decodeAudioData } = store(['a'])
    await s.ensure(['zzz'])
    expect(decodeAudioData).not.toHaveBeenCalled()
  })

  it('adopts a donor store buffer at the same rate instead of decoding', async () => {
    const donor = store(['a'])
    await donor.s.ensure(['a'])
    const mine = store(['a'], { donor: donor.s })
    await mine.s.ensure(['a'])
    expect(mine.decodeAudioData).not.toHaveBeenCalled()
    expect(mine.s.stats.borrowed).toBe(1)
    expect(mine.s.peek('a')).toBe(donor.s.peek('a'))
  })

  it('does not adopt a donor buffer decoded at another rate', async () => {
    const donor = store(['a'], { sampleRate: 44100 })
    await donor.s.ensure(['a'])
    const mine = store(['a'], { donor: donor.s, sampleRate: 48000 })
    await mine.s.ensure(['a'])
    expect(mine.decodeAudioData).toHaveBeenCalledTimes(1)
    expect(mine.s.stats.borrowed).toBe(0)
  })
})

describe('SampleStore budget and eviction', () => {
  it('evicts least recently used first when over budget', async () => {
    const { s } = store(names(4), { budgetBytes: 3000 })
    await s.ensure(['n0'])
    await s.ensure(['n1'])
    await s.ensure(['n2'])
    s.get('n0') // n0 is now the most recent, n1 the oldest
    await s.ensure(['n3'])
    expect(s.residentNames().sort()).toEqual(['n0', 'n2', 'n3'])
    expect(s.stats.evicted).toBe(1)
    expect(s.stats.residentBytes).toBe(3000)
    expect(s.stats.peakResidentBytes).toBe(4000)
  })

  it('peek does not refresh recency', async () => {
    const { s } = store(names(3), { budgetBytes: 2000 })
    await s.ensure(['n0'])
    await s.ensure(['n1'])
    s.peek('n0')
    await s.ensure(['n2'])
    expect(s.isResident('n0')).toBe(false)
  })

  it('never evicts pinned buffers, even over budget, and trims on release', async () => {
    const { s } = store(names(4), { budgetBytes: 2000 })
    const release = s.pin(names(4))
    await s.ensure(names(4))
    expect(s.stats.residentCount).toBe(4)
    expect(s.stats.residentBytes).toBe(4000)
    expect(s.stats.evicted).toBe(0)
    release()
    expect(s.stats.residentBytes).toBeLessThanOrEqual(2000)
    expect(s.stats.evicted).toBe(2)
  })

  it('pins are counted: a name stays protected until every pin is released', async () => {
    const { s } = store(['a', 'b'], { budgetBytes: 500 })
    const r1 = s.pin(['a'])
    const r2 = s.pin(['a'])
    await s.ensure(['a', 'b'])
    r1()
    r1() // releasing twice does nothing more
    expect(s.isResident('a')).toBe(true)
    r2()
    expect(s.isResident('a')).toBe(false)
  })

  it('never evicts what an owner wants (song window, export slice, editor layers)', async () => {
    const { s } = store(names(4), { budgetBytes: 1000 })
    s.setWanted('song', ['n0', 'n1'])
    await s.ensure(names(4))
    expect(s.isResident('n0') && s.isResident('n1')).toBe(true)
    expect(s.isResident('n2') && s.isResident('n3')).toBe(false)
    s.setWanted('song', null)
    expect(s.stats.residentBytes).toBeLessThanOrEqual(1000)
    expect(s.stats.dropped).toBe(0)
  })

  it('several owners protect independently', async () => {
    const { s } = store(['a', 'b', 'c'], { budgetBytes: 1000 })
    s.setWanted('song', ['a'])
    s.setWanted('editor', ['b'])
    await s.ensure(['a', 'b', 'c'])
    expect(s.residentNames().sort()).toEqual(['a', 'b'])
    s.setWanted('song', [])
    expect(s.residentNames()).toEqual(['b'])
  })

  it('never evicts permanent names (pedal noises)', async () => {
    const { s } = store(['pedalD1', 'a', 'b'], { budgetBytes: 1000, permanent: ['pedalD1'] })
    await s.ensure(['pedalD1'])
    await s.ensure(['a'])
    await s.ensure(['b'])
    expect(s.isResident('pedalD1')).toBe(true)
  })

  it('setBudget shrinks immediately; a zero budget keeps only protected buffers', async () => {
    const { s } = store(names(3))
    s.setWanted('x', ['n1'])
    await s.ensure(names(3))
    s.setBudget(0)
    expect(s.residentNames()).toEqual(['n1'])
    expect(s.stats.budgetBytes).toBe(0)
  })

  it('the default budget is 512 MB at 48 kHz and scales with the rate', () => {
    const a = new SampleStore({ context: makeContext({ sampleRate: 48000 }).context })
    const b = new SampleStore({ context: makeContext({ sampleRate: 44100 }).context })
    expect(a.stats.budgetBytes).toBe(512 * 1024 * 1024)
    expect(b.stats.budgetBytes).toBe(Math.round((512 * 1024 * 1024 * 44100) / 48000))
  })

  it('estimateBytes is exact when resident, scaled from the encoded size otherwise', async () => {
    const { s } = store(['a'])
    expect(s.estimateBytes('a')).toBe(48) // 1 encoded byte x 48
    await s.ensure(['a'])
    expect(s.estimateBytes('a')).toBe(1000)
    expect(s.estimateBytes('missing')).toBe(0)
  })

  it('counts channels in the byte size', async () => {
    const ctx = makeContext()
    ;(ctx.context.decodeAudioData as unknown) = async () => ({ length: 100, numberOfChannels: 2, sampleRate: 48000 })
    const s = new SampleStore({ context: ctx.context })
    s.setEncoded('a', enc('a'))
    await s.ensure(['a'])
    expect(s.stats.residentBytes).toBe(800)
  })
})

describe('SampleStore keep-all mode (MIDI device connected)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('lifts the budget and decodes everything', async () => {
    const { s } = store(names(8), { budgetBytes: 2000 })
    s.setKeepAll(true)
    await vi.advanceTimersByTimeAsync(0)
    await s.ensure(names(8))
    expect(s.stats.residentCount).toBe(8)
    expect(s.stats.evicted).toBe(0)
    expect(s.isKeepAll()).toBe(true)
  })

  it('decodes in the fill order first', async () => {
    const { s, calls } = store(names(6), { manual: true })
    s.setFillOrder(['n4', 'n2'])
    s.setKeepAll(true)
    expect(calls.map((c) => c.name)).toEqual(['n4', 'n2', 'n0'])
  })

  it('keeps everything through the grace period, then shrinks back to the budget', async () => {
    const { s } = store(names(5), { budgetBytes: 2000 })
    s.setKeepAll(true)
    await s.ensure(names(5))
    s.setKeepAll(false)
    await vi.advanceTimersByTimeAsync(SampleStore.KEEP_ALL_GRACE_MS - 1)
    expect(s.stats.residentCount).toBe(5)
    expect(s.isKeepAll()).toBe(true)
    await vi.advanceTimersByTimeAsync(2)
    expect(s.isKeepAll()).toBe(false)
    expect(s.stats.residentBytes).toBeLessThanOrEqual(2000)
    expect(s.stats.residentCount).toBe(2)
  })

  it('a device reconnecting inside the grace period cancels the shrink', async () => {
    const { s } = store(names(4), { budgetBytes: 1000 })
    s.setKeepAll(true)
    await s.ensure(names(4))
    s.setKeepAll(false)
    await vi.advanceTimersByTimeAsync(5000)
    s.setKeepAll(true)
    await vi.advanceTimersByTimeAsync(60000)
    expect(s.stats.residentCount).toBe(4)
    expect(s.stats.evicted).toBe(0)
  })

  it('when leaving keep-all, queued background decodes are dropped but pinned buffers stay', async () => {
    const { s, calls } = store(names(8), { manual: true, budgetBytes: 1000 })
    s.setKeepAll(true) // 3 running, 5 queued at Background
    const release = s.pin(['n0'])
    for (const c of calls.slice(0, 3)) c.resolve()
    await vi.advanceTimersByTimeAsync(0)
    s.setKeepAll(false)
    await vi.advanceTimersByTimeAsync(SampleStore.KEEP_ALL_GRACE_MS + 1)
    expect(s.isResident('n0')).toBe(true)
    release()
    expect(s.stats.residentBytes).toBeLessThanOrEqual(1000)
  })
})

describe('SampleStore counters and disposal', () => {
  it('notes misses by kind and keeps dropped at 0 unless reported', () => {
    const { s } = store([])
    s.noteMiss('live', 12)
    s.noteMiss('song', 30)
    s.noteMiss('other', 5)
    expect(s.stats).toMatchObject({ cacheMisses: 3, delayedLive: 1, lateSong: 1, delayedOther: 1, dropped: 0 })
    expect(s.stats.delays.map((d) => d.kind)).toEqual(['live', 'song', 'other'])
    s.noteDropped()
    expect(s.stats.dropped).toBe(1)
  })

  it('a normal decode / eviction session never drops a note', async () => {
    const { s } = store(names(10), { budgetBytes: 3000 })
    for (const n of names(10)) await s.ensure([n])
    expect(s.stats.dropped).toBe(0)
  })

  it('dispose empties the store and settles waiters', async () => {
    const { s } = store(['a', 'b'], { manual: true })
    const p = s.ensure(['a', 'b'])
    s.dispose()
    await p
    expect(s.stats.residentBytes).toBe(0)
    expect(s.encodedNames()).toEqual([])
  })
})
