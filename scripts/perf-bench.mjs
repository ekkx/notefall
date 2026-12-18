#!/usr/bin/env node
// notefall performance bench driver. See _local/perf-audit/bench/README.md (in the main checkout).
//
//   node scripts/perf-bench.mjs run --label <name> [--reps 3] [--dprs 1,2] [--scenarios S1,S1d,S2,S3,S4,A]
//                                   [--size 1440x810] [--port 5191] [--url <dev server>] [--headed] [--quick]
//                                   [--out <dir>]
//   node scripts/perf-bench.mjs compare <before.json> <after.json>
//
// Needs: Chrome (CHROME_BIN overrides the path), a dev server (started on --port and stopped afterwards when none
// answers), macOS `footprint` / `ioreg` for the process-memory and GPU-utilisation readouts. Audio is muted three ways:
// Chrome's --mute-audio, store volume 0 (every preset keeps it 0) and, outside S4, the dev "no audio" mode.
import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureServer, footprintMB, gpuUtilPct, openSession } from './perf/session.mjs'
import { sleep } from './perf/cdp.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// The main checkout (parent of git's common dir), so every worktree writes to the same report folder.
const MAIN_CHECKOUT = dirname(
  resolve(ROOT, execSync('git rev-parse --git-common-dir', { cwd: ROOT }).toString().trim()),
)
const argv = process.argv.slice(2)
const cmd = argv[0]
const arg = (k, d) => {
  const i = argv.indexOf('--' + k)
  return i >= 0 ? argv[i + 1] : d
}
const flag = (k) => argv.includes('--' + k)

// ───────── stats helpers ─────────
const med = (xs) => {
  const a = xs.filter((x) => Number.isFinite(x)).sort((x, y) => x - y)
  if (!a.length) return NaN
  const m = a.length >> 1
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2
}
function flatten(o, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(o ?? {})) {
    const p = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'number') out[p] = v
    else if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, p, out)
  }
  return out
}
/** reps: array of result objects -> { path: { median, min, max, spreadPct } } */
function aggregate(reps) {
  const flats = reps.map((r) => flatten(r))
  const keys = new Set(flats.flatMap((f) => Object.keys(f)))
  const out = {}
  for (const k of keys) {
    const xs = flats.map((f) => f[k]).filter((x) => x !== undefined)
    const m = med(xs)
    const mn = Math.min(...xs)
    const mx = Math.max(...xs)
    out[k] = { median: m, min: mn, max: mx, spreadPct: xs.length > 1 && m ? ((mx - mn) / Math.abs(m)) * 100 : 0, n: xs.length }
  }
  return out
}

