import type * as THREE from 'three'

/**
 * Counts the context losses / restores of a renderer's canvas. GPU resources that are only redrawn when something changes (baked tables, maps
 * skipped while a signature is unchanged) come back EMPTY after a restore, so their owners compare this number every frame and rebuild on a change.
 * A new renderer (the Canvas is unmounted below 1024 px and remounted) is a different object: owners compare that identity themselves.
 */
const epochs = new WeakMap<HTMLCanvasElement, number>()

export function contextEpoch(gl: THREE.WebGLRenderer): number {
  const c = gl.domElement
  const e = epochs.get(c)
  if (e !== undefined) return e
  epochs.set(c, 0)
  const bump = () => epochs.set(c, (epochs.get(c) ?? 0) + 1)
  c.addEventListener('webglcontextlost', bump)
  c.addEventListener('webglcontextrestored', bump)
  return 0
}

export function contextLost(gl: THREE.WebGLRenderer): boolean {
  return gl.getContext().isContextLost()
}

/**
 * A lost context answers null when it is asked for its attributes, and the Bloom composer reads them each time React hands it its passes: any render of
 * `Scene` after a loss threw, and React took the page down. They never change, so what the context said when it was made stands.
 */
export function keepContextAttributes(gl: THREE.WebGLRenderer): void {
  const context = gl.getContext()
  const first = context.getContextAttributes()
  if (first) context.getContextAttributes = () => first
}
