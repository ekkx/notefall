import { contextEpoch, contextLost } from '../scene/glEpoch'
import { programsReady } from '../scene/programs'
import * as THREE from 'three'
import { KEYBOARD_LAYOUT, KEYBOARD_Y, NOTE_HIT_Y, WHITE_KEY_LENGTH, WHITE_KEY_WIDTH } from './layout'
import { FIT_LIGHT_GLSL, FLASHSRC_FIT, fitUniforms, kdbg } from './keyAreaLight'
import { perf } from '../scene/perfFlags'

/**
 * Baked black-key visibility for the lit keys' light on the white keys' tops.
 *
 * The light of a lit key on a point p of a white key is (shadowed) = (unshadowed, one closed-form rectangle form factor) x V, where
 * V(p, lit key) = E_shadowed / E_unshadowed is a ratio the black keys decide alone. The keyboard is periodic (white keys on a uniform grid,
 * black keys at per-pitch-class offsets), so V depends only on the lit key's pitch class and the receiver's offset from the sheet:
 * V = T[pitch class][dx = p.x - sheet.x][p.y][p.z]. The table is rendered once on the GPU with the EXACT code (`nfWallSv`: three slices,
 * the black-key box walk, the fallboard) at the receiver's resolution, into one 3D texture (x = dx, y = along the key, z = pitch class
 * x press height). p.z carries the key's press (a pressed key sits lower, so the black keys hide more of the sheet from it).
 * The runtime then does one rectangle form factor, the emission lobe and one trilinear fetch.
 *
 * Used for every fragment of a white key (a per-pixel branch between the table and the exact walk does not pay: a key's edge pixels sit in every SIMD group),
 * so the rounded edges, the front and the slot walls take the TOP's ratio (clamped in height) with their own normal in the form factor; the first / last white key (their black neighbour on the outer side does not
 * exist, the table assumes a full octave) and receivers beyond `DXR` take the exact path. Black keys' pressed tilt is not part of the exact
 * occlusion either (boxes of constant height), so nothing is lost there. A sheet with a vertical emission lobe (`uWallV.x`) has a slice-dependent
 * factor: no bake then.
 */
const KVN = import.meta.env.DEV && typeof location !== 'undefined' ? new URLSearchParams(location.search).get('kvn')?.split(',').map(Number) : undefined // dev: ?kvn=NX,NY,NZ
export const KV_NX = KVN?.[0] ?? 1120 // dx texels over -DXR..DXR (0.005 wu)
export const KV_NY = KVN?.[1] ?? 96 // along the key: keyboard front edge .. the sheet's y
export const KV_NZ = KVN?.[2] ?? 5 // press heights per pitch class: 0 .. KV_ZMIN
export const KV_DXR = 2.8
export const KV_ZMIN = -0.12
const LAYERS = 12 * KV_NZ

/** Reference key of each pitch class (octave 4, well inside the keyboard so the whole table range sees real black keys). */
const REF = Array.from({ length: 12 }, (_, c) => KEYBOARD_LAYOUT.keys[60 + c - 21])
/** The table assumes the layout repeats every octave; checked once (a layout that does not simply keeps the exact path). */
const PERIODIC = (() => {
  const keys = KEYBOARD_LAYOUT.keys
  for (let i = 0; i + 12 < keys.length; i++) {
    if (Math.abs(keys[i + 12].x - keys[i].x - 7 * WHITE_KEY_WIDTH) > 1e-5 || Math.abs(keys[i + 12].width - keys[i].width) > 1e-6) return false
  }
  return true
})()
const X_A0 = KEYBOARD_LAYOUT.keys[0].x
const X_C8 = KEYBOARD_LAYOUT.keys[KEYBOARD_LAYOUT.keys.length - 1].x

export const keyVisUniforms = {
  uKeyVis: { value: null as THREE.Texture | null },
  /** x = 1 while the table matches the look (else the exact path) */
  uKeyVisA: { value: new THREE.Vector4(0, 0, 0, 0) },
}

