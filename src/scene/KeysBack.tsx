// Closes the keyboard behind the hit line for a camera that sees it from there (scene/orbit.ts): the keys are cut at the line, and what one would see is the cut. It is a rail of the case's
// lacquer as wide as the case: the hit line lies along its front edge, and where the notes stand on it, its top goes back a hand's breadth and mirrors them. It stays under the line, so that it
// hides nothing of keys and hands. From straight above it is not there: the picture from above has nothing behind the line.
import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { caseMaterial } from '../keyboard/caseLacquer'
import { KEYBOARD_Y, WHITE_KEY_LENGTH } from '../keyboard/layout'
import { MODEL_CASE_HALF, MODEL_CASE_LOW } from '../keyboard/modelLayout'
import { registerFilmed } from './filmState'
import { seesKeysBack } from './freeCamera'
import { LINE_Z } from './footLine'
import { stand } from './noteSheet'

/** How far the rail's top goes back (thin: under notes that lie, which would run into it), and how round its edges are (wu). */
const DEEP = 0.5, THIN = 0.012, ROUND = 0.04
const HALF = MODEL_CASE_HALF, LOW = MODEL_CASE_LOW
/** Cuts nothing: with one plane the material has the program of the case's (Keyboard.tsx), so none is made in the middle of a turn. */
const UNCUT = [new THREE.Plane(new THREE.Vector3(0, 0, 1), 1e6)]
const ARC = 6

/** Its section for the sheet as it stands, from the hit line back, round, down to where the case ends: y, z and the normal there of each point, and how far back it goes. */
function section(): { points: number[][]; deep: number } {
  // as high as the line, so that the line lies on it (and so over the black keys)
  const top = LINE_Z - 0.004, deep = THREE.MathUtils.lerp(THIN, DEEP, THREE.MathUtils.smoothstep(stand.deg, 2, 12)), r = Math.min(ROUND, deep / 2)
  const corner = (z: number, from: number) => Array.from({ length: ARC + 1 }, (_, i) => {
    const a = from - (i / ARC) * (Math.PI / 2)
    return [deep - r + r * Math.cos(a), z + r * Math.sin(a), Math.cos(a), Math.sin(a)]
  })
  return { points: [[0, top, 0, 1], ...corner(top - r, Math.PI / 2), ...corner(LOW + r, 0), [0, LOW, 0, -1]], deep }
}
/** The rail in the keyboard's axes: the section from end to end, and both ends. Every vertex counts as the case's (`aKey`). */
const rail = { geometry: new THREE.BufferGeometry(), deg: -1, deep: 0 }
function shape(): THREE.BufferGeometry {
  const { geometry: g } = rail
  if (rail.deg === stand.deg) return g
  const { points, deep } = section(), n = points.length
  Object.assign(rail, { deg: stand.deg, deep })
  const position = [...points.flatMap(([y, z]) => [-HALF, HALF].map((x) => [x, y, z])), ...[-HALF, HALF].flatMap((x) => points.map(([y, z]) => [x, y, z]))].flatMap(([x, y, z]) => [x, WHITE_KEY_LENGTH + y, z])
  if (g.index) {
    // (its points only move: the same buffer for every angle)
    const at = g.attributes.position as THREE.BufferAttribute
    at.set(position)
    at.needsUpdate = true
    return g
  }
  const index: number[] = []
  for (let i = 0; i < n - 1; i++) index.push(2 * i, 2 * i + 1, 2 * i + 3, 2 * i, 2 * i + 3, 2 * i + 2)
  for (const [at, s] of [[2 * n, -1], [3 * n, 1]]) for (let i = 1; i < n - 1; i++) index.push(at, s > 0 ? at + i + 1 : at + i, s > 0 ? at + i : at + i + 1)
  const all = (name: string, v: number[]) => g.setAttribute(name, new THREE.Float32BufferAttribute(v, 3))
  all('position', position)
  all('normal', [...points.flatMap(([, , y, z]) => [0, y, z, 0, y, z]), ...[-1, 1].flatMap((s) => points.flatMap(() => [s, 0, 0]))])
  all('aKey', position.map((_, i) => (i % 3 === 2 ? 2 : 0)))
  g.setIndex(index)
  return g
}
/** The rail for this frame's sheet, and how far back it goes: also for the light of the notes on it (WallLight.tsx). */
export const keysBack = (): { geometry: THREE.BufferGeometry; deep: number } => ({ geometry: shape(), deep: rail.deep })

export function KeysBack() {
  const ref = useRef<THREE.Mesh>(null)
  const noRaycast = useMemo(() => () => null, [])
  const lacquer = useMemo(() => caseMaterial(UNCUT), [])
  useEffect(() => () => lacquer.dispose(), [lacquer])
  useEffect(() => registerFilmed(ref.current), [])
  useFrame(({ camera }) => {
    const mesh = ref.current
    if (!mesh) return
    mesh.visible = seesKeysBack(camera.position)
    if (mesh.visible) mesh.geometry = shape()
  })
  return <mesh ref={ref} visible={false} position={[0, KEYBOARD_Y, 0]} geometry={shape()} material={lacquer} frustumCulled={false} raycast={noRaycast} dispose={null} />
}
