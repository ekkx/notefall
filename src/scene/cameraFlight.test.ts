import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveSettingsAt, type SettingsKeyframe } from '../midi/settingsKeyframes'
import { defaultSettings, useStore, type Settings } from '../store'
import { addKeyframe } from './automatedSettings'
import { flown, type Shown } from './cameraFlight'
import type { HeadTrack } from './headTrack'
import { cameraOf } from './orbit'
import { placePlayerCamera, wearHead } from './playerView'

const engine = vi.hoisted(() => ({ time: 0, currentSongTime: () => engine.time }))
vi.mock('../audio/engine', () => ({ audioEngine: engine }))

/** A head that leans to and fro over the keys. */
const N = 60 * 12, a = (49 * Math.PI) / 180
const head: HeadTrack = {
  fps: 60, start: 0,
  eye: Array.from({ length: N }, (_, i) => [90 * Math.sin(i / 40), -174, 511 + 30 * Math.sin(i / 25)]),
  forward: Array.from({ length: N }, () => [0, Math.cos(a), -Math.sin(a)]),
  up: Array.from({ length: N }, () => [0, Math.sin(a), Math.cos(a)]),
}
const behind = cameraOf({ target: [0, -0.9, 0], distance: 11.5, heading: 170, height: 33, roll: 0 })
const pin = (time: number, settings: Partial<Settings>): SettingsKeyframe => ({ time, settings })
const s = () => useStore.getState()
const at = (t: number, kfs: SettingsKeyframe[], filmed = false): Shown => flown(resolveSettingsAt(defaultSettings, kfs, t), t, filmed)
/** Where the camera is and which way it looks, as the scene places it. */
function seen(r: Shown, t: number): { at: THREE.Vector3; to: THREE.Quaternion; fov: number } {
  const camera = new THREE.PerspectiveCamera(50, 16 / 9)
  engine.time = t
  if (r.cameraView === 'player') placePlayerCamera(camera, r.playerFov, [r.playerYaw, r.playerPitch])
  else {
    camera.position.set(...r.cameraPos)
    camera.up.set(...r.cameraUp)
    camera.lookAt(...r.cameraLookAt)
    camera.fov = r.cameraFov
  }
  return { at: camera.position, to: camera.quaternion, fov: camera.fov }
}

beforeEach(() => {
  useStore.setState({ settings: { ...defaultSettings }, editHistory: [], editingKeyframeTime: null } as never)
  wearHead(s().songLoadId, head, null)
  // (the camera has gone all the way over to it)
  vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1e5)
})
afterEach(() => {
  wearHead(s().songLoadId, null, null)
  vi.restoreAllMocks()
})

describe.each([
  ['from above', {}],
  ['from behind', behind],
])('the flight between two keyframes, %s to the player’s eyes and back', (_, place) => {
  const free = { ...place, cameraView: 'above' } as const, eyes = { cameraView: 'player', playerYaw: 8, playerFov: 60 } as const
  const kfs = [pin(2, free), pin(5, eyes), pin(7, eyes), pin(10, free)]

  it('goes without a jump, also into the eyes and out of them, and is slow there', () => {
    const DT = 1 / 240
    let last = seen(at(2, kfs), 2), most = 0, slow = 0
    for (let n = 1; 2 + n * DT < 10.1; n++) {
      const t = 2 + n * DT, now = seen(at(t, kfs), t), way = now.at.distanceTo(last.at)
      expect(way).toBeLessThan(0.12)
      expect(now.to.angleTo(last.to)).toBeLessThan(0.03)
      expect(Math.abs(now.fov - last.fov)).toBeLessThan(0.3)
      // (at its ends no faster than the head by itself)
      if ([2, 5, 7, 10].some((k) => Math.abs(t - k) < 0.05)) slow = Math.max(slow, way)
      most = Math.max(most, way)
      last = now
    }
    expect(slow).toBeLessThan(0.02)
    expect(most).toBeGreaterThan(0.02)
  })
  it('is the same whenever it is asked for, and the head moves on in it', () => {
    const once = [3, 3.5, 4.5].map((t) => at(t, kfs).cameraPos)
    expect([4.5, 3, 3.5].map((t) => at(t, kfs).cameraPos)).toEqual([once[2], once[0], once[1]])
    wearHead(s().songLoadId, null, null)
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 2e5)
    expect(at(4.5, kfs).cameraPos).not.toEqual(once[2])
  })
  it('is none with a hand video, which was filmed from above', () => {
    const r = at(4.5, kfs, true)
    expect(r.cameraPos).toEqual(resolveSettingsAt(defaultSettings, kfs, 4.5).cameraPos)
    expect(r.onHead).toBeUndefined()
  })
})

it('a keyframe added in the middle of a flight has the picture that is seen there', () => {
  useStore.setState({ settings: { ...defaultSettings, settingsKeyframes: [pin(2, { cameraView: 'above' }), pin(6, { cameraView: 'player' })] } })
  const now = () => at(4.3, s().settings.settingsKeyframes), was = seen(now(), 4.3)
  addKeyframe(4.3)
  expect(s().settings.settingsKeyframes).toHaveLength(3)
  expect(s().settings.settingsKeyframes[1].settings.cameraView).toBe('above')
  const is = seen(now(), 4.3)
  expect(is.at.distanceTo(was.at)).toBeLessThan(1e-9)
  expect(is.to.angleTo(was.to)).toBeLessThan(1e-6)
  expect(is.fov).toBeCloseTo(was.fov, 9)
  s().undoEdit()
  expect(s().settings.settingsKeyframes).toHaveLength(2)
})
