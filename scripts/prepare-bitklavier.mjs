#!/usr/bin/env node
// Fetch + prepare the bitKlavier Grand "Piano Bar" samples for notefall.
//
// Source: The bitKlavier Grand sample library, Piano Bar mic image
//   (Steinway D, Princeton University; CC BY 4.0), DOI 10.34770/r75s-9j74.
//   44.1 kHz / 16-bit package, 30 sampled keys (every minor third A0..C8)
//   x 16 velocity layers = 480 main note files (~2.3 GB of WAV).
//
// Usage:
//   node scripts/prepare-bitklavier.mjs fetch <wav-dir>
//       Downloads the 480 main-note WAVs one at a time (polite), checks each
//       size against the catalogue and re-fetches truncated files. Re-runnable.
//   node scripts/prepare-bitklavier.mjs profile <wav-dir>
//       Measures the recordings' noise floor (see "Denoising" below) and writes
//       scripts/bitklavier-noise.json. Re-run only if the source changes.
//   node scripts/prepare-bitklavier.mjs build <wav-dir> <out-dir>
//       Trims, denoises, fades and encodes every file to Ogg Vorbis (.ogg) AND AAC
//       (.m4a, for Safari builds without Ogg decoding) and writes
//       <out-dir>/<hash>/<note>v<layer>.{ogg,m4a} + manifest.json + report.json.
//       <hash> names the produced set; put it into SAMPLE_SET in
//       src/audio/sampler.ts. Upload (owner's decision, see upload-r2.sh):
//       R2_PREFIX=bitklavier-pianobar/<hash> SAMPLES_DIR=<out-dir>/<hash>
//
// Requires ffmpeg and oggenc (brew install vorbis-tools) on PATH.
//
// Processing (the files' LEVEL is not touched; gain lives in the descriptor):
//   - 1 ms fade-in at the start (no click if a file starts mid-wave).
//   - Trim: each file ends at the earliest of its natural end, a per-octave cap
//     and "last time the 250 ms RMS was within 52 dB of the attack + 0.5 s";
//     the last FADE seconds fade out with a raised cosine. `report.json` lists
//     the level at the start of every fade (dB re attack): what the cap cost.
//   - Denoising (offline, after the trim, before the fade): the 16-bit source
//     carries a steady floor that every sounding voice adds to the output, so
//     a polyphonic passage hisses and the hiss follows the voice count. It is
//     the same in every file: a flat 16-bit floor from ~800 Hz to 14 kHz
//     (about -141 dB/Hz) plus a noise-shaped hump above 15 kHz (about
//     -127 dB/Hz). `profile` takes it from the quietest tail window of every
//     file; `build` applies a linked-stereo Wiener-style spectral gate above
//     ~1 kHz (2048-point STFT, over-subtraction 2, gain floor -20 dB,
//     smoothed over 3 x 3 time-frequency cells and with a slow release), so
//     whatever is clearly above the floor (the whole sounding piano) is
//     untouched and only what sinks into the floor is lowered. Levels of
//     everything audible stay put.
//   - The damper-pedal noises (`pedalD1` / `pedalD2` = pedal down, a soft and a
//     full press, `pedalU1` / `pedalU2` = pedal up) go through the same steps
//     (their own caps, `PEDAL_CAPS`; the floor is the same, so the same noise
//     profile applies) and are served next to the notes as `pedalD1.ogg` ...
//     They are also reshaped (`PEDAL_SHAPE`: high-pass, high shelf, level of the 1-8 kHz
//     band); `PEDAL_BASE=<finished set dir>` rebuilds only them into a new hash.
//   - Not used: `rel` (key-release) and `harm` (release resonance) samples.
//     smplr's Smplr has no release-triggered regions, so they could only be
//     played by custom code; skipped.

