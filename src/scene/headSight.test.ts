import { describe, expect, it } from 'vitest'
import { sightOf } from './headSight'
import type { HandsWay } from './handsWay'
import type { HeadTrack } from './headTrack'

const N = 600, down = (50 * Math.PI) / 180
/** a head that nods quickly round one place */
const nodding: HeadTrack = {
  fps: 60,
  start: 0,
  eye: Array.from({ length: N }, (_, i) => [30 * Math.sin(i / 9), -180, 510]),
  forward: Array.from({ length: N }, (_, i) => { const a = down + 0.1 * Math.sin(i / 7); return [0, Math.cos(a), -Math.sin(a)] }),
  up: Array.from({ length: N }, (_, i) => { const a = down + 0.1 * Math.sin(i / 7); return [0, Math.sin(a), Math.cos(a)] }),
}
const pitch = (f: number[]) => (Math.asin(-f[2]) * 180) / Math.PI

describe('what the picture shows of the head', () => {
  it('leaves the head as it is with nothing asked for', () => {
    const h = sightOf(nodding, {})
    h.forward.forEach((f, i) => f.forEach((v, d) => expect(v).toBeCloseTo(nodding.forward[i][d], 12)))
  })
  it('tilts the camera on the head', () => {
    expect(pitch(sightOf(nodding, { tilt: 8 }).forward[0])).toBeCloseTo(58, 9)
  })
  it('never moves the place of the eyes', () => {
    expect(sightOf(nodding, { tilt: 8 }).eye).toEqual(nodding.eye)
  })
  it('sets the camera elsewhere on the head without touching its movement', () => {
    const h = sightOf(nodding, { place: [0, 70, -120] })
    h.eye.forEach((e, i) => expect(e).toEqual([nodding.eye[i][0], -110, 390]))
    expect(h.forward[77]).toEqual(sightOf(nodding, {}).forward[77])
  })
  describe('looking at the hands', () => {
    /** both hands go from the bass to the treble at 5 s */
    const step = (from: number, to: number) => Array.from({ length: N }, (_, i) => (i < 300 ? from : to))
    const hands: HandsWay = [step(-300, 100), step(-100, 300)]
    /** where the look meets the keys (mm along the keyboard), less where the eyes are */
    const looked = (h: HeadTrack, i: number) => (h.forward[i][0] * h.eye[i][2]) / -h.forward[i][2]
    const seen = sightOf(nodding, { look: 0.4 }, hands)
    it('goes with them by the part asked for', () => {
      expect(looked(seen, 100)).toBeCloseTo(-80, 0)
      expect(looked(seen, 500)).toBeCloseTo(80, 0)
    })
    it('is there before them, and turns without a jump', () => {
      expect(looked(seen, 288)).toBeGreaterThan(-10)
      for (let i = 1; i < N; i++) expect(Math.abs(looked(seen, i) - looked(seen, i - 1))).toBeLessThan(8)
    })
    it('does not lean for it: the keyboard stays straight in the picture', () => {
      for (const i of [100, 290, 500]) expect(seen.up[i][0]).toBeCloseTo(0, 9)
    })
    it('is nearer to the hand that moves', () => {
      const one: HandsWay = [Array.from({ length: N }, () => -200), Array.from({ length: N }, (_, i) => 200 + 40 * Math.sin(i / 20))]
      const at = sightOf(nodding, { look: 1 }, one)
      const mean = at.forward.reduce((s, _, i) => s + looked(at, i), 0) / N
      expect(mean).toBeGreaterThan(20)
    })
    it('is the track itself without hands', () => {
      expect(sightOf(nodding, { look: 0.4 }).forward[50]).toEqual(sightOf(nodding, {}).forward[50])
    })
  })
  it('keeps the directions square and of length 1', () => {
    const h = sightOf(nodding, { tilt: 14, place: [0, 70, -120], look: 0.4 }, [Array(N).fill(-300), Array(N).fill(400)])
    for (const i of [0, 77, 599]) {
      expect(Math.hypot(...h.forward[i])).toBeCloseTo(1, 9)
      expect(Math.hypot(...h.up[i])).toBeCloseTo(1, 9)
      expect(h.forward[i].reduce((s, v, d) => s + v * h.up[i][d], 0)).toBeCloseTo(0, 9)
    }
  })
})
