import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KEYBOARD_LAYOUT, NOTE_HIT_Y } from '../keyboard/layout'
import { MODEL_BLACK_TOP_Z } from '../keyboard/modelLayout'
import { FALL_REFERENCE_DISTANCE, NOTE_PLANE_Z } from '../notes/positions'
import { defaultSettings } from '../store'
import { BOARD_Y, endAt, FELT_BACK_Y, KEYS_CUT, layerFor, layerZ, LINE_Z, seenAt, sightOver, underLine } from './footLine'
import { FELT } from './KeysEnd'
import { cameraOf } from './orbit'
import { aimSight, endOnSheet, glowU, onSheetZ, sheetCamera, sheetMatrix, sheetU, stand, standSheet } from './noteSheet'
import { PLAYER_FOV, STILL_EYES } from './playerView'

vi.mock('../audio/engine', () => ({ audioEngine: { currentSongTime: () => 0 } }))

/** Sheet z of the parts in the picture from above. */
const PARTS = { notes: NOTE_PLANE_Z, flash: 0.05, sparks: 0 }
/** Half the line's bright core, and the radius of a flash's (wu). */
const LINE_CORE = defaultSettings.hitLineLineWidth, FLASH_CORE = defaultSettings.flashCoreSize * 0.235

function camera(pos: readonly number[], at: readonly number[], up: readonly number[], fov: number, aspect = 16 / 9): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(fov, aspect, 0.1, 100)
  c.position.fromArray(pos)
  c.up.fromArray(up)
  c.lookAt(at[0], at[1], at[2])
  c.updateMatrixWorld()
  return c
}
const released = (aspect = 16 / 9) => camera(defaultSettings.cameraPos, defaultSettings.cameraLookAt, [0, 1, 0], defaultSettings.cameraFov, aspect)
/** The player's eyes, moved as a head moves, with the lens at its ends. */
const heads = [[0, 0, 0], [2.5, 0.4, -0.5], [-2.5, 0.8, -0.4], [0, -0.8, 0.6]].flatMap((by, i) => [PLAYER_FOV.min, PLAYER_FOV.max].map((fov) => {
  const { eye, forward, up } = STILL_EYES, pos = eye.map((v, k) => v + by[k])
  return camera(pos, pos.map((v, k) => v + forward[k]), [up[0] + 0.1 * i, up[1], up[2]], fov, i % 2 ? 9 / 16 : 16 / 9)
}))
const HEADINGS = [0, 30, 75, 120, 180, -150, -90, -42], HEIGHTS = [5, 11, 20, 33, 45, 60, 68, 71, 74, 77, 80, 83, 86, 90], ANGLES = [0, 1, 4, 8, 15, 30, 45, 60, 75, 90]
const around = HEADINGS.flatMap((heading) => HEIGHTS.flatMap((height) => [3.5, 6, 12, 30].map((distance) => {
  const o = cameraOf({ target: [0.7, -0.8, 0], distance, heading, height, roll: 0 })
  return camera(o.cameraPos, o.cameraLookAt, o.cameraUp, 32, distance === 6 ? 9 / 16 : 16 / 9)
})))
const tilted = [-8, -6, -3, -1, 1, 3].map((y) => camera([0, y, Math.sqrt(144 - y * y)], [0, 0, 0], [0, 1, 0], 32))
const CAMERAS = [released(), released(9 / 16), ...heads, ...around, ...tilted]

/**
 * How a camera sees it: `way(x, p)` = how far the point p of the world lies over the line on the screen (on the notes' side), in wu at the line; the screen is asked, not the section.
 * null = the place is not before the camera.
 */
