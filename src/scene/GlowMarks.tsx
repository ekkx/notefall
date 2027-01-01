import { useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { getResolvedSettings } from './automatedSettings'
import { film } from './filmState'
import { room, type Room } from './roomLight'
import { registerWarm } from './warmRegistry'

/**
 * Tells the glow (`bloomSource.tsx`) what is a surface and what gives light, in the picture's alpha (`glowAlpha.ts`). In a lit room a white key is as bright as a note, so brightness
 * alone does not say it. The mark is written over all that has depth (keys, case, hands, board), once they are drawn: a white key is the least that does not glow. What is drawn over
 * them later brings its own alpha back, and added light counts from the key's white on. So a landing glows over a white key, and the key does not.
 *
 * Two flat draws, only while the room is lit. (Instanced and empty before: `FirstDraws.tsx` makes the program ahead.)
 */
/** A white key is a little brighter in places than the room says (its rounded edges, the light thrown from key to key). */
const OVER_WHITE = 1.08
/**
 * How bright a surface may be before it glows. A lit white key is about as bright in every room, near the top of the range: with its own glow on it, it burns out. On the dark stage that is
 * the look, in the bright room there is none of it, and between the two it goes evenly with the slider, not only once white keys as such come near the threshold (`start`).
 */
export const surfacesGlowFrom = (r: Pick<Room, 'white' | 'whiteAtEnd' | 'on'>, start: number): number => Math.max(start, OVER_WHITE * r.white, start + (OVER_WHITE * r.whiteAtEnd - start) * r.on)

/** The same for what is behind the notes: on the dark stage a light background glows over the whole picture, in the bright room it is a wall. A picture is no lamp either. */
export const backgroundGlowsFrom = (r: Pick<Room, 'on'>, brightness: number, start: number): number => start + Math.max(0, 1.02 * brightness - start) * r.on

function mark(depthTest: boolean, renderOrder: number) {
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
  geometry.instanceCount = 0
  const material = new THREE.ShaderMaterial({
    uniforms: { uMark: { value: 1 } },
    // (at the far end: `depthFunc` lets it through where something stands before that)
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 1.0, 1.0); }',
    fragmentShader: 'uniform float uMark; void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, uMark); }',
    transparent: true,
    depthTest,
    depthFunc: THREE.GreaterDepth,
    depthWrite: false,
    toneMapped: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.ZeroFactor,
    blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.ZeroFactor,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.frustumCulled = false
  mesh.raycast = () => {}
  mesh.renderOrder = renderOrder
  return { mesh, geometry, uMark: material.uniforms.uMark }
}

const behind = new THREE.Color()

export function GlowMarks() {
  // after the wall's light, the board and what it mirrors (0.3 to 0.5), before all that glows
  const marks = useMemo(() => ({ background: mark(false, 0.9), surfaces: mark(true, 0.91) }), [])
  useEffect(() => registerWarm({ kind: 'quad', mesh: marks.surfaces.mesh }), [marks])
  useEffect(() => () => {
    for (const m of Object.values(marks)) {
      m.geometry.dispose()
      ;(m.mesh.material as THREE.Material).dispose()
    }
  }, [marks])
  useFrame(() => {
    const { background, surfaces } = marks, on = room.noGlow > 0
    background.geometry.instanceCount = surfaces.geometry.instanceCount = on ? 1 : 0
    if (!on) return
    const s = getResolvedSettings(), over = (v: number) => 1 - Math.max(0, v - s.bloomStart)
    behind.set(s.backgroundColor)
    background.uMark.value = over(backgroundGlowsFrom(room, film.stageShown ? 1 : Math.max(behind.r, behind.g, behind.b), s.bloomStart))
    surfaces.uMark.value = over(surfacesGlowFrom(room, s.bloomStart))
  })
  return (
    <>
      <primitive object={marks.background.mesh} dispose={null} />
      <primitive object={marks.surfaces.mesh} dispose={null} />
    </>
  )
}
