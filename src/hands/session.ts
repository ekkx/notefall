// Asking for hands needs a session: the page passes a check nobody sees and gets a token that is good for a while. It is fetched with the first request and
// renewed without a word. Only the token and a random number kept in this browser go along: nothing about the user.
import { callApi, openApiLine, spanMs } from '../api'
import { CheckFailed } from '../checkFailed'
import { quietCheck } from '../turnstile'
import { HANDS_CHECK_KEY } from './checkKey'

const NUMBER_KEY = 'nf:hands:browser'
/** A session with less left than this (ms) is renewed while it still serves. */
const RENEW = 10 * 60_000
/** .. and with less than this it does not serve any more: the request has to arrive in time. */
const LAST = 60_000
/** A server that does not answer for this long is given up (ms). */
const SILENCE = 20_000
/** After hands came, or a notice went out, no other notice for this long (ms). */
const READY = 10 * 60_000

type Session = { token: string; until: number }
let session: Session | null = null
let coming: Promise<Session> | null = null
/** resolves with the check's failure, if that is what it ended in */
let gettingReady: Promise<CheckFailed | void> | null = null
let readyUntil = 0
let number: string | null = null

/** The random number of this browser. Without storage it lasts as long as the page. */
function browserNumber(): string {
  if (number) return number
  try {
    number = localStorage.getItem(NUMBER_KEY)
  } catch { /* private mode */ }
  if (number && /^[0-9a-f]{32}$/.test(number)) return number
  number = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
  try {
    localStorage.setItem(NUMBER_KEY, number)
  } catch { /* private mode */ }
  return number
}

/** A build takes the key in the code unless it is given another one; a dev server only the one it is given. */
const siteKey = () => (import.meta.env.VITE_HANDS_CHECK_KEY as string | undefined) || (import.meta.env.DEV ? '' : HANDS_CHECK_KEY)

/** `expected` = hands will be asked for in a moment. */
async function begin(sitekey: string, look: () => void, expected = false): Promise<Session> {
  look()
  openApiLine()
  const checkToken = await quietCheck(sitekey, 'hands', look)
  look()
  const r = await callApi('generateAccessToken', { checkToken, browserId: browserNumber(), ...(expected && { handMotionExpected: true }) }, { signal: AbortSignal.timeout(SILENCE) })
  const { accessToken, ttl } = (await r.json()) as { accessToken: string; ttl: string }
  return { token: accessToken, until: Date.now() + (spanMs(ttl) ?? 0) }
}

/** The token to ask with; null without a site key (a dev server that answers by itself). `look` is called before anything goes out and throws
 *  when nobody wants the hands any more. */
export async function sessionToken(look: () => void): Promise<string | null> {
  const sitekey = siteKey()
  if (!sitekey) return null
  const left = () => (session ? session.until - Date.now() : 0)
  if (gettingReady && left() < LAST) {
    // (brings a token as well. A check that failed there has had its tries: the request does not make them again. Anything else, it gets its own)
    const no = await gettingReady
    if (no) throw no
  }
  if (left() < RENEW && !gettingReady) {
    coming ??= begin(sitekey, look)
      .then((s) => (session = s))
      .finally(() => { coming = null })
    if (left() < LAST) return (await coming).token
    coming.catch(() => {}) // (the next request sees to it)
  }
  return session!.token
}

/** The server no longer takes this token (another network, for example): the next request gets a new one. */
export function dropSession(token: string | null): void {
  if (session?.token === token) session = null
}

/** Hands have just come: no notice is needed for the next ones. */
export function serverIsReady(): void {
  readyUntil = Date.now() + READY
}

/** The page gives notice that it will ask for hands in a moment, and gets its token ahead: the first ones then come sooner. Nothing about the song goes along,
 *  and whatever becomes of it, nothing is said. `look` as for `sessionToken`; `sure` = will they really? Asked last. */
export function expectHands(look: () => void, sure: () => boolean): void {
  const sitekey = siteKey()
  if (!sitekey || gettingReady || coming || Date.now() < readyUntil || (typeof navigator !== 'undefined' && navigator.onLine === false)) return
  try {
    look()
  } catch {
    return
  }
  if (!sure()) return
  serverIsReady() // (also when it fails: not at every step of a drag)
  gettingReady = begin(sitekey, look, true)
    .then((s) => { session = s }, (e) => (e instanceof CheckFailed ? e : undefined))
    .finally(() => { gettingReady = null })
}