const BLACKS = KEYBOARD_LAYOUT.keys.filter((k) => k.isBlack)
const BK_Y0 = KEYBOARD_Y + BLACKS[0].yLocal - BLACKS[0].length / 2
const BK_Y1 = KEYBOARD_Y + BLACKS[0].yLocal + BLACKS[0].length / 2
const f5 = (v: number) => v.toFixed(5)
/** Sampling and the baked-light replacement of `nfWallE` (white-key tops). Needs FIT_LIGHT_GLSL, `uMeshOriginXY` and (with hands) NF_HAND_VIS before it. */
export const KEYVIS_GLSL = /* glsl */ `
uniform highp sampler3D uKeyVis;
uniform vec4 uKeyVisA;
float nfKeyVisFetch(float dx, float py, float pz, float pc) {
  float u = (dx + ${f5(KV_DXR)}) * ${f5(0.5 / KV_DXR)};
  float v = (py - ${f5(KEYBOARD_Y)}) / (nfWallY() - ${f5(KEYBOARD_Y)});
  float zf = clamp(pz / ${f5(KV_ZMIN)}, 0.0, 1.0);
  float w = (pc * ${KV_NZ}.0 + zf * ${KV_NZ - 1}.0 + 0.5) * ${f5(1 / LAYERS)};
  return textureLod(uKeyVis, vec3(u, v, w), 0.0).r;
}
// the whole sheet's vector form factor (the three slices' sum, in closed form)
vec3 nfSheetWholeS(vec3 p, float xc, float y0, float za, float zb) {
  float ya = y0 - p.y;
  float xl = xc - uWall.z - p.x, xr = xc + uWall.z - p.x;
  float zq0 = za - p.z, zq3 = zb - p.z;
  float rr0 = max(sqrt(zq0 * zq0 + ya * ya), 1e-6), rr3 = max(sqrt(zq3 * zq3 + ya * ya), 1e-6);
  float w2 = 2.0 * uWall.z, xx = xl * xr;
  vec3 h0 = vec3(0.0, zq0, -ya) * (atan(w2 * rr0, xx + rr0 * rr0) / rr0);
  vec3 h3 = vec3(0.0, zq3, -ya) * (atan(w2 * rr3, xx + rr3 * rr3) / rr3);
  float rhoR = max(sqrt(xr * xr + ya * ya), 1e-6), rhoL = max(sqrt(xl * xl + ya * ya), 1e-6);
  vec3 dR = vec3(ya, -xr, 0.0) / rhoR, dL = vec3(-ya, xl, 0.0) / rhoL;
  float dz = zq3 - zq0;
  return (h0 - h3 + dR * atan(dz * rhoR, rhoR * rhoR + zq0 * zq3) + dL * atan(dz * rhoL, rhoL * rhoL + zq0 * zq3)) * 0.15915494;
}
// nfWallE for the white keys' tops: one form factor x the baked black-key visibility (pc = the lit key's pitch class)
float nfWallEKey(vec3 p, vec3 n, vec2 L, float pc) {
  float dx = p.x - L.x;
  if (abs(dx) >= uCull.x * 1.4) { nfSlotNoHand = 0.0; return 0.0; } // beyond the light's far cut: exactly 0 in the exact path too
  bool endKey = abs(uMeshOriginXY.x - ${f5(X_A0)}) < 0.05 || abs(uMeshOriginXY.x - ${f5(X_C8)}) < 0.05;
  if (uKeyVisA.x < 0.5 || endKey || abs(dx) > ${f5(KV_DXR - 0.02)}) return nfWallE(p, n, L);
  float y0 = nfWallY();
  float nfFar = 1.0 - smoothstep(uCull.x, uCull.x * 1.4, abs(dx));
  float e = 0.0, vv = 1.0;
  // the lobe is the term that falls fastest with the distance and bounds the whole light: under uLobeMin the slot adds nothing a display shows (the form factor is worked out only past it)
  if (uLobeMin > 0.0 && uShadow.z > 0.001 && nfLobe(dx, y0 - p.y) < uLobeMin) { nfSlotV = 0.0; nfSlotNoHand = 0.0; return 0.0; }
  if (!(p.y > y0 - 0.002 || nfFar <= 0.0)) {
    float zA0 = uWallB, zA3 = uWallB + uWall.y;
    vec2 band = nfCaseBand(p);
    vec3 S;
    if (band.y > band.x && band.x < zA3 && band.y > zA0) S = nfSheetVis(p, L.x, y0, zA0, zA3, band);
    else if (${kdbg(4096)}) S = vec3(0.0, 0.1, 0.1);
    else S = nfSheetWholeS(p, L.x, y0, zA0, zA3);
    if (dot(S, vec3(L.x, y0, 0.5 * (zA0 + zA3)) - p) < 0.0) S = -S;
    e = max(dot(S, n), 0.0) * nfFar;
    if (uShadow.z > 0.001 && !${kdbg(2048)}) e *= nfLobe(dx, y0 - p.y);
    if (!${kdbg(1024)}) { vv = nfKeyVisFetch(dx, p.y, p.z, pc); e *= vv; }
  }
  nfSlotV = e > 0.0 ? vv : 0.0;
  nfSlotNoHand = e;
#ifdef NF_HAND_VIS
  if (e > 1e-4) e *= nfHandVis(p, n, vec3(L.x, nfWallY(), uWallB + 0.25 * uWall.y));
#endif
  return e;
}
`