import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import {
  copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { tmpdir } from 'node:os'

const CATALOG =
  'https://datacommons.princeton.edu/discovery/catalog/doi-10-34770-r75s-9j74.json'

// 30 sampled keys. Output names use "s" for sharps (URLs can't carry '#');
// the catalogue's own names use '#'.
const KEYS = [
  'A0', 'C1', 'D#1', 'F#1', 'A1', 'C2', 'D#2', 'F#2', 'A2', 'C3',
  'D#3', 'F#3', 'A3', 'C4', 'D#4', 'F#4', 'A4', 'C5', 'D#5', 'F#5',
  'A5', 'C6', 'D#6', 'F#6', 'A6', 'C7', 'D#7', 'F#7', 'A7', 'C8',
]
const LAYERS = 16

// Maximum seconds kept, by octave number (A0 / C1 = 0, 1 ...).
const CAP_BY_OCTAVE = [24, 24, 20, 14, 12, 8, 8, 8, 8]
// Pedal noises: seconds kept (the pedal-down files ring on for 7 and 18 s as the freed strings
// resonate; what is kept is where they are still well above the floor).
const PEDAL_CAPS = { pedalD1: 4, pedalD2: 5, pedalU1: 3, pedalU2: 3 }
const FADE_MAX = 2.5
const FADE_IN = 0.001
const END_DB = -52 // "effective end" threshold re attack
const OGG_QUALITY = '3' // oggenc -q (VBR, ~100 kbps for this material; the old set was 96 kbps)
const AAC_BITRATE = '112k'

const outName = (k) => k.replace('#', 's')
const die = (m) => { process.stderr.write(`error: ${m}\n`); process.exit(1) }

// ---------------------------------------------------------------- fetch ----

async function fetchCatalog() {
  const res = await fetch(CATALOG)
  if (!res.ok) die(`catalogue HTTP ${res.status}`)
  const json = await res.json()
  const map = new Map() // 'D#1v1' -> { url, size }
  for (const f of json.files) {
    const url = f.download_url
    if (!url || !url.includes('44k16b/') || !f.name.endsWith('.wav')) continue
    const base = decodeURIComponent(url.split('/').pop())
    // Globus copies may rename sharps (`D_1v1(1).wav`).
    const pm = /^(pedal[DU][12])\.wav$/.exec(base)
    if (pm) { map.set(pm[1], { url, size: f.size }); continue }
    const m = /^([A-G])([#_]?)(\d)v(\d+)(\(\d+\))?\.wav$/.exec(base)
    if (!m) continue
    map.set(`${m[1]}${m[2] ? '#' : ''}${m[3]}v${m[4]}`, { url, size: f.size })
  }
  return map
}

async function cmdFetch(dir) {
  mkdirSync(dir, { recursive: true })
  const map = await fetchCatalog()
  const want = []
  for (const k of KEYS) for (let l = 1; l <= LAYERS; l++) want.push(`${k}v${l}`)
  want.push(...Object.keys(PEDAL_CAPS))
  const missing = want.filter((w) => !map.has(w))
  if (missing.length) die(`catalogue lacks ${missing.length} files, e.g. ${missing[0]}`)
  let done = 0
  for (const w of want) {
    const { url, size } = map.get(w)
    const path = join(dir, `${w}.wav`)
    if (existsSync(path) && statSync(path).size === size) { done++; continue }
    let ok = false
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      const res = await fetch(url)
      if (!res.ok) { process.stderr.write(`  ${w}: HTTP ${res.status}, retry\n`); continue }
      await pipeline(Readable.fromWeb(res.body), createWriteStream(path + '.part'))
      if (statSync(path + '.part').size === size) { renameSync(path + '.part', path); ok = true }
      else process.stderr.write(`  ${w}: truncated, retry\n`)
    }
    if (!ok) die(`could not fetch ${w}`)
    done++
    if (done % 20 === 0) process.stdout.write(`  ${done}/${want.length}\n`)
    await new Promise((r) => setTimeout(r, 200))
  }
  process.stdout.write(`all ${want.length} files present in ${dir}\n`)
}

// ---------------------------------------------------------------- build ----

export function readWav(path) {
  const b = readFileSync(path)
  let o = 12, fmt = null, data = null
  while (o < b.length - 8) {
    const id = b.toString('ascii', o, o + 4), sz = b.readUInt32LE(o + 4)
    if (id === 'fmt ') fmt = { ch: b.readUInt16LE(o + 10), sr: b.readUInt32LE(o + 12), bits: b.readUInt16LE(o + 22) }
    if (id === 'data') { data = b.subarray(o + 8, o + 8 + sz); break }
    o += 8 + sz + (sz & 1)
  }
  if (!fmt || !data || fmt.bits !== 16) die(`unsupported wav ${path}`)
  const n = Math.floor(data.length / 2 / fmt.ch)
  const ch = Array.from({ length: fmt.ch }, () => new Float32Array(n))
  for (let i = 0; i < n; i++) for (let c = 0; c < fmt.ch; c++) ch[c][i] = data.readInt16LE((i * fmt.ch + c) * 2) / 32768
  return { sr: fmt.sr, ch, n }
}

export function writeWav24(path, sr, ch, n) {
  const nch = ch.length, bytes = n * nch * 3
  const b = Buffer.alloc(44 + bytes)
  b.write('RIFF', 0); b.writeUInt32LE(36 + bytes, 4); b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(nch, 22)
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * nch * 3, 28); b.writeUInt16LE(nch * 3, 32)
  b.writeUInt16LE(24, 34); b.write('data', 36); b.writeUInt32LE(bytes, 40)
  let o = 44
  for (let i = 0; i < n; i++) for (let c = 0; c < nch; c++) {
    const v = Math.max(-8388608, Math.min(8388607, Math.round(ch[c][i] * 8388608)))
    b[o++] = v & 255; b[o++] = (v >> 8) & 255; b[o++] = (v >> 16) & 255
  }
  writeFileSync(path, b)
}

const db = (x) => 20 * Math.log10(Math.max(x, 1e-9))

// 250 ms RMS (all channels), hop 50 ms.
function rmsTrack(w) {
  const win = Math.round(w.sr * 0.25), hop = Math.round(w.sr * 0.05)
  const out = []
  for (let s = 0; s + win <= w.n; s += hop) {
    let acc = 0
    for (const c of w.ch) for (let i = s; i < s + win; i++) acc += c[i] * c[i]
    out.push({ t: s / w.sr, rms: Math.sqrt(acc / (win * w.ch.length)) })
  }
  return out
}

export function plan(w, octave, capOverride) {
  const track = rmsTrack(w)
  const natural = w.n / w.sr
  const attack = Math.max(...track.filter((e) => e.t < 2).map((e) => e.rms))
  let end = 0
  for (const e of track) if (db(e.rms / attack) > END_DB) end = e.t + 0.25
  const cap = capOverride ?? CAP_BY_OCTAVE[octave]
  const cut = Math.min(natural, cap, end + 0.5)
  const fade = Math.min(FADE_MAX, 0.3 * cut)
  const fadeStart = cut - fade
  const at = track.reduce((best, e) => (Math.abs(e.t - fadeStart) < Math.abs(best.t - fadeStart) ? e : best))
  return {
    natural, cut, fade, cappedBy: cut === natural ? 'natural' : cut === cap ? 'cap' : 'effective-end',
    levelAtFadeStart: cut === natural && end + 0.5 >= natural ? null : db(at.rms / attack),
  }
}

export function applyTrim(w, p, noise, shape = null) {
  const n = Math.round(p.cut * w.sr)
  const fadeN = Math.round(p.fade * w.sr), fadeI = Math.round(FADE_IN * w.sr)
  const cut = w.ch.map((c) => c.slice(0, n))
  const denoised = noise ? denoise(cut, noise) : cut
  const clean = shape ? shapePedal(denoised, w.sr, shape) : denoised
  const ch = clean.map((o) => {
    for (let i = 0; i < fadeI && i < n; i++) o[i] *= i / fadeI
    for (let i = 0; i < fadeN; i++) o[n - fadeN + i] *= 0.5 * (1 + Math.cos((Math.PI * i) / fadeN))
    return o
  })
  return { ch, n }
}


// ------------------------------------------------------------- denoising ----

const DN_N = 2048
const DN_HOP = 512
const DN_BINS = DN_N / 2 + 1
const DN_OVERSUB = 2
const DN_FLOOR_DB = -20
// Optional (off): lower the highs of a SOFT note's first ~35 ms by this many dB. What is left
// there after the gate is the real hammer / key noise, which sits at about the floor's level
// in soft notes; it is part of the piano, so the default keeps it.
const DN_ONSET_HF_DB = Number(process.env.DN_ONSET_HF_DB ?? 0)
const DN_ONSET_FRAMES = 6
const DN_ONSET_FROM_HZ = 6000
const DN_RELEASE = 0.85 // gain may fall by at most this factor per hop
const DN_F0 = 900 // no change below this, full strength from DN_F1
const DN_F1 = 1800
const PROFILE_PATH = new URL('./bitklavier-noise.json', import.meta.url)

const dnWin = new Float64Array(DN_N)
for (let i = 0; i < DN_N; i++) dnWin[i] = Math.sin((Math.PI * i) / DN_N) // sqrt of a periodic Hann
const dnCos = new Float64Array(DN_N / 2), dnSin = new Float64Array(DN_N / 2)
for (let i = 0; i < DN_N / 2; i++) { dnCos[i] = Math.cos((2 * Math.PI * i) / DN_N); dnSin[i] = -Math.sin((2 * Math.PI * i) / DN_N) }
const dnRev = new Uint16Array(DN_N)
for (let i = 0, bits = Math.log2(DN_N); i < DN_N; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); dnRev[i] = r }

