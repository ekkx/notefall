import * as THREE from 'three'
import { HAND_FADE_GLSL, handFadeU, handsThereU } from '../hands/handFade'
import { filmedRoots } from './filmState'

/**
 * Silhouette of the filmed roots (keys, case, back panel, hands) at the drawing buffer's size: white where one of them is drawn, clear elsewhere, and
 * between the two where a hand or forearm is half clear (the only skinned meshes here).
 * Used by the full-frame camera pass when the filmed layer is not in use (hands motion blur on, `?filmed=0`): the pass reads it so the lens
 * blur / fringes / vignette stay on the keys and hands and the electronic picture (notes, hit line, flashes, particles) keeps its crisp look.
 * Only pixels that show a root get the look, so an overlay drawn over the keys is softened by about a pixel at most: the price of the
 * fallback, which only runs in these two modes.
 */

/** The first layer of the mask's draws: one draw for each way the meshes are cut. */
const MASK_LAYER = 12

/**
 * Puts every mesh under `roots` on the layer of its draw and returns the clipping planes of each draw. One material stands in for all of them, and it cuts
 * nothing by itself: the keys reach on behind the hit line, where their own material is cut, and the camera's look would darken a band of the background there.
 */
export function maskDraws(roots: Iterable<THREE.Object3D>): (THREE.Plane[] | null)[] {
  const draws: (THREE.Plane[] | null)[] = [null]
  for (const r of roots) {
    r.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
      const planes = (Array.isArray(m) ? m[0] : m)?.clippingPlanes ?? null
      const cut = planes?.length ? planes : null
      let i = draws.indexOf(cut)
      if (i < 0) i = draws.push(cut) - 1
      if (o.layers.isEnabled(MASK_LAYER + i)) return
      for (let k = MASK_LAYER; k < 32; k++) o.layers.disable(k)
      o.layers.enable(MASK_LAYER + i)
    })
  }
  return draws
}

const size = new THREE.Vector2()
const clear = new THREE.Color()
let rt: THREE.WebGLRenderTarget | null = null
const materials = new Map<THREE.Plane[] | null, THREE.MeshBasicMaterial>()
function materialFor(planes: THREE.Plane[] | null): THREE.MeshBasicMaterial {
  let m = materials.get(planes)
  if (!m) {
    m = new THREE.MeshBasicMaterial({
      color: 0xffffff, side: THREE.DoubleSide, toneMapped: false, fog: false,
      blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    })
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, handFadeU, handsThereU)
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nuniform vec2 uHandsThere;\nvarying vec3 vThere;\n#ifdef USE_SKINNING\nattribute vec3 aWrist;\n#endif')
        .replace('#include <project_vertex>', '#include <project_vertex>\n#ifdef USE_SKINNING\nvThere = vec3((modelMatrix * vec4(transformed, 1.0)).y, aWrist.x, aWrist.z > 0.5 ? uHandsThere.y : uHandsThere.x);\n#else\nvThere = vec3(1e3, 0.0, 1.0); // (all there)\n#endif')
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\nvarying vec3 vThere;\n${HAND_FADE_GLSL}`)
        .replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.rgb *= nfSkinThere(vThere.x, vThere.y, vThere.z);')
    }
    m.clippingPlanes = planes
    materials.set(planes, m)
  }
  return m
}

/** Draws the mask and returns its texture (null when nothing is registered). Leaves the renderer's state as it found it. */
export function drawFilmedMask(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): THREE.Texture | null {
  const roots = filmedRoots()
  if (roots.size === 0) return null
  gl.getDrawingBufferSize(size)
  const w = Math.max(2, Math.floor(size.x)), h = Math.max(2, Math.floor(size.y))
  if (!rt) {
    rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter })
  } else if (rt.width !== w || rt.height !== h) rt.setSize(w, h)
  const draws = maskDraws(roots)
  const prevRT = gl.getRenderTarget(), prevAuto = gl.autoClear, prevBg = scene.background, prevOv = scene.overrideMaterial
  const prevMask = camera.layers.mask, prevTone = gl.toneMapping, prevAlpha = gl.getClearAlpha()
  gl.getClearColor(clear)
  scene.background = null
  gl.toneMapping = THREE.NoToneMapping
  gl.autoClear = true
  gl.setRenderTarget(rt)
  gl.setClearColor(0x000000, 0)
  draws.forEach((planes, i) => {
    scene.overrideMaterial = materialFor(planes)
    camera.layers.set(MASK_LAYER + i)
    gl.render(scene, camera)
    gl.autoClear = false
  })
  gl.setRenderTarget(prevRT)
  gl.autoClear = prevAuto
  gl.toneMapping = prevTone
  gl.setClearColor(clear, prevAlpha)
  scene.background = prevBg
  scene.overrideMaterial = prevOv
  camera.layers.mask = prevMask
  return rt.texture
}

export function disposeFilmedMask(): void {
  rt?.dispose()
  materials.forEach((m) => m.dispose())
  materials.clear()
  rt = null
}
