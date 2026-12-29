// Turnstile, loaded only when something needs it.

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

let script: Promise<TurnstileApi> | null = null
export function loadTurnstile(): Promise<TurnstileApi> {
  script ??= new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    s.async = true
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile')))
    s.onerror = () => {
      script = null
      s.remove()
      reject(new Error('turnstile'))
    }
    document.head.appendChild(s)
  })
  return script
}

export type { TurnstileApi }

/** A check nobody sees (a widget set to invisible): resolves with its token, which is good once and for a few minutes. `look` may throw to call it off
 *  before it begins. */
export async function quietCheck(sitekey: string, action: string, look: () => void): Promise<string> {
  look()
  const api = await loadTurnstile()
  look()
  const el = document.body.appendChild(document.createElement('div'))
  let id: string | undefined
  let late: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<string>((resolve, reject) => {
      const fail = () => reject(new Error('turnstile'))
      late = setTimeout(fail, 30_000)
      id = api.render(el, { sitekey, action, callback: resolve, 'error-callback': fail, 'timeout-callback': fail })
    })
  } finally {
    clearTimeout(late)
    if (id !== undefined) api.remove(id)
    el.remove()
  }
}