const FULL_VERT = /* glsl */ `
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`

/** The bake: V of one (pitch class, press height) layer. Writes the ratio into red. */
const bakeFrag = (nBlack: number) => /* glsl */ `
#define BLACK_KEY_COUNT ${nBlack}
#define NF_BAKE
uniform vec4 uBlackBounds[BLACK_KEY_COUNT];
${FIT_LIGHT_GLSL}

// Under a black key's footprint the white key is not visible; the exact walk says "fully blocked" there, a cliff that bilinear filtering would pull into the
// visible side. The table takes the value at the nearest exit instead (left / right side or the front), so it is continuous across the contact line.
vec3 nfBkExit(vec3 p) {
  if (p.y < ${f5(BK_Y0)} || p.y > ${f5(BK_Y1)}) return p;
  for (int i = 0; i < BLACK_KEY_COUNT; i++) {
    vec4 b = uBlackBounds[i];
    if (p.x > b.x && p.x < b.y) {
      float dl = p.x - b.x, dr = b.y - p.x, df = p.y - ${f5(BK_Y0)};
      if (df < dl && df < dr) p.y = ${f5(BK_Y0)} - 0.0015;
      else p.x = dl < dr ? b.x - 0.0015 : b.y + 0.0015;
      return p;
    }
  }
  return p;
}

uniform vec4 uBake; // x = the sheet's x, y = receiver height, z = dx shift (texel fraction), w = y shift
void main() {
  vec2 c = (gl_FragCoord.xy + uBake.zw) / vec2(${KV_NX}.0, ${KV_NY}.0);
  float dx = (c.x * 2.0 - 1.0) * ${f5(KV_DXR)};
  float y0 = nfWallY();
  vec3 p = vec3(uBake.x + dx, ${f5(KEYBOARD_Y)} + c.y * (y0 - ${f5(KEYBOARD_Y)}), uBake.y);
  p = nfBkExit(p);
  vec3 n = vec3(0.0, 0.0, 1.0);
  vec2 L = vec2(uBake.x, ${f5(WHITE_KEY_LENGTH)});
  vec3 S = nfWallSv(p, n, L);
  float u = dot(nfSun, n);
  float v = u > 1e-6 ? clamp(dot(S, n) / u, 0.0, 1.0) : 1.0;
  gl_FragColor = vec4(v, 0.0, 0.0, 1.0);
}
`