// In-place complex FFT of size DN_N; inverse = conjugate trick done by the caller.
function fft(re, im) {
  for (let i = 0; i < DN_N; i++) { const j = dnRev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t } }
  for (let size = 2; size <= DN_N; size <<= 1) {
    const half = size >> 1, step = DN_N / size
    for (let s = 0; s < DN_N; s += size) {
      for (let k = 0, t = 0; k < half; k++, t += step) {
        const a = s + k, b = a + half
        const tr = re[b] * dnCos[t] - im[b] * dnSin[t], ti = re[b] * dnSin[t] + im[b] * dnCos[t]
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti
      }
    }
  }
}

// STFT of one channel: frames of {re, im} for bins 0..N/2. The signal is padded
// by N samples at both ends so every sample is covered by 4 overlapping frames.
function stft(x) {
  const frames = Math.ceil((x.length + DN_N) / DN_HOP) + 1
  const out = []
  const re = new Float64Array(DN_N), im = new Float64Array(DN_N)
  for (let f = 0; f < frames; f++) {
    const start = f * DN_HOP - DN_N
    // Past either end the signal is mirrored, not zero-padded: a file starts at
    // its attack, and a step from zero to the attack leaks broadband energy into
    // every bin of the first frames, which opened the gate (and let the floor
    // through) for the first ~100 ms of every note.
    for (let i = 0; i < DN_N; i++) {
      let j = start + i
      if (j < 0) j = -j
      if (j >= x.length) j = 2 * (x.length - 1) - j
      re[i] = j >= 0 && j < x.length ? x[j] * dnWin[i] : 0; im[i] = 0
    }
    fft(re, im)
    out.push({ re: Float64Array.from(re.subarray(0, DN_BINS)), im: Float64Array.from(im.subarray(0, DN_BINS)) })
  }
  return out
}

