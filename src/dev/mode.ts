// Dev mode switch. Exists only in dev builds: with `import.meta.env.DEV` false every export is a constant and the
// bundler drops the dev UI (src/dev/boot.ts is only reachable through a DEV-guarded dynamic import in main.tsx).
//
// Switch: Ctrl+Alt+D, or `?dev=1` / `?dev=0` in the URL (both persist in localStorage `nf:dev`).
// With dev tools off the app behaves exactly like production.

const KEY_ON = 'nf:dev'
const KEY_NOAUDIO = 'nf:dev:noaudio'

const subs = new Set<() => void>()

function read(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key)
    return v === null ? fallback : v === '1'
  } catch {
    return fallback
  }
}
function write(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? '1' : '0')
  } catch {
    /* ignore */
  }
}

let enabled = import.meta.env.DEV && read(KEY_ON, false)
let noAudio = import.meta.env.DEV && read(KEY_NOAUDIO, true)

if (import.meta.env.DEV && typeof location !== 'undefined') {
  const q = new URLSearchParams(location.search).get('dev')
  if (q === '1' || q === '0') {
    enabled = q === '1'
    write(KEY_ON, enabled)
  }
}

export function devToolsEnabled(): boolean {
  return import.meta.env.DEV && enabled
}

/** True when the engine should run the timeline without loading or playing the piano samples. */
export function devNoAudio(): boolean {
  return import.meta.env.DEV && enabled && noAudio
}

export function setDevTools(on: boolean): void {
  if (!import.meta.env.DEV || enabled === on) return
  enabled = on
  write(KEY_ON, on)
  subs.forEach((f) => f())
}

export function setDevNoAudio(on: boolean): void {
  if (!import.meta.env.DEV || noAudio === on) return
  noAudio = on
  write(KEY_NOAUDIO, on)
  subs.forEach((f) => f())
}

export function subscribeDevMode(fn: () => void): () => void {
  subs.add(fn)
  return () => subs.delete(fn)
}

/** Dev-only hand model override: `?handModel=local` loads the local copy (hands only) from `_local/hand-model/` instead of the CDN,
 *  `local-arm` the variant with the skinned forearm; or localStorage `nf:dev:handModel`. Constant `null` in production builds. */
export function devHandModel(): 'local' | 'local-arm' | null {
  if (!import.meta.env.DEV) return null
  try {
    const q = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('handModel') : null
    if (q === 'local' || q === 'local-arm') return q
    if (q === 'off') return null
    const v = localStorage.getItem('nf:dev:handModel')
    return v === 'local' || v === 'local-arm' ? v : null
  } catch {
    return null
  }
}

/** Dev-only: `?handSkel=1` draws the hands' pose skeleton over the mesh (also localStorage `nf:dev:handSkel` = 1). Constant false in production. */
export function devHandSkeleton(): boolean {
  if (!import.meta.env.DEV) return false
  try {
    const q = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('handSkel') : null
    if (q === '1') return true
    if (q === '0') return false
    return localStorage.getItem('nf:dev:handSkel') === '1'
  } catch {
    return false
  }
}

/** Dev-only: `?handBand=0` / `1` switches the hands' preferred playing depth on white keys beside black keys off / on (also localStorage `nf:dev:handBand`);
 *  on by default. Production builds always have it on (`motion.ts` passes `band: true`). */
export function devHandBand(): boolean {
  if (!import.meta.env.DEV) return true
  try {
    const q = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('handBand') : null
    if (q === '1') return true
    if (q === '0') return false
    return localStorage.getItem('nf:dev:handBand') !== '0'
  } catch {
    return true
  }
}

/** Dev-only: `?thumbKeep=<0..1>` (also localStorage `nf:dev:thumbKeep`) sets how closely the thumb keeps its natural bend when it lands; absent / 0 = the runtime's own setting.
 *  `undefined` in production builds (`motion.ts` passes nothing there). */
export function devThumbKeep(): number | undefined {
  if (!import.meta.env.DEV) return undefined
  try {
    const raw = (typeof location !== 'undefined' ? new URLSearchParams(location.search).get('thumbKeep') : null) ?? localStorage.getItem('nf:dev:thumbKeep')
    const v = raw === null ? NaN : Number(raw)
    return Number.isFinite(v) && v > 0 ? Math.min(1, v) : undefined
  } catch {
    return undefined
  }
}

/** Dev-only: `?velInfluence=<0..1000>` (also localStorage `nf:dev:velInfluence`) sets how strongly the notes' loudness shapes the hands' playing; 0 = not at all, absent = the app's default (70).
 *  Needs the hand data file that carries the loudness (the default one does; `VITE_HANDS_DB_URL` can point at another). `undefined` in production builds (`motion.ts` uses its constant there). */
export function devVelInfluence(): number | undefined {
  if (!import.meta.env.DEV) return undefined
  try {
    const raw = (typeof location !== 'undefined' ? new URLSearchParams(location.search).get('velInfluence') : null) ?? localStorage.getItem('nf:dev:velInfluence')
    const v = raw === null ? NaN : Number(raw)
    return Number.isFinite(v) && v >= 0 ? Math.min(1000, v) : undefined
  } catch {
    return undefined
  }
}

/** Dev-only: `?reach=<0..1>` (also localStorage `nf:dev:reach`) sets how far the fingers may fan sideways (0 = the earlier, narrower range); absent = the app default (1).
 *  `undefined` in production builds. */
export function devReach(): number | undefined {
  if (!import.meta.env.DEV) return undefined
  try {
    const raw = (typeof location !== 'undefined' ? new URLSearchParams(location.search).get('reach') : null) ?? localStorage.getItem('nf:dev:reach')
    const v = raw === null ? NaN : Number(raw)
    return Number.isFinite(v) && v >= 0 ? Math.min(1, v) : undefined
  } catch {
    return undefined
  }
}
