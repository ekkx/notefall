import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KEYBOARD_Y, NOTE_HIT_Y } from '../keyboard/layout'
import { defaultSettings, useStore, type Settings } from '../store'
import type { HeadTrack } from './headTrack'
import { LINE_Z } from './footLine'
import { PLAYER_FOV, placePlayerCamera, wallOf, wearHead } from './playerView'
import { WALL } from './wallMade'
import { useHandVideo } from '../video/handVideo'
import { resolveSettingsAt } from '../midi/settingsKeyframes'

vi.mock('../audio/engine', () => ({ audioEngine: { currentSongTime: () => 1 } }))

/** Where a point of the world lies in the picture, as shares of its width and height from the top left. */
function seen(at: [number, number, number], fov = defaultSettings.playerFov, aspect = 16 / 9): [number, number] {
  const camera = new THREE.PerspectiveCamera(50, aspect, 0.1, 100)
  placePlayerCamera(camera, fov)
  const p = new THREE.Vector3(...at).project(camera)
  return [(p.x + 1) / 2, (1 - p.y) / 2]
}
const load = () => useStore.getState().songLoadId
afterEach(() => wearHead(load(), null, null))

describe('the camera of the player', () => {
  it('shows the keys whole, their back edge in the middle, with no head known', () => {
    expect(seen([0, NOTE_HIT_Y, 0])[1]).toBeCloseTo(0.5, 1)
    expect(seen([0, KEYBOARD_Y, 0])[1]).toBeLessThan(0.85)
  })
  it('shows more with a wider lens, from the same place, and opens further in an upright picture', () => {
    const c = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 100)
    const put = (fov: number, aspect = 16 / 9) => (c.aspect = aspect, placePlayerCamera(c, fov), { fov: c.fov, at: c.position.toArray(), to: c.quaternion.toArray() })
    const [narrow, wide, upright] = [put(PLAYER_FOV.min), put(PLAYER_FOV.max), put(PLAYER_FOV.min, 9 / 16)]
    expect([narrow.fov, wide.fov]).toEqual([PLAYER_FOV.min, PLAYER_FOV.max].map((v) => expect.closeTo(v, 9)))
    expect(wide.at).toEqual(narrow.at)
    expect(upright.fov).toBeGreaterThan(narrow.fov + 5)
    const off = (fov: number) => seen([3, NOTE_HIT_Y, LINE_Z], fov)[0] - 0.5
    expect(off(PLAYER_FOV.min) / off(PLAYER_FOV.max)).toBeCloseTo(Math.tan((PLAYER_FOV.max * Math.PI) / 360) / Math.tan((PLAYER_FOV.min * Math.PI) / 360), 2)
  })
  it('keeps the hit line at its height in the picture while the lens opens and closes, however the head is turned and leans', () => {
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.09, 0.05, -0.06)), of = (v: THREE.Vector3): [number, number, number] => v.applyQuaternion(turn).toArray()
    const a = (43 * Math.PI) / 180, each = <T,>(v: T) => Array.from({ length: 120 }, () => v)
    wearHead(load(), { fps: 60, start: 0, eye: each([60, -190, 500]), forward: each(of(new THREE.Vector3(0, Math.cos(a), -Math.sin(a)))), up: each(of(new THREE.Vector3(0, Math.sin(a), Math.cos(a)))) }, null)
    // (the camera has gone all the way over to it)
    const later = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1e5)
    /** Its height in the middle column of the picture. */
    const height = (fov: number) => {
      const [p, q] = [-2, 2].map((x) => seen([x, NOTE_HIT_Y, LINE_Z], fov))
      return p[1] + ((q[1] - p[1]) * (0.5 - p[0])) / (q[0] - p[0])
    }
    const usual = height(defaultSettings.playerFov)
    expect(Math.abs(usual - 0.5)).toBeGreaterThan(0.02)
    for (const fov of [PLAYER_FOV.min, 55, PLAYER_FOV.max]) expect(height(fov)).toBeCloseTo(usual, 9)
    later.mockRestore()
  })
  it('opens and closes the lens between two keyframes', () => {
    const base = { ...defaultSettings, playerFov: 72 }
    expect(resolveSettingsAt(base, [{ time: 0, settings: { playerFov: 50 } }, { time: 2, settings: { playerFov: 80 } }], 1).playerFov).toBeCloseTo(65, 9)
    // (one from before there was a lens to set takes the base's)
    expect(resolveSettingsAt(base, [{ time: 0, settings: { notesAngle: 90 } }], 1).playerFov).toBe(72)
  })
  it('sits on the head, lower and nearer than its eyes', () => {
    const a = (49 * Math.PI) / 180, n = 120
    const head: HeadTrack = {
      fps: 60, start: 0,
      eye: Array.from({ length: n }, () => [0, -174, 511]),
      forward: Array.from({ length: n }, () => [0, Math.cos(a), -Math.sin(a)]),
      up: Array.from({ length: n }, () => [0, Math.sin(a), Math.cos(a)]),
    }
    const still = seen([1, KEYBOARD_Y, 0])
    wearHead(load(), head, null)
    seen([1, KEYBOARD_Y, 0]).forEach((v, i) => expect(v).toBeCloseTo(still[i], 2))
  })
})

it('no more of what stands behind the keys is made than the song shows somewhere', () => {
  const much = (base: Partial<Settings>, ...pins: Partial<Settings>[]) => wallOf({ ...defaultSettings, ...base, settingsKeyframes: pins.map((settings, time) => ({ time, settings })) })
  expect(much({})).toBe(WALL.none)
  expect(much({}, { cameraView: 'above' })).toBe(WALL.none)
  expect(much({ hitLineEnabled: false })).toBe(WALL.edge)
  expect([much({ cameraView: 'player' }), much({}, { cameraView: 'player' }), much({ keysMirror: 1 }, { cameraUp: [0, 0, 1] }), much({ cameraPos: [0, -6, 10] })]).toEqual([WALL.edge, WALL.edge, WALL.edge, WALL.edge])
  expect([much({ notesAngle: 30 }), much({}, { notesAngle: 1 })]).toEqual([WALL.raised, WALL.raised])
  expect([much({ notesAngle: 30, keysMirror: 1 }), much({ keysMirror: 1 }, { notesAngle: 1 })]).toEqual([WALL.mirror, WALL.mirror])
  // (the piano of a hand video has its own felt)
  useHandVideo.setState({ element: {} as HTMLVideoElement })
  expect(much({ handVideoEnabled: true }, { cameraView: 'player' })).toBe(WALL.none)
  useHandVideo.setState({ element: null })
})
