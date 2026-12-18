// Performance bench API (dev builds only: `boot.ts` imports this behind `import.meta.env.DEV`, so nothing here reaches
// `dist`). Exposes `window.__nfBench` for scripts/perf-bench.mjs and for the console. See _local/perf-audit/bench/README.md.
//
// Frames are stepped through the SAME path the video exporter uses (`enterSceneExportMode` + `VirtualClock` +
// `audioEngine.beginExportPlayback` + `r3f.advance(t, true)`), so a measurement or a capture is a pure function of the
// song time and does not depend on rAF cadence. The hands are never enabled here (every preset sets handsEnabled false).
import { audioEngine } from '../audio/engine'
import { VirtualClock, resetActiveClock, setActiveClock } from '../audio/clock'
import { pauseSong, playSong } from '../audio/playback'
import { yieldToEventLoop } from '../export/async'
import { enterSceneExportMode } from '../export/sceneExportMode'
import { DEMOS } from '../demos'
import { loadDemoProject } from '../projects/actions'
import { getR3FState } from '../scene/exportBridge'
import { defaultSettings, useStore, type Settings } from '../store'

type Patch = Partial<Settings>

// ───────── presets ─────────

/** Every optional, non-hand visual effect on (the S2 look). */
const ALL_EFFECTS: Patch = {
  floorReflectionEnabled: true,
  floorReflectionOpacity: 0.6,
  noteRaysEnabled: true,
  floatLightsEnabled: true,
  bloomEnabled: true,
  noteMaterial: 'reflective',
  flashEnabled: true,
  particlesEnabled: true,
  particleWispsEnabled: true,
  particleStarsEnabled: true,
  hitLineEnabled: true,
  handsEnabled: false,
}

/** Presets are applied on top of what the loaded demo set (`demo`) or on top of the factory defaults (`default`). */
export type PresetName = 'demo' | 'default' | 'all-effects' | 'flat'

let demoLook: Settings | null = null

function applyPatch(patch: Patch): void {
  useStore.setState((s) => ({ settings: { ...s.settings, ...patch, handsEnabled: false } }))
}

function setPreset(name: PresetName, extra: Patch = {}): void {
  if (!demoLook) demoLook = { ...useStore.getState().settings }
  const keep: Patch = { volume: 0 } // never audible, whatever a preset says
  if (name === 'demo') useStore.setState((s) => ({ settings: { ...demoLook!, ...keep, handsEnabled: false, settingsKeyframes: s.settings.settingsKeyframes, ...extra } }))
  else if (name === 'default') applyPatch({ ...defaultSettings, settingsKeyframes: demoLook.settingsKeyframes, ...keep, ...extra })
  else if (name === 'all-effects') applyPatch({ ...demoLook, ...ALL_EFFECTS, ...keep, ...extra })
  else applyPatch({ ...demoLook, noteMaterial: 'flat', ...keep, ...extra })
}

// ───────── helpers ─────────

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const raf = () => new Promise<number>((r) => requestAnimationFrame(r))

async function settle(): Promise<void> {
  // let React mount / unmount the toggled scene components, then draw a couple of frames in the live loop
  for (let i = 0; i < 4; i++) await raf()
  await sleep(50)
}

function stats(xs: number[]) {
  const a = xs.slice().sort((x, y) => x - y)
  const q = (p: number) => {
    if (a.length === 0) return NaN
    const i = (a.length - 1) * p
    const lo = Math.floor(i)
    const hi = Math.ceil(i)
    return a[lo] + (a[hi] - a[lo]) * (i - lo)
  }
  const mean = a.reduce((s, v) => s + v, 0) / (a.length || 1)
  return { n: a.length, p10: q(0.1), p25: q(0.25), median: q(0.5), p90: q(0.9), p99: q(0.99), iqr: q(0.75) - q(0.25), min: a[0], max: a[a.length - 1], mean }
}

function r3fOrThrow() {
  const r3f = getR3FState()
  if (!r3f) throw new Error('scene not mounted')
  return r3f
}

/** Park the live loop: transport paused, no engine playback. */
function parkTransport(): void {
  if (useStore.getState().transport === 'playing') pauseSong()
}

