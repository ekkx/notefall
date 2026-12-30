import type { RootState } from '@react-three/fiber'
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

type Draw = { object: THREE.Object3D & { material?: unknown }; material: THREE.Material; scene: THREE.Scene; layers: number; target: THREE.WebGLRenderTarget | null; toneMapping: THREE.ToneMapping }

/** What `frames` would draw, one entry for each program it can need; nothing of it is drawn. */
function drawsOf(gl: THREE.WebGLRenderer, frames: () => void): Draw[] {
  const draws = new Map<string, Draw>()
  withDraws(gl, (_draw, camera, scene, geometry, material, object) => {
    const target = gl.getRenderTarget()
    const kind = [(object as THREE.SkinnedMesh).isSkinnedMesh, (object as THREE.InstancedMesh).isInstancedMesh, ...Object.keys(geometry.attributes)]
    const key = [id(material), id(scene), id(target), gl.toneMapping, camera.layers.mask, ...kind].join()
    if (!draws.has(key)) draws.set(key, { object, material, scene, layers: camera.layers.mask, target, toneMapping: gl.toneMapping })
  }, frames)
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

/**
 * Has everything made that drawing something new needs. `ways` = the ways it is drawn: each calls the frame it is given with the new thing in the scene, not to
 * be seen. The first time they only tell what they would draw: those programs are built beside the running picture (asking a real frame finds every pass, in the
 * state it draws in); the second time they draw. Resolves at once in an export, which waits for each frame anyway. `alive` = still wanted.
 * Says why the driver could not make the programs, or null: nothing may show with programs that are broken or not finished.
 */
export async function drawAhead(get: () => RootState, alive: () => boolean, ways: ((frame: () => void) => void)[]): Promise<string | null> {
  const on = () => alive() && !isExporting()
  // (the photoreal canvas holds its first frames until its own programs are built)
  while (on() && get().frameloop === 'never') await wait(50)
  if (!on()) return null
  const { gl } = get()
  const frame = () => get().advance(performance.now(), false)
  // (a frame before, so that what the passes keep from one frame to the next is there and not left out with the draws)
  frame()
  const draws = drawsOf(gl, () => { for (const way of ways) way(frame) })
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
  const before = new Set(gl.info.programs)
  if (!(await inSlices(draws.map((d) => () => build(gl, d))))) return null
  if (!(await programsReady(gl, on, BUILD_MOST_MS))) return on() && !contextLost(gl) ? `not built within ${BUILD_MOST_MS / 1000} s` : null
  const broken: string[] = []
  if (!(await inSlices((gl.info.programs ?? []).filter((p) => !before.has(p)).map((p) => () => { broken.push(brokenProgram(gl, p) ?? '') })))) return null
  const why = broken.find(Boolean)
  if (why) return why
  const programs = (gl.info.programs ?? []) as unknown as { getUniforms(): unknown }[]
  const maps = new Set(draws.filter((d) => (d.object as THREE.SkinnedMesh).isSkinnedMesh).flatMap((d) => Object.values(d.material)).filter((v): v is THREE.Texture => !!(v as THREE.Texture | null)?.isTexture))
  await inSlices([
    ...[...maps].map((m) => () => gl.initTexture(m)),
    ...programs.map((p) => () => void p.getUniforms()),
    ...ways.map((way) => () => { way(frame); frame() }),
  ])
  return null
}