function look(c: THREE.PerspectiveCamera, deg: number) {
  // (the sheet as the scene has it)
  standSheet(deg, c.position.toArray())
  aimSight(c)
  const { deep } = stand, over = glowU.uGlowOver.value, sheet = sheetMatrix.clone(), sight = sheetU.uSight.value.toArray()
  const eye = new THREE.Vector3().setFromMatrixPosition(sheetCamera(c).matrixWorld)
  // on the screen, in half heights of the picture
  const on = (p: THREE.Vector3) => { const w = p.clone().applyMatrix4(c.matrixWorldInverse).z; const v = p.clone().project(c); return w < -0.1 ? new THREE.Vector2(v.x * c.aspect, v.y) : null }
  const at = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
  const way = (x: number, p: THREE.Vector3): number | null => {
    const a = on(at(x - 0.05, NOTE_HIT_Y, LINE_Z)), b = on(at(x + 0.05, NOTE_HIT_Y, LINE_Z)), q = on(p)
    const later = on(at(x, NOTE_HIT_Y + 0.05, LINE_Z).applyMatrix4(sheet))
    if (!a || !b || !q || !later) return null
    const d = b.clone().sub(a).normalize(), side = (v: THREE.Vector2) => d.x * (v.y - a.y) - d.y * (v.x - a.x)
    const depth = -at(x, NOTE_HIT_Y, LINE_Z).applyMatrix4(c.matrixWorldInverse).z
    return (side(q) * Math.sign(side(later)) * depth) / c.projectionMatrix.elements[5]
  }
  return { before: c.position.y < BOARD_Y, deep, over, sheet, eye, sight, way, at, edgeOn: Math.abs(eye.z - LINE_Z) < 0.05 * eye.distanceTo(at(eye.x, NOTE_HIT_Y, LINE_Z)) }
}
const XS = [-KEYBOARD_LAYOUT.totalWidth / 2, -2.6, 0, 3, KEYBOARD_LAYOUT.totalWidth / 2]
/** Runs `ask` for every camera, angle of the notes and place along the keys, and gives the numbers it returns. */
function all(ask: (o: ReturnType<typeof look>, x: number, deg: number) => number | null, only = (_: ReturnType<typeof look>) => true): number[] {
  const out: number[] = []
  for (const c of CAMERAS) for (const deg of ANGLES) {
    const o = look(c, deg)
    if (o.edgeOn || !only(o)) continue
    for (const x of XS) { const v = ask(o, x, deg); if (v !== null) out.push(v) }
  }
  return out
}
const most = (v: number[]) => v.reduce((a, b) => Math.max(a, b), -Infinity), least = (v: number[]) => v.reduce((a, b) => Math.min(a, b), Infinity)
afterEach(() => standSheet(0))

describe('the back end of the keyboard', () => {
  it('stands still: the line is at one place in space for every camera and every angle of the notes', () => {
    expect(most(all(({ sheet, at }, x) => at(x, NOTE_HIT_Y, LINE_Z).applyMatrix4(sheet).distanceTo(at(x, NOTE_HIT_Y, LINE_Z))))).toBeLessThan(1e-9)
  })
  it('has the black keys, the board and the felt under the line on the screen for who looks from before the keys, and the board right up to it', () => {
    const highest = (y: number, z: number) => most(all(({ way, at }, x) => way(x, at(x, y, z)), (o) => o.before))
    expect(highest(BOARD_Y, MODEL_BLACK_TOP_Z)).toBeLessThan(0)
    expect(highest(BOARD_Y - FELT.out, FELT.high)).toBeLessThan(0)
    expect(highest(BOARD_Y, LINE_Z)).toBeLessThan(0)
    expect(least(all(({ way, at }, x) => way(x, at(x, BOARD_Y, LINE_Z)), (o) => o.before))).toBeGreaterThan(-1.01 * LINE_CORE)
  })
  it('has the felt low at the foot of the board, far under the tops of the black keys, and to be seen by the player between two of them', () => {
    expect(FELT.high).toBeLessThan(MODEL_BLACK_TOP_Z / 4)
    const { eye, forward, up } = STILL_EYES, c = camera(eye, eye.map((v, k) => v + forward[k]), up, defaultSettings.playerFov)
    const at = (y: number, z: number) => new THREE.Vector3(0, y, z).project(c).y * 540
    expect(at(BOARD_Y, FELT.high) - at(BOARD_Y - FELT.out, 0)).toBeGreaterThan(2.5) // (pixels at 1080p)
    expect(at(BOARD_Y, LINE_Z) - at(BOARD_Y, FELT.high)).toBeGreaterThan(8) // the lacquer over it
  })
  it('cuts the drawn keys behind the board, and so that the released camera sees them end at the line, the high ones too', () => {
    const eye = new THREE.Vector3(...defaultSettings.cameraPos)
    expect(KEYS_CUT.distanceToPoint(eye)).toBeCloseTo(0, 9)
    for (const z of [-0.3, 0, MODEL_BLACK_TOP_Z]) expect(KEYS_CUT.distanceToPoint(new THREE.Vector3(0, BOARD_Y - 0.007, z))).toBeGreaterThan(0)
    for (const z of [0, MODEL_BLACK_TOP_Z]) expect(KEYS_CUT.distanceToPoint(new THREE.Vector3(0, BOARD_Y, z))).toBeGreaterThan(0)
  })
})