function istft(spec, gains, len) {
  const out = new Float32Array(len)
  const re = new Float64Array(DN_N), im = new Float64Array(DN_N)
  for (let f = 0; f < spec.length; f++) {
    const g = gains[f], S = spec[f]
    // Inverse FFT through the conjugate: conj(FFT(conj(X))) / N; the signal is real.
    for (let k = 0; k < DN_BINS; k++) { re[k] = S.re[k] * g[k]; im[k] = -S.im[k] * g[k] }
    for (let k = 1; k < DN_N / 2; k++) { re[DN_N - k] = re[k]; im[DN_N - k] = -im[k] }
    fft(re, im)
    const start = f * DN_HOP - DN_N
    for (let i = 0; i < DN_N; i++) { const j = start + i; if (j >= 0 && j < len) out[j] += (re[i] / DN_N) * dnWin[i] * 0.5 }
  }
  return out
}

const dnStrength = new Float64Array(DN_BINS)
for (let k = 0; k < DN_BINS; k++) {
  const hz = (k * 44100) / DN_N, u = Math.min(1, Math.max(0, (hz - DN_F0) / (DN_F1 - DN_F0)))
  dnStrength[k] = u * u * (3 - 2 * u)
}

// noise: Float64Array(DN_BINS) mean power per bin (same STFT scaling as here).
export function denoise(chs, noise) {
  const spec = chs.map(stft)
  const F = spec[0].length
  // Linked power (both channels share one gain, so the stereo image stays).
  const pw = Array.from({ length: F }, (_, f) => {
    const p = new Float64Array(DN_BINS)
    for (const sp of spec) for (let k = 0; k < DN_BINS; k++) p[k] += (sp[f].re[k] ** 2 + sp[f].im[k] ** 2) / chs.length
    return p
  })
  const floorG = 10 ** (DN_FLOOR_DB / 20)
  const gains = []
  let prev = new Float64Array(DN_BINS) // no hold at the start: a file starts with its attack
  for (let f = 0; f < F; f++) {
    const g = new Float64Array(DN_BINS)
    for (let k = 0; k < DN_BINS; k++) {
      let acc = 0, n = 0
      for (let df = -1; df <= 1; df++) {
        const ff = f + df; if (ff < 0 || ff >= F) continue
        for (let dk = -1; dk <= 1; dk++) { const kk = k + dk; if (kk < 0 || kk >= DN_BINS) continue; acc += pw[ff][kk]; n++ }
      }
      const px = acc / n
      let v = Math.sqrt(Math.max(0, 1 - (DN_OVERSUB * noise[k]) / Math.max(px, 1e-30)))
      v = Math.max(floorG, Math.min(1, v))
      if (DN_ONSET_HF_DB > 0 && f <= DN_ONSET_FRAMES && (k * 44100) / DN_N >= DN_ONSET_FROM_HZ && px < 30 * noise[k]) {
        v = Math.max(floorG, v * 10 ** (-DN_ONSET_HF_DB / 20))
      }
      v = Math.max(v, prev[k] * DN_RELEASE)
      g[k] = 1 - dnStrength[k] * (1 - v)
    }
    // Light smoothing across frequency.
    const gs = new Float64Array(DN_BINS)
    for (let k = 0; k < DN_BINS; k++) gs[k] = (g[Math.max(0, k - 1)] + 2 * g[k] + g[Math.min(DN_BINS - 1, k + 1)]) / 4
    prev = g
    gains.push(gs)
  }
  return chs.map((x, c) => istft(spec[c], gains, x.length))
}

