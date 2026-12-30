// The virtual hands of a song come from the server. Send the notes, get the hands; the answer is good for exactly these notes. With them goes where the
// playhead is, and nothing else of the user's: no names, no files, no sound. The hands of a whole song may be there already (madeBefore.ts): then no notes go out.
import { ApiError, callApi } from '../api'
import { CheckFailed } from '../checkFailed'
import { handsMadeBefore } from './madeBefore'
import { dropSession, serverIsReady, sessionToken } from './session'
import { handsBlocks, TICKS, type HandsBlock } from './songHands'

/** Seven columns of equal length, whole numbers. Times in ticks (`TICKS`); `hand` 0 left, 1 right, -1 none; `finger` 1 to 5 from the thumb, 0 none; `pinned`
 *  1 = the user set the hand, 2 = the finger, 3 = both: those are kept. */
export type NoteColumns = Record<'midi' | 'on' | 'off' | 'velocity' | 'hand' | 'finger' | 'pinned', number[]>
export type HandsRequest = {
  notes: NoteColumns
  /** only for an edited part: the span in which anything changed, and the string of the last answer; `notes` are still all of them */
  part?: { from: number; to: number }
  song?: string
  /** only for a whole song: where the playhead is, on the clock of the notes (ticks). The hands there come first */
  at?: number
}

/** The last ones are not the server's words. `check_script`: the check before asking could not be loaded (`of` 'blocked' when something stops it). `silent`: nothing came for too long; `unwanted`: nobody looked at the hands any more when it was time to send. */
export type HandsRefusal = 'check' | 'check_script' | 'busy' | 'limit' | 'closed' | 'too_long' | 'too_many' | 'too_dense' | 'overlap' | 'bad_request' | 'again' | 'reload' | 'failed' | 'offline' | 'silent' | 'unwanted'
type Said = [word: HandsRefusal, of?: 'songs' | 'minutes' | 'edits']
const BY_REASON: Record<string, Said> = {
  ACCESS_TOKEN_INVALID: ['check'],
  CHECK_FAILED: ['check'],
  SERVER_BUSY: ['busy'],
  SONG_LIMIT_EXCEEDED: ['limit', 'songs'],
  MUSIC_LIMIT_EXCEEDED: ['limit', 'minutes'],
  EDIT_LIMIT_EXCEEDED: ['limit', 'edits'],
  BROWSER_LIMIT_EXCEEDED: ['limit'],
  SERVICE_PAUSED: ['closed'],
  SONG_TOO_LONG: ['too_long'],
  TOO_MANY_NOTES: ['too_many'],
  NOTES_TOO_DENSE: ['too_dense'],
  NOTES_OVERLAP: ['overlap'],
  INVALID_REQUEST: ['bad_request'],
  EDIT_OUTDATED: ['again'],
  VERSION_ENDED: ['reload'],
}
/** A reason that is newer than this page. */
const BY_STATUS: Record<string, Said> = { UNAUTHENTICATED: ['check'], UNAVAILABLE: ['busy'], RESOURCE_EXHAUSTED: ['limit'], ABORTED: ['again'] }

export class HandsRefused extends Error {
  constructor(readonly word: HandsRefusal, readonly retry = 0, readonly until?: string, readonly of?: string) {
    super(`hands: ${word}`)
    this.name = 'HandsRefused'
  }
}

/** A busy server is asked this often, within this long in all (ms), with this long between when it does not say (s). */
const TRIES = 10
const BUSY_MOST = 40_000
const WAIT = 1
/** No answer at all though the browser is online: the line failed, or the request was turned away in a form a page cannot read. Asked once
 *  more after this long (s), and only once in a request .. */
const UNANSWERED = 11
/** .. when the failure came at once, as a refusal does. One that took this long (ms) is a line that goes nowhere: it counts as silent. */
const AT_ONCE = 10_000
/** .. and not waited for so again until something has answered, or this long has passed (ms): the retries of an edit that follow go out at once. */
const WAITED_FOR = 60_000
/** Given up when nothing has arrived for this long (ms): of an answer at all, and once it has begun. */
const SILENCE = 115_000
const SILENCE_WITHIN = 30_000
/** Hands made before are waited for no longer than this until they begin to arrive (ms). */
const LOOKED_FOR = 3000