describe('with no glow over it, the back end of the keyboard', () => {
  it('shows nothing of a white key past the felt, from straight above or from anywhere else', () => {
    let seen = 0
    for (const { position: { y, z } } of CAMERAS) {
      // (from farther behind, a piece of its own closes the keyboard: KeysBack.tsx)
      if (z < 0.5 || y - NOTE_HIT_Y > 0.088 * z) continue
      for (let key = BOARD_Y + 1e-5; KEYS_CUT.distanceToPoint(new THREE.Vector3(0, key, 0)) >= 0; key += 0.001) {
        const at = (h: number) => key + ((y - key) * h) / z, high = (to: number) => (z * (to - key)) / (y - key)
        const board = y < BOARD_Y && high(BOARD_Y) <= LINE_Z
        const felt = at(FELT.high) >= BOARD_Y && at(FELT.high) <= FELT_BACK_Y, back = y > FELT_BACK_Y && high(FELT_BACK_Y) <= FELT.high
        expect(board || felt || back).toBe(true)
        seen++
      }
    }
    expect(seen).toBeGreaterThan(1000)
  })
})

describe('the layer of the notes, on the screen', () => {
  it('has the parts of the picture from above where they were', () => {
    for (const c of [released(), released(9 / 16), camera([0, 0, 5], [0, 0, 0], [0, 1, 0], 32), camera([1, -0.8, 9], [1, -0.8, 0], [0, 1, 0], 40)]) {
      const { deep, over, sheet } = look(c, 0)
      expect([deep, over]).toEqual([1, 1])
      expect(sheet.equals(new THREE.Matrix4())).toBe(true)
      for (const z of Object.values(PARTS)) expect(onSheetZ(z)).toBe(z)
      if (c.position.y > NOTE_HIT_Y) for (const z of Object.values(PARTS)) expect(endOnSheet(z)).toBe(NOTE_HIT_Y) // the released cut, to the bit
    }
  })
  it('has notes that come down at any angle over the line for the released camera: not even upright ones lie on the keys', () => {
    const c = released(), line = new THREE.Vector3(0, NOTE_HIT_Y, LINE_Z).project(c).y
    let last = Infinity
    for (let deg = 0; deg <= 90; deg += 0.5) {
      standSheet(deg, c.position.toArray())
      const over = new THREE.Vector3(0, NOTE_HIT_Y + 2, LINE_Z).applyMatrix4(sheetMatrix).project(c).y - line
      expect(over).toBeGreaterThan(0.01)
      if (deg > 30) expect(over).toBeLessThanOrEqual(last)
      last = over
    }
    expect(stand.deg).toBeCloseTo(84.5, 1)
  })
  it.each(Object.entries(PARTS))('%s end at the line, never under it, for every camera and angle', (_, z) => {
    const ends = all(({ deep, sheet, sight, way, at }, x) => { const h = layerZ(z, deep); return way(x, at(x, endAt(h, sight), h).applyMatrix4(sheet)) })
    expect(ends.length).toBeGreaterThan(5000)
    expect(least(ends)).toBeGreaterThan(-1e-6)
    expect(most(ends)).toBeLessThan(z === NOTE_PLANE_Z ? 0.7 * LINE_CORE : 0.25 * FLASH_CORE + LINE_CORE)
  })
  it('has the flash on the line: away from the picture from above exactly, near it by less than a quarter of its core', () => {
    const off = ({ way, at, deep, sheet }: ReturnType<typeof look>, x: number) => { const v = way(x, at(x, NOTE_HIT_Y, layerZ(PARTS.flash, deep)).applyMatrix4(sheet)); return v === null ? null : Math.abs(v) }
    expect(most(all(off, (o) => o.deep === 0))).toBeLessThan(1e-6)
    expect(most(all(off))).toBeLessThan(0.25 * FLASH_CORE)
  })
  it('cuts what faces the camera and not the sheet at the same place', () => {
    // a round spark over the line reaches toward the camera and under the line with its lower half
    const under = all((o, x, deg) => {
      const c = o.eye.clone().sub(o.at(x, NOTE_HIT_Y, LINE_Z)).normalize(), up = new THREE.Vector3(0, 1, 0).addScaledVector(c, -c.y).normalize()
      const p = o.at(x, NOTE_HIT_Y + 0.03, layerZ(0, o.deep)).addScaledVector(up, -0.05), way = o.way(x, p.clone().applyMatrix4(o.sheet))
      if (way === null || Math.abs(way) < 1e-6) return null
      return way < 0 && !underLine(p.y, p.z, o.sight) ? deg + 1 : 0
    })
    expect(most(under)).toBe(0)
  })
  it('has its glow over the keys from straight above alone: for no move of the player’s head, and it goes over softly', () => {
    for (const { position } of heads) expect(layerFor(position.toArray(), 0)).toEqual({ deg: 0, above: 0, deep: 0 })
    for (const height of [5, 20, 40, 60, 70, 80]) for (const distance of [7, 12, 25]) for (const turned of [true, false]) {
      const way = Array.from({ length: turned ? 721 : 171 }, (_, i) => layerFor(cameraOf({ target: [0, NOTE_HIT_Y, LINE_Z], distance, heading: turned ? i / 2 : 0, height: turned ? height : 5 + i / 2, roll: 0 }).cameraPos, 0).above)
      expect(most(way.slice(1).map((v, i) => 2 * Math.abs(v - way[i])))).toBeLessThan(0.13) // for a degree
    }
    standSheet(0, [0, -4, 4], true)
    expect(glowU.uGlowOver.value).toBe(1) // (over the footage of a hand video there are no materials that could take it)
  })
  it('depends on the eye and the angle alone: the same after any way there', () => {
    const straight = layerFor([0, -4, 3], 20)
    for (const [y, z, deg] of [[0, 12, 0], [-9, 1, 90], [6, 4, 45]]) layerFor([0, y, z], deg)
    expect(layerFor([0, -4, 3], 20)).toEqual(straight)
  })
  it('does not touch the time of a note: at its strike the end is at the line, by less than a quarter of a frame', () => {
    const perSecond = FALL_REFERENCE_DISTANCE / defaultSettings.fallDurationSec
    // (a note moves along the sheet: what its end lies off the line on the screen, it lies off in time)
    const late = all(({ deep, sheet, way, at }, x) => {
      const z = layerZ(NOTE_PLANE_Z, deep), end = way(x, at(x, NOTE_HIT_Y, z).applyMatrix4(sheet)), next = way(x, at(x, NOTE_HIT_Y + 0.01, z).applyMatrix4(sheet))
      return end === null || next === null ? null : Math.abs(end / ((next - end) / 0.01)) / perSecond
    })
    expect(most(late)).toBeLessThan(1 / 60 / 4)
  })
})

describe('the eye over the line', () => {
  it('is counted from the player’s side over the top to behind the notes', () => {
    expect(seenAt(NOTE_HIT_Y - 5, LINE_Z)).toBeCloseTo(0, 9)
    expect(seenAt(NOTE_HIT_Y, LINE_Z + 5)).toBeCloseTo(90, 9)
    expect(seenAt(NOTE_HIT_Y + 5, LINE_Z + 5)).toBeCloseTo(135, 9)
  })
  it('has nothing to say when it looks along the sheet: the cut on the sheet is all there is', () => {
    expect(sightOver(NOTE_HIT_Y + 8, LINE_Z + 0.01, [0, 0, 0])).toEqual([0, 0, 1])
  })
})