export function loadNoiseProfile() {
  if (!existsSync(PROFILE_PATH)) die('scripts/bitklavier-noise.json missing (run: profile <wav-dir>)')
  const j = JSON.parse(readFileSync(PROFILE_PATH, 'utf8'))
  return Float64Array.from(j.powerDb, (d) => 10 ** (d / 10))
}

// Mean power per bin of the quietest 0.5 s above ~1.5 kHz in the last 40 % of a file.
function quietTailSpectrum(w) {
  const x = w.ch.map((c) => c.subarray(Math.floor(c.length * 0.6)))
  const sp = x.map(stft)
  const per = Math.round((0.5 * w.sr) / DN_HOP)
  const hi0 = Math.round((1500 / w.sr) * DN_N)
  const hf = sp[0].map((_, f) => { let a = 0; for (const s of sp) for (let k = hi0; k < DN_BINS; k++) a += s[f].re[k] ** 2 + s[f].im[k] ** 2; return a })
  let best = -1, bestV = Infinity
  for (let f = 8; f + per < hf.length - 8; f += 4) { let a = 0; for (let i = 0; i < per; i++) a += hf[f + i]; if (a < bestV) { bestV = a; best = f } }
  const mean = new Float64Array(DN_BINS)
  for (const s of sp) for (let i = 0; i < per; i++) for (let k = 0; k < DN_BINS; k++) mean[k] += (s[best + i].re[k] ** 2 + s[best + i].im[k] ** 2) / (per * sp.length)
  return mean
}

