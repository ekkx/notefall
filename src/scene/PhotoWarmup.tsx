import { useEffect } from 'react'
import { useThree, type RootState } from '@react-three/fiber'
import * as THREE from 'three'
import { useStore } from '../store'
import { RENDERER_TONE_MAPPING, bloomWarmMeshes, isBloomScreenMesh, poseAsToneMappedTarget } from './bloomSource'
import { requestFrames } from './frameDemand'
import { reportPhotorealFailure } from './keyboardLook'
import { getPreviewQuality, isExporting } from './previewQuality'
import { filmedRoots } from './filmedLayer'
import { loadModelKeys } from '../keyboard/modelKeys'
import { warmKeyVis } from '../keyboard/keyVisBake'
import { BLACK_KEY_BOUNDS } from '../keyboard/whiteKeyShader'
import { pendingWarmJobs } from './warmRegistry'
import { reportPhase } from './lookProgress'
import { BUILD_MOST_MS, brokenProgram, programsReady } from './programs'

/** At least this long with no new material in the scene before the first frame is let through (the keys / hands finish loading just after mount). */
const SETTLE_MS = 120
/** The first frame never waits longer than this for something new to build (a model that does not arrive must not hold the picture back). */
const MAX_HOLD_MS = 1500
const POLL_MS = 30
/** The look waits this much longer (ms) for the programs of the hands, so that they are there with it; after that they come later (`hands/warmHands.ts`). */
const HANDS_MOST_MS = 1500
/** A task that has built programs this long hands the main thread back before the next one. */
const SLICE_MS = 6

/** One turn of the event loop (no 4 ms clamp, unlike a nested `setTimeout(0)`). */
const yieldMain = (): Promise<void> =>
  new Promise((resolve) => {
    const ch = new MessageChannel()
    ch.port1.onmessage = () => { ch.port1.close(); resolve() }
    ch.port2.postMessage(0)
  })

/** What the frame loop was before the first-frame hold (null = not holding). */
let holding: RootState['frameloop'] | null = null
let safety = 0

/**
 * Called from the photoreal canvas's `onCreated`, which runs before anything has rendered: holds the frame loop (`frameloop` 'never', as an export does) so
 * not even the first frame draws until `PhotoWarmup` has built the programs. A safety timer lets frames through anyway if the warm-up never reports.
 */
export function holdFirstFrames(state: RootState): void {
  if (state.frameloop === 'never' || isExporting()) return
  holding = state.frameloop
  // Fiber gives the canvas its `frameloop` prop again whenever `Scene` renders (while playing, the preview's resolution makes it), which would let the frames
  // through: until they are released it is only remembered
  const own = state.setFrameloop
  state.set({ frameloop: 'never', setFrameloop: (loop = 'always') => { if (holding === null) own(loop); else holding = loop } })
  // frames queued by the canvas's own start-up would still run in 'never' mode: drop them, as an export does
  state.get().internal.frames = 0
  window.clearTimeout(safety)
  safety = window.setTimeout(() => releaseFrames(state), MAX_HOLD_MS + 2000)
}

/** Lets frames through again (once; an export that is running keeps its own 'never' until it is over). */
function releaseFrames(state: RootState): void {
  window.clearTimeout(safety)
  const h = holding
  holding = null
  if (!h) return
  const go = (): void => {
    const st = state.get()
    if (st.frameloop === 'never') st.set({ frameloop: h })
    requestFrames()
    st.invalidate()
  }
  if (!isExporting()) return go()
  const t = window.setInterval(() => { if (!isExporting()) { window.clearInterval(t); go() } }, 200)
}

/**
 * Makes sure every program the renderer has built is usable, one program per turn of the event loop: three reads a program's uniforms, attributes and
 * (with `checkShaderErrors`) info logs the first time it is used, and each of those is a round trip to the GPU process that waits for the program's
 * link (about 3 ms a program, ~120 ms for the 40 here), which used to land in the first frame as one long task. Done here, the page stays responsive.
 * A program the driver could not link is reported (`reportPhotorealFailure`): the picture falls back to the standard look instead of drawing without
 * keys or hands, and so are programs that are not there by `end`. `later`: programs the look does not have to wait for. Returns false when stopped early.
 */