/** Verification: the exact ratio at a position between texels vs the table there (red = exact, green = table). */
const verFrag = (nBlack: number) => /* glsl */ `
#define BLACK_KEY_COUNT ${nBlack}
#define NF_BAKE
uniform vec4 uBlackBounds[BLACK_KEY_COUNT];
${FIT_LIGHT_GLSL}
uniform vec2 uMeshOriginXY;
${KEYVIS_GLSL}

// Under a black key's footprint the white key is not visible; the exact walk says "fully blocked" there, a cliff that bilinear filtering would pull into the
// visible side. The table takes the value at the nearest exit instead (left / right side or the front), so it is continuous across the contact line.
vec3 nfBkExit(vec3 p) {
  if (p.y < ${f5(BK_Y0)} || p.y > ${f5(BK_Y1)}) return p;
  for (int i = 0; i < BLACK_KEY_COUNT; i++) {
    vec4 b = uBlackBounds[i];
    if (p.x > b.x && p.x < b.y) {
      float dl = p.x - b.x, dr = b.y - p.x, df = p.y - ${f5(BK_Y0)};
      if (df < dl && df < dr) p.y = ${f5(BK_Y0)} - 0.0015;
      else p.x = dl < dr ? b.x - 0.0015 : b.y + 0.0015;
      return p;
    }
  }
  return p;
}

uniform vec4 uVer; // x = the sheet's x, y = receiver height, z = pitch class
void main() {
  vec2 c = (gl_FragCoord.xy + vec2(0.5, 0.5)) / vec2(${KV_NX}.0, ${KV_NY}.0);
  float dx = (c.x * 2.0 - 1.0) * ${f5(KV_DXR)};
  float y0 = nfWallY();
  vec3 p = vec3(uVer.x + dx, ${f5(KEYBOARD_Y)} + c.y * (y0 - ${f5(KEYBOARD_Y)}), uVer.y);
  vec3 n = vec3(0.0, 0.0, 1.0);
  float hid = length(nfBkExit(p) - p) > 0.0 ? 1.0 : 0.0;
  vec3 S = nfWallSv(p, n, vec2(uVer.x, ${f5(WHITE_KEY_LENGTH)}));
  float u = dot(nfSun, n);
  float v = u > 1e-6 ? clamp(dot(S, n) / u, 0.0, 1.0) : 1.0;
  gl_FragColor = vec4(v, nfKeyVisFetch(dx, p.y, p.z, uVer.z), u, hid);
}
`

type Baked = { sig: number[]; ms: number; layers: number; bytes: number }
const state = {
  rt: null as THREE.WebGL3DRenderTarget | null,
  mat: null as THREE.ShaderMaterial | null,
  scene: null as THREE.Scene | null,
  cam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
  baked: null as Baked | null,
  job: null as Job | null,
  changedAt: 0,
  lastSig: '' as string,
  stats: { bakes: 0, lastMs: 0, lastSyncMs: 0, bytes: 0, on: false },
}
/**
 * The table lives in GPU memory of ONE renderer / context. A new renderer (the Canvas is unmounted below 1024 px, HMR) or a restored context
 * (its textures come back empty) must never be handed the old table marked fresh: the owner and a context epoch are compared every frame.
 */
let owner: THREE.WebGLRenderer | null = null
let ownerEpoch = 0
function dropTable(): void {
  state.rt?.dispose()
  state.mat?.dispose()
  state.scene?.traverse((o) => { (o as THREE.Mesh).geometry?.dispose() })
  state.rt = null
  state.mat = null
  state.scene = null
  state.baked = null
  state.job = null
  state.stats.on = false
  keyVisUniforms.uKeyVis.value = null
}
const signature = (): number[] => {
  const u = fitUniforms
  return [u.uWall.value.x, u.uWall.value.y, u.uWall.value.z, u.uWallB.value, u.uCase.value.x, u.uCase.value.y, u.uCase.value.z, u.uShadow.value.x, u.uShadow.value.w]
}

