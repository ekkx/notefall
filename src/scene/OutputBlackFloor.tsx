import { useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'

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
  useEffect(
    () => () => {
      floor.material.dispose()
      floor.geometry.dispose()
    },
    [floor],
  )
  useFrame(({ gl, scene, camera, internal }) => {
    // A priority subscriber turns off R3F's own render. When this is the only one (Bloom off, no hands blur), do it here.
    if (internal.priority === 1) gl.render(scene, camera)
    const autoClear = gl.autoClear
    gl.autoClear = false
    gl.setRenderTarget(null)
    gl.render(floor.scene, floor.camera)
    gl.autoClear = autoClear
  }, RENDER_PRIORITY)
  return null
}
