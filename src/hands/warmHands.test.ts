import { flushGlobalEffects, type RootState } from '@react-three/fiber'
import * as THREE from 'three'
import { afterEach, expect, it, vi } from 'vitest'
import { setExporting } from '../scene/previewQuality'
import { rehearsal, standIns, warmHands } from './warmHands'

vi.mock('../scene/programs', async (real) => ({ ...(await real<typeof import('../scene/programs')>()), BUILD_MOST_MS: 50 }))

const turns = vi.hoisted(() => ({ page: 0 }))
vi.mock('../export/async', () => ({ yieldToEventLoop: async () => void turns.page++ }))
const wait = (ms: number) => { for (const t = performance.now(); performance.now() - t < ms;); }

/** A canvas whose frames draw the keys, and one mesh of the hands when hands show. */
function stage(frameloop: RootState['frameloop'] = 'demand', ...ofHand: { name: string; isReady: () => boolean; getUniforms: () => number; program: string }[]) {
  const said: string[] = []
  const mesh = (name: string) => Object.assign(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()), { name })
  const [keys, hand] = [mesh('keys'), mesh('hand')]
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const programs = [{ isReady: () => true, getUniforms: () => said.push('read'), program: 'linked' }]
  const context = { LINK_STATUS: 1, isContextLost: () => false, getProgramParameter: (p: string) => { if (p === 'slow') wait(10); return p !== 'broken' }, getProgramInfoLog: () => 'why' }
  const gl = {
    toneMapping: THREE.NoToneMapping, autoClear: true, clippingPlanes: [], info: { programs },
    getContext: () => context, getRenderTarget: () => null, setRenderTarget: () => {}, render: () => {}, initTexture: () => {},
    renderBufferDirect: (...a: unknown[]) => void said.push(`draws ${(a[4] as THREE.Mesh).name}`),
    compile: (o: THREE.Mesh) => void (said.push(`builds ${o.name}`), o.name === 'hand' && programs.push(...ofHand)),
  }
  const state = {
    gl, frameloop, invalidate: () => {},
    advance: () => {
      said.push(`frame ${rehearsal.of ?? ''}`.trim())
      for (const o of rehearsal.of ? [keys, hand] : [keys]) gl.renderBufferDirect(camera, scene, o.geometry, o.material, o, null)
    },
  }
  return { said, state, get: () => state as unknown as RootState }
}

afterEach(() => setExporting(false))

it('what a frame with hands draws is built before it is drawn, each new draw is then done alone, and the last frame is always one without', async () => {
  const { said, get } = stage()
  await warmHands(get, () => true)
  const plain = ['frame', 'draws keys']
  expect(said).toEqual([
    ...plain, 'frame plain', 'frame blurred', ...plain,
    'builds keys', 'builds hand',
    'frame plain', 'draws hand', ...plain,
  ])
})

it('what an unseen draw leaves on the canvas is drawn over by the frame it comes right before', async () => {
  const { said, state, get } = stage()
  // (as the canvas's loop does it: a frame is drawn only when one was asked for, and any frame uses that up)
  let asked = 0
  const advance = state.advance
  Object.assign(state, { invalidate: () => void (asked = 1), advance: () => { asked = 0; advance() } })
  const loop = setInterval(() => {
    flushGlobalEffects('before', 0)
    if (asked) state.advance()
  }, 1)
  await warmHands(get, () => true)
  await new Promise((go) => setTimeout(go, 5))
  clearInterval(loop)
  expect(said.slice(-4)).toEqual(['frame plain', 'draws hand', 'frame', 'draws keys'])
})

it('says so when a program of the hands does not link or is never finished, and draws nothing with it', async () => {
  const of = (program: string, ready: boolean) => ({ name: 'skin', isReady: () => ready, getUniforms: () => 0, program })
  const broken = stage('demand', of('broken', true))
  expect(await warmHands(broken.get, () => true)).toBe('skin: why')
  expect(broken.said.at(-1)).toBe('builds hand')
  const slow = stage('demand', of('linked', false))
  expect(await warmHands(slow.get, () => true)).toBe('not built within 0.05 s')
  expect(slow.said.at(-1)).toBe('builds hand')
})

it('the page gets its turn between programs that are slow to ask', async () => {
  const slow = { name: 'skin', isReady: () => true, getUniforms: () => 0, program: 'slow' }
  const { get } = stage('demand', slow, { ...slow }, { ...slow })
  turns.page = 0
  expect(await warmHands(get, () => true)).toBeNull()
  expect(turns.page).toBeGreaterThanOrEqual(3)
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
