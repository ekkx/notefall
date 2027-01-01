import type * as THREE from 'three'
import { contextLost } from './glEpoch'

const direct3d = new WeakMap<object, boolean>()
/**
 * WebGL on top of Direct3D, as in every browser on Windows. Two things are different there: a large shader takes its compiler seconds, and a program that writes
 * more than one target is built twice, the second time by the first draw into them, while the page waits.
 */
export function onDirect3D(gl: THREE.WebGLRenderer): boolean {
  let is = direct3d.get(gl)
  if (is === undefined) {
    const context = gl.getContext()
    const names = context.getExtension('WEBGL_debug_renderer_info')
    is = /direct3d|d3d\d/i.test(String(context.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : context.RENDERER)))
    direct3d.set(gl, is)
  }
  return is
}

type Program = { isReady(): boolean }

const LOOK_EVERY = 15

/** A driver that has not finished the photoreal look's programs, or the hands', after this long (ms) is not one for them. */
export const BUILD_MOST_MS = 60_000

/**
 * Waits until the driver has finished `programs` (null = every program there is). Whatever asks a program for something before that (its uniforms, its log, whether it linked, a
 * draw with it) stops the page until the driver is done. On Windows that can be minutes, and a browser that sees the graphics card's process stand still for
 * so long ends it: the canvas loses its context. False = no longer wanted, the context is lost, or `most` ms were not enough.
 */
export async function programsReady(gl: THREE.WebGLRenderer, alive: () => boolean, most = Infinity, programs: Iterable<unknown> | null = null): Promise<boolean> {
  const end = performance.now() + most
  while (alive() && !contextLost(gl)) {
    if (([...(programs ?? gl.info.programs ?? [])] as Program[]).every((p) => p.isReady())) return true
    if (performance.now() > end) return false
    await new Promise((go) => setTimeout(go, LOOK_EVERY))
  }
  return false
}

/**
 * What the driver says about a program that it could not link; null = it is good. Only for one that is finished (`programsReady`), and one a turn: where the
 * browser cannot tell whether it is, this waits for it.
 */
export function brokenProgram(gl: THREE.WebGLRenderer, p: THREE.WebGLProgram): string | null {
  const context = gl.getContext()
  // (a lost context knows no program: that says nothing about them)
  if (context.getProgramParameter(p.program, context.LINK_STATUS) || context.isContextLost()) return null
  return `${p.name || p.cacheKey.slice(0, 40)}: ${context.getProgramInfoLog(p.program)?.slice(0, 300) ?? ''}`
}
