import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings, type Settings } from '../store'
import { boardIsThere, fromAbove, onScreen, pictureOnSheet, placeCamera } from './freeCamera'
import { cameraOf } from './orbit'
import { standSheet } from './noteSheet'
import { placePlayerCamera } from './playerView'

vi.mock('../audio/engine', () => ({ audioEngine: { currentSongTime: () => 0 } }))
vi.mock('./wallMade', () => ({ wallIn: () => 1 }))

const at = (heading: number, height: number, distance = 12) => cameraOf({ target: [0, -0.8, 0], distance, heading, height, roll: 0 })
function stands(place: ReturnType<typeof at>, fov = 32) {
  const c = new THREE.PerspectiveCamera(fov, 16 / 9, 0.1, 100)
  c.position.set(...place.cameraPos)
  c.up.set(...place.cameraUp)
  c.lookAt(...place.cameraLookAt)
  c.updateMatrixWorld()
  placeCamera(c, place)
  return c
}
const head = (fov = defaultSettings.playerFov, aspect = 16 / 9) => {
  const c = new THREE.PerspectiveCamera(50, aspect, 0.1, 100)
  placePlayerCamera(c, fov)
  placeCamera(c, 'head')
  return c
}
afterEach(() => {
  standSheet(0)
  placeCamera(new THREE.PerspectiveCamera(), null)
})

describe('what follows from where the camera stands', () => {
  it('has the board behind raised notes’ keys for who looks from before them, never for who looks down', () => {
    for (const deg of [0, 45, 90]) {
      standSheet(deg)
      expect(boardIsThere(stands(at(0, 90)).position)).toBe(0)
      expect(boardIsThere(stands(at(180, 33)).position)).toBe(0)
      expect(boardIsThere(stands(at(-42, 30)).position)).toBe(deg ? 1 : 0)
      expect(boardIsThere(head().position)).toBe(deg ? 1 : 0)
    }
  })
  it('does not jump when the camera is taken off the head', () => {
    standSheet(90)
    const c = head(), worn = [fromAbove(), pictureOnSheet(), boardIsThere(c.position)]
    stands(at(0, 56, 4), 65)
    expect([fromAbove(), pictureOnSheet(), boardIsThere(c.position)]).toEqual(worn)
  })
  it('knows which way the notes come on the screen: from behind upside down while they lie, upright once they stand steeper than one looks down', () => {
    const s = (heading: number): Settings => ({ ...defaultSettings, ...at(heading, 33) })
    for (const [deg, fall] of [[0, -1], [20, -1], [50, 1], [90, 1]]) {
      standSheet(deg)
      expect(onScreen(s(180))).toEqual({ keys: -1, fall })
      expect(onScreen(s(0))).toEqual({ keys: 1, fall: 1 })
      expect(onScreen(defaultSettings)).toEqual({ keys: 1, fall: 1 })
    }
  })
})