function setup(blackBounds: Float32Array): void {
  if (state.mat) return
  state.mat = new THREE.ShaderMaterial({
    vertexShader: FULL_VERT,
    fragmentShader: bakeFrag(blackBounds.length / 4),
    uniforms: { ...fitUniforms, uBlackBounds: { value: blackBounds }, uBake: { value: new THREE.Vector4() } },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
    toneMapped: false,
  })
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
  const mesh = new THREE.Mesh(geo, state.mat)
  mesh.frustumCulled = false
  state.scene = new THREE.Scene()
  state.scene.add(mesh)
  const rt = new THREE.WebGL3DRenderTarget(KV_NX, KV_NY, LAYERS, {
    format: THREE.RedFormat,
    type: THREE.UnsignedByteType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: false,
    depthBuffer: false,
  })
  rt.texture.wrapS = rt.texture.wrapT = rt.texture.wrapR = THREE.ClampToEdgeWrapping
  state.rt = rt
}

/**
 * The table is rendered in slices: `job` is the bake in progress (the signature it started with and the next layer to draw). Nothing reads the table
 * until the WHOLE of it has been drawn for the current signature (`state.baked`); the exact path is used meanwhile, so no pixel differs from one drawn
 * after a single-shot bake. A layer is one full-screen pass of the exact occlusion code at the receiver's resolution.
 */
type Job = { sig: number[]; next: number; cpuMs: number }

/** Layers drawn per frame while the table is made behind the exact path (a changed light; the look switch's warm-up draws it before the first frame). */
const LAYERS_PER_FRAME = 10

/**
 * Draws up to `count` more layers of the current job (a new job when there is none or the sheet's geometry changed under it) and finishes it when the
 * last one is in. Returns true once the table matches `signature()`. Never reads the GPU back.
 */
function bakeSlice(gl: THREE.WebGLRenderer, blackBounds: Float32Array, count: number): boolean {
  setup(blackBounds)
  const sig = signature()
  let job = state.job
  if (!job || !job.sig.every((v, i) => v === sig[i])) job = state.job = { sig, next: 0, cpuMs: 0 }
  const t0 = performance.now()
  const prevRT = gl.getRenderTarget()
  const prevAuto = gl.autoClear
  gl.autoClear = false
  const u = state.mat!.uniforms.uBake.value as THREE.Vector4
  const end = Math.min(LAYERS, job.next + count)
  for (; job.next < end; job.next++) {
    const c = Math.floor(job.next / KV_NZ), zi = job.next % KV_NZ
    u.set(REF[c].x + fitUniforms.uShadow.value.w, KV_ZMIN * (zi / (KV_NZ - 1)), 0, 0)
    gl.setRenderTarget(state.rt, job.next)
    gl.render(state.scene!, state.cam)
  }
  gl.setRenderTarget(prevRT)
  gl.autoClear = prevAuto
  job.cpuMs += performance.now() - t0
  if (job.next < LAYERS) return false
  state.job = null
  state.baked = { sig: job.sig, ms: job.cpuMs, layers: LAYERS, bytes: KV_NX * KV_NY * LAYERS }
  state.stats.bakes++
  state.stats.lastMs = job.cpuMs
  state.stats.bytes = state.baked.bytes
  keyVisUniforms.uKeyVis.value = state.rt!.texture
  return true
}

/** Dev: the whole table at once, with a one-pixel readback to time the GPU (the app itself never reads back). */
function bake(gl: THREE.WebGLRenderer, blackBounds: Float32Array, sync = false): number {
  state.job = null
  const t0 = performance.now()
  bakeSlice(gl, blackBounds, LAYERS)
  const ms = performance.now() - t0
  if (sync) {
    const prevRT = gl.getRenderTarget()
    const buf = new Uint8Array(4)
    gl.setRenderTarget(state.rt, LAYERS - 1)
    gl.readRenderTargetPixels(state.rt!, 0, 0, 1, 1, buf)
    gl.setRenderTarget(prevRT)
    state.stats.lastSyncMs = performance.now() - t0
  }
  return ms
}

