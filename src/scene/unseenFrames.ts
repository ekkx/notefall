import { addEffect, type RootState } from '@react-three/fiber'
import * as THREE from 'three'
import { yieldToEventLoop } from '../export/async'
import { contextLost } from './glEpoch'
import { isExporting } from './previewQuality'
import { BUILD_MOST_MS, brokenProgram, programsReady } from './programs'

/**
 * What is drawn for the first time needs its programs, maps and meshes on the graphics card, and the driver finishes a program only when something is drawn
 * with it. Made in the frame that first shows it, all that stops the picture (half a second, several in the photoreal look) while the song goes on. So it is
 * drawn once before, in a frame that nobody sees: an ordinary one follows in the same task, and only that one reaches the screen.
 *  - what is in the scene but still empty (no note in the picture yet, no particle): `drawNextEmpty`, by `FirstDraws.tsx` while nothing plays;
 *  - what is not there at all yet (the hands): `drawAhead`.
 */

type DrawCall = THREE.WebGLRenderer['renderBufferDirect']

/** `frames` with every draw of theirs given to `instead`; `draw` is the renderer's own. */
function withDraws(gl: THREE.WebGLRenderer, instead: (draw: DrawCall, ...of: Parameters<DrawCall>) => void, frames: () => void): void {
  const draw = gl.renderBufferDirect
  gl.renderBufferDirect = (...of) => instead(draw, ...of)
  try {
    frames()
  } finally {
    gl.renderBufferDirect = draw
  }
}

const ids = new WeakMap<object, number>()
let count = 0
const id = (o: object | null): number => {
  if (!o) return 0
  if (!ids.has(o)) ids.set(o, ++count)
  return ids.get(o)!
}

/** `frame` with the first empty instanced mesh drawn that `done` does not know yet, one instance of it. False = there is none. */
export function drawNextEmpty(gl: THREE.WebGLRenderer, done: Set<string>, frame: () => void): boolean {
  let drew = false
  withDraws(gl, (draw, camera, scene, geometry, material, object, group) => {
    const mesh = object as THREE.InstancedMesh, instanced = geometry as THREE.InstancedBufferGeometry
    const empty = mesh.isInstancedMesh ? mesh.count === 0 : instanced.isInstancedBufferGeometry && instanced.instanceCount === 0
    const key = empty ? `${id(material)}:${material.version}:${id(gl.getRenderTarget())}` : ''
    if (!empty || drew || done.has(key)) return draw(camera, scene, geometry, material, object, group)
    drew = true
    done.add(key)
    const set = (n: number) => { if (mesh.isInstancedMesh) mesh.count = n; else instanced.instanceCount = n }
    set(1)
    try {
      draw(camera, scene, geometry, material, object, group)
    } finally {
      set(0)
    }
  }, frame)
  return drew
}

type Way = (frame: () => void) => void
type Draw = { key: string; way: Way; object: THREE.Object3D & { material?: unknown }; material: THREE.Material; scene: THREE.Scene; layers: number; target: THREE.WebGLRenderTarget | null; toneMapping: THREE.ToneMapping }

/** The same for all draws with one program in one state. */
const keyOf = (gl: THREE.WebGLRenderer, [camera, scene, geometry, material, object]: Parameters<DrawCall>): string => {
  const kind = [(object as THREE.SkinnedMesh).isSkinnedMesh, (object as THREE.InstancedMesh).isInstancedMesh, ...Object.keys(geometry.attributes)]
  return [id(material), id(scene), id(gl.getRenderTarget()), gl.toneMapping, camera.layers.mask, ...kind].join()
}

/** What `frame` would draw in these ways, one entry for each program it can need; nothing of it is drawn. */
function drawsOf(gl: THREE.WebGLRenderer, ways: Way[], frame: () => void): Draw[] {
  const draws = new Map<string, Draw>()
  for (const way of ways)
    withDraws(gl, (_draw, ...of) => {
      const key = keyOf(gl, of), [camera, scene, , material, object] = of
      if (!draws.has(key)) draws.set(key, { key, way, object, material, scene, layers: camera.layers.mask, target: gl.getRenderTarget(), toneMapping: gl.toneMapping })
    }, () => way(frame))
  return [...draws.values()]
}

const nothing = new THREE.Scene()
const camera = new THREE.PerspectiveCamera()

