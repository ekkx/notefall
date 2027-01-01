import { describe, expect, it } from 'vitest'
import { HAND_CONTRAST, KEY_AT, SKIN_ROOM, handShown, skinInRoom, skinInRoomU, toneCurve, toneUncurve } from './skinLook'
import { roomOf } from '../scene/roomLight'

describe('the contrast of the hands', () => {
  const stops = (a: number, b: number) => Math.log2(a / b)
  for (const look of ['photoreal', 'standard'] as const) for (const [i, key] of KEY_AT[look].entries()) {
    const at = toneUncurve(key)
    it(`${look}, channel ${i}: an unlit white key and all that is brighter show as the tone curve has them`, () => {
      expect(toneCurve(at)).toBeCloseTo(key, 9)
      for (const m of [1, 1.01, 1.5, 4, 20]) expect(handShown(at * m, key)).toBeCloseTo(toneCurve(at * m), 9)
    })
    it(`${look}, channel ${i}: no step and no bend at the pivot, and darker light never shows brighter`, () => {
      expect(stops(handShown(at * 0.9999, key), key)).toBeCloseTo(0, 3)
      const under = stops(key, handShown(at * 0.99, key)), over = stops(toneCurve(at * 1.01), key)
      expect(under / over).toBeCloseTo(1, 1)
      let last = 0
      for (let v = at / 256; v < at * 2; v *= 1.05) {
        const y = handShown(v, key)
        expect(y).toBeGreaterThan(last)
        last = y
      }
    })
    it(`${look}, channel ${i}: well below it, one stop less light shows ${HAND_CONTRAST} stops darker`, () => {
      expect(stops(handShown(at / 8, key), handShown(at / 16, key))).toBeCloseTo(HAND_CONTRAST, 2)
    })
  }
  it('the hands get less light than the keys, the same share in both looks', () => {
    expect(SKIN_ROOM.photoreal / 2.78).toBeCloseTo(SKIN_ROOM.standard / 0.66, 12)
    expect(SKIN_ROOM.photoreal / 2.78).toBeGreaterThan(0.6)
    expect(SKIN_ROOM.photoreal / 2.78).toBeLessThan(0.75)
  })
})

describe('the skin in a lit room', () => {
  const at = (look: 'photoreal' | 'standard', roomBrightness: number) => {
    skinInRoom(look, roomOf({ roomBrightness, photoRoomColor: '#8aaaff', photoRoomLevel: 1, keyboardBrightness: 0.5, photoContrast: 1, photoShadows: 0, photoHighlights: 0 }, look === 'photoreal'))
    return skinInRoomU.uSkinInRoom.value.toArray()
  }
  for (const look of ['photoreal', 'standard'] as const) {
    it(`${look}: nothing changes on the dark stage or below it`, () => {
      for (const r of [-1, -0.5, 0]) expect(at(look, r)).toEqual([1, 1, 1])
    })
    it(`${look}: the brighter the room, the paler the skin, without a step`, () => {
      let last = at(look, 0)
      for (let r = 0.05; r <= 1.001; r += 0.05) {
        const [red, green, blue] = at(look, r)
        expect(green / red).toBeGreaterThan(last[1] / last[0])
        expect(blue / green).toBeGreaterThan(last[2] / last[1])
        for (const [i, v] of [red, green, blue].entries()) expect(Math.abs(Math.log(v / last[i]))).toBeLessThan(0.35)
        last = [red, green, blue]
      }
    })
  }
})
