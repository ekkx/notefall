import * as THREE from 'three'
import { expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>
  // (the module graph reaches the audio engine, which patches Web Audio classes when it loads)
  for (const name of ['AudioParam', 'AudioScheduledSourceNode', 'AudioNode', 'AudioBufferSourceNode']) g[name] ??= class {}
  g.window ??= globalThis
  return { gl: null as unknown, frame: null as ((s: unknown) => void) | null }
})
vi.mock('react', async (real) => ({ ...(await real<typeof import('react')>()), useMemo: (f: () => unknown) => f(), useEffect: (f: () => unknown) => void f() }))
vi.mock('@react-three/fiber', async (real) => ({
  ...(await real<typeof import('@react-three/fiber')>()),
  useThree: (of: (s: unknown) => unknown) => of({ gl: h.gl }),
  useFrame: (f: (s: unknown) => void) => { h.frame = f },
}))
import { runExportEndHooks } from './exportBridge'
import { SkinSss } from './SkinSss'

it.each(['ANGLE (Apple, Metal)', 'ANGLE (NVIDIA, Direct3D11)'])('%s: nothing the size of the export stays after it', (renderer) => {
  const drawn = new Set<THREE.WebGLRenderTarget>()
  let target: THREE.WebGLRenderTarget | null = null
  h.gl = {
    autoClear: true, getContext: () => ({ getExtension: () => null, getParameter: () => renderer }), getDrawingBufferSize: (v: THREE.Vector2) => v.set(3840, 2160),
    getRenderTarget: () => target, setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { target = t; if (t) drawn.add(t) },
    getClearColor: () => {}, getClearAlpha: () => 1, setClearColor: () => {}, clear: () => {}, render: () => {},
  }
  SkinSss()
  const hands = new THREE.Group()
  hands.name = 'meshHands'
  const hand = new THREE.Mesh()
  hand.userData.nfSkin = Object.fromEntries(['lit', 'pre', 'ring', 'read'].map((k) => [k, new THREE.MeshBasicMaterial()]))
  hands.add(hand)
  h.frame!({ gl: h.gl, scene: new THREE.Scene().add(hands), camera: new THREE.PerspectiveCamera(), frameloop: 'never' })
  expect(Math.max(...[...drawn].map((t) => t.width))).toBe(3840)
  runExportEndHooks()
  expect([...drawn].map((t) => t.width).filter((w) => w > 2)).toEqual([])
})
