import { describe, expect, it } from 'vitest'
import { KEYBOARD_Y, keyForMidi, MIDI_MIN } from '../keyboard/layout'
import { poseOf } from './handPose'
import { fingerNotes, pushedKeys } from './pushedKeys'
import { ELBOW } from './songHands'
import { madeUpNumbers } from './testHands'
import type { Hand, Vec3 } from './types'

const numbers = (hand: Hand, x = 0, z = 40) => madeUpNumbers(hand === 'R' ? 1 : 0, x, z).map((v) => v / 10)
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

describe('the pose of a hand', () => {
  const p = poseOf(numbers('R', 100), 'R')
  it('has its joints where the numbers say', () => {
    expect(p.wrist).toEqual([1, KEYBOARD_Y - 1.1, 0.4])
    expect(p.fingers[2][3][0]).toBeCloseTo(1 - 0.11, 6)
    expect(p.fingers[2][3][1]).toBeCloseTo(KEYBOARD_Y - 1.1 + 1.57, 6)
  })
  it('has its elbow beside and behind the wrist', () => {
    expect(p.elbow.map((v, i) => v - p.wrist[i])).toEqual([0.9, -2.04, 0.3].map((v) => expect.closeTo(v, 6)))
  })
  it('gives every bone a direction square enough to turn by', () => {
    const all = [...p.thumbRef, ...p.hinge]
    for (const v of all) expect(Math.hypot(...v)).toBeCloseTo(1, 4)
    // the fingers bend about a line across the hand, toward the little finger; the thumb's back looks up
    for (const h of p.hinge) expect(h[0]).toBeGreaterThan(0.9)
    for (const u of p.thumbRef) expect(u[2]).toBeGreaterThan(0.5)
    const bone: Vec3 = [0, 1, 2].map((i) => p.fingers[1][1][i] - p.fingers[1][0][i]) as Vec3
    expect(Math.abs(dot(bone, p.hinge[0])) / Math.hypot(...bone)).toBeLessThan(0.2)
  })
  it('keeps the palm between wrist and fingers', () => {
    for (let f = 1; f < 5; f++) {
      expect(p.bases[f][1]).toBeGreaterThan(p.wrist[1])
      expect(p.bases[f][1]).toBeLessThan(p.fingers[f][0][1])
    }
  })
  it('of the left hand is the mirror picture', () => {
    const mirror = numbers('R', 100).map((v, i) => ((i >= 63 && i <= ELBOW) || (i < 63 && i % 3 === 0) ? -v : v))
    const l = poseOf(mirror, 'L')
    const same = (a: Vec3, b: Vec3) => { expect(a[0]).toBeCloseTo(-b[0], 9); expect(a[1]).toBeCloseTo(b[1], 9); expect(a[2]).toBeCloseTo(b[2], 9) }
    same(l.elbow, p.elbow)
    p.fingers.flat().forEach((v, i) => same(l.fingers.flat()[i], v))
    p.bases.forEach((v, i) => same(l.bases[i], v))
    p.hinge.forEach((v, i) => same(l.hinge[i], v))
    p.thumbRef.forEach((v, i) => same(l.thumbRef[i], v))
  })
})

describe('the keys under the fingers', () => {
  // the middle finger over a white key, at a height of `z` mm of the wrist
  const key = keyForMidi(64)!
  const press = (z: number, held: boolean, t = 1) => {
    const poses = { L: null, R: poseOf(numbers('R', key.x * 100 + 11, z), 'R') }
    const notes = fingerNotes([{ midi: 64, on: 0.5, off: 1.5 }], [held ? 1 : -1], [3])
    return pushedKeys(poses, notes, t, new Float32Array(88))
  }
  it('stay up with the hand above them', () => {
    expect(Math.max(...press(60, true))).toBe(0)
  })
  it('go down with the finger, further the deeper it is', () => {
    const depth = (z: number) => press(z, false)[64 - MIDI_MIN]
    expect(depth(16)).toBe(0)
    expect(depth(8)).toBeGreaterThan(0)
    expect(depth(4)).toBeGreaterThan(depth(8))
    expect(depth(4)).toBeLessThanOrEqual(1)
  })
  it('are all the way down while their finger holds them, and let go after it', () => {
    const z = 12.5
    expect(press(z, true)[64 - MIDI_MIN]).toBeGreaterThan(0.9)
    expect(press(z, true, 0.52)[64 - MIDI_MIN]).toBeLessThan(0.6)
    expect(press(z, true, 1.6)[64 - MIDI_MIN]).toBeLessThan(0.5)
  })
})
