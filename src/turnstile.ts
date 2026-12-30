// Turnstile, loaded only when something needs it. Both the script and a check can hang or fail for no reason: each is given a limit and one more try, never
// more.
import { CheckFailed } from './checkFailed'

interface TurnstileApi {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string
  reset: (id: string) => void
  remove: (id: string) => void
}
declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

/** The script has this long to arrive (ms), a check this long to answer. */
const LOAD_WAIT = 15_000
const ANSWER_WAIT = 30_000
/** A refusal comes at once; an error that took this long (ms) is a line or a host that fails. */
const AT_ONCE = 1000
/** How long our own server has to answer when asked whether the line is up (ms). */
const LINE_WAIT = 3000

/** Does a request to our own server go through? Without that, a script that could not be had says nothing about what stands in its way. */
const lineUp = (): Promise<boolean> => fetch('/favicon.svg', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(LINE_WAIT) }).then((r) => r.ok, () => false)

let script: Promise<TurnstileApi> | null = null
/** what those who wait for the script gave to be asked before it is fetched once more */
let looks: (() => void)[] = []

/** `look` may throw to say that this caller does not want it any more: it is fetched again only while someone does. */
export function loadTurnstile(look: () => void = () => {}): Promise<TurnstileApi> {
  looks.push(look)
  script ??= new Promise((resolve, reject) => {
    let late = 0
    let wait: ReturnType<typeof setTimeout> | undefined
    const got = (api: TurnstileApi) => { clearTimeout(wait); looks = []; resolve(api) }
    const give = (why: unknown) => { script = null; looks = []; reject(why) }
    const wanted = (): unknown => {
      let no: unknown
      const some = looks.some((l) => { try { l(); return true } catch (e) { no = e; return false } })
      return some ? null : no
    }
    const add = (tries: number) => {
      const s = document.createElement('script')
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      s.async = true
      const since = performance.now()
      let over = false
      const next = (timedOut: boolean) => {
        if (over) return
        over = true
        clearTimeout(wait)
        s.remove()
        if (timedOut || performance.now() - since >= AT_ONCE) late++
        if (window.turnstile) return got(window.turnstile)
        if (tries > 1) {
          const no = wanted()
          return no ? give(no) : add(tries - 1)
        }
        void (late ? Promise.resolve(false) : lineUp()).then((blocked) => give(new CheckFailed('script', blocked)))
      }
      // (a script given up may still arrive: it serves as well)
      s.onload = () => (window.turnstile ? got(window.turnstile) : next(false))
      s.onerror = () => next(false)
      wait = setTimeout(() => next(true), LOAD_WAIT)
      document.head.appendChild(s)
    }
    add(2)
  })
  return script
}

export type { TurnstileApi }

/** A check nobody sees (a widget set to invisible): resolves with its token, which is good once and for a few minutes. One that fails or does not answer is
 *  made once more. `look` may throw to call it off before it begins. Rejects with `CheckFailed`. */
export async function quietCheck(sitekey: string, action: string, look: () => void): Promise<string> {
  look()
  const api = await loadTurnstile(look)
  for (let tries = 2; ; ) {
    look()
    try {
      return await oneCheck(api, sitekey, action)
    } catch {
      if (!--tries) throw new CheckFailed('check')
    }
  }
}

async function oneCheck(api: TurnstileApi, sitekey: string, action: string): Promise<string> {
  const el = document.body.appendChild(document.createElement('div'))
  let id: string | undefined
  let late: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<string>((resolve, reject) => {
      const fail = () => reject(new Error('turnstile'))
      late = setTimeout(fail, ANSWER_WAIT)
      id = api.render(el, { sitekey, action, callback: resolve, 'error-callback': fail, 'timeout-callback': fail })
    })
  } finally {
    clearTimeout(late)
    if (id !== undefined) api.remove(id)
    el.remove()
  }
}
