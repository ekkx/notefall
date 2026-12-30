import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { beginLongExport } from './longExport'

let doc: EventTarget & { hidden: boolean; title: string }
let locks: { release: ReturnType<typeof vi.fn> }[]
let request: ReturnType<typeof vi.fn>
const see = (hidden: boolean) => {
  doc.hidden = hidden
  doc.dispatchEvent(new Event('visibilitychange'))
}
const settled = () => new Promise<void>((r) => setImmediate(r))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance'] })
  doc = Object.assign(new EventTarget(), { hidden: false, title: 'notefall' })
  locks = []
  request = vi.fn(async () => {
    const lock = { release: vi.fn(async () => {}) }
    locks.push(lock)
    return lock
  })
  vi.stubGlobal('document', doc)
  vi.stubGlobal('navigator', { wakeLock: { request } })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a long export', () => {
  it('shows how far it is in the title, and puts the title back', () => {
    const e = beginLongExport()
    e.progress(0.429)
    expect(doc.title).toBe('42% · notefall')
    e.end()
    expect(doc.title).toBe('notefall')
    // work that could not be stopped still reports
    e.progress(0.5)
    expect(doc.title).toBe('notefall')
  })

  it('keeps the display awake until its end, also after the page was hidden', async () => {
    const e = beginLongExport()
    await settled()
    expect(request).toHaveBeenCalledTimes(1)
    see(true)
    see(false)
    await settled()
    expect(request).toHaveBeenCalledTimes(2)
    e.end()
    expect(locks[1].release).toHaveBeenCalledTimes(1)
    see(false)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('gives back a lock that comes only after the end', async () => {
    beginLongExport().end()
    await settled()
    expect(locks[0].release).toHaveBeenCalledTimes(1)
  })

  it('goes on in a browser that has no such lock, or refuses it', async () => {
    request.mockRejectedValue(new Error('no'))
    beginLongExport().end()
    vi.stubGlobal('navigator', {})
    beginLongExport().end()
    await settled()
  })

  it('knows for how much of its time nobody saw it', () => {
    const e = beginLongExport()
    vi.advanceTimersByTime(1000)
    expect(e.hidden()).toBe(0)
    see(true)
    vi.advanceTimersByTime(1000)
    expect(e.hidden()).toBe(0.5)
    see(false)
    vi.advanceTimersByTime(2000)
    expect(e.hidden()).toBe(0.25)
  })
})
