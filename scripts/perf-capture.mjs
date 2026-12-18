#!/usr/bin/env node
// Deterministic frame capture through the exporter's path (VirtualClock + r3f.advance), saved as PNG.
//   node scripts/perf-capture.mjs --out <dir> [--times 2,6,12] [--size 960x540] [--fps 30] [--preset demo|all-effects|default]
//                                 [--no-seed] [--patch json | --patch-file path] [--port 5191] [--url http://localhost:5191/] [--dpr 1]
// Starts the dev server only when nothing answers on the URL (and stops it afterwards).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { encodePng } from './perf/png.mjs'
import { openSession, ensureServer } from './perf/session.mjs'

const arg = (k, d) => {
  const i = process.argv.indexOf('--' + k)
  return i >= 0 ? process.argv[i + 1] : d
}
const flag = (k) => process.argv.includes('--' + k)
const out = arg('out')
if (!out) {
  console.error('usage: perf-capture.mjs --out <dir> [--times 2,6,12] [--size 960x540] [--fps 30] [--preset demo] [--no-seed]')
  process.exit(2)
}
const [w, h] = arg('size', '960x540').split('x').map(Number)
const times = arg('times', '2,6,12').split(',').map(Number)
const server = await ensureServer({ port: Number(arg('port', 5191)), url: arg('url') })
let s
try {
  s = await openSession({ url: server.url, dpr: Number(arg('dpr', 1)), noaudio: true, headless: !flag('headed') })
  await s.ev(`window.__nfBench.loadDemo()`)
  // --patch '<json>' (or --patch-file <path>): settings applied on top of the preset (colouring modes, keyframes, ...)
  const patchFile = arg('patch-file')
  const patch = patchFile ? JSON.parse(readFileSync(patchFile, 'utf8')) : arg('patch') ? JSON.parse(arg('patch')) : {}
  await s.ev(`window.__nfBench.setPreset(${JSON.stringify(arg('preset', 'demo'))}, ${JSON.stringify(patch)})`)
  const frames = await s.ev(
    `window.__nfBench.capture(${JSON.stringify({ width: w, height: h, fps: Number(arg('fps', 30)), times, seedRandom: !flag('no-seed') })})`,
  )
  mkdirSync(out, { recursive: true })
  for (const f of frames) {
    const rgba = Buffer.from(f.rgbaBase64, 'base64')
    // readPixels is bottom-up: flip to top-down
    const flipped = new Uint8Array(rgba.length)
    const stride = f.width * 4
    for (let y = 0; y < f.height; y++) flipped.set(rgba.subarray((f.height - 1 - y) * stride, (f.height - y) * stride), y * stride)
    const name = `t${String(f.time).replace('.', '_')}.png`
    writeFileSync(join(out, name), encodePng(f.width, f.height, flipped))
    console.log('wrote', join(out, name))
  }
} finally {
  await s?.close()
  await server.stop()
}
process.exit(0)