async function settlePrograms(gl: THREE.WebGLRenderer, done: Set<unknown>, alive: () => boolean, end: number, progress = false, later: ReadonlySet<unknown> = new Set()): Promise<boolean> {
  const ctx = gl.getContext()
  if (!(await programsReady(gl, alive, end - performance.now(), (p) => !later.has(p)))) {
    if (alive() && !ctx.isContextLost()) reportPhotorealFailure(`the programs were not built within ${BUILD_MOST_MS / 1000} s`)
    return false
  }
  if (later.size) await programsReady(gl, alive, HANDS_MOST_MS)
  const total = gl.info.programs?.length ?? 0
  for (const p of gl.info.programs ?? []) {
    if (done.has(p) || !(p as unknown as { isReady(): boolean }).isReady()) continue
    if (!alive() || ctx.isContextLost()) return false
    p.getUniforms()
    done.add(p)
    const broken = brokenProgram(gl, p)
    if (broken) {
      console.error(`Photoreal look: a shader program failed to link, drawing the standard look. ${broken}`)
      reportPhotorealFailure(broken)
      return false
    }
    // (the second half of the programs' share: the first is making them, `compileFraction`)
    if (progress) reportPhase('programs', 0.5 + (0.5 * done.size) / Math.max(1, total))
    await yieldMain()
  }
  return true
}

/**
 * Photoreal's programs are big (the keys' and the skin's shaders), and building them during the first frames froze the main thread. Mounted last
 * in the photoreal canvas: it holds the frame loop (`frameloop` 'never', as an export does) while the driver compiles the scene's materials on its own
 * threads (KHR_parallel_shader_compile where the browser has it: the page stays responsive, the look switch's cover keeps fading), draws the key-visibility
 * table (`warmKeyVis`), repeating as the keys' and hands' models bring in their materials, settles the programs one at a time once all are finished
 * (`settlePrograms`), then lets frames through. The first frame then finds every program built and read.
 */