/** The table belongs to one renderer / context: a different renderer or a restored context drops it. */
function claim(gl: THREE.WebGLRenderer): void {
  if (owner !== gl || ownerEpoch !== contextEpoch(gl)) {
    if (owner) dropTable()
    owner = gl
    ownerEpoch = contextEpoch(gl)
  }
}
const wanted = (gl: THREE.WebGLRenderer): boolean =>
  FLASHSRC_FIT && PERIODIC && (!import.meta.env.DEV || perf.keyVisBake) && fitUniforms.uWallV.value.x < 0.001 && gl.capabilities.isWebGL2

/**
 * Called every frame before the keys draw. Keeps the table in step with the look's sheet geometry: a changed look (light size, dev panel drags) falls back
 * to the exact path until it has been steady for DEBOUNCE ms, then draws the table `LAYERS_PER_FRAME` layers a frame (exact path until the last one is
 * in); an export bakes at once. Idle cost: nine number compares.
 */
const DEBOUNCE_MS = 150
export function ensureKeyVis(gl: THREE.WebGLRenderer, frameloop: string, blackBounds: Float32Array): void {
  const A = keyVisUniforms.uKeyVisA.value
  if (contextLost(gl)) { A.x = 0; state.stats.on = false; return }
  claim(gl)
  if (!wanted(gl)) { A.x = 0; state.stats.on = false; return }
  const sig = signature()
  const key = sig.join(',')
  const now = performance.now()
  if (key !== state.lastSig) { state.lastSig = key; state.changedAt = now }
  const fresh = state.baked && state.baked.sig.every((v, i) => v === sig[i])
  if (!fresh) {
    const exporting = frameloop === 'never' // an export steps frame after frame with no wall time between them: the whole table now
    if (state.baked && !exporting && now - state.changedAt < DEBOUNCE_MS) { A.x = 0; state.stats.on = false; return }
    if (!bakeSlice(gl, blackBounds, exporting ? LAYERS : LAYERS_PER_FRAME)) { A.x = 0; state.stats.on = false; return }
  }
  A.x = 1
  state.stats.on = true
}

/**
 * The look switch's warm-up: builds the bake's program and draws the whole table in short slices (a turn of the event loop between them) BEFORE the
 * first frame, so that frame finds the table done instead of making it. True when the table is current, false when stopped (`alive` false, context
 * lost, not wanted: the frames' own `ensureKeyVis` then does it) or when the program took longer than `most` ms.
 */
export async function warmKeyVis(gl: THREE.WebGLRenderer, blackBounds: Float32Array, alive: () => boolean, yieldMain: () => Promise<void>, most: number, onProgress?: (fraction: number) => void): Promise<boolean> {
  if (contextLost(gl)) return false
  claim(gl)
  if (!wanted(gl)) return false
  setup(blackBounds)
  const sig = signature()
  if (state.baked?.sig.every((v, i) => v === sig[i])) return true
  onProgress?.(0)
  // the bake's program (the unrolled black-key walks): linking it is the longest single wait of a look switch, so it is built here, off the first frame
  // (for the table's own target: a program built for the canvas is another one)
  const was = gl.getRenderTarget()
  gl.setRenderTarget(state.rt)
  gl.compile(state.scene!, state.cam)
  gl.setRenderTarget(was)
  if (!(await programsReady(gl, alive, most))) return false
  while (alive() && !contextLost(gl) && owner === gl) {
    if (bakeSlice(gl, blackBounds, 4)) return true
    onProgress?.((state.job?.next ?? 0) / LAYERS)
    await yieldMain()
  }
  return false
}