// ───────── scenario helpers ─────────
async function liveWindow(s, ms) {
  const cpuOf = (list) => Object.fromEntries(['GPU', 'renderer', 'browser'].map((t) => [t, list.filter((p) => p.type === t).reduce((a, p) => a + p.cpuTime, 0)]))
  const m0 = Object.fromEntries((await s.cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
  const c0 = cpuOf(await s.procInfo())
  const wall0 = performance.now()
  const probe = s.ev(`window.__nfBench.liveProbe(${ms})`)
  const util = []
  while (performance.now() - wall0 < ms) {
    const u = gpuUtilPct()
    if (u !== null) util.push(u)
    await sleep(400)
  }
  const p = await probe
  const wall = (performance.now() - wall0) / 1000
  const m1 = Object.fromEntries((await s.cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
  const c1 = cpuOf(await s.procInfo())
  const dt = m1.Timestamp - m0.Timestamp
  return {
    ...p,
    mainThreadBusyPct: ((m1.TaskDuration - m0.TaskDuration) / dt) * 100,
    mainThreadScriptPct: ((m1.ScriptDuration - m0.ScriptDuration) / dt) * 100,
    gpuProcessCpuPct: ((c1.GPU - c0.GPU) / wall) * 100,
    rendererCpuPct: ((c1.renderer - c0.renderer) / wall) * 100,
    systemGpuUtilPct: med(util),
  }
}

async function frames(s, opts) {
  const r = await s.ev(`window.__nfBench.frameBench(${JSON.stringify(opts)})`)
  return r
}

async function memorySnapshot(s) {
  const procs = await s.procInfo()
  const fp = {}
  const rend = procs.filter((p) => p.type === 'renderer').map((p) => ({ pid: p.id, mb: footprintMB(p.id) ?? 0 }))
  rend.sort((a, b) => b.mb - a.mb)
  fp.rendererMB = rend[0]?.mb ?? null // the page's renderer is by far the largest
  const gpu = procs.find((p) => p.type === 'GPU')
  fp.gpuProcessMB = gpu ? footprintMB(gpu.id) : null
  const br = procs.find((p) => p.type === 'browser')
  fp.browserMB = br ? footprintMB(br.id) : null
  fp.totalMB = (fp.rendererMB ?? 0) + (fp.gpuProcessMB ?? 0) + (fp.browserMB ?? 0)
  const pg = await s.ev('window.__nfBench.memory()')
  return {
    ...fp,
    jsHeapUsedMB: pg.jsHeapUsed / 1048576,
    sampleBuffers: pg.samples.count,
    sampleBufferMB: pg.samples.bytes / 1048576,
    estimatedKnownGpuTargetsMB: pg.estimatedKnownGpuTargetBytes / 1048576,
    glGeometries: pg.glGeometries,
    glTextures: pg.glTextures,
    glPrograms: pg.glPrograms,
  }
}

const sizeArg = arg('size', '1440x810').split('x').map(Number)
const quick = flag('quick')
const FRAME_OPTS = { startTime: 20, warmup: quick ? 20 : 40, frames: quick ? 60 : 150 }

const SCENARIOS = {
  // S1: the demo with the look it ships with, playing
  async S1(s) {
    await s.ev(`window.__nfBench.setPreset('demo')`)
    const virtual = await frames(s, FRAME_OPTS)
    await s.ev(`window.__nfBench.seek(20)`)
    await s.ev(`window.__nfBench.play()`)
    await sleep(1500)
    const live = await liveWindow(s, quick ? 3000 : 6000)
    await s.ev(`window.__nfBench.pause()`)
    return { virtual, live }
  },
  // S1d: same song with the factory default look
  async S1d(s) {
    await s.ev(`window.__nfBench.setPreset('default')`)
    return { virtual: await frames(s, FRAME_OPTS) }
  },
  // S2: all non-hand visual effects on
  async S2(s) {
    await s.ev(`window.__nfBench.setPreset('all-effects')`)
    const virtual = await frames(s, FRAME_OPTS)
    await s.ev(`window.__nfBench.seek(20)`)
    await s.ev(`window.__nfBench.play()`)
    await sleep(1500)
    const live = await liveWindow(s, quick ? 3000 : 6000)
    await s.ev(`window.__nfBench.pause()`)
    return { virtual, live }
  },
  // S3: paused, idle (the default look, then the all-effects look)
  async S3(s) {
    await s.ev(`window.__nfBench.setPreset('demo')`)
    await s.ev(`window.__nfBench.pause()`)
    await sleep(800)
    const idle = await liveWindow(s, quick ? 3000 : 8000)
    await s.ev(`window.__nfBench.setPreset('all-effects')`)
    await sleep(800)
    const idleAll = await liveWindow(s, quick ? 3000 : 8000)
    return { idleDemo: idle, idleAllEffects: idleAll }
  },
}

async function runS4(url, dpr) {
  const s = await openSession({ url, dpr, width: sizeArg[0], height: sizeArg[1], noaudio: false, headless: !flag('headed') })
  try {
    await s.ev(`window.__nfBench.loadDemo()`)
    await s.ev(`window.__nfBench.setPreset('demo')`)
    await sleep(1500)
    const stage1 = await memorySnapshot(s) // demo loaded, no samples
    const t0 = performance.now()
    await s.ev(`window.__nfBench.play()`) // loads the samples (muted), starts playback
    const loadSeconds = (performance.now() - t0) / 1000
    await sleep(5000)
    const live = await liveWindow(s, quick ? 3000 : 6000)
    const stage2 = await memorySnapshot(s) // samples loaded, playing
    await s.ev(`window.__nfBench.pause()`)
    await sleep(3000)
    const stage3 = await memorySnapshot(s) // samples loaded, paused
    return { stage1_noSamples: stage1, stage2_samplesPlaying: stage2, stage3_samplesPaused: stage3, sampleLoadAndPlayStartSeconds: loadSeconds, livePlayingWithSamples: live }
  } finally {
    await s.close()
  }
}

async function runAblation(url, dpr, base) {
  const s = await openSession({ url, dpr, width: sizeArg[0], height: sizeArg[1], noaudio: true, headless: !flag('headed') })
  try {
    await s.ev(`window.__nfBench.loadDemo()`)
    return await s.ev(`window.__nfBench.ablate(${JSON.stringify({ base, rounds: quick ? 1 : 3, ...FRAME_OPTS, warmup: 25, frames: quick ? 40 : 70 })})`)
  } finally {
    await s.close()
  }
}

// ───────── run ─────────
async function run() {
  const label = arg('label', 'run')
  const reps = Number(arg('reps', quick ? 2 : 3))
  const dprs = arg('dprs', '1,2').split(',').map(Number)
  const wanted = new Set(arg('scenarios', 'S1,S1d,S2,S3,S4,A').split(','))
  const server = await ensureServer({ port: Number(arg('port', 5191)), url: arg('url') })
  const date = new Date().toISOString().slice(0, 10)
  const outDir = arg('out', join(MAIN_CHECKOUT, '_local/perf-audit/bench'))
  mkdirSync(outDir, { recursive: true })
  const base = (() => {
    const u = []
    for (let i = 0; i < 4; i++) {
      u.push(gpuUtilPct())
    }
    return u
  })()
  const env = {
    date: new Date().toISOString(),
    label,
    commit: tryExec('git rev-parse --short HEAD'),
    dirty: tryExec('git status --porcelain') !== '',
    branch: tryExec('git branch --show-current'),
    machine: `${os.cpus()[0].model}, ${(os.totalmem() / 2 ** 30).toFixed(0)} GB`,
    os: `${os.type()} ${os.release()}`,
    node: process.version,
    cssViewport: sizeArg.join('x'),
    dprs,
    reps,
    headless: !flag('headed'),
    quick,
    systemGpuUtilBeforeStart: base,
  }
  if (med(base) > 25) console.error(`[bench] WARNING: the GPU is ${med(base)}% busy before the bench starts (other apps / agents). Frame times will be inflated and noisy.`)
  const results = { env, dprs: {} }
  try {
    for (const dpr of dprs) {
      const per = { reps: {} }
      results.dprs[dpr] = per
      // one fresh Chrome per repetition for S1..S3 (shared page), another per repetition for S4
      for (let rep = 0; rep < reps; rep++) {
        console.error(`[bench] dpr ${dpr} rep ${rep + 1}/${reps}`)
        const r = {}
        if (['S1', 'S1d', 'S2', 'S3'].some((x) => wanted.has(x))) {
          const s = await openSession({ url: server.url, dpr, width: sizeArg[0], height: sizeArg[1], noaudio: true, headless: !flag('headed') })
          try {
            r.rendererInfo = await s.ev('window.__nfBench.info()')
            r.demo = await s.ev('window.__nfBench.loadDemo()')
            for (const name of ['S1', 'S1d', 'S2', 'S3']) {
              if (!wanted.has(name)) continue
              console.error(`[bench]   ${name}`)
              r[name] = await SCENARIOS[name](s)
            }
          } finally {
            await s.close()
          }
        }
        if (wanted.has('S4')) {
          console.error('[bench]   S4 (memory, samples loaded, muted)')
          r.S4 = await runS4(server.url, dpr)
        }
        per.reps[rep] = r
      }
      if (wanted.has('A') && dpr === dprs[0]) {
        per.ablation = {}
        for (const b of ['demo', 'all-effects']) {
          console.error(`[bench]   ablation base=${b}`)
          per.ablation[b] = await runAblation(server.url, dpr, b)
        }
      }
      per.aggregate = {}
      const repList = Object.values(per.reps)
      for (const sc of ['S1', 'S1d', 'S2', 'S3', 'S4']) {
        const rs = repList.map((r) => r[sc]).filter(Boolean)
        if (rs.length) per.aggregate[sc] = aggregate(rs)
      }
    }
  } finally {
    await server.stop()
  }
  const jsonPath = join(outDir, `${date}-${label}.json`)
  writeFileSync(jsonPath, JSON.stringify(results, null, 1))
  const md = renderMd(results)
  writeFileSync(join(outDir, `${date}-${label}.md`), md)
  console.log(md)
  console.error(`[bench] wrote ${jsonPath}`)
}

function tryExec(c) {
  try {
    return execSync(c, { cwd: ROOT, encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

// ───────── report ─────────
const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '-')
const f0 = (v) => (Number.isFinite(v) ? Math.round(v).toLocaleString('en-US') : '-')
/** rows: [label, scenario, path, fmt, unit] */
const ROWS = [
  ['S1 demo look: frame, forced GPU sync (median)', 'S1', 'virtual.syncMs.median', f1, 'ms'],
  ['S1 p25 (robust to GPU contention)', 'S1', 'virtual.syncMs.p25', f1, 'ms'],
  ['S1 p90', 'S1', 'virtual.syncMs.p90', f1, 'ms'],
  ['S1 min (best frame)', 'S1', 'virtual.syncMs.min', f1, 'ms'],
  ['S1 JS+submit per frame', 'S1', 'virtual.jsMs.median', f1, 'ms'],
  ['S1 GPU tail after JS (lower bound of GPU time)', 'S1', 'virtual.gpuTailMs.median', f1, 'ms'],
  ['S1 draw calls / frame', 'S1', 'virtual.drawCalls.median', f0, ''],
  ['S1 triangles / frame', 'S1', 'virtual.triangles.median', f0, ''],
  ['S1 live: scene frames/s', 'S1', 'live.sceneFramesPerSec', f1, '/s'],
  ['S1 live: main thread busy', 'S1', 'live.mainThreadBusyPct', f1, '%'],
  ['S1 live: GPU process CPU', 'S1', 'live.gpuProcessCpuPct', f1, '% of 1 core'],
  ['S1 live: system GPU util (all apps)', 'S1', 'live.systemGpuUtilPct', f0, '%'],
  ['S1d factory look: frame sync (median)', 'S1d', 'virtual.syncMs.median', f1, 'ms'],
  ['S1d p25', 'S1d', 'virtual.syncMs.p25', f1, 'ms'],
  ['S1d draw calls / frame', 'S1d', 'virtual.drawCalls.median', f0, ''],
  ['S2 all effects: frame sync (median)', 'S2', 'virtual.syncMs.median', f1, 'ms'],
  ['S2 p25 (robust to GPU contention)', 'S2', 'virtual.syncMs.p25', f1, 'ms'],
  ['S2 p90', 'S2', 'virtual.syncMs.p90', f1, 'ms'],
  ['S2 min (best frame)', 'S2', 'virtual.syncMs.min', f1, 'ms'],
  ['S2 JS+submit per frame', 'S2', 'virtual.jsMs.median', f1, 'ms'],
  ['S2 draw calls / frame', 'S2', 'virtual.drawCalls.median', f0, ''],
  ['S2 triangles / frame', 'S2', 'virtual.triangles.median', f0, ''],
  ['S2 programs / textures / geometries', 'S2', 'virtual.programs', f0, 'programs'],
  ['S2 live: scene frames/s', 'S2', 'live.sceneFramesPerSec', f1, '/s'],
  ['S2 live: main thread busy', 'S2', 'live.mainThreadBusyPct', f1, '%'],
  ['S2 live: GPU process CPU', 'S2', 'live.gpuProcessCpuPct', f1, '% of 1 core'],
  ['S3 paused idle (demo look): scene frames/s', 'S3', 'idleDemo.sceneFramesPerSec', f1, '/s'],
  ['S3 gl.render calls/s', 'S3', 'idleDemo.glRenderCallsPerSec', f0, '/s'],
  ['S3 main thread busy', 'S3', 'idleDemo.mainThreadBusyPct', f1, '%'],
  ['S3 GPU process CPU', 'S3', 'idleDemo.gpuProcessCpuPct', f1, '% of 1 core'],
  ['S3 system GPU util (all apps)', 'S3', 'idleDemo.systemGpuUtilPct', f0, '%'],
  ['S3 paused idle (all effects): scene frames/s', 'S3', 'idleAllEffects.sceneFramesPerSec', f1, '/s'],
  ['S3 all effects: main thread busy', 'S3', 'idleAllEffects.mainThreadBusyPct', f1, '%'],
  ['S3 all effects: GPU process CPU', 'S3', 'idleAllEffects.gpuProcessCpuPct', f1, '% of 1 core'],
  ['S4 stage 1 (demo, no samples): renderer footprint', 'S4', 'stage1_noSamples.rendererMB', f0, 'MB'],
  ['S4 stage 1: GPU process footprint', 'S4', 'stage1_noSamples.gpuProcessMB', f0, 'MB'],
  ['S4 stage 1: total (renderer+GPU+browser)', 'S4', 'stage1_noSamples.totalMB', f0, 'MB'],
  ['S4 stage 2 (samples loaded, playing, muted): renderer footprint', 'S4', 'stage2_samplesPlaying.rendererMB', f0, 'MB'],
  ['S4 stage 2: GPU process footprint', 'S4', 'stage2_samplesPlaying.gpuProcessMB', f0, 'MB'],
  ['S4 stage 2: total (renderer+GPU+browser)', 'S4', 'stage2_samplesPlaying.totalMB', f0, 'MB'],
  ['S4 stage 2: JS heap used', 'S4', 'stage2_samplesPlaying.jsHeapUsedMB', f0, 'MB'],
  ['S4 stage 2: decoded sample buffers (sum)', 'S4', 'stage2_samplesPlaying.sampleBufferMB', f0, 'MB'],
  ['S4 stage 2: sample buffer count', 'S4', 'stage2_samplesPlaying.sampleBuffers', f0, ''],
  ['S4 stage 2: est. known GPU targets (analytic)', 'S4', 'stage2_samplesPlaying.estimatedKnownGpuTargetsMB', f0, 'MB'],
  ['S4 stage 3 (paused): renderer footprint', 'S4', 'stage3_samplesPaused.rendererMB', f0, 'MB'],
  ['S4 sample load + play start', 'S4', 'sampleLoadAndPlayStartSeconds', f1, 's'],
  ['S4 live (samples, playing): scene frames/s', 'S4', 'livePlayingWithSamples.sceneFramesPerSec', f1, '/s'],
  ['S4 live: main thread busy', 'S4', 'livePlayingWithSamples.mainThreadBusyPct', f1, '%'],
]

function renderMd(res) {
  const e = res.env
  let md = `# notefall bench: ${e.label}\n\n`
  md += `- date ${e.date}; commit ${e.commit}${e.dirty ? ' (dirty)' : ''} on ${e.branch}\n`
  md += `- machine ${e.machine}; ${e.os}; node ${e.node}; ${e.headless ? 'headless' : 'headed'} Chrome; CSS viewport ${e.cssViewport}; ${e.reps} repetitions${e.quick ? ' (quick mode)' : ''}\n`
  md += `- system GPU utilisation before start (ioreg, all apps): ${e.systemGpuUtilBeforeStart.join(', ')} %${med(e.systemGpuUtilBeforeStart) > 25 ? ' **WARNING: GPU contended, frame times inflated**' : ''}\n\n`
  for (const [dpr, per] of Object.entries(res.dprs)) {
    const ri = Object.values(per.reps)[0]?.rendererInfo
    md += `## DPR ${dpr}${ri ? ` (drawing buffer ${ri.drawingBuffer.join('x')}; ${ri.glRenderer})` : ''}\n\n`
    md += `| metric | median | min | max | spread | unit |\n|---|---:|---:|---:|---:|---|\n`
    for (const [label, sc, path, fmt, unit] of ROWS) {
      const a = per.aggregate?.[sc]?.[path]
      if (!a) continue
      const warn = a.spreadPct > 10 ? ' ⚠' : ''
      md += `| ${label} | ${fmt(a.median)} | ${fmt(a.min)} | ${fmt(a.max)} | ${a.n > 1 ? a.spreadPct.toFixed(0) + '%' + warn : '-'} | ${unit} |\n`
    }
    md += `\n"spread" = (max - min) / median over repetitions; ⚠ = more than 10 %.\n\n`
    if (per.ablation) {
      for (const [b, ab] of Object.entries(per.ablation)) {
        md += `### Per-feature cost, base "${b}" (DPR ${dpr}, ${ab.rounds} interleaved rounds)\n\n`
        md += `Base frame (forced sync, p25): ${f1(ab.baseSyncMs)} ms, JS ${f1(ab.baseJsMs)} ms, ${f0(ab.baseDrawCalls)} draw calls. Cost = p25 frame time with the feature ON minus OFF (median over rounds).\n\n`
        md += `| feature | on in base | cost sync ms | cost JS ms | draw calls delta | round spread ms |\n|---|---|---:|---:|---:|---:|\n`
        for (const x of ab.features.slice().sort((p, q) => q.costSyncMs - p.costSyncMs))
          md += `| ${x.feature} | ${x.onInBase ? 'yes' : 'no'} | ${f1(x.costSyncMs)} | ${f1(x.costJsMs)} | ${x.onInBase ? '-' : '+'}${f0(Math.abs(x.drawCallsDelta))} | ${f1(x.flippedSpreadMs)} |\n`
        md += '\n'
      }
    }
  }
  return md
}

// ───────── compare ─────────
function compare(aPath, bPath) {
  const A = JSON.parse(readFileSync(aPath, 'utf8'))
  const B = JSON.parse(readFileSync(bPath, 'utf8'))
  console.log(`before: ${A.env.label} (${A.env.commit})  after: ${B.env.label} (${B.env.commit})\n`)
  for (const dpr of Object.keys(A.dprs)) {
    if (!B.dprs[dpr]) continue
    console.log(`DPR ${dpr}`)
    console.log('metric'.padEnd(66) + 'before'.padStart(10) + 'after'.padStart(10) + 'delta'.padStart(10) + '  note')
    for (const [label, sc, path, fmt] of ROWS) {
      const a = A.dprs[dpr].aggregate?.[sc]?.[path]
      const b = B.dprs[dpr].aggregate?.[sc]?.[path]
      if (!a || !b) continue
      const d = a.median ? ((b.median - a.median) / Math.abs(a.median)) * 100 : NaN
      // a change smaller than both runs' own spread is noise
      const noise = Math.max(a.spreadPct, b.spreadPct)
      const note = Number.isFinite(d) && Math.abs(d) < noise ? `within noise (spread ${noise.toFixed(0)}%)` : ''
      console.log(label.padEnd(66) + fmt(a.median).padStart(10) + fmt(b.median).padStart(10) + (Number.isFinite(d) ? (d >= 0 ? '+' : '') + d.toFixed(1) + '%' : '-').padStart(10) + '  ' + note)
    }
    console.log()
  }
}

if (cmd === 'run') {
  await run().then(
    () => process.exit(0),
    (e) => {
      console.error(e)
      process.exit(1)
    },
  )
} else if (cmd === 'compare') {
  compare(argv[1], argv[2])
} else {
  console.error('usage: perf-bench.mjs run --label <name> [...] | compare <before.json> <after.json>')
  process.exit(2)
}
