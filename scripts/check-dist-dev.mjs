#!/usr/bin/env node
// Post-build check: dev-only strings must not reach production (`npm run build && node scripts/check-dist-dev.mjs [dist-dir]`).
// Fails (exit 1) and lists every hit with the file and a snippet. Every dev global / flag has to sit behind a literal `import.meta.env.DEV`
// (Vite replaces it with `false` and drops the branch); a guard on another constant (`REAL`, `CAM_AVAILABLE`) is not tree-shaken.
// Add a string here when you add a dev-only global, flag or storage key.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, extname, resolve } from 'node:path'

const dist = resolve(process.argv[2] ?? 'dist')

/** [label, regexp]. Regexps run on the whole file text. */
const PATTERNS = [
  ['window globals __nf*', /__nf[A-Za-z0-9_]*/g],
  ['dev storage keys nf:dev*', /nf:dev[A-Za-z0-9:_-]*/g],
  ['lil-gui', /lil-gui|lilgui/gi],
  ['dev panel title', /notefall dev/g],
  ['real-mode URL flag', /\?real=|[?&]real=1/g],
  ['perf knobs / flags objects', /perfKnobs|perfFlags|knobState|stageTimer/g],
  ['dev tools switch', /devToolsEnabled|setDevTools|devNoAudio|__nfDev/g],
  ['dev-only URL flags', /[?&](?:skindbg|kvn|kopt|koptdyn|farcut|flashsrc|noaa|handSkel|handModel|shadowgrain|keylight|keyglass|keysheen|bakedao|dprcap|adaptive|msaa|fit|ring|cam|camGrain|camGrainSize|camBlur|camCA|camVig|filmed|skin|shadow|ao|aoscale|look|reach|dev|noaa|handModel)=/g],
  ['dev test songs', /__test-songs/g],
]

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) yield* walk(p)
    else if (['.js', '.mjs', '.css', '.html', '.map'].includes(extname(p))) yield p
  }
}

let files
try {
  files = [...walk(dist)]
} catch {
  console.error(`check-dist-dev: cannot read ${dist} (run the build first)`)
  process.exit(2)
}
const hits = []
for (const f of files) {
  if (f.endsWith('.map')) continue
  const text = readFileSync(f, 'utf8')
  for (const [label, re] of PATTERNS) {
    re.lastIndex = 0
    const seen = new Map()
    let m
    while ((m = re.exec(text))) {
      const k = m[0]
      const e = seen.get(k) ?? { n: 0, snippet: text.slice(Math.max(0, m.index - 50), m.index + k.length + 50).replace(/\s+/g, ' ') }
      e.n++
      seen.set(k, e)
    }
    for (const [k, e] of seen) hits.push({ file: f.slice(dist.length + 1), label, match: k, n: e.n, snippet: e.snippet })
  }
}
if (hits.length === 0) {
  console.log(`check-dist-dev: ${files.length} files in ${dist}, no dev-only strings.`)
  process.exit(0)
}
console.error(`check-dist-dev: ${hits.length} dev-only string(s) in ${dist}:\n`)
for (const h of hits) console.error(`  [${h.label}] ${h.match} x${h.n}  ${h.file}\n      ...${h.snippet}...`)
console.error('\nGuard each source site with a literal `import.meta.env.DEV` (same statement or enclosing block), or move it to src/dev/.')
process.exit(1)
