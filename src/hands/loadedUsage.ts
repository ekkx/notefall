// One `hands_loaded` usage event per opened song: how long its virtual hands took, from when they were wanted. Edits,
// a look switch and switching the hands off and on again do not count again.
import { useStore } from '../store'
import { track } from '../usage'
import { handsFailure, lengthBucket, waitBucket } from '../usage/events'
import { songKind } from '../usage/songKind'

/** The song load (`songLoadId`) being waited for. */
let waiting: { load: number; since: number; song: ReturnType<typeof songKind>; length: ReturnType<typeof lengthBucket> } | null = null
let countedLoad = -1
let first = true

function send(outcome: 'ok' | 'error' | 'left', why?: string): void {
  if (!waiting) return
  const { load, since, song, length } = waiting
  waiting = null
  countedLoad = load
  track('hands_loaded', { outcome, ...(why !== undefined && { why: handsFailure(why) }), wait: waitBucket((performance.now() - since) / 1000), first, song, length })
  if (outcome === 'ok') first = false
}

/** The loaded song needs hands. */
export function handsWanted(): void {
  const { songLoadId: load, song } = useStore.getState()
  if (load === countedLoad || waiting?.load === load) return
  send('left') // of the song before
  waiting = { load, since: performance.now(), song: songKind(song), length: lengthBucket(song?.duration ?? 0) }
}

/** They are on screen, or could not be made. */
export function handsLoaded(...[outcome, why]: ['ok'] | ['error', string]): void {
  if (waiting?.load === useStore.getState().songLoadId) send(outcome, why)
}

/** Nobody waits for them any more: switched off, replaced by a hand video, or the song is gone. */
export function handsNotWanted(): void {
  send('left')
}