function cmdProfile(wavDir) {
  const spectra = []
  for (const k of KEYS) for (let l = 1; l <= LAYERS; l++) {
    const path = join(wavDir, `${k}v${l}.wav`)
    if (existsSync(path)) spectra.push(quietTailSpectrum(readWav(path)))
  }
  if (!spectra.length) die('no wav files')
  const powerDb = []
  for (let k = 0; k < DN_BINS; k++) {
    const v = spectra.map((s) => s[k]).sort((a, b) => a - b)
    powerDb.push(Math.round(10 * Math.log10(Math.max(v[v.length >> 1], 1e-20)) * 10) / 10)
  }
  writeFileSync(PROFILE_PATH, JSON.stringify({ n: DN_N, hop: DN_HOP, sr: 44100, files: spectra.length, note: 'median over files of the quietest 0.5 s tail window, mean power per STFT bin', powerDb }))
  process.stdout.write(`noise profile from ${spectra.length} files written to scripts/bitklavier-noise.json\n`)
}

// ------------------------------------------------------- pedal-noise shaping ----

// The pedal recordings are mostly a low-frequency thump (below 150 Hz it is 30-55 dB above
// the 1-8 kHz swish and click), so the swish is buried at any playback level. After the trim
// and the denoise they get a high-pass, an optional high shelf and a gain. Defaults are the
// shipped shape; the environment overrides them for A/B builds.
export const PEDAL_SHAPE = {
  hpHz: Number(process.env.PEDAL_HP_HZ ?? 40),
  hpOrder: Number(process.env.PEDAL_HP_ORDER ?? 2),
  // Low shelf (the thump keeps its low end, only lower): dB below this frequency.
  lowShelfHz: Number(process.env.PEDAL_LS_HZ ?? 200),
  lowShelfDb: Number(process.env.PEDAL_LS_DB ?? -22),
  shelfHz: Number(process.env.PEDAL_SHELF_HZ ?? 3000),
  shelfDb: Number(process.env.PEDAL_SHELF_DB ?? 4),
  // Level: the 1-8 kHz band (the swish and the click) over the first 150 ms after the onset
  // is brought to this RMS (dBFS, file level; the descriptor then adds the notes' trim). With
  // the low band cut the recordings' own level says little, so this is what sets the balance.
  targetDb: Number(process.env.PEDAL_TARGET_DB ?? -58),
}

