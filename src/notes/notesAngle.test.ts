import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NOTE_HIT_Y } from '../keyboard/layout'
import { sheetMatrix, standSheet } from '../scene/noteSheet'
import { placeCamera } from '../scene/freeCamera'
import { defaultSettings } from '../store'
import { noteParallaxScale, noteZ, parallaxX } from './positions'

// The engine needs Web Audio.
vi.mock('../audio/engine', () => ({ audioEngine: { updateSong: () => {}, currentSongTime: () => 0 } }))

afterEach(() => {
  standSheet(0)
  placeCamera(new THREE.PerspectiveCamera(), null)
})

describe('notes that come down at an angle', () => {
  it.each([0, 15, 45, 75, 90])('meet their keys at %i degrees: seen from above, a note at the hit line is over its key to the ends of the keyboard', (deg) => {
    standSheet(deg)
    const camera = new THREE.PerspectiveCamera(defaultSettings.cameraFov, 16 / 9, 0.1, 100)
    camera.position.set(...defaultSettings.cameraPos)
    camera.lookAt(...defaultSettings.cameraLookAt)
    camera.updateMatrixWorld()
    for (const x of [-6, -2, 0, 3, 6]) {
      const note = new THREE.Vector3(parallaxX(x), NOTE_HIT_Y, noteZ()).applyMatrix4(sheetMatrix).project(camera)
      expect(note.x).toBeCloseTo(new THREE.Vector3(x, NOTE_HIT_Y, 0).project(camera).x, 6)
    }
  })
  it('keep their own places for the player’s eyes', () => {
    placeCamera(new THREE.PerspectiveCamera(), 'head')
    for (const deg of [0, 45, 90]) {
      standSheet(deg)
      expect(noteParallaxScale()).toBe(1)
    }
  })
})
