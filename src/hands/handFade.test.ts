import { expect, it } from 'vitest'
import { KEYBOARD_Y } from '../keyboard/layout'
import { glowU, standSheet } from '../scene/noteSheet'
import { HAND_FADE, HAND_LIGHT, handFadeU, setArms, setShade, thereByPlace, thereFor } from './handFade'
import { DRAWN_HAND, poseOf } from './handPose'
import { madeUpNumbers } from './testHands'
import type { HandPose, Vec3 } from './types'

/** A hand whose middle fingertip, the foremost, stands `mm` over the keys (minus = in front of them) and `up` mm over their tops. */
const at = (mm: number, up = 30): HandPose => {
  const p = poseOf(madeUpNumbers(1, 100), 'R'), tip = p.fingers[2][3]
  const by = (v: Vec3): Vec3 => [v[0], v[1] + KEYBOARD_Y + mm / 100 - tip[1], v[2] + up / 100 - tip[2]]
  return { ...p, wrist: by(p.wrist), elbow: by(p.elbow), bases: p.bases.map(by), fingers: p.fingers.map((f) => f.map(by)) }
}
const there = (mm: number, up?: number) => thereByPlace(at(mm, up))

it('a hand over the keys is all there, however few of its fingers are', () => {
  expect([120, 40, 13].map((mm) => there(mm))).toEqual([1, 1, 1])
  expect([10, 0, -8].map((up) => there(13, up))).toEqual([1, 1, 1])
  // only the thumb or the little finger still on them
  for (const f of [0, 4]) {
    const p = at(-60, -60), tip = p.fingers[f][3]
    p.fingers[f][3] = [tip[0], KEYBOARD_Y + 0.13, 0]
    expect(thereByPlace(p)).toBe(1)
  }
})

it('it goes evenly the further it is past them, and is gone before it rests', () => {
  const way = Array.from({ length: 101 }, (_, i) => there(20 - i, 40 - 1.5 * i))
  way.slice(1).forEach((v, i) => {
    expect(v).toBeLessThanOrEqual(way[i])
    expect(way[i] - v).toBeLessThan(0.06) // (a millimeter's worth)
  })
  expect([there(-80, 20), there(-50, -100), there(-60, -70)]).toEqual([0, 0, 0])
})

it('an arm begins to fade in its first half and is gone before its elbow', () => {
  expect(HAND_FADE.from).toBeGreaterThan(0.5)
  expect(HAND_FADE.from).toBeLessThan(DRAWN_HAND.forearm / 2)
  expect(DRAWN_HAND.forearm - HAND_FADE.to).toBeGreaterThan(0.3)
})

it('it goes by where the arm is, and a hand that is not drawn takes nothing from the trace of the other', () => {
  const p = { ...at(50), there: 0.4 }, arms = handFadeU.uArms.value
  setArms({ L: null, R: p })
  for (const [wrist, way] of [arms.slice(0, 2), arms.slice(2)]) {
    expect(wrist.toArray()).toEqual([...p.wrist, 0.4])
    expect(Math.hypot(way.x, way.y, way.z)).toBeCloseTo(1, 9)
    const far = Math.hypot(...p.elbow.map((v, i) => v - p.wrist[i]))
    p.elbow.forEach((v, i) => expect(wrist.getComponent(i) + far * way.getComponent(i)).toBeCloseTo(v, 9))
  }
})

it('only from straight above it goes as it was released, by the measure that the glow of the hit line has', () => {
  const above = (eye?: Vec3) => { standSheet(0, eye); return handFadeU.uAbove.value }
  expect([above(), above([0, 0, 12]), above([1.5, -1, 7])]).toEqual([1, 1, 1])
  // the player's eyes, over the shoulder, from the side
  expect([above([0, -2.9, 3.4]), above([0, -9, 5]), above([9, -1, 4])]).toEqual([0, 0, 0])
  const way = Array.from({ length: 41 }, (_, i) => { const a = (i * Math.PI) / 360; return [above([0, -12 * Math.sin(a), 12 * Math.cos(a)]), glowU.uGlowOver.value] })
  way.forEach(([arm, glow], i) => {
    expect(arm).toBe(glow)
    if (i) expect(Math.abs(arm - way[i - 1][0])).toBeLessThan(0.08)
  })
  standSheet(0)
})

