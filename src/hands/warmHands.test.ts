import type { RootState } from '@react-three/fiber'
import * as THREE from 'three'
import { afterEach, expect, it, vi } from 'vitest'
import { setExporting } from '../scene/previewQuality'
import { rehearsal, standIns, warmHands } from './warmHands'

/** A canvas whose frames draw the keys, and one mesh of the hands when hands show. */
function stage(frameloop: RootState['frameloop'] = 'demand') {
  const said: string[] = []
  const mesh = (name: string) => Object.assign(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()), { name })
  const [keys, hand] = [mesh('keys'), mesh('hand')]
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const gl = {
    toneMapping: THREE.NoToneMapping, autoClear: true, clippingPlanes: [], info: { programs: [{ isReady: () => true, getUniforms: () => said.push('read') }] },
    getRenderTarget: () => null, setRenderTarget: () => {}, render: () => {}, initTexture: () => {},
    renderBufferDirect: (...a: unknown[]) => void said.push(`draws ${(a[4] as THREE.Mesh).name}`),
    compile: (o: THREE.Mesh) => void said.push(`builds ${o.name}`),
  }
  const state = {
    gl, frameloop,
    advance: () => {
      said.push(`frame ${rehearsal.of ?? ''}`.trim())
      for (const o of rehearsal.of ? [keys, hand] : [keys]) gl.renderBufferDirect(camera, scene, o.geometry, o.material, o, null)
    },
  }
  return { said, state, get: () => state as unknown as RootState }
}

afterEach(() => setExporting(false))

it('what a frame with hands draws is built before such a frame is drawn, and the last frame is always one without', async () => {
  const { said, get } = stage()
  await warmHands(get, () => true)
  const plain = ['frame', 'draws keys']
  expect(said).toEqual([
    ...plain, 'frame plain', 'frame blurred', ...plain,
    'builds keys', 'builds hand', 'read',
    'frame plain', 'draws keys', 'draws hand', ...plain, 'frame blurred', 'draws keys', 'draws hand', ...plain,
  ])
})

it('waits while the canvas holds its frames, but never for an export', async () => {
  const held = stage('never')
  const done = vi.fn()
  void warmHands(held.get, () => true).then(done)
  await new Promise((go) => setTimeout(go, 120))
  expect([held.said, done.mock.calls]).toEqual([[], []])
  setExporting(true)
  await vi.waitFor(() => expect(done).toHaveBeenCalled())
  expect(held.said).toEqual([])
})

it('ends when the hands are switched off, and leaves the renderer as it was', async () => {
  const { said, state, get } = stage()
  const own = state.gl.renderBufferDirect
  await warmHands(get, () => !said.includes('builds keys'))
  expect(said.at(-1)).toBe('builds keys')
  expect([state.gl.renderBufferDirect, rehearsal.of]).toEqual([own, null])
})

it('the stand-in hands lie in the picture and are not to be seen', () => {
  for (const p of [standIns.L!, standIns.R!]) {
    expect(p.there).toBe(0)
    expect(p.fingers.flat().every((v) => v.every(Number.isFinite) && Math.abs(v[0]) < 6 && v[1] > -3.2 && v[1] < 0)).toBe(true)
  }
})
