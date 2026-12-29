import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { askSplit } from './splitClient'
import type { SplitReply, SplitRequest } from './splitWorker'

class FakeWorker {
  static made: FakeWorker[] = []
  asked: SplitRequest[] = []
  ended = false
  onmessage: ((e: { data: SplitReply }) => void) | null = null
  constructor() { FakeWorker.made.push(this) }
  postMessage(r: SplitRequest) { this.asked.push(r) }
  terminate() { this.ended = true }
}
const note = { midi: 60, on: 0, off: 1 }
const go = () => new AbortController().signal

beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('Worker', FakeWorker); FakeWorker.made = [] })
afterEach(async () => { await vi.advanceTimersByTimeAsync(60_000); vi.useRealTimers(); vi.unstubAllGlobals() })

it('one Worker answers edits that follow each other, each its own question, and is freed when no one asks any more', async () => {
  const a = askSplit([note], go()), b = askSplit([note, note], go())
  const [w] = FakeWorker.made
  w.onmessage!({ data: { id: w.asked[1].id, hands: ['L', 'R'] } })
  expect(await b).toEqual(['L', 'R'])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(w.ended).toBe(false) // the first is still being answered
  w.onmessage!({ data: { id: w.asked[0].id, hands: [null] } })
  expect(await a).toEqual([null])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(w.ended).toBe(true)
  expect(FakeWorker.made).toHaveLength(1)
})

it('an abort ends the question at once, and its late answer is nobody\'s', async () => {
  const c = new AbortController(), a = askSplit([note], c.signal)
  c.abort()
  await expect(a).rejects.toMatchObject({ name: 'AbortError' })
  const [w] = FakeWorker.made
  const b = askSplit([note], go())
  w.onmessage!({ data: { id: w.asked[0].id, hands: ['L'] } })
  w.onmessage!({ data: { id: w.asked[1].id, hands: ['R'] } })
  expect(await b).toEqual(['R'])
})

it('after a module that did not load the next question starts anew', async () => {
  const a = askSplit([note], go())
  const [w] = FakeWorker.made
  w.onmessage!({ data: { id: w.asked[0].id, error: 'offline' } })
  await expect(a).rejects.toThrow('offline')
  expect(w.ended).toBe(true)
  const b = askSplit([note], go())
  const next = FakeWorker.made[1]
  next.onmessage!({ data: { id: next.asked[0].id, hands: ['L'] } })
  expect(await b).toEqual(['L'])
})