it('only from straight above a hand goes by its place; from anywhere else it is there all the way down', () => {
  const way = Array.from({ length: 30 }, (_, i) => at(20 - 8 * i, 40 - 8 * i))
  standSheet(0)
  for (const far of [0, 0.5, 1]) expect(way.map((p) => thereFor(p, far))).toEqual(way.map(thereByPlace))
  // the player's eyes, over the shoulder, from the side
  for (const eye of [[0, -2.9, 3.4], [0, -9, 5], [9, -1, 4]] as const) {
    standSheet(0, eye)
    // (a way without a rest at its end: whole for most of it, gone at its end)
    for (const far of [0, 0.3, 0.7]) expect(way.every((p) => thereFor(p, far) === 1)).toBe(true)
    expect(way.every((p) => thereFor(p, 1) === 0)).toBe(true)
  }
  standSheet(0)
})

/** A hand of its real size whose middle fingertip stands there. */
const real = (mm: number, up: number): HandPose => {
  const p = poseOf(madeUpNumbers(1, 100).map((v) => v / 10), 'R'), tip = p.fingers[2][3]
  const by = (v: Vec3): Vec3 => [v[0], v[1] + KEYBOARD_Y + mm / 100 - tip[1], v[2] + up / 100 - tip[2]]
  return { ...p, wrist: by(p.wrist), elbow: by(p.elbow), bases: p.bases.map(by), fingers: p.fingers.map((f) => f.map(by)) }
}

it('a hand over the keys is in the full light with all of its arm; one that leaves goes out of it from its arm to its fingertips, and lies in the dark', () => {
  const { lit, soft } = HAND_LIGHT, off = (v: Vec3) => Math.hypot(Math.max(0, KEYBOARD_Y - lit[0] - v[1]), Math.max(0, -lit[1] - v[2]))
  /** 0 = full light, 1 = none (`nfHandLight`) */
  const dark = (p: HandPose, v: Vec3) => { setArms({ L: null, R: p }); return Math.min(1, Math.max(0, (off(v) - handFadeU.uArms.value[3].w) / soft)) }
  const arm = (p: HandPose, wu: number): Vec3 => { const d = p.elbow.map((v, i) => v - p.wrist[i]), l = Math.hypot(...d); return p.wrist.map((v, i) => v + (wu * d[i]) / l) as Vec3 }
  for (const mm of [150, 60, 1]) for (const up of [60, 0, -8]) {
    const p = real(mm, up)
    for (const v of [p.fingers[2][3], p.fingers[0][3], p.wrist, arm(p, HAND_FADE.to)]) expect(dark(p, v)).toBe(0)
  }
  let before = [0, 0, 0]
  for (let i = 0; i <= 60; i++) {
    const p = real(-4 * i, 20 - 4 * i), now = [p.fingers[2][3], p.wrist, arm(p, 1)].map((v) => dark(p, v))
    now.forEach((v, k) => { expect(v).toBeGreaterThanOrEqual(before[k]); expect(v - before[k]).toBeLessThan(0.3) })
    expect(now[0]).toBeLessThanOrEqual(now[1])
    expect(now[1]).toBeLessThanOrEqual(now[2])
    before = now
  }
  expect(before).toEqual([1, 1, 1])
})

it('the dark leaves nothing of it on the dark stage, and a dim hand in a lit room or before a light background', () => {
  const dim = (room: number, behind: number) => { setShade(room, behind); return handFadeU.uHandDim.value }
  expect(dim(0, 0)).toBe(0)
  const lit = dim(1, 0)
  expect(lit).toBeGreaterThan(0.2)
  expect(lit).toBeLessThan(0.5)
  expect(dim(0, 1)).toBeCloseTo(lit)
  expect(dim(0.5, 0)).toBeLessThan(lit)
  dim(0, 0)
})
