import { useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { mark } from './perfFlags'
import { camAvailable, createCameraLook, updateFilmGrain } from './cameraLook'
import { film } from './filmState'
import { filmedEnd, underCaseFill } from './filmedLayer'
import { REAL } from './contactShading'
import { disposeFilmedMask, drawFilmedMask } from './filmedMask'

/**
 * Darkest level (of 255) the finished picture can hold. On OLED screens a faint glow ending at fully-off pixels shows
 * a visible boundary, so the whole frame is lifted: out = floor + in * (1 - floor), in output (sRGB) values.
 */
export const OUTPUT_BLACK_FLOOR = 7

/** After every other render of the frame (the composer and the hands blur are at priority 1). */
const RENDER_PRIORITY = 1000

/**
 * Applies the floor to the canvas as the last draw of each frame, preview and export alike: one full-screen triangle
 * pair "screen" blended over the finished picture. A plain ShaderMaterial with no tone-mapping / colour-space chunks,
 * so the number written is the number on screen; alpha is left as it is.
 */
export function OutputBlackFloor() {
  const floor = useMemo(() => {
    const material = new THREE.ShaderMaterial({
      uniforms: { uFloor: { value: OUTPUT_BLACK_FLOOR / 255 } },
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform float uFloor; void main() { gl_FragColor = vec4(vec3(uFloor), 1.0); }',
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcColorFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
      depthTest: false,
      depthWrite: false,
    })
    const geometry = new THREE.PlaneGeometry(2, 2)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.frustumCulled = false
    const scene = new THREE.Scene()
    scene.add(mesh)
    return { scene, camera: new THREE.Camera(), material, geometry }
  }, [])
  // The photoreal look's camera response is drawn first, so the floor still sits under the very last pixel values.
  const camLook = useMemo(() => (camAvailable() ? createCameraLook() : null), [])
  useEffect(() => () => { camLook?.dispose(); disposeFilmedMask() }, [camLook])
  useEffect(
    () => () => {
      floor.material.dispose()
      floor.geometry.dispose()
    },
    [floor],
  )
  // before the scene is drawn: the surfaces' own grain reads this frame's seed
  useFrame(({ gl }) => updateFilmGrain(gl))
  useFrame(({ gl, scene, camera, internal }) => {
    // A priority subscriber turns off R3F's own render. When this is the only one (Bloom off, no hands blur), do it here.
    if (internal.priority === 1) gl.render(scene, camera)
    mark(gl, 'sceneAndBloom')
    // the filmed layer (filmedLayer.tsx) has already given the keys and hands their camera look; the electronic picture gets none
    // Without the filmed layer (hands motion blur on, `?filmed=0`) the full-frame pass runs, but in real mode only over what the camera filmed
    if (!film.drawn && camLook) camLook.apply(gl, camera, REAL ? drawFilmedMask(gl, scene, camera) : null, underCaseFill())
    mark(gl, 'camera')
    const autoClear = gl.autoClear
    gl.autoClear = false
    gl.setRenderTarget(null)
    gl.render(floor.scene, floor.camera)
    gl.autoClear = autoClear
    mark(gl, 'floor')
    filmedEnd()
  }, RENDER_PRIORITY)
  return null
}