// RBJ biquad (direct form I) coefficients, normalised.
function biquad(type, f0, q, gainDb, sr) {
  const w = (2 * Math.PI * f0) / sr, cw = Math.cos(w), sw = Math.sin(w), A = 10 ** (gainDb / 40)
  let b0, b1, b2, a0, a1, a2
  if (type === 'hp') {
    const al = sw / (2 * q)
    b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al
  } else if (type === 'ls') { // low shelf, slope 1
    const al = (sw / 2) * Math.sqrt(2), r = 2 * Math.sqrt(A) * al
    b0 = A * ((A + 1) - (A - 1) * cw + r); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - r)
    a0 = (A + 1) + (A - 1) * cw + r; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - r
  } else if (type === 'lp') {
    const al = sw / (2 * q)
    b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al
  } else { // high shelf, slope 1
    const al = (sw / 2) * Math.sqrt(2), r = 2 * Math.sqrt(A) * al
    b0 = A * ((A + 1) + (A - 1) * cw + r); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - r)
    a0 = (A + 1) - (A - 1) * cw + r; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - r
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0]
}
function runBiquad(x, [b0, b1, b2, a1, a2]) {
  const y = new Float32Array(x.length)
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v
  }
  return y
}
export function shapePedal(chs, sr, shape = PEDAL_SHAPE) {
  const stages = []
  if (shape.hpHz > 0) {
    if (shape.hpOrder === 4) stages.push(biquad('hp', shape.hpHz, 0.5412, 0, sr), biquad('hp', shape.hpHz, 1.3066, 0, sr)) // 4th-order Butterworth
    else stages.push(biquad('hp', shape.hpHz, 0.7071, 0, sr))
  }
  if (shape.lowShelfDb !== 0) stages.push(biquad('ls', shape.lowShelfHz, 0.7071, shape.lowShelfDb, sr))
  if (shape.shelfDb !== 0) stages.push(biquad('hs', shape.shelfHz, 0.7071, shape.shelfDb, sr))
  const shaped = chs.map((c) => { let y = c; for (const st of stages) y = runBiquad(y, st); return y })
  // Level by the 1-8 kHz band right after the onset (found on the untouched signal).
  const mono = chs[0]
  let peak = 0
  for (let i = 0; i < mono.length; i++) peak = Math.max(peak, Math.abs(mono[i]))
  let on = 0
  while (on < mono.length && Math.abs(mono[on]) < 0.1 * peak) on++
  const band = [biquad('hp', 1000, 0.5412, 0, sr), biquad('hp', 1000, 1.3066, 0, sr), biquad('lp', 8000, 0.5412, 0, sr), biquad('lp', 8000, 1.3066, 0, sr)]
  let b = shaped[0]
  for (const st of band) b = runBiquad(b, st)
  const end = Math.min(b.length, on + Math.round(0.15 * sr))
  let e = 0
  for (let i = on; i < end; i++) e += b[i] * b[i]
  const lvl = 10 * Math.log10(e / Math.max(1, end - on) + 1e-20)
  const g = 10 ** ((shape.targetDb - lvl) / 20)
  return shaped.map((c) => c.map((v) => v * g))
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => (err += d))
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${code}: ${err.slice(-300)}`))))
  })
}

let aacEncoder = null
async function pickAacEncoder() {
  const out = await new Promise((res) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-encoders'], { stdio: ['ignore', 'pipe', 'ignore'] })
    let s = ''
    p.stdout.on('data', (d) => (s += d))
    p.on('close', () => res(s))
  })
  aacEncoder = /\baac_at\b/.test(out) ? 'aac_at' : 'aac'
}

async function cmdBuild(wavDir, outDir) {
  const base = process.env.PEDAL_BASE // a finished set: keep its notes, rebuild only the pedal noises
  await pickAacEncoder()
  const noise = process.env.NO_DENOISE ? null : loadNoiseProfile()
  const stage = join(outDir, '_stage')
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(stage, { recursive: true })
  const tmp = join(tmpdir(), `nf-bk-${process.pid}`)
  mkdirSync(tmp, { recursive: true })

  const jobs = []
  for (const k of KEYS) for (let l = 1; l <= LAYERS; l++) jobs.push({ src: `${k}v${l}`, name: `${outName(k)}v${l}`, octave: Number(/\d/.exec(k)[0]) })
  for (const [name, cap] of Object.entries(PEDAL_CAPS)) jobs.push({ src: name, name, octave: 0, cap })
  const missing = jobs.filter((j) => !existsSync(join(wavDir, `${j.src}.wav`)))
  if (missing.length) die(`missing ${missing.length} wav files, e.g. ${missing[0].src}.wav (run fetch)`)

  let report = []
  if (base) {
    for (const f of readdirSync(base)) if (/\.(ogg|m4a)$/.test(f) && !f.startsWith('pedal')) copyFileSync(join(base, f), join(stage, f))
    report = JSON.parse(readFileSync(join(base, 'report.json'), 'utf8')).filter((r) => !r.name.startsWith('pedal'))
    for (let i = jobs.length - 1; i >= 0; i--) if (!jobs[i].cap) jobs.splice(i, 1)
  }
  let next = 0, done = 0
  async function worker() {
    while (next < jobs.length) {
      const j = jobs[next++]
      const w = readWav(join(wavDir, `${j.src}.wav`))
      const p = plan(w, j.octave, j.cap)
      const t = applyTrim(w, p, noise, j.cap ? PEDAL_SHAPE : null)
      const tmpWav = join(tmp, `${j.name}.wav`)
      writeWav24(tmpWav, w.sr, t.ch, t.n)
      await run('oggenc', ['-Q', '-q', OGG_QUALITY, '-o', join(stage, `${j.name}.ogg`), tmpWav])
      await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', tmpWav, '-c:a', aacEncoder, '-b:a', AAC_BITRATE, '-movflags', '+faststart', join(stage, `${j.name}.m4a`)])
      rmSync(tmpWav)
      report.push({ name: j.name, ...p })
      if (++done % 24 === 0) process.stdout.write(`  ${done}/${jobs.length}\n`)
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
  rmSync(tmp, { recursive: true, force: true })

  report.sort((a, b) => a.name.localeCompare(b.name))
  const files = readdirSync(stage).filter((f) => /\.(ogg|m4a)$/.test(f)).sort()
  const h = createHash('sha256')
  let oggBytes = 0, m4aBytes = 0
  for (const f of files) {
    const buf = readFileSync(join(stage, f))
    h.update(f).update(buf)
    if (f.endsWith('.ogg')) oggBytes += buf.length
    else m4aBytes += buf.length
  }
  const hash = h.digest('hex').slice(0, 10)
  const manifest = {
    set: 'bitklavier-pianobar', hash, files: files.length, oggBytes, m4aBytes,
    caps: CAP_BY_OCTAVE, pedalShape: PEDAL_SHAPE, denoise: noise ? { oversub: DN_OVERSUB, floorDb: DN_FLOOR_DB, fromHz: DN_F0, onsetHfDb: DN_ONSET_HF_DB } : null, oggQuality: OGG_QUALITY, aac: `${aacEncoder} ${AAC_BITRATE}`,
    source: 'https://doi.org/10.34770/r75s-9j74', license: 'CC BY 4.0',
  }
  writeFileSync(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2))
  writeFileSync(join(stage, 'report.json'), JSON.stringify(report, null, 1))
  const finalDir = join(outDir, hash)
  rmSync(finalDir, { recursive: true, force: true })
  renameSync(stage, finalDir)
  process.stdout.write(
    `done: ${finalDir}\n  ogg ${(oggBytes / 1e6).toFixed(1)} MB, m4a ${(m4aBytes / 1e6).toFixed(1)} MB\n` +
      `  set SAMPLE_SET = 'bitklavier-pianobar/${hash}' in src/audio/sampler.ts\n`,
  )
}

// Dry run: the trim plan only (no encoding), summarised per octave.
function cmdPlan(wavDir) {
  const rows = []
  for (const k of KEYS) for (let l = 1; l <= LAYERS; l++) {
    const path = join(wavDir, `${k}v${l}.wav`)
    if (!existsSync(path)) continue
    const octave = Number(/\d/.exec(k)[0])
    rows.push({ k, l, octave, ...plan(readWav(path), octave) })
  }
  for (let o = 0; o <= 8; o++) {
    const r = rows.filter((x) => x.octave === o)
    if (!r.length) continue
    const lv = r.map((x) => x.levelAtFadeStart).filter((x) => x !== null)
    lv.sort((a, b) => a - b)
    const pct = (q) => (lv.length ? lv[Math.min(lv.length - 1, Math.floor(q * lv.length))] : -Infinity)
    const capped = r.filter((x) => x.cappedBy === 'cap').length
    process.stdout.write(
      `oct ${o}: n=${r.length} mean cut ${(r.reduce((s, x) => s + x.cut, 0) / r.length).toFixed(1)}s ` +
        `capped ${capped}; level at fade start (dB re attack) median ${pct(0.5).toFixed(1)} p90 ${pct(0.9).toFixed(1)} ` +
        `max ${pct(1).toFixed(1)}; above -45: ${lv.filter((x) => x > -45).length}\n`,
    )
  }
  const sec = rows.reduce((s, x) => s + x.cut, 0)
  process.stdout.write(`total ${sec.toFixed(0)} s (${rows.length} files); decoded 44.1k f32 stereo = ${((sec * 44100 * 8) / 1e6).toFixed(0)} MB\n`)
}

const [cmd, a, b] = process.argv.slice(2)
if (!process.argv[1]?.endsWith('prepare-bitklavier.mjs')) { /* imported as a module (tests) */ }
else if (cmd === 'plan' && a) cmdPlan(a)
else if (cmd === 'profile' && a) cmdProfile(a)
else if (cmd === 'fetch' && a) await cmdFetch(a)
else if (cmd === 'build' && a && b) await cmdBuild(a, b)
else die('usage: prepare-bitklavier.mjs fetch <wav-dir> | profile <wav-dir> | build <wav-dir> <out-dir>')