let seeded = false
function seedRandom(seed: number): () => void {
  const orig = Math.random
  let s = seed >>> 0
  Math.random = () => {
    // mulberry32
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  seeded = true
  return () => {
    Math.random = orig
    seeded = false
  }
}

type Session = {
  step: (t: number) => void
  end: () => void
  gl: ReturnType<typeof r3fOrThrow>['gl']
  advance: ReturnType<typeof r3fOrThrow>['advance']
  ensureSize: () => void
}

/** The exporter's setup: export size, virtual clock, silent engine playback. */
function beginVirtual(width: number, height: number): Session {
  const r3f = r3fOrThrow()
  parkTransport()
  const mode = enterSceneExportMode(r3f, width, height)
  const clock = new VirtualClock()
  setActiveClock(clock)
  audioEngine.beginExportPlayback()
  return {
    gl: r3f.gl,
    advance: r3f.advance,
    ensureSize: mode.ensureSize,
    step: (t) => {
      clock.setTime(t)
      mode.ensureSize()
      r3f.advance(t, true)
    },
    end: () => {
      try {
        audioEngine.endExportPlayback()
      } catch {
        /* ignore */
      }
      resetActiveClock()
      mode.restore()
    },
  }
}

function syncRead(gl: Session['gl']): void {
  const ctx = gl.getContext()
  const px = new Uint8Array(4)
  ctx.readPixels(0, 0, 1, 1, ctx.RGBA, ctx.UNSIGNED_BYTE, px)
}

export type FrameBenchOptions = {
  width?: number
  height?: number
  /** song time the measurement starts at (the timeline is run forward to it first) */
  startTime?: number
  warmup?: number
  frames?: number
  /** virtual frame step in seconds (default 1/60) */
  dt?: number
}

/**
 * Time `frames` exporter-path frames. Per frame: `jsMs` = time `advance()` takes to return (JS + command submission),
 * `syncMs` = time until a 1-pixel `readPixels` returns, i.e. the GPU has finished (upper bound of the frame cost:
 * it contains the JS part), `gpuTailMs` = syncMs - jsMs (what the GPU still needed after the JS had finished; a lower
 * bound of the GPU time). renderer.info counters are summed over all passes of a frame.
 */
async function frameBench(o: FrameBenchOptions = {}) {
  const r3f = r3fOrThrow()
  const cvs = r3f.gl.domElement
  const width = o.width ?? cvs.width
  const height = o.height ?? cvs.height
  const warmup = o.warmup ?? 40
  const frames = o.frames ?? 120
  const dt = o.dt ?? 1 / 60
  const t0 = o.startTime ?? 0
  await settle()
  const s = beginVirtual(width, height)
  const info = s.gl.info
  const prevAuto = info.autoReset
  info.autoReset = false
  const js: number[] = []
  const sync: number[] = []
  const calls: number[] = []
  const tris: number[] = []
  let t = 0
  try {
    // run the timeline forward to t0 in coarse steps (same session, so the engine's cursor and the particles are
    // in a state a real playthrough would have; not measured)
    for (let ff = 0, n = 0; ff < t0; ff += 0.2, n++) {
      s.step(ff)
      if (n % 10 === 9) {
        syncRead(s.gl)
        await yieldToEventLoop()
      }
    }
    // Warm-up: at least `warmup` frames, then on until the last 10 frames' median is within 10 % of the 10 before
    // (a changed setting can take tens of frames to settle: program links, texture uploads, pool growth), max 300.
    const warm: number[] = []
    let measuring = false
    let warmedFor = 0
    for (let i = 0; ; i++) {
      t = t0 + i * dt
      if (measuring) info.reset()
      const a = performance.now()
      s.step(t)
      const b = performance.now()
      syncRead(s.gl)
      const c = performance.now()
      if (measuring) {
        js.push(b - a)
        sync.push(c - a)
        calls.push(info.render.calls)
        tris.push(info.render.triangles)
        if (sync.length >= frames) break
      } else {
        warm.push(c - a)
        if (warm.length >= warmup) {
          const m = (xs: number[]) => stats(xs).median
          const stable = warm.length >= 20 && m(warm.slice(-10)) <= m(warm.slice(-20, -10)) * 1.1
          if (stable || warm.length >= 300) {
            measuring = true
            warmedFor = warm.length
          }
        }
      }
      if (i % 8 === 7) await yieldToEventLoop()
    }
    const mem = info.memory
    return {
      width,
      height,
      startTime: t0,
      warmupFrames: warmedFor,
      frames,
      syncMs: stats(sync),
      jsMs: stats(js),
      gpuTailMs: stats(sync.map((v, i) => Math.max(0, v - js[i]))),
      drawCalls: stats(calls),
      triangles: stats(tris),
      programs: info.programs?.length ?? 0,
      geometries: mem.geometries,
      textures: mem.textures,
    }
  } finally {
    info.autoReset = prevAuto
    s.end()
  }
}

// ───────── ablation ─────────

type Feature = { name: string; isOn: (s: Settings) => boolean; on: Patch; off: Patch }

const FEATURES: Feature[] = [
  { name: 'bloom', isOn: (s) => s.bloomEnabled, on: { bloomEnabled: true }, off: { bloomEnabled: false } },
  { name: 'floorReflection', isOn: (s) => s.floorReflectionEnabled, on: { floorReflectionEnabled: true, floorReflectionOpacity: 0.6 }, off: { floorReflectionEnabled: false } },
  { name: 'lightRays', isOn: (s) => s.noteRaysEnabled, on: { noteRaysEnabled: true }, off: { noteRaysEnabled: false } },
  { name: 'floatingLights', isOn: (s) => s.floatLightsEnabled, on: { floatLightsEnabled: true }, off: { floatLightsEnabled: false } },
  { name: 'noteLook(reflective+caustics vs flat)', isOn: (s) => s.noteMaterial !== 'flat', on: { noteMaterial: 'reflective' }, off: { noteMaterial: 'flat' } },
  { name: 'noteMerge(liquid)', isOn: (s) => s.noteMergeRadius > 0, on: { noteMergeRadius: 0.047 }, off: { noteMergeRadius: 0 } },
  { name: 'particles(all)', isOn: (s) => s.particlesEnabled, on: { particlesEnabled: true }, off: { particlesEnabled: false } },
  { name: 'wisps', isOn: (s) => s.particleWispsEnabled, on: { particleWispsEnabled: true }, off: { particleWispsEnabled: false } },
  { name: 'stars', isOn: (s) => s.particleStarsEnabled, on: { particleStarsEnabled: true }, off: { particleStarsEnabled: false } },
  { name: 'hitLine', isOn: (s) => s.hitLineEnabled, on: { hitLineEnabled: true }, off: { hitLineEnabled: false } },
  { name: 'landingFlashes', isOn: (s) => s.flashEnabled, on: { flashEnabled: true }, off: { flashEnabled: false } },
  { name: 'keyGlow', isOn: (s) => s.keyGlowEnabled, on: { keyGlowEnabled: true }, off: { keyGlowEnabled: false } },
  { name: 'notes(all falling notes)', isOn: (s) => s.notesEnabled, on: { notesEnabled: true }, off: { notesEnabled: false } },
]

export type AblateOptions = FrameBenchOptions & {
  base: PresetName
  /** feature names to test (default: all) */
  features?: string[]
  /** interleaved passes over all configurations; the table uses the median over rounds */
  rounds?: number
}

async function ablate(o: AblateOptions) {
  const rounds = o.rounds ?? 3
  const feats = FEATURES.filter((f) => !o.features || o.features.includes(f.name))
  setPreset(o.base)
  await settle()
  const baseSettings = { ...useStore.getState().settings }
  // configuration list: 0 = base, then one per feature with that feature flipped
  const configs = [
    { name: '(base)', patch: {} as Patch, wasOn: null as boolean | null },
    ...feats.map((f) => {
      const wasOn = f.isOn(baseSettings)
      return { name: f.name, patch: wasOn ? f.off : f.on, wasOn }
    }),
  ]
  const results: Record<string, number[]> = {}
  const js: Record<string, number[]> = {}
  const tail: Record<string, number[]> = {}
  const calls: Record<string, number> = {}
  for (const c of configs) {
    results[c.name] = []
    js[c.name] = []
    tail[c.name] = []
  }
  for (let r = 0; r < rounds; r++) {
    // alternate the order each round so a slow drift does not always favour the same config
    const order = r % 2 === 0 ? configs : configs.slice().reverse()
    for (const c of order) {
      setPreset(o.base, c.patch)
      const b = await frameBench({ ...o, warmup: o.warmup ?? 30, frames: o.frames ?? 90 })
      results[c.name].push(b.syncMs.p25) // the lower quartile: contention (other GPU users) only ever adds time
      js[c.name].push(b.jsMs.median)
      tail[c.name].push(b.gpuTailMs.median)
      calls[c.name] = b.drawCalls.median
    }
  }
  setPreset(o.base)
  const med = (xs: number[]) => stats(xs).median
  const baseMs = med(results['(base)'])
  return {
    base: o.base,
    rounds,
    baseSyncMs: baseMs, // p25 of the frame times, median over rounds
    baseJsMs: med(js['(base)']),
    baseDrawCalls: calls['(base)'],
    features: configs.slice(1).map((c) => {
      const flipped = med(results[c.name])
      // cost of the feature being ON = on-config - off-config
      const costMs = c.wasOn ? baseMs - flipped : flipped - baseMs
      const costJs = c.wasOn ? med(js['(base)']) - med(js[c.name]) : med(js[c.name]) - med(js['(base)'])
      const r = results[c.name]
      return {
        feature: c.name,
        onInBase: c.wasOn,
        costSyncMs: costMs,
        costJsMs: costJs,
        flippedSyncMs: flipped,
        flippedSpreadMs: Math.max(...r) - Math.min(...r),
        drawCallsDelta: (calls[c.name] ?? 0) - calls['(base)'],
      }
    }),
  }
}

// ───────── deterministic capture ─────────

function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export type CaptureOptions = {
  width?: number
  height?: number
  fps?: number
  /** song times (s) to capture; every frame from 0 up to the last one is rendered, as the exporter does */
  times: number[]
  /** replace Math.random with a seeded generator for the run (hit particles use it); default true */
  seedRandom?: boolean
  seed?: number
}

/** Frames at the given song times through the exporter's path. Returns RGBA rows bottom-up (readPixels order). */
async function capture(o: CaptureOptions) {
  const width = o.width ?? 960
  const height = o.height ?? 540
  const fps = o.fps ?? 30
  await settle()
  const restoreRandom = o.seedRandom === false ? () => undefined : seedRandom(o.seed ?? 1)
  const s = beginVirtual(width, height)
  // FallingNotes integrates its pattern / texture phase from the live frames that ran before (by design: they carry
  // over into an export), so two captures differ by however many live frames happened first. Remounting the component
  // while the scene is already in export mode (nothing renders, the clock is virtual) starts those integrators at 0.
  const notesWereOn = useStore.getState().settings.notesEnabled
  if (notesWereOn) {
    applyPatch({ notesEnabled: false })
    await sleep(150)
    applyPatch({ notesEnabled: true })
    await sleep(150)
  }
  const wanted = new Map(o.times.map((t) => [Math.round(t * fps), t]))
  const last = Math.max(...wanted.keys())
  const out: { time: number; frame: number; width: number; height: number; rgbaBase64: string }[] = []
  try {
    for (let n = 0; n <= last; n++) {
      s.step(n / fps)
      const t = wanted.get(n)
      if (t !== undefined) {
        const ctx = s.gl.getContext()
        const px = new Uint8Array(width * height * 4)
        ctx.readPixels(0, 0, width, height, ctx.RGBA, ctx.UNSIGNED_BYTE, px)
        out.push({ time: t, frame: n, width, height, rgbaBase64: toBase64(px) })
      }
      await yieldToEventLoop()
    }
  } finally {
    s.end()
    restoreRandom()
  }
  return out
}

// ───────── live probe / memory ─────────

/** What the real loop does for `ms`: scene frames per second, rAF per second, gl.render calls per second. */
async function liveProbe(ms: number) {
  const r3f = r3fOrThrow()
  const gl = r3f.gl
  let renders = 0
  const origRender = gl.render.bind(gl)
  gl.render = ((...a: Parameters<typeof origRender>) => {
    renders++
    return origRender(...a)
  }) as typeof gl.render
  let frames = 0
  // priority 0 = a plain subscriber (does not take over R3F's rendering); the fake store only has to answer getState
  const unsub = r3f.internal.subscribe({ current: () => void frames++ } as never, 0, { getState: r3f.get, setState: () => undefined } as never)
  let rafs = 0
  let run = true
  const loop = () => {
    rafs++
    if (run) requestAnimationFrame(loop)
  }
  requestAnimationFrame(loop)
  const t0 = performance.now()
  await sleep(ms)
  const dtS = (performance.now() - t0) / 1000
  run = false
  unsub()
  gl.render = origRender
  return { seconds: dtS, sceneFramesPerSec: frames / dtS, rafPerSec: rafs / dtS, glRenderCallsPerSec: renders / dtS }
}

function sampleBytes() {
  // Decoded on demand (audio/sampleStore.ts): what is resident now, and the peak so far.
  const st = audioEngine.sampleStore()?.stats
  return { count: st?.residentCount ?? 0, bytes: st?.residentBytes ?? 0, peakBytes: st?.peakResidentBytes ?? 0 }
}

function memory() {
  const r3f = getR3FState()
  const pm = (performance as unknown as { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } }).memory
  const gl = r3f?.gl
  const w = gl?.domElement.width ?? 0
  const h = gl?.domElement.height ?? 0
  const mem = gl?.info.memory
  // Rough analytic estimate of the known big render targets (assumptions: Bloom on = 8x MSAA half-float colour + depth
  // at the drawing buffer size, its resolve, a ~1.33x pyramid; canvas = RGBA8 + depth). Not read from the driver.
  const bloom = useStore.getState().settings.bloomEnabled
  const px = w * h
  const estGpu = px * (4 + 4) + (bloom ? px * (8 * (8 + 4) + 8) + px * 8 * 1.33 : 0) + 1024 * 1024 * (4 * (8 + 4) + 8)
  return {
    jsHeapUsed: pm?.usedJSHeapSize ?? null,
    jsHeapTotal: pm?.totalJSHeapSize ?? null,
    samples: sampleBytes(),
    drawingBuffer: { width: w, height: h },
    glGeometries: mem?.geometries ?? null,
    glTextures: mem?.textures ?? null,
    glPrograms: gl?.info.programs?.length ?? null,
    estimatedKnownGpuTargetBytes: Math.round(estGpu),
  }
}

