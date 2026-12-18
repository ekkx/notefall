#!/usr/bin/env node
// Main-thread cost of live playback (not GPU): CPU time per second, GC events, React commits, per-rep numbers as JSON.
//   node scripts/perf-cpu.mjs --url http://localhost:5194/ [--preset demo] [--patch-file p.json] [--timeline] [--secs 8]
//                             [--reps 3] [--from 20] [--out result.json]
// Needs a dev server (React's devtools hook counts commits; the page is opened with a stub hook).
import { writeFileSync, readFileSync } from 'node:fs'
import { openSession } from './perf/session.mjs'
import { sleep } from './perf/cdp.mjs'

const arg = (k, d) => {
  const i = process.argv.indexOf('--' + k)
  return i >= 0 ? process.argv[i + 1] : d
}
const flag = (k) => process.argv.includes('--' + k)
const url = arg('url', 'http://localhost:5194/')
const secs = Number(arg('secs', 8))
const reps = Number(arg('reps', 3))
const from = Number(arg('from', 20))
const patchFile = arg('patch-file')
const patch = patchFile ? JSON.parse(readFileSync(patchFile, 'utf8')) : {}
const hook = `(()=>{window.__commits=0;window.__REACT_DEVTOOLS_GLOBAL_HOOK__={supportsFiber:true,renderers:new Map(),inject(r){this.renderers.set(1,r);return 1},onCommitFiberRoot(){window.__commits++},onCommitFiberUnmount(){},onPostCommitFiberRoot(){},checkDCE(){}}})()`

const results = []
for (let rep = 0; rep < reps; rep++) {
  const s = await openSession({ url, dpr: 1, noaudio: true, headless: true, beforeLoad: hook })
  try {
    await s.ev(`window.__nfBench.loadDemo()`)
    await s.ev(`window.__nfBench.setPreset(${JSON.stringify(arg('preset', 'demo'))}, ${JSON.stringify(patch)})`)
    if (flag('timeline')) {
      await s.ev(`(window.__nfDev.store.getState().updateSettings({ timelineEditorOpen: true }), 1)`)
      await sleep(800)
    }
    await s.ev(`(window.__nfBench.seek(${from}), 1)`)
    await sleep(500)
    const events = []
    s.chrome.browser.on((m) => {
      if (m.method === 'Tracing.dataCollected') events.push(...m.params.value)
    })
    await s.ev(`window.__nfBench.play()`)
    await sleep(2500) // warm-up
    const m0 = Object.fromEntries((await s.cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]))
    const c0 = await s.ev('window.__commits')
    const r0 = await s.ev('window.__tlRenders || 0')
    await s.chrome.browser.send('Tracing.start', { categories: 'v8,devtools.timeline', transferMode: 'ReportEvents' })
    const t0 = Date.now()
    await sleep(secs * 1000)
    const wall = (Date.now() - t0) / 1000
    const m1 = Object.fromEntries((await s.cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]))
    const c1 = await s.ev('window.__commits')
    const r1 = await s.ev('window.__tlRenders || 0')
    const done = new Promise((res) => s.chrome.browser.on((m) => m.method === 'Tracing.tracingComplete' && res()))
    await s.chrome.browser.send('Tracing.end')
    await done
    const gc = events.filter((e) => /^(MinorGC|MajorGC|V8\.GC_MC_BACKGROUND_MARKING|V8\.GCScavenger)$/.test(e.name) && e.ph === 'X')
    const minor = events.filter((e) => e.name === 'MinorGC')
    const major = events.filter((e) => e.name === 'MajorGC')
    const sum = (a) => a.reduce((x, e) => x + (e.dur || 0), 0) / 1000
    const frames = await s.ev('0')
    results.push({
      wall,
      mainMsPerSec: ((m1.TaskDuration - m0.TaskDuration) / wall) * 1000,
      scriptMsPerSec: ((m1.ScriptDuration - m0.ScriptDuration) / wall) * 1000,
      layoutMsPerSec: ((m1.LayoutDuration - m0.LayoutDuration) / wall) * 1000,
      styleMsPerSec: ((m1.RecalcStyleDuration - m0.RecalcStyleDuration) / wall) * 1000,
      commitsPerSec: (c1 - c0) / wall,
      timelineRendersPerSec: (r1 - r0) / wall,
      minorGcPerSec: minor.length / wall,
      majorGcPerSec: major.length / wall,
      gcMsPerSec: sum(minor.concat(major)) / wall,
      gcMaxPauseMs: Math.max(0, ...minor.concat(major).map((e) => (e.dur || 0) / 1000)),
      heapGrowthMB: (m1.JSHeapUsedSize - m0.JSHeapUsedSize) / 1048576,
      allocPerSecMB: undefined,
    })
    console.error('rep', rep, JSON.stringify(results[rep]))
  } finally {
    await s.close()
  }
}
const med = (k) => {
  const a = results.map((r) => r[k]).filter((v) => v !== undefined).sort((x, y) => x - y)
  return a[Math.floor((a.length - 1) / 2)]
}
const mn = (k) => Math.min(...results.map((r) => r[k]))
const summary = {}
for (const k of Object.keys(results[0])) summary[k] = { median: med(k), min: mn(k) }
console.log(JSON.stringify(summary, null, 1))
if (arg('out')) writeFileSync(arg('out'), JSON.stringify({ args: process.argv.slice(2), results, summary }, null, 1))
process.exit(0)
