import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { defaultSettings, useStore } from '../store'
import { beginHold, beginMove, beginZoom, cameraIsUsual, cameraKind, chooseView, editedCamera, endMove, goTo, holdBy, moveBy, pressZoom, shiftBy, stepBy, stopGlide, toUsual, usualZoom, zoomBy, zoomed, zoomTo } from './cameraMove'
import { applyFraming } from './framing'
import { LINE_Z } from './footLine'
import { NOTE_HIT_Y } from '../keyboard/layout'
import { cameraMoving } from './cameraMoving'
import { PLAYER_FOV, playerEyes } from './playerView'
import { setHandsEnabled } from '../hands/setHandsEnabled'

vi.mock('../audio/engine', () => ({ audioEngine: { currentSongTime: () => 0 } }))

const s = () => useStore.getState()
/** The hand turns the piano by so many degrees. */
const turnBy = (right: number, up: number) => holdBy(right / 0.45, up / 0.45, 700)
let frames: FrameRequestCallback[] = []
let clock = 0
/** Lets the glide run on for `ms`. */
const run = (ms: number) => {
  for (const until = clock + ms; clock < until && frames.length; ) {
    clock += 16
    const now = frames
    frames = []
    now.forEach((f) => f(clock))
  }
}

beforeEach(() => {
  frames = []
  clock = 1000
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f))
  vi.stubGlobal('cancelAnimationFrame', () => (frames = []))
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  useStore.setState({ settings: { ...defaultSettings }, editHistory: [], editFuture: [], editingKeyframeTime: null } as never)
})
afterEach(() => {
  stopGlide()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('moving the camera', () => {
  it('one drag is one undo entry, and undo gives the camera back', () => {
    const before = s().settings
    beginMove()
    expect(cameraMoving()).toBe(true)
    for (let i = 0; i < 30; i++) turnBy(2.7, -1.75)
    endMove(true)
    expect(cameraMoving()).toBe(false)
    expect(editedCamera().orbit.heading).toBeCloseTo(-81, 6)
    expect(s().settings.cameraPos).not.toEqual(before.cameraPos)
    s().undoEdit()
    for (const k of ['cameraPos', 'cameraLookAt', 'cameraUp', 'cameraFov', 'cameraFraming', 'cameraView'] as const) expect(s().settings[k]).toEqual(before[k])
    s().undoEdit() // nothing of the drag is left behind
    expect(s().settings.cameraPos).toEqual(before.cameraPos)
    s().redoEdit()
    expect(editedCamera().orbit.heading).toBeCloseTo(-81, 6)
  })

  it('a press that moves nothing leaves no entry', () => {
    beginMove()
    endMove(true)
    beginMove()
    turnBy(4.5, -35)
    endMove()
    s().undoEdit()
    expect(s().settings.cameraPos).toEqual(defaultSettings.cameraPos)
  })

  it('a release almost straight above settles there, in the same entry', () => {
    beginMove()
    turnBy(-2, -3)
    endMove(true)
    run(400)
    expect(editedCamera().orbit).toMatchObject({ height: 90, heading: 0 })
    expect(cameraMoving()).toBe(false)
    s().undoEdit()
    expect(s().settings.cameraUp).toEqual(defaultSettings.cameraUp)
  })

  /** Turned to the side, lower and nearer. */
  const lookAcross = () => {
    beginMove()
    turnBy(-40.5, -35)
    moveBy(0.7)
    endMove()
    return s().settings
  }

  it('the way back to the usual camera is soft and one entry, and a hand can stop it', () => {
    const was = lookAcross(), n = s().editHistory.length
    expect(cameraIsUsual()).toBe(false)
    toUsual()
    run(200)
    const half = editedCamera().orbit
    expect(half.heading).toBeGreaterThan(1)
    expect(half.heading).toBeLessThan(40)
    beginHold() // the hand takes over where it is
    holdBy(30, 0, 700)
    expect(editedCamera().orbit.heading).toBeCloseTo(half.heading - 13.5, 6)
    endMove()
    s().undoEdit()
    s().undoEdit()
    expect(s().settings).toEqual(was)
    toUsual()
    run(2000)
    expect(cameraIsUsual()).toBe(true)
    for (const k of ['cameraPos', 'cameraLookAt', 'cameraUp', 'cameraFov', 'cameraFraming', 'cameraShiftX', 'cameraShiftY'] as const) expect(s().settings[k]).toEqual(defaultSettings[k])
    expect(s().editHistory).toHaveLength(n + 1)
    toUsual()
    expect([s().editHistory.length, cameraMoving()]).toEqual([n + 1, false])
  })

  it('nothing the camera does moves the notes: they come down as the user has set it, from everywhere', () => {
    s().addKeyframe(1)
    s().selectKeyframe(null)
    s().updateSettings({ notesAngle: 40 })
    const angles = () => [s().settings.notesAngle, s().settings.settingsKeyframes[0].settings.notesAngle]
    const ways = [() => goTo('player'), toUsual, () => goTo('free'), lookAcross, toUsual, () => goTo('player'), () => (beginMove(), turnBy(90, 0), endMove()), () => chooseView('player'), () => chooseView('above'), toUsual]
    for (const way of ways) {
      way()
      while (frames.length) {
        run(100)
        expect(angles()).toEqual([40, 0])
      }
    }
    expect(cameraIsUsual()).toBe(true)
    goTo('player')
    run(2000)
    s().resetSettings()
    expect([s().settings.cameraView, ...angles()]).toEqual(['above', 0, 0])
  })

  it('takes the camera off the head where it is', () => {
    chooseView('player')
    const { eye, forward, up } = playerEyes()
    beginMove()
    const { cameraPos: p, cameraLookAt: l, cameraUp: u, cameraView } = s().settings
    expect(cameraView).toBe('above')
    const [now, head] = [new THREE.PerspectiveCamera(), new THREE.PerspectiveCamera()]
    now.position.set(...p)
    now.up.set(...u)
    now.lookAt(...l)
    head.position.set(...eye)
    head.up.set(...up)
    head.lookAt(eye[0] + forward[0], eye[1] + forward[1], eye[2] + forward[2])
    expect(now.position.distanceTo(head.position)).toBeLessThan(1e-9)
    expect(now.quaternion.angleTo(head.quaternion)).toBeLessThan(1e-6)
    turnBy(135, 0)
    endMove()
    expect(Math.abs(editedCamera().orbit.roll)).toBeLessThan(2)
    s().undoEdit()
    expect(s().settings.cameraView).toBe('player')
  })

  it('goes to the head and back, each way in one entry', () => {
    goTo('player')
    run(2000)
    // (the camera of the settings is the one from before)
    expect(s().settings).toMatchObject({ cameraView: 'player', cameraPos: defaultSettings.cameraPos })
    expect(cameraKind()).toBe('player')
    s().undoEdit()
    expect(s().settings).toEqual(defaultSettings)
    s().redoEdit()
    goTo('free')
    run(2000)
    expect(s().settings).toMatchObject({ cameraView: 'above', cameraPos: defaultSettings.cameraPos })
    s().undoEdit()
    expect(s().settings.cameraView).toBe('player')
  })

  it('finds the free camera where it was left, and the player’s look and lens as they were set', () => {
    const { cameraPos, cameraLookAt, cameraUp, cameraShiftY } = lookAcross()
    goTo('player')
    run(2000)
    beginHold()
    holdBy(-90, 0, 700)
    endMove()
    run(2000)
    const { playerYaw } = s().settings
    expect(playerYaw).toBeGreaterThan(5)
    goTo('free')
    run(2000)
    expect(s().settings).toMatchObject({ cameraView: 'above', cameraPos, cameraLookAt, cameraUp, cameraShiftY })
    goTo('player')
    run(2000)
    expect(s().settings).toMatchObject({ cameraView: 'player', cameraPos, playerYaw })
  })

  it('turned back on the way it still finds the free camera where it was left', () => {
    const was = lookAcross(), n = s().editHistory.length
    goTo('player')
    run(250)
    expect([cameraKind(), s().settings.cameraView]).toEqual(['player', 'above'])
    goTo('free')
    run(2000)
    expect(s().settings).toEqual(was)
    expect(s().editHistory).toHaveLength(n + 1)
    expect(cameraMoving()).toBe(false)
  })

  it('a hand on the way to the head turns the look, and the camera still gets there; on the way back it stops the camera', () => {
    const n = s().editHistory.length
    goTo('player')
    run(200)
    beginHold()
    holdBy(-60, 0, 700)
    endMove()
    run(2000)
    expect([s().settings.cameraView, s().editHistory.length, cameraMoving()]).toEqual(['player', n + 1, false])
    expect(s().settings.playerYaw).toBeGreaterThan(3)
    goTo('free')
    run(200)
    beginHold()
    const at = s().settings.cameraPos
    run(2000)
    expect(s().settings.cameraPos).toEqual(at)
    expect(cameraMoving()).toBe(true)
    endMove()
    expect(cameraMoving()).toBe(false)
  })

  it('picking the player’s view turns the hands on in the same entry, however it is picked, and nothing else does', () => {
    const has = () => [s().settings.cameraView, s().settings.handsEnabled, s().settings.keyGlowEnabled]
    const was = has()
    for (const pick of [() => chooseView('player'), () => (goTo('player'), run(2000))]) {
      pick()
      expect(has()).toEqual(['player', true, false])
      expect(s().editHistory).toHaveLength(1)
      s().undoEdit()
      expect(has()).toEqual(was)
    }
    chooseView('player')
    // (whoever switches them off keeps them off, until the view is picked again)
    setHandsEnabled(false)
    goTo('player')
    run(2000)
    expect(has()).toEqual(['player', false, true])
    chooseView('above')
    expect(s().settings.handsEnabled).toBe(false)
    goTo('player')
    run(2000)
    chooseView('above')
    expect(has()).toEqual(['above', true, false])
  })

  it('a zoom in the player’s view opens and closes the lens, in one entry, and leaves the camera on the head', () => {
    chooseView('player')
    const before = s().settings, n = s().editHistory.length
    beginZoom()
    for (let i = 0; i < 10; i++) zoomBy(1.02)
    turnBy(50, 50) // (the finger that stays on)
    endMove()
    const { playerFov, ...rest } = s().settings, { playerFov: was, ...kept } = before
    expect(rest).toEqual(kept)
    // (what is seen gets smaller by as much as asked for)
    expect(Math.tan((playerFov * Math.PI) / 360) / Math.tan((was * Math.PI) / 360)).toBeCloseTo(1.02 ** 10, 9)
    expect([s().editHistory.length, cameraMoving()]).toEqual([n + 1, false])
    s().undoEdit()
    expect(s().settings.playerFov).toBe(was)
    // it stops at its ends, and what they cut off is not saved up
    beginZoom()
    for (let i = 0; i < 50; i++) zoomBy(1.2)
    expect(s().settings.playerFov).toBe(PLAYER_FOV.max)
    zoomBy(0.9)
    expect(s().settings.playerFov).toBeLessThan(PLAYER_FOV.max - 3)
    endMove()
  })

  it('a zoom anywhere else moves the camera nearer and farther, as it did', () => {
    for (const begin of [beginMove, beginZoom]) {
      begin()
      begin === beginMove ? moveBy(0.8) : zoomBy(0.8)
      endMove()
      expect(editedCamera().orbit.distance).toBeCloseTo(9.6, 9)
      expect(s().settings.playerFov).toBe(defaultSettings.playerFov)
      s().undoEdit()
    }
  })

  it('the slider goes from end to end: the lens in the player’s view, the distance elsewhere', () => {
    for (const view of ['above', 'player'] as const) {
      chooseView(view)
      const ends = [0, 1].map((share) => {
        beginZoom()
        zoomTo(share)
        endMove()
        expect(zoomed()).toBeCloseTo(share, 9)
        return view === 'player' ? s().settings.playerFov : editedCamera().orbit.distance
      })
      expect(ends).toEqual((view === 'player' ? [PLAYER_FOV.max, PLAYER_FOV.min] : [30, 3]).map((v) => expect.closeTo(v, 9)))
      expect(s().settings.cameraView).toBe(view)
    }
  })

  it('a drag after a zoom takes the camera off the head with the lens as it is; back on the head the lens is still the user’s', () => {
    chooseView('player')
    beginZoom()
    zoomTo(0)
    beginMove()
    turnBy(45, 0)
    endMove()
    expect([s().settings.cameraView, s().settings.cameraFov]).toEqual(['above', PLAYER_FOV.max])
    goTo('player')
    run(2000)
    expect([s().settings.playerFov, cameraKind()]).toEqual([PLAYER_FOV.max, 'player'])
  })

  it('a zoom writes the lens into the selected keyframe only, and Reset gives it back', () => {
    chooseView('player')
    s().addKeyframe(2)
    beginZoom()
    zoomTo(1)
    endMove()
    const lens = () => [s().settings.playerFov, s().settings.settingsKeyframes[0].settings.playerFov]
    expect(lens()).toEqual([defaultSettings.playerFov, PLAYER_FOV.min])
    s().resetSettings()
    expect(lens()).toEqual([defaultSettings.playerFov, defaultSettings.playerFov])
    s().selectKeyframe(null)
    s().updateSettings({ playerFov: 50 })
    s().resetSettings()
    expect(s().settings.playerFov).toBe(defaultSettings.playerFov)
  })

  it('writes into the selected keyframe only', () => {
    s().addKeyframe(2)
    s().selectKeyframe(2)
    beginMove()
    turnBy(45, -35)
    endMove()
    expect(s().settings.cameraPos).toEqual(defaultSettings.cameraPos)
    expect(s().settings.settingsKeyframes[0].settings.cameraUp).not.toEqual(defaultSettings.cameraUp)
  })

  /** Where the hit line is in the picture that the scene draws now (-1..1), at its middle and at `x`. */
  const hitLine = (x = 0, aspect = 16 / 9) => {
    const { settings: set } = s(), camera = new THREE.PerspectiveCamera(set.cameraFov, aspect, 0.1, 200)
    camera.position.set(...set.cameraPos)
    camera.up.set(...set.cameraUp)
    camera.lookAt(...set.cameraLookAt)
    applyFraming(camera, set, set.cameraFraming, [set.cameraShiftX, set.cameraShiftY])
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    return new THREE.Vector3(x, NOTE_HIT_Y, LINE_Z).project(camera)
  }
  /** Of a picture 1080 high. */
  const pixels = (a: THREE.Vector3, b: THREE.Vector3) => Math.hypot((a.x - b.x) * 960, (a.y - b.y) * 540)

  it.each([
    ['from above', () => {}],
    ['from above, after a shift', () => (beginMove(), shiftBy(60, -40, 700), endMove())],
    ['from the side', () => (beginMove(), turnBy(-54, -45.5), endMove())],
    ['with the keyboard set higher', () => s().updateSettings({ keyboardScreenY: 0.6 })],
  ])('a zoom keeps the hit line where it is on the screen, %s', (_, place) => {
    place()
    const before = s().settings, was = hitLine(before.cameraLookAt[0])
    beginZoom()
    for (const at of [0.5, 0.8, 1, 0.3, 0]) {
      zoomTo(at)
      expect(pixels(hitLine(before.cameraLookAt[0]), was)).toBeLessThan(0.01)
    }
    endMove()
    for (const by of [0.7, 0.7, 1.9]) {
      beginZoom()
      zoomBy(by)
      endMove()
      expect(pixels(hitLine(before.cameraLookAt[0]), was)).toBeLessThan(0.01)
    }
  })

  it('a shift moves the picture by as much as the hand, up and down too', () => {
    const was = hitLine()
    beginMove()
    shiftBy(100, 50, 1080)
    endMove()
    const is = hitLine()
    expect([(is.x - was.x) * 960, (was.y - is.y) * 540]).toEqual([expect.closeTo(100, -1), expect.closeTo(50, -1)])
  })

  it('the zoom catches where it usually is, and leaves nothing behind there', () => {
    for (const view of ['above', 'player'] as const) {
      chooseView(view)
      const was = s().settings
      beginZoom()
      zoomTo(0.8)
      expect(cameraIsUsual()).toBe(false)
      zoomTo(usualZoom() + 0.02)
      endMove()
      expect([cameraIsUsual(), zoomed()]).toEqual([true, expect.closeTo(usualZoom(), 9)])
      expect(s().settings.cameraPos.map((v) => expect.closeTo(v, 9))).toEqual(was.cameraPos.map((v) => expect.closeTo(v, 9)))
    }
  })

  it('presses on the ends of the slider add up, in one entry while they overlap', () => {
    const at = zoomed()
    pressZoom(1)
    run(60)
    pressZoom(1)
    run(1000)
    expect(zoomed()).toBeCloseTo(at + 0.3, 6)
    expect([s().editHistory.length, cameraMoving()]).toEqual([1, false])
    pressZoom(-1)
    run(60)
    beginHold() // a hand in between
    endMove()
    pressZoom(-1)
    run(1000)
    expect(zoomed()).toBeLessThan(at + 0.2)
    expect(cameraMoving()).toBe(false)
  })

  it('straight positions draw the camera when it comes near and not when it leaves, and it stands straight when it is let go there', () => {
    beginHold()
    holdBy(-10, 0, 700) // (away from straight the hand is followed at once)
    expect(editedCamera().orbit.heading).toBeCloseTo(4.5, 6)
    for (let i = 0; i < 20; i++) holdBy(-10, -5, 700)
    expect(editedCamera().orbit.heading).toBeCloseTo(90 + (4.5 * 4.5) / 8, 6) // (94.5 by the hand)
    holdBy(4, 0, 700)
    endMove(true)
    run(1000)
    expect(editedCamera().orbit.heading).toBe(90)
    expect(editedCamera().orbit.height).toBeCloseTo(45, 6)
    expect(s().editHistory).toHaveLength(1)
  })

  it('on the head a hand turns the look by as much as the picture goes along, within limits, and in one entry', () => {
    chooseView('player')
    const was = s().settings, n = s().editHistory.length
    beginHold()
    holdBy(-70, 0, 700)
    const deg = (Math.atan((70 * 2 * Math.tan((defaultSettings.playerFov * Math.PI) / 360)) / 700) * 180) / Math.PI
    expect(s().settings.playerYaw).toBeCloseTo(deg, 6)
    for (let i = 0; i < 30; i++) holdBy(-70, 70, 700)
    expect(s().settings.playerYaw).toBeGreaterThan(20)
    expect(s().settings.playerYaw).toBeLessThan(40)
    endMove(true)
    run(1000)
    expect(s().settings).toEqual({ ...was, playerYaw: 20, playerPitch: 12 })
    expect(s().editHistory).toHaveLength(n + 1)
    toUsual()
    run(1000)
    expect(s().settings).toEqual(was)
    s().undoEdit()
    expect(s().settings.playerYaw).toBe(20)
    beginHold()
    stepBy(-1, 0)
    endMove()
    expect([s().settings.playerYaw, s().settings.playerPitch]).toEqual([18, 12])
  })

  it('a look belongs to the selected keyframe', () => {
    chooseView('player')
    s().addKeyframe(2)
    beginHold()
    stepBy(1, 1)
    endMove()
    const looks = [s().settings, s().settings.settingsKeyframes[0].settings].map((v) => [v.playerYaw, v.playerPitch])
    expect(looks).toEqual([[0, 0], [2, 2]])
  })

  it('arrow keys meet the straight positions', () => {
    beginMove()
    turnBy(-7, -40)
    endMove()
    beginHold()
    stepBy(-1, 0)
    expect(editedCamera().orbit.heading).toBeCloseTo(5, 6)
    stepBy(-1, 0)
    expect(editedCamera().orbit.heading).toBeCloseTo(0, 6)
    for (let i = 0; i < 9; i++) stepBy(0, 1)
    endMove()
    expect(editedCamera().orbit.height).toBe(90)
  })
})
