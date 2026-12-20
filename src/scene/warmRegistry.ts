import * as THREE from 'three'

/**
 * What the photoreal canvas's passes will draw with materials of their own, so `PhotoWarmup` can build those programs while the first frames are held
 * (compiled in slices, in parallel on the driver's threads where the browser has `KHR_parallel_shader_compile`) instead of by the first frame that
 * runs the pass, which waited for every one of them to link in a single long task.
 *
 *  - an OVERRIDE pass (`scene.overrideMaterial`, the contact passes' depth / normal maps): `material` is drawn on every object `draws` accepts. A program
 *    depends on the object's kind (skinned, instanced, which vertex attributes it has), so the warm-up compiles one object per kind.
 *  - a QUAD (a full-screen pass): its own mesh, compiled as is.
 * The passes register in an effect when they mount and unregister when they go; the entries are only read by the warm-up.
 */
export type WarmOverride = { kind: 'override'; material: THREE.Material; draws: (o: THREE.Mesh, scene: THREE.Scene) => boolean }
/** `toScreen`: drawn to the canvas itself (else into a linear render target); `tone`: drawn with the renderer's own tone mapping on */
export type WarmQuad = { kind: 'quad'; mesh: THREE.Mesh; toScreen?: boolean; tone?: boolean }
export type WarmEntry = WarmOverride | WarmQuad

const entries = new Set<WarmEntry>()
/** Registers an entry; returns the unregister function (for an effect cleanup). */
export function registerWarm(...list: WarmEntry[]): () => void {
  for (const e of list) entries.add(e)
  return () => { for (const e of list) entries.delete(e) }
}

/** What decides a built-in material's program for an object (the geometry's attributes and the object's kind). */
const kindOf = (m: THREE.Mesh): string => {
  const g = m.geometry
  const a = g?.attributes ?? {}
  const sk = m as THREE.SkinnedMesh, im = m as THREE.InstancedMesh
  return [sk.isSkinnedMesh ? 's' : '', im.isInstancedMesh ? (im.instanceColor ? 'IC' : 'I') : '', a.color ? 'c' : '', a.tangent ? 't' : '', a.uv ? 'u' : '', a.normal ? 'n' : '', g?.morphAttributes && Object.keys(g.morphAttributes).length ? 'm' : '', m.isMesh ? '' : 'x'].join('')
}

const ids = new WeakMap<object, number>()
let nextId = 0
const id = (o: object): number => {
  let v = ids.get(o)
  if (v === undefined) { v = ++nextId; ids.set(o, v) }
  return v
}

/** One thing to compile: a mesh, and the material to compile it with (null = its own). */
export type WarmJob = { mesh: THREE.Mesh; material: THREE.Material | null; /** drawn to the canvas itself, not a render target */ toScreen?: boolean; tone?: boolean }

/** The jobs not yet done (`done` remembers them), for the objects in the scene now. */
export function pendingWarmJobs(scene: THREE.Scene, done: Set<string>): WarmJob[] {
  const out: WarmJob[] = []
  for (const e of entries) {
    if (e.kind === 'quad') {
      const key = `q${id(e.mesh)}`
      if (!done.has(key)) { done.add(key); out.push({ mesh: e.mesh, material: null, toScreen: e.toScreen, tone: e.tone }) }
      continue
    }
    scene.traverse((o) => {
      const m = o as THREE.Mesh
      if (!m.isMesh || !e.draws(m, scene)) return
      const key = `o${id(e)}|${kindOf(m)}`
      if (done.has(key)) return
      done.add(key)
      out.push({ mesh: m, material: e.material })
    })
  }
  return out
}
