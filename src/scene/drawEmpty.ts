import type * as THREE from 'three'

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
  const own = gl.renderBufferDirect
  gl.renderBufferDirect = (camera, scene, geometry, material, object, group) => {
    const mesh = object as THREE.InstancedMesh, instanced = geometry as THREE.InstancedBufferGeometry
    const empty = mesh.isInstancedMesh ? mesh.count === 0 : instanced.isInstancedBufferGeometry && instanced.instanceCount === 0
    const key = empty ? `${id(material)}:${material.version}:${id(gl.getRenderTarget())}` : ''
    if (!empty || drew || done.has(key)) return own(camera, scene, geometry, material, object, group)
    drew = true
    done.add(key)
    const set = (n: number) => { if (mesh.isInstancedMesh) mesh.count = n; else instanced.instanceCount = n }
    set(1)
    try {
      own(camera, scene, geometry, material, object, group)
    } finally {
      set(0)
    }
  }
  try {
    frame()
  } finally {
    gl.renderBufferDirect = own
  }
  return drew
}
