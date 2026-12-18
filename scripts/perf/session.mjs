// Shared plumbing for the perf scripts: dev server, a Chrome page with the bench API, process readouts.
import { spawn, spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchChrome, sleep } from './cdp.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

async function reachable(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(2000) })
    return r.ok
  } catch {
    return false
  }
}

/** Use the server at `url`, else start `vite` on `port` (strictPort) from this checkout and stop it later. */
export async function ensureServer({ port = 5191, url } = {}) {
  if (url) {
    if (!(await reachable(url))) throw new Error('nothing answers at ' + url)
    return { url, stop: async () => {} }
  }
  const u = `http://localhost:${port}/`
  if (await reachable(u)) {
    console.error(`[bench] using the dev server already running on ${u} (will not stop it)`)
    return { url: u, stop: async () => {} }
  }
  let nm = resolve(root, 'node_modules')
  try {
    nm = realpathSync(nm) // worktrees symlink node_modules to another checkout: Vite must be allowed to serve from it
  } catch {}
  const proc = spawn(process.execPath, [resolve(nm, 'vite/bin/vite.js'), '--port', String(port), '--strictPort'], {
    cwd: root,
    env: { ...process.env, NF_VITE_FS_ALLOW: nm },
    stdio: 'ignore',
  })
  for (let i = 0; i < 100; i++) {
    if (await reachable(u)) break
    await sleep(300)
  }
  if (!(await reachable(u))) {
    proc.kill()
    throw new Error('dev server did not start on ' + u)
  }
  console.error(`[bench] started dev server on ${u} (pid ${proc.pid})`)
  return {
    url: u,
    stop: async () => {
      proc.kill('SIGTERM')
      await sleep(300)
    },
  }
}

export function gpuUtilPct() {
  const r = spawnSync('ioreg', ['-r', '-d', '1', '-c', 'IOAccelerator'], { encoding: 'utf8' })
  const m = /"Device Utilization %"=(\d+)/.exec(r.stdout || '')
  return m ? Number(m[1]) : null
}

export function footprintMB(pid) {
  const r = spawnSync('footprint', ['--format', 'bytes', String(pid)], { encoding: 'utf8' })
  const m = /Footprint: (\d+) B/.exec(r.stdout || '')
  return m ? Number(m[1]) / 1048576 : null
}

/**
 * Chrome page with the app loaded and `window.__nfBench` ready.
 * opts: { url, dpr, width, height, noaudio, headless }
 */
export async function openSession({ url, dpr = 1, width = 1440, height = 810, noaudio = true, headless = true, beforeLoad = '' }) {
  const chrome = await launchChrome({ dpr: 1, width, height, headless })
  const page = chrome.page
  await page.send('Page.enable')
  await page.send('Performance.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false })
  await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `localStorage.setItem('nf:dev','1');localStorage.setItem('nf:dev:noaudio','${noaudio ? 1 : 0}')`,
  })
  if (beforeLoad) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: beforeLoad })
  await page.send('Page.navigate', { url: url + '?dev=1' })
  for (let i = 0; ; i++) {
    const ok = await chrome.evaluate('!!(window.__nfBench && window.__nfBench.ready())').catch(() => false)
    if (ok) break
    if (i > 200) throw new Error('app did not come up')
    await sleep(300)
  }
  const ev = async (expr) => {
    const json = await chrome.evaluate(`(async()=>JSON.stringify(await (${expr})))()`)
    return json === undefined ? undefined : JSON.parse(json)
  }
  const procInfo = async () => (await chrome.browser.send('SystemInfo.getProcessInfo')).processInfo
  return { chrome, ev, procInfo, close: () => chrome.close(), cdp: page }
}