/** A clock that nobody can set (ms). */
const clock = () => performance.now()
/** Nothing is asked before the time the server gave (on `clock`): a busy one is waited for, but never longer than `BUSY_MOST` .. */
let notBefore = 0
/** when an answer that did not come was last waited for (on `clock`) */
let waited = -Infinity
/** .. and a refusal with a time (`until`) stands until then, for whole songs and for parts on its own. One for too much music (`minutes`) stands only for songs
 *  at least as long (`least`, ticks), and says nothing of other parts: the keeper leaves its place alone. */
const refused: { song?: { no: HandsRefused; least: number }; part?: { no: HandsRefused; least: number } } = {}

const pause = (s: number, signal: AbortSignal): Promise<void> =>
  new Promise((ok, no) => {
    const stop = () => { clearTimeout(id); no(signal.reason) }
    const id = setTimeout(() => { signal.removeEventListener('abort', stop); ok() }, s * 1000)
    signal.addEventListener('abort', stop, { once: true })
  })

/** `p`, or the reason of `signal` if that comes first. */
const orStopped = <T>(p: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise((ok, no) => {
    const stop = () => no(signal.reason)
    if (signal.aborted) stop()
    signal.addEventListener('abort', stop, { once: true })
    p.then(ok, no).finally(() => signal.removeEventListener('abort', stop))
  })

/** The server's no in the app's words. How long to wait becomes a time on this computer's clock. */
function refusal({ reason, status, delay }: ApiError): HandsRefused {
  const known = <T,>(all: Record<string, T>, k: string): T | undefined => (Object.hasOwn(all, k) ? all[k] : undefined)
  const [word, of] = known(BY_REASON, reason) ?? known(BY_STATUS, status) ?? (['failed'] as Said)
  if (word === 'busy') return new HandsRefused(word, (delay ?? 0) / 1000)
  return new HandsRefused(word, 0, delay === undefined ? undefined : new Date(Date.now() + delay).toISOString(), of)
}

/** `body` as the API takes it. */
function said({ notes: n, part, song, at }: HandsRequest): object {
  const micros = (ticks: number) => ticks * (1e6 / TICKS)
  return {
    motionFormat: 'BLOCKS_1',
    notes: {
      pitches: n.midi,
      startOffsetsMicros: n.on.map(micros),
      endOffsetsMicros: n.off.map(micros),
      velocities: n.velocity,
      hands: n.hand.map((h) => h + 1),
      fingers: n.finger,
      pins: n.pinned,
    },
    ...(part && { edit: { startOffsetMicros: micros(part.from), endOffsetMicros: micros(part.to), songToken: song } }),
    ...(at !== undefined && { playbackOffsetMicros: micros(at) }),
  }
}

/** Gives on the hands made before for these notes. False = there are none, or not all of them could be had: the song has to be asked for, and its blocks take the
 *  place of those that came. */
async function fromBefore(notes: NoteColumns, signal: AbortSignal, onBlock: (b: HandsBlock) => void): Promise<boolean> {
  const line = new AbortController()
  const stop = () => line.abort(signal.reason)
  signal.addEventListener('abort', stop, { once: true })
  let late = setTimeout(stop, LOOKED_FOR)
  let left = Infinity
  let end = false
  try {
    for await (const b of handsMadeBefore(notes, line.signal)) {
      signal.throwIfAborted()
      clearTimeout(late)
      late = setTimeout(stop, SILENCE_WITHIN)
      left = (b.total ?? left) - b.frames
      end ||= !!b.song
      onBlock(b)
    }
  } catch {
    signal.throwIfAborted()
    return false
  } finally {
    clearTimeout(late)
    signal.removeEventListener('abort', stop)
  }
  return end && left === 0
}

/** Asks for the hands and gives every block on as it arrives. `wanted` is asked before anything is sent, however long the way there was. Rejects with
 *  `HandsRefused`, or as `signal` was aborted. */
export async function requestHands(body: HandsRequest, signal: AbortSignal, onBlock: (b: HandsBlock) => void, wanted: () => boolean): Promise<void> {
  const ask = said(body)
  const kind = body.part ? 'part' : 'song'
  const length = body.notes.off.reduce((a, b) => Math.max(a, b), 0) - body.notes.on.reduce((a, b) => Math.min(a, b), Infinity)
  const look = () => { if (!wanted()) throw new HandsRefused('unwanted') }
  const refusedYet = () => {
    const before = refused[kind]
    return before && Date.parse(before.no.until!) > Date.now() && length >= before.least ? before.no : null
  }
  let ready: Promise<string | null> | null = null
  if (kind === 'song') {
    look()
    // (the token is fetched meanwhile, so that a song which is not there loses no time by this. Looking costs the server next to nothing: also after a refusal)
    if (!refusedYet() && notBefore <= clock()) {
      ready = sessionToken(look)
      ready.catch(() => {})
    }
    if (await fromBefore(body.notes, signal, onBlock)) return
  }
  const began = clock()
  let renewed = false
  let unanswered = false
  for (let tried = 1; ; tried++) {
    let token: string | null = null
    const line = new AbortController()
    const stop = () => line.abort(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
    let silent: ReturnType<typeof setTimeout> | undefined
    let over = false
    let begun = false
    let sent = 0
    const waitFor = (ms: number) => { clearTimeout(silent); silent = setTimeout(() => { over = true; line.abort() }, ms) }
    try {
      const before = refusedYet()
      if (before) throw before
      const wait = notBefore - clock()
      if (wait > BUSY_MOST) throw new HandsRefused('busy', wait / 1000)
      if (wait > 0) await pause(wait / 1000, signal)
      waitFor(SILENCE)
      sent = clock()
      const coming = ready ?? sessionToken(look)
      ready = null
      token = await orStopped(coming, line.signal)
      look()
      waitFor(SILENCE)
      sent = clock()
      const r = await callApi('computeHandMotion', ask, { token, signal: line.signal })
      begun = true
      waited = -Infinity
      if (!r.body) throw new HandsRefused('failed')
      for await (const b of handsBlocks(r.body)) {
        signal.throwIfAborted()
        waitFor(SILENCE_WITHIN)
        serverIsReady()
        onBlock(b)
      }
      return
    } catch (e) {
      signal.throwIfAborted()
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false
      let no = e instanceof HandsRefused ? e : e instanceof ApiError ? refusal(e) : over ? new HandsRefused('silent') : offline ? new HandsRefused('offline')
        : e instanceof CheckFailed ? (e.stage === 'check' ? new HandsRefused('check') : new HandsRefused('check_script', 0, undefined, e.blocked ? 'blocked' : undefined)) : new HandsRefused('failed')
      if (no.word === 'check' && token && !renewed) {
        renewed = true
        dropSession(token)
        continue
      }
      if (e instanceof ApiError) waited = -Infinity
      if (e instanceof TypeError && no.word === 'failed' && !begun) {
        if (clock() - sent >= AT_ONCE) no = new HandsRefused('silent')
        else if (!unanswered && sent - waited > WAITED_FOR) {
          unanswered = true
          waited = clock()
          notBefore = waited + UNANSWERED * 1000
          continue
        }
      }
      if (no.until && !(kind === 'part' && no.of === 'minutes')) refused[kind] = { no, least: no.of === 'minutes' ? length : 0 }
      if (no.word === 'busy') notBefore = clock() + (no.retry || WAIT) * 1000
      if (no.word !== 'busy' || tried >= TRIES || notBefore - began > BUSY_MOST) {
        if (!(e instanceof HandsRefused || e instanceof ApiError)) console.error('hands: the request failed', e)
        throw no
      }
    } finally {
      clearTimeout(silent)
      signal.removeEventListener('abort', stop)
    }
  }
}
