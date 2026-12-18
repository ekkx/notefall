#!/usr/bin/env node
// Pixel-parity diff of two PNG files or two folders of PNGs (matched by file name).
//   node scripts/perf-diff.mjs <a.png|dirA> <b.png|dirB> [--image <outDir>]
// Prints max / mean abs difference (0..255 per channel), count of pixels differing by more than 1/255 and the count of
// pixels that differ at all. Exit code 1 when anything differs (so it can gate a script).
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { decodePng, diffImages, encodePng } from './perf/png.mjs'

const argv = process.argv.slice(2)
const imgIdx = argv.indexOf('--image')
const outDir = imgIdx >= 0 ? argv.splice(imgIdx, 2)[1] : null
const [a, b] = argv
if (!a || !b) {
  console.error('usage: perf-diff.mjs <a.png|dirA> <b.png|dirB> [--image <outDir>]')
  process.exit(2)
}
const pairs = []
if (statSync(a).isDirectory()) {
  const names = readdirSync(a).filter((f) => f.endsWith('.png'))
  for (const n of names) pairs.push([join(a, n), join(b, n), n])
} else pairs.push([a, b, basename(a)])
if (outDir) mkdirSync(outDir, { recursive: true })
let anyDiff = false
for (const [pa, pb, name] of pairs) {
  const r = diffImages(decodePng(readFileSync(pa)), decodePng(readFileSync(pb)), { image: !!outDir })
  if (!r.identical) anyDiff = true
  console.log(
    `${name}: ${r.width}x${r.height} max=${r.maxAbsDiff} mean=${r.meanAbsDiff.toFixed(5)} >1/255=${r.pixelsOver1} differing=${r.pixelsDiffering} ${r.identical ? 'IDENTICAL' : 'DIFFERENT'}`,
  )
  if (outDir && !r.identical) writeFileSync(join(outDir, `diff-${name}`), encodePng(r.width, r.height, r.diffImage))
}
process.exit(anyDiff ? 1 : 0)