/** Starts building the program of a draw if it is not there yet, in the state of the draw: that state is part of what a program is. */
function build(gl: THREE.WebGLRenderer, d: Draw): void {
  const target = gl.getRenderTarget(), { toneMapping, autoClear, clippingPlanes } = gl
  const own = d.object.material, planes = d.material.clippingPlanes ?? []
  // the planes a material is cut by count only once a draw has put them in force
  const cutBy = (p: THREE.Plane[]): void => {
    gl.clippingPlanes = p
    gl.setRenderTarget(null)
    gl.render(nothing, camera)
  }
  gl.autoClear = false
  try {
    if (planes.length) cutBy(planes)
    gl.setRenderTarget(d.target)
    gl.toneMapping = d.toneMapping
    camera.layers.mask = d.layers
    d.object.material = d.material
    gl.compile(d.object, camera, d.scene)
  } finally {
    d.object.material = own
    if (planes.length) cutBy(clippingPlanes)
    gl.clippingPlanes = clippingPlanes
    gl.autoClear = autoClear
    gl.toneMapping = toneMapping
    gl.setRenderTarget(target)
  }
}

const wait = (ms: number) => new Promise<void>((go) => setTimeout(go, ms))
/** Work goes on for this long before the page gets its turn (ms). */
const SLICE = 6
/** Runs `work` right before the canvas's next frame, in the same task: what it leaves on the canvas is not seen. A page that is not seen draws none, so `frame` makes one. */
const beforeNextFrame = (get: () => RootState, work: () => void, frame: () => void) => new Promise<void>((go, fail) => {
  const run = (alone: boolean): void => {
    off()
    clearTimeout(late)
    try {
      work()
      // (a frame drawn by hand uses up what was asked for: without asking again the canvas would stay as `work` left it)
      if (alone) frame()
      else get().invalidate()
      go()
    } catch (e) {
      fail(e)
    }
  }
  const off = addEffect(() => run(false)), late = setTimeout(run, 100, true)
  get().invalidate()
})

/**
 * Has everything made that drawing something new needs. `ways` = the ways it is drawn: each calls the frame it is given with the new thing in the scene, not to
 * be seen. The first time they only tell what they would draw: those programs are built beside the running picture (asking a real frame finds every pass, in the
 * state it draws in). Then each new draw is done once, one a frame of the canvas, all others left out: the first one with a program takes the driver a while. Resolves at once in an export, which waits for each frame anyway. `alive` = still wanted.
 * Says why the driver could not make the programs, or null: nothing may show with programs that are broken or not finished.
 */
export async function drawAhead(get: () => RootState, alive: () => boolean, ways: Way[]): Promise<string | null> {
  const on = () => alive() && !isExporting()
  // (the photoreal canvas holds its first frames until its own programs are built)
  while (on() && get().frameloop === 'never') await wait(50)
  if (!on()) return null
  const { gl } = get()
  const frame = () => get().advance(performance.now(), false)
  // (a frame before, so that what the passes keep from one frame to the next is there and not left out with the draws)
  const usual = new Set<string>()
  withDraws(gl, (draw, ...of) => {
    usual.add(keyOf(gl, of))
    draw(...of)
  }, frame)
  const draws = drawsOf(gl, ways, frame)
  frame()

  /** One after the other, the page's turn in between; false = no longer wanted. */
  const inSlices = async (work: (() => void)[]): Promise<boolean> => {
    let t = performance.now()
    for (const w of work) {
      w()
      if (performance.now() - t > SLICE) {
        await yieldToEventLoop()
        t = performance.now()
      }
      if (!on()) return false
    }
    return true
  }
  // (only what these draws need: others may have programs of their own made meanwhile, which take longer, or fail)
  const needed = new Set<THREE.WebGLProgram>()
  if (!(await inSlices(draws.map((d) => () => {
    const before = new Set(gl.info.programs)
    build(gl, d)
    for (const p of gl.info.programs ?? []) if (!before.has(p)) needed.add(p)
    const { currentProgram } = (gl.properties?.get(d.material) ?? {}) as { currentProgram?: THREE.WebGLProgram }
    if (currentProgram) needed.add(currentProgram)
  })))) return null
  if (!(await programsReady(gl, on, BUILD_MOST_MS, needed))) return on() && !contextLost(gl) ? `not built within ${BUILD_MOST_MS / 1000} s` : null
  const broken: string[] = []
  if (!(await inSlices([...needed].map((p) => () => { broken.push(brokenProgram(gl, p) ?? '') })))) return null
  const why = broken.find(Boolean)
  if (why) return why
  const maps = new Set(draws.filter((d) => (d.object as THREE.SkinnedMesh).isSkinnedMesh).flatMap((d) => Object.values(d.material)).filter((v): v is THREE.Texture => !!(v as THREE.Texture | null)?.isTexture))
  if (!(await inSlices([...[...maps].map((m) => () => gl.initTexture(m)), ...[...needed].map((p) => () => void p.getUniforms())]))) return null
  for (const { key, way } of draws) {
    if (usual.has(key)) continue
    const alone = () => withDraws(gl, (draw, ...of) => { if (keyOf(gl, of) === key) draw(...of) }, () => way(frame))
    await beforeNextFrame(get, () => { if (on()) alone() }, frame)
    if (!on()) return null
  }
  return null
}
