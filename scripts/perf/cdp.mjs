// Minimal Chrome DevTools Protocol client + Chrome launcher (no dependencies; Node >= 22 for the global WebSocket).
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl)
    this.id = 0
    this.pending = new Map()
    this.handlers = []
    this.opened = new Promise((res, rej) => {
      this.ws.addEventListener('open', res)
      this.ws.addEventListener('error', rej)
    })
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data)
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id)
        this.pending.delete(m.id)
        m.error ? rej(new Error(m.error.message)) : res(m.result)
      } else if (m.method) this.handlers.forEach((h) => h(m))
    })
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    return new Promise((res, rej) => this.pending.set(id, { res, rej }))
  }
  on(fn) {
    this.handlers.push(fn)
  }
  close() {
    try {
      this.ws.close()
    } catch {}
  }
}

/** Launch Chrome with a throw-away profile. opts: { dpr, width, height, headless, port } */
export async function launchChrome(opts) {
  const dir = mkdtempSync(join(tmpdir(), 'nf-bench-'))
  const port = opts.port || 9300 + Math.floor(Math.random() * 400)
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${dir}`,
    `--window-size=${opts.width},${opts.height}`,
    `--force-device-scale-factor=${opts.dpr}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--mute-audio', // nothing is ever audible
    '--autoplay-policy=no-user-gesture-required',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-features=CalculateNativeWinOcclusion',
    '--enable-precise-memory-info',
    ...(opts.headless ? ['--headless=new'] : []),
    ...(opts.extraArgs || []),
    'about:blank',
  ]
  const proc = spawn(CHROME, args, { stdio: 'ignore' })
  let version
  for (let i = 0; i < 100; i++) {
    try {
      version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
      break
    } catch {
      await sleep(150)
    }
  }
  if (!version) {
    proc.kill()
    throw new Error('Chrome did not start')
  }
  const browser = new Cdp(version.webSocketDebuggerUrl)
  await browser.opened
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const page = targets.find((t) => t.type === 'page')
  const pageCdp = new Cdp(page.webSocketDebuggerUrl)
  await pageCdp.opened
  return {
    proc,
    browser,
    page: pageCdp,
    version: version.Browser,
    async evaluate(expr, { awaitPromise = true, timeout = 600000 } = {}) {
      const r = await Promise.race([
        pageCdp.send('Runtime.evaluate', { expression: expr, awaitPromise, returnByValue: true }),
        sleep(timeout).then(() => {
          throw new Error('evaluate timeout: ' + expr.slice(0, 80))
        }),
      ])
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
      return r.result.value
    },
    async close() {
      pageCdp.close()
      browser.close()
      proc.kill('SIGTERM')
      await sleep(400)
      if (proc.exitCode === null) proc.kill('SIGKILL')
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {}
    },
  }
}

export { sleep }