/** Dev: compare the table with the exact code at positions between texels (worst case for the interpolation). */
function verify(gl: THREE.WebGLRenderer, blackBounds: Float32Array, zFrac = 0.5, top = 0) {
  const rt = new THREE.WebGLRenderTarget(KV_NX, KV_NY, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter })
  const mat = new THREE.ShaderMaterial({
    vertexShader: FULL_VERT,
    fragmentShader: verFrag(blackBounds.length / 4),
    uniforms: { ...fitUniforms, ...keyVisUniforms, uBlackBounds: { value: blackBounds }, uMeshOriginXY: { value: new THREE.Vector2() }, uVer: { value: new THREE.Vector4() } },
    depthTest: false,
    blending: THREE.NoBlending,
    toneMapped: false,
  })
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
  const scene = new THREE.Scene()
  const mesh = new THREE.Mesh(geo, mat)
  mesh.frustumCulled = false
  scene.add(mesh)
  const prev = gl.getRenderTarget()
  const out: { pc: number; z: number; max: number; mean: number; n002: number; n005: number; worst: number[][] }[] = []
  const buf = new Uint16Array(KV_NX * KV_NY * 4)
  // z between layers: layer spacing is KV_ZMIN / (KV_NZ - 1)
  const zs = [0, zFrac * (KV_ZMIN / (KV_NZ - 1)), KV_ZMIN * 0.3]
  for (const z of zs) {
    for (let pc = 0; pc < 12; pc++) {
      ;(mat.uniforms.uVer.value as THREE.Vector4).set(REF[pc].x + fitUniforms.uShadow.value.w, z, pc, 0)
      gl.setRenderTarget(rt)
      gl.render(scene, state.cam)
      gl.readRenderTargetPixels(rt, 0, 0, KV_NX, KV_NY, buf as unknown as Uint8Array)
      let umax = 0
      const rows = Math.floor((KV_NY * WHITE_KEY_LENGTH) / (NOTE_HIT_Y + fitUniforms.uWall.value.x - KEYBOARD_Y)) // the keys' visible rows (up to the hit line)
      for (let i = 0; i < KV_NX * rows; i++) umax = Math.max(umax, THREE.DataUtils.fromHalfFloat(buf[i * 4 + 2]))
      // the error that matters is the light's: |dV| x the unshadowed light, as a share of the brightest unshadowed light of the table
      let max = 0, sum = 0, n = 0, n2 = 0, n5 = 0
      const arr: number[][] = []
      for (let i = 0; i < KV_NX * rows; i++) {
        const u = THREE.DataUtils.fromHalfFloat(buf[i * 4 + 2])
        const e = THREE.DataUtils.fromHalfFloat(buf[i * 4]), t = THREE.DataUtils.fromHalfFloat(buf[i * 4 + 1])
        if (buf[i * 4 + 3] > 0x2000) continue // under a black key: not visible
        const d = (Math.abs(e - t) * u) / umax
        max = Math.max(max, d); sum += d; n++
        if (d > 0.004) n2++
        if (d > 0.01) n5++
        if (top && d > 0.002) arr.push([d, i % KV_NX, Math.floor(i / KV_NX), e, t, u / umax])
      }
      arr.sort((a, b) => b[0] - a[0])
      const worst = arr.slice(0, top)
      if (false as boolean) { const row: number[][] = []; for (let x = 540; x < 590; x++) { const i = 70 * KV_NX + x; row.push([x, THREE.DataUtils.fromHalfFloat(buf[i * 4]), THREE.DataUtils.fromHalfFloat(buf[i * 4 + 1]), THREE.DataUtils.fromHalfFloat(buf[i * 4 + 2])]) } ;(window as unknown as Record<string, unknown>).__row = row }
      out.push({ pc, z, max, mean: sum / Math.max(n, 1), n002: n2, n005: n5, worst })
    }
  }
  gl.setRenderTarget(prev)
  rt.dispose(); mat.dispose(); geo.dispose()
  return out
}

if (import.meta.env.DEV && typeof window !== 'undefined') {
  ;(window as unknown as Record<string, unknown>).__nfKeyVis = { state, verify, bake, KV: { KV_NX, KV_NY, KV_NZ, KV_DXR, KV_ZMIN }, NOTE_HIT_Y }
}