async function loadDemo(prefix = 'Schubert: Impromptu No. 3') {
  const d = DEMOS.find((x) => x.label.startsWith(prefix)) ?? DEMOS[0]
  if (!d) throw new Error('no demo bundled')
  const res = await loadDemoProject(d.label, d.url)
  if (res.kind !== 'ok') throw new Error('demo load failed: ' + JSON.stringify(res))
  for (let i = 0; i < 100 && !useStore.getState().song; i++) await sleep(50)
  demoLook = { ...useStore.getState().settings }
  applyPatch({ volume: 0 })
  const song = useStore.getState().song
  await settle()
  return { label: d.label, notes: song?.notes.length ?? 0, duration: song?.duration ?? 0, keyframes: useStore.getState().settings.settingsKeyframes.length }
}

function rendererInfo() {
  const r3f = r3fOrThrow()
  const gl = r3f.gl
  const ctx = gl.getContext()
  const dbg = ctx.getExtension('WEBGL_debug_renderer_info')
  return {
    dpr: window.devicePixelRatio,
    inner: [window.innerWidth, window.innerHeight],
    drawingBuffer: [gl.domElement.width, gl.domElement.height],
    glRenderer: dbg ? ctx.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : ctx.getParameter(ctx.RENDERER),
    glVendor: dbg ? ctx.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : ctx.getParameter(ctx.VENDOR),
    seededRandomActive: seeded,
    userAgent: navigator.userAgent,
  }
}

export const nfBench = {
  version: 1,
  ready: () => getR3FState() !== null,
  info: rendererInfo,
  presets: ['demo', 'default', 'all-effects', 'flat'] as PresetName[],
  featureNames: () => FEATURES.map((f) => f.name),
  loadDemo,
  setPreset: async (name: PresetName, extra?: Patch) => {
    setPreset(name, extra)
    await settle()
  },
  setSettings: async (patch: Patch) => {
    applyPatch(patch)
    await settle()
  },
  /** Plays through the real path (loads the samples on first use). The caller keeps the output muted (volume 0). */
  play: async () => {
    applyPatch({ volume: 0 })
    audioEngine.setVolume(0)
    await playSong()
  },
  pause: () => pauseSong(),
  seek: (t: number) => audioEngine.seek(t),
  frameBench,
  ablate,
  capture,
  liveProbe,
  memory,
  stats,
}

declare global {
  interface Window {
    __nfBench?: typeof nfBench
  }
}
