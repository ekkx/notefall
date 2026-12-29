// Which hand plays each note of a song without virtual hands: asked in a Worker, so that it never blocks playback or editing.
import type { Hand } from '../midi/types'
import type { SplitNote } from './splitModule'
import type { SplitReply, SplitRequest } from './splitWorker'

/** The Worker is kept through edits that follow each other and freed after this. */
const RELEASE_AFTER_MS = 20_000

let worker: Worker | null = null
let releaseTimer: ReturnType<typeof setTimeout> | undefined
let nextId = 1
const waiting = new Map<number, { resolve: (hands: (Hand | null)[]) => void; reject: (e: Error) => void }>()

/** Ends the Worker; the next question starts a new one, which loads the module again. */
function stop(why?: string) {
  worker?.terminate()
  worker = null
  for (const w of waiting.values()) w.reject(new Error(why))
  waiting.clear()
}

function start(): Worker {
  const w = new Worker(new URL('./splitWorker.ts', import.meta.url), { type: 'module' })
  w.onmessage = ({ data }: MessageEvent<SplitReply>) => {
    if ('error' in data) stop(data.error)
    else waiting.get(data.id)?.resolve(data.hands)
  }
  w.onerror = (e) => stop(e.message || 'the Worker did not start')
  return w
}

/** The hand of every note: a known one stays, null = no hand can take it. Rejects with an AbortError when `signal` aborts. */
export async function askSplit(notes: SplitNote[], signal: AbortSignal): Promise<(Hand | null)[]> {
  signal.throwIfAborted()
  clearTimeout(releaseTimer)
  const id = nextId++
  const abort = () => waiting.get(id)?.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject })
      ;(worker ??= start()).postMessage({ id, notes } satisfies SplitRequest)
    })
  } finally {
    signal.removeEventListener('abort', abort)
    waiting.delete(id)
    if (waiting.size === 0) releaseTimer = setTimeout(stop, RELEASE_AFTER_MS)
  }
}
