import * as THREE from 'three'
import { FILM_LAYER, filmedRoots } from './filmedLayer'

/**
 * Silhouette of the filmed roots (keys, case, back panel, hands) at the drawing buffer's size: white where one of them is drawn, clear elsewhere.
 * Used by the full-frame camera pass when the filmed layer is not in use (hands motion blur on, `?filmed=0`): the pass reads it so the lens
 * blur / fringes / vignette stay on the keys and hands and the electronic picture (notes, hit line, flashes, particles) keeps its crisp look.
 * Only pixels that show a root get the look, so an overlay drawn over the keys is softened by about a pixel at most: the price of the
 * fallback, which only runs in these two modes.
 */
const size = new THREE.Vector2()
const clear = new THREE.Color()
let rt: THREE.WebGLRenderTarget | null = null
let mat: THREE.MeshBasicMaterial | null = null

/** Draws the mask and returns its texture (null when nothing is registered). Leaves the renderer's state as it found it. */
export function drawFilmedMask(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): THREE.Texture | null {
  const roots = filmedRoots()
  if (roots.size === 0) return null
  gl.getDrawingBufferSize(size)
  const w = Math.max(2, Math.floor(size.x)), h = Math.max(2, Math.floor(size.y))
  if (!rt) {
    rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter })
    mat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, toneMapped: false, fog: false })
  } else if (rt.width !== w || rt.height !== h) rt.setSize(w, h)
  for (const r of roots) r.traverse((o) => o.layers.enable(FILM_LAYER))
  const prevRT = gl.getRenderTarget(), prevAuto = gl.autoClear, prevBg = scene.background, prevOv = scene.overrideMaterial
  const prevMask = camera.layers.mask, prevTone = gl.toneMapping, prevAlpha = gl.getClearAlpha()
  gl.getClearColor(clear)
  scene.background = null
  scene.overrideMaterial = mat
  camera.layers.set(FILM_LAYER)
  gl.toneMapping = THREE.NoToneMapping
  gl.autoClear = true
  gl.setRenderTarget(rt)
  gl.setClearColor(0x000000, 0)
  gl.render(scene, camera)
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
  mat?.dispose()
  rt = null
  mat = null
}