export function PhotoWarmup(): null {
  const gl = useThree((s) => s.gl)
  const scene = useThree((s) => s.scene)
  const camera = useThree((s) => s.camera)
  const get = useThree((s) => s.get)
  useEffect(() => {
    const state = get()
    if (holding === null) {
      releaseFrames(state)
      return
    }
    // (from here on the warm-up itself lets the frames through, whatever becomes of it)
    window.clearTimeout(safety)
    let dead = false
    // With Bloom on the scene is drawn into the composer's buffers (linear, tone mapped as the canvas would be): a program's variant depends on the target,
    // so the compile runs with a stand-in target posed the same way (`bloomSource.poseAsToneMappedTarget`); without Bloom it is the canvas itself.
    const stand = useStore.getState().settings.bloomEnabled ? new THREE.WebGLRenderTarget(1, 1) : null
    if (stand) poseAsToneMappedTarget(stand)
    // The keys and hands are drawn by the filmed layer (`filmedLayer.tsx`) into a half-float target posed like the composer's, with the renderer's tone mapping
    // switched on for that draw: a program variant of its own (the same expression as `FilmedBegin`'s). Built with the canvas's / composer's target they
    // would be built again by the first frame.
    const st0 = useStore.getState().settings
    const filmedOn = getPreviewQuality().filmed && !(st0.handsEnabled && st0.handsMotionBlur)
    const filmStand = filmedOn ? new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }) : null
    if (filmStand) poseAsToneMappedTarget(filmStand)
    const plainStand = useStore.getState().settings.handsEnabled ? new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }) : null
    // the passes' own materials (`warmRegistry.ts`) are drawn into plain targets of their own (no tone mapping, linear): a stand-in of that kind
    const passStand = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType })
    const doneJobs = new Set<string>()
    // a pass draws with a camera on layers that carry none of the scene's lights, so its programs are keyed on no lights; the compile counts the lights
    // that the camera it is given sees, so it gets a camera like that
    const passCamera = new THREE.PerspectiveCamera()
    passCamera.layers.set(31)
    const done = new WeakSet<THREE.Material>()
    /** the meshes whose materials were not compiled yet (one mesh per material) */
    const fresh = (): THREE.Mesh[] => {
      const out: THREE.Mesh[] = []
      const filmed = new Set<THREE.Object3D>()
      if (filmStand) for (const r of filmedRoots()) r.traverse((o) => void filmed.add(o))
      filmedSet = filmed
      handsSet = new Set<THREE.Object3D>()
      scene.getObjectByName('meshHands')?.traverse((o) => void handsSet.add(o))
      // hidden meshes too: the hands are in the scene from the start but only shown once their motion is made, and their programs and maps would
      // otherwise be built by the first frame that shows them
      scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
        if (!m) return
        const list = Array.isArray(m) ? m : [m]
        if (list.every((x) => done.has(x))) return
        for (const x of list) done.add(x)
        out.push(o as THREE.Mesh)
      })
      return out
    }
    let filmedSet = new Set<THREE.Object3D>()
    let handsSet = new Set<THREE.Object3D>()
    const uploaded = new WeakSet<THREE.Texture>()
    /** the maps the fresh meshes' materials use that are not on the GPU yet (a big map is one upload of tens of ms: one per turn) */
    const textures = (meshes: THREE.Mesh[]): THREE.Texture[] => {
      const out: THREE.Texture[] = []
      const take = (v: unknown): void => {
        const t = v as THREE.Texture | null
        if (!t || !t.isTexture || uploaded.has(t) || t.isRenderTargetTexture || (t as THREE.VideoTexture).isVideoTexture || !t.image) return
        const img = t.image as { complete?: boolean }
        if (img.complete === false) return
        uploaded.add(t)
        out.push(t)
      }
      for (const m of meshes) {
        const mat = m.material
        for (const x of Array.isArray(mat) ? mat : [mat]) {
          if (!x) continue
          for (const v of Object.values(x)) take(v)
          const un = (x as THREE.ShaderMaterial).uniforms
          if (un) for (const u of Object.values(un)) take(u?.value)
        }
      }
      return out
    }
    /**
     * A program's key includes the number of clipping planes the renderer has in force; a draw sets them from the material, a compile does not (it uses
     * what the last draw left), so a clipped material (the keys, cut at the hit line) compiled as is would be built for 0 planes and again by the first
     * frame. The material's own planes are made the renderer's global ones for the call (an empty draw applies them) and removed afterwards.
     */
    let clipN = 0
    const emptyScene = new THREE.Scene()
    const setClipping = (m: THREE.Mesh): void => {
      const mat = Array.isArray(m.material) ? m.material[0] : m.material
      const planes = (mat?.clippingPlanes ?? []) as THREE.Plane[]
      if (planes.length === clipN) return
      clipN = planes.length
      gl.clippingPlanes = planes
      const auto = gl.autoClear
      gl.autoClear = false
      gl.render(emptyScene, camera)
      gl.autoClear = auto
    }
    const clearClipping = (): void => {
      if (clipN === 0) return
      setClipping({ material: { clippingPlanes: [] } } as unknown as THREE.Mesh)
      gl.clippingPlanes = []
    }
    const settled = new Set<unknown>()
    const ofHands = new Set<unknown>()
    const t0 = performance.now()
    /** one limit for all of it: the cover does not stay longer (`NEW_CANVAS_MOST_MS`) */
    const end = t0 + BUILD_MOST_MS
    void (async () => {
      // the keys' models are the largest part of the scene (their materials arrive with them): start once they are in (React draws them a moment after the load)
      await Promise.race([loadModelKeys(), new Promise((r) => setTimeout(r, MAX_HOLD_MS))])
      reportPhase('models', 1)
      await new Promise((r) => setTimeout(r, POLL_MS))
      // the black-key visibility table (`keyVisBake`) is drawn here, a few layers a turn, with its program built first: the first frame finds it done
      if (dead) return false
      await warmKeyVis(gl, BLACK_KEY_BOUNDS, () => !dead, yieldMain, end - performance.now(), (f) => reportPhase('bake', f))
      reportPhase('bake', 1)
      if (dead || !(await settlePrograms(gl, settled, () => !dead, end))) return false
      let stableSince = performance.now()
      // (whatever is there is built, however late it is: only the wait for more has a limit)
      while (!dead) {
        const meshes = fresh()
        const jobs = pendingWarmJobs(scene, doneJobs)
        // the Bloom chain's full-screen passes (library materials, created when the composer mounts)
        for (const mesh of bloomWarmMeshes()) {
          const key = `b${mesh.id}`
          if (!doneJobs.has(key)) { doneJobs.add(key); jobs.push({ mesh, material: null, toScreen: isBloomScreenMesh(mesh) }) }
        }
        if (meshes.length > 0 || jobs.length > 0) {
          stableSince = performance.now()
          // each material builds its program in a task of its own (three's program assembly is plain JavaScript, ~250 ms for the whole scene in one go);
          // the driver's compile of the finished sources runs in parallel meanwhile
          let slice = performance.now()
          const units = meshes.length + jobs.length
          let made = 0
          for (const m of meshes) {
            if (dead) return false
            reportPhase('programs', (0.5 * made++) / units)
            const film = filmStand !== null && filmedSet.has(m)
            const target = film ? filmStand : stand
            const tone = gl.toneMapping
            if (target) gl.setRenderTarget(target)
            // (with Bloom on every draw of the scene happens with the renderer's own tone mapping put back, into a target posed as tone mapped)
            if (film || stand) gl.toneMapping = RENDERER_TONE_MAPPING
            setClipping(m)
            const before = new Set<unknown>(gl.info.programs)
            gl.compile(m, camera, scene)
            if (target) gl.setRenderTarget(null)
            gl.toneMapping = tone
            // the hands are also drawn by the skin's lighting prepass (`SkinSss`) into a plain float target: the same programs with no tone mapping
            if (plainStand && handsSet.has(m)) {
              gl.setRenderTarget(plainStand)
              gl.compile(m, camera, scene)
              gl.setRenderTarget(null)
            }
            if (handsSet.has(m)) for (const p of gl.info.programs ?? []) if (!before.has(p)) ofHands.add(p)
            if (performance.now() - slice > SLICE_MS) { await yieldMain(); slice = performance.now() }
          }
          // the passes' own programs (the contact passes' depth / normal maps and full-screen quads, the skin's blur): the material a pass puts on an object
          // is swapped in for the compile call and taken off again
          for (const j of jobs) {
            if (dead) return false
            reportPhase('programs', (0.5 * made++) / units)
            const own = j.mesh.material
            if (j.material) j.mesh.material = j.material
            setClipping(j.mesh)
            gl.setRenderTarget(j.toScreen ? null : passStand)
            const tone = gl.toneMapping
            if (j.tone) gl.toneMapping = RENDERER_TONE_MAPPING
            gl.compile(j.mesh, passCamera, scene)
            gl.toneMapping = tone
            gl.setRenderTarget(null)
            j.mesh.material = own
            if (performance.now() - slice > SLICE_MS) { await yieldMain(); slice = performance.now() }
          }
          clearClipping()
          reportPhase('programs', 0.5)
          if (!(await settlePrograms(gl, settled, () => !dead, end, true, ofHands))) return false
          for (const t of textures(meshes)) {
            if (dead) return false
            gl.initTexture(t)
            await yieldMain()
          }
          continue
        }
        if (performance.now() - stableSince >= SETTLE_MS || performance.now() - t0 >= MAX_HOLD_MS) { reportPhase('programs', 1); break }
        await new Promise((r) => setTimeout(r, POLL_MS))
      }
      return true
    })().catch((e) => {
      console.error('Photoreal look: the warm-up stopped.', e)
      return true
    }).then((built) => {
      clearClipping()
      stand?.dispose()
      filmStand?.dispose()
      plainStand?.dispose()
      passStand.dispose()
      if (dead) return
      if (built) releaseFrames(state)
      // (another canvas takes this one's place: a frame here would wait for the programs that are not finished)
      else safety = window.setTimeout(() => releaseFrames(state), 3000)
    })
    return () => {
      dead = true
      stand?.dispose()
      filmStand?.dispose()
      plainStand?.dispose()
      passStand.dispose()
      window.clearTimeout(safety)
    }
  }, [gl, scene, camera, get])
  return null
}
