import { describe, expect, it, vi } from 'vitest'

// the store pulls in the audio engine, whose sampler patches the Web Audio prototypes when it loads (no Web Audio here)
vi.mock('../audio/smoothRelease', () => ({ holdRelease: () => null }))

import { defaultSettings } from '../store'
import { setRealLook, keySceneK } from './contactShading'
import { applyPhotoLook, BASE_KEY_SCENE_K } from './photoLook'
import { BASE_CAMERA_TUNING, cameraTuning, filmGrade } from './cameraLook'
import { applyLook, emitterFade, look } from './realLook'
import { fitUniforms } from '../keyboard/keyAreaLight'
import { SKIN_TONE, skinAlbedoOf, skinAlbedoU } from './skinAlbedo'
import { updateRoom } from './roomLight'
import { skinInRoomU } from '../hands/skinLook'

const s = (o: Record<string, unknown> = {}) => ({ ...defaultSettings, ...o }) as typeof defaultSettings

describe('applyPhotoLook: the picture is what the rows say', () => {
  it('at the defaults the camera finish is no grain, blur 120 % / vignette 150 % of the tuned numbers, grading 1.1 / -0.1, hand brightness 1, room level 1', () => {
    setRealLook(true)
    applyPhotoLook(s())
    expect(cameraTuning.blur).toBeCloseTo(BASE_CAMERA_TUNING.blur * 1.2, 12)
    expect(cameraTuning.vig).toBeCloseTo(BASE_CAMERA_TUNING.vig * 1.5, 12)
    expect(cameraTuning.blur).toBeCloseTo(0.9 * 1.2, 12)
    expect(cameraTuning.vig).toBeCloseTo(0.2 * 1.5, 12)
    expect(cameraTuning.grain).toBe(0) // the grain row defaults to 0: no grain
    applyPhotoLook(s({ cameraGrain: 1 }))
    expect(cameraTuning.grain).toBeCloseTo(BASE_CAMERA_TUNING.grain, 12) // 1 = as tuned
    applyPhotoLook(s())
    expect(cameraTuning.ca).toBeCloseTo(BASE_CAMERA_TUNING.ca, 12)
    expect(cameraTuning.grainSize).toBeCloseTo(BASE_CAMERA_TUNING.grainSize, 12)
    expect(filmGrade.uGr.value.toArray()).toEqual([1.1, 1, -0.1, 0])
    expect(filmGrade.uGrOn.value).toBe(1)
    expect([keySceneK.value.x, keySceneK.value.y]).toEqual([BASE_KEY_SCENE_K.x, BASE_KEY_SCENE_K.y])
    expect(skinAlbedoU.value.toArray()).toEqual(skinAlbedoOf(SKIN_TONE))
  })
  it('the other numbers at the defaults are the look\'s own (nothing else changes with the camera finish)', () => {
    setRealLook(true)
    applyLook()
    const own = {
      fit4: fitUniforms.uFit4.value.toArray(), room: fitUniforms.uRoom.value.toArray(), wall: fitUniforms.uWall.value.toArray(), shadow: fitUniforms.uShadow.value.toArray(),
      release: emitterFade.release,
    }
    fitUniforms.uWall.value.set(9, 9, 9, 9) // anything else
    applyPhotoLook(s({ photoLightSizeMm: 50 })) // another sheet first
    applyPhotoLook(s())
    for (let i = 0; i < 3; i++) expect(fitUniforms.uFit4.value.toArray()[i]).toBeCloseTo(own.fit4[i], 3) // the default room colour is the look's own tint
    expect(fitUniforms.uRoom.value.toArray()).toEqual(own.room)
    for (let i = 0; i < 4; i++) expect(fitUniforms.uWall.value.toArray()[i]).toBeCloseTo(own.wall[i], 6)
    for (let i = 0; i < 4; i++) expect(fitUniforms.uShadow.value.toArray()[i]).toBeCloseTo(own.shadow[i], 9)
    expect(emitterFade.release).toBeCloseTo(own.release, 12)
    expect(look.fadeRelease).toBe(0.04)
  })
  it('touching one slider changes that row\'s numbers only (no jump of the camera finish)', () => {
    setRealLook(true)
    applyPhotoLook(s())
    const cam = { ...cameraTuning }
    applyPhotoLook(s({ photoHandBrightness: 1.3 }))
    expect({ ...cameraTuning }).toEqual(cam)
    applyPhotoLook(s({ photoRoomLevel: 1.5 }))
    expect({ ...cameraTuning }).toEqual(cam)
    expect(skinAlbedoU.value.toArray()).toEqual(skinAlbedoOf(SKIN_TONE)) // the skin row went back to its default with the settings
  })
  it('a look round trip leaves nothing behind: room level does not compound, camera / skin come back', () => {
    for (let i = 0; i < 3; i++) {
      setRealLook(true)
      applyPhotoLook(s({ photoRoomLevel: 1.5, photoHandBrightness: 1.4, cameraBlur: 2, cameraLookEnabled: false }))
      expect(keySceneK.value.x).toBeCloseTo(BASE_KEY_SCENE_K.x * 1.5, 12)
      expect(cameraTuning.blur).toBe(0)
      setRealLook(false)
      applyPhotoLook(s())
      // in the standard look nothing of the rows is left in the shared numbers
      expect(keySceneK.value.x).toBeCloseTo(BASE_KEY_SCENE_K.x, 12)
      expect(cameraTuning.blur).toBeCloseTo(BASE_CAMERA_TUNING.blur, 12)
      expect(skinAlbedoU.value.toArray()).toEqual(skinAlbedoOf(SKIN_TONE))
      expect(filmGrade.uGrOn.value).toBe(0)
      setRealLook(true)
      applyPhotoLook(s())
      expect(keySceneK.value.x).toBeCloseTo(BASE_KEY_SCENE_K.x, 12)
      expect(skinAlbedoU.value.toArray()).toEqual(skinAlbedoOf(SKIN_TONE))
      expect(cameraTuning.blur).toBeCloseTo(BASE_CAMERA_TUNING.blur * 1.2, 12)
      expect(cameraTuning.vig).toBeCloseTo(BASE_CAMERA_TUNING.vig * 1.5, 12)
    }
    setRealLook(false)
  })
  it('in a lit room the hands\' brightness changes how bright the skin is, not its hue; on the dark stage the room has no part in it', () => {
    setRealLook(true)
    const hue = (roomBrightness: number, photoHandBrightness: number) => {
      const rs = s({ roomBrightness, photoHandBrightness })
      updateRoom(rs, true)
      applyPhotoLook(rs)
      const [r, g, b] = skinAlbedoU.value.toArray().map((v, i) => v * skinInRoomU.uSkinInRoom.value.toArray()[i])
      return [g / r, b / g]
    }
    const one = hue(1, 1)
    for (const more of [0.5, 2]) hue(1, more).forEach((v, i) => expect(v / one[i]).toBeCloseTo(1, 1))
    hue(0, 2)
    expect(skinInRoomU.uSkinInRoom.value.toArray()).toEqual([1, 1, 1])
    applyPhotoLook(s())
  })
})
