#!/usr/bin/env node
// Retained memory after sweeping the realistic-surface irregularity slider up and down (the bake cache).
//   node scripts/perf-surface.mjs --url http://localhost:5194/ [--set scales|volcanic]
import { openSession, footprintMB } from './perf/session.mjs'
import { sleep } from './perf/cdp.mjs'
const arg = (k, d) => {
  const i = process.argv.indexOf('--' + k)
  return i >= 0 ? process.argv[i + 1] : d
}
const set = arg('set', 'scales')
const s = await openSession({ url: arg('url', 'http://localhost:5194/'), dpr: 1, noaudio: true })
const gpuMB = async () => {
  const g = (await s.procInfo()).find((p) => p.type === 'GPU')
  return g ? footprintMB(g.id) : null
}
try {
  await s.ev(`window.__nfBench.loadDemo()`)
  await s.ev(`window.__nfBench.setPreset('demo')`)
  const mem = async () => {
    const m = await s.ev(`window.__nfBench.memory()`)
    return { textures: m.glTextures, jsHeapMB: +(m.jsHeapUsed / 1048576).toFixed(1), gpuMB: +(await gpuMB()).toFixed(0) }
  }
  console.log('start', JSON.stringify(await mem()))
  await s.ev(`window.__nfBench.setSettings({ noteMaterial: 'realistic', noteSurface: ${JSON.stringify(set)}, noteSurfaceIrregularity: 0 })`)
  await sleep(800)
  console.log('realistic on', JSON.stringify(await mem()))
  let bakeMs = []
  for (const dir of [1, -1]) {
    for (let i = dir > 0 ? 1 : 19; i >= 0 && i <= 20; i += dir) {
      const t0 = await s.ev('performance.now()')
      await s.ev(`window.__nfBench.setSettings({ noteSurfaceIrregularity: ${i / 20} })`)
      await sleep(150)
      bakeMs.push(Math.round((await s.ev('performance.now()')) - t0 - 150))
    }
  }
  await sleep(1500)
  console.log('after sweep up + down (21 values)', JSON.stringify(await mem()))
  console.log('settle + call ms per step', bakeMs.join(','))
} finally {
  await s.close()
}
process.exit(0)
