import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveSettingsAt, type SettingsKeyframe } from '../midi/settingsKeyframes'
import { defaultSettings, useStore, type Settings } from '../store'
import { beginHold, beginMove, beginZoom, cameraKind, chooseView, endMove, goTo, holdBy, stopGlide, toUsual, zoomTo } from './cameraMove'
import { cameraOf, orbitOf, turned, type Orbit } from './orbit'

const engine = vi.hoisted(() => ({ time: 0, currentSongTime: () => engine.time, seek: (t: number) => void (engine.time = t), pause: () => {} }))
vi.mock('../audio/engine', () => ({ audioEngine: engine }))

const s = () => useStore.getState()
const CAMERA = ['cameraPos', 'cameraLookAt', 'cameraUp', 'cameraFov', 'cameraFraming', 'cameraShiftX', 'cameraShiftY', 'playerFov', 'playerYaw', 'playerPitch'] as const
const camera = (c: Partial<Settings>) => CAMERA.map((k) => c[k])
/** What the scene draws at the playhead. */
const shown = () => resolveSettingsAt(s().settings, s().settings.settingsKeyframes, engine.time)
/** As `PinTargetSync` does: the last keyframe at or before the playhead. */
const at = (time: number) => {
  engine.time = time
  s().selectKeyframe(s().settings.settingsKeyframes.reduce<number | null>((last, k) => (k.time <= time ? k.time : last), null))
}
const drag = () => {
  beginMove()
  holdBy(-90, -78, 700)
  endMove()
}

beforeEach(() => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  engine.time = 0
  useStore.setState({ settings: { ...defaultSettings }, editHistory: [], editFuture: [], editingKeyframeTime: null, transport: 'paused' } as never)
  s().addKeyframe(10)
  s().addKeyframe(20)
})
afterEach(() => {
  stopGlide()
  vi.unstubAllGlobals()
})

describe('the camera over keyframes', () => {
  it.each([
    ['between two', 14, 10, 0],
    ['before the first', 4, 0, null],
    ['on one', 10, 10, 0],
    ['after the last', 33, 33, 1],
  ])('%s: a move is written, and stays on the screen as the hand lets go', (_, from, then, into) => {
    at(from)
    const before = s().settings
    drag()
    expect(engine.time).toBe(then)
    const written = into === null ? s().settings : s().settings.settingsKeyframes[into].settings
    expect(written.cameraPos).not.toEqual(defaultSettings.cameraPos)
    expect(camera(shown())).toEqual(camera({ ...s().settings, ...written }))
    const others = s().settings.settingsKeyframes.filter((_, i) => i !== into)
    expect(others).toEqual(before.settingsKeyframes.filter((_, i) => i !== into))
  })

  it('the player’s look and lens too', () => {
    at(14)
    chooseView('player')
    beginHold()
    holdBy(-90, 30, 700)
    endMove()
    beginZoom()
    zoomTo(1)
    endMove()
    const pin = s().settings.settingsKeyframes[0].settings
    expect(engine.time).toBe(10)
    expect(pin.playerYaw).toBeGreaterThan(3)
    expect([shown().playerYaw, shown().playerPitch, shown().playerFov]).toEqual([pin.playerYaw, pin.playerPitch, pin.playerFov])
    expect([s().settings.playerYaw, s().settings.playerFov]).toEqual([0, defaultSettings.playerFov])
  })

  it('a song that plays toward the next keyframe stops for it, after the last it runs on', () => {
    at(14)
    useStore.setState({ transport: 'playing' })
    drag()
    expect([s().transport, engine.time]).toEqual(['paused', 10])
    at(25)
    useStore.setState({ transport: 'playing' })
    drag()
    expect([s().transport, engine.time]).toEqual(['playing', 25])
  })

  it('before a cut the picture holds: what is written is seen where the song is, which only stops', () => {
    s().setKeyframeCut(20, true)
    s().setKeyframeCut(10, true)
    for (const [from, into] of [[14, 0], [4, null]] as const) {
      at(from)
      useStore.setState({ transport: 'playing' })
      drag()
      expect([s().transport, engine.time]).toEqual(['paused', from])
      const written = into === null ? s().settings : s().settings.settingsKeyframes[into].settings
      expect(written.cameraPos).not.toEqual(defaultSettings.cameraPos)
      expect(camera(shown())).toEqual(camera({ ...s().settings, ...written }))
    }
  })

  it('the two cameras are picked for the keyframe, the bar says which is on there, and the hands come with the eyes', () => {
    at(20)
    goTo('player')
    expect(s().settings.settingsKeyframes.map((k) => k.settings.cameraView)).toEqual(['above', 'player'])
    expect([s().settings.cameraView, s().settings.handsEnabled, s().editHistory.length]).toEqual(['above', true, 3])
    const kinds = () => [4, 10, 15, 20, 30].map((t) => (at(t), cameraKind()))
    expect(kinds()).toEqual(['free', 'free', 'free', 'player', 'player'])
    at(20)
    s().addKeyframe(30)
    s().selectKeyframe(30)
    expect(cameraKind()).toBe('player')
    // (taken by the hand, the free camera of a keyframe is that of the keyframe)
    goTo('free')
    drag()
    expect(s().settings.settingsKeyframes.map((k) => k.settings.cameraView)).toEqual(['above', 'player', 'above'])
    expect(s().settings.settingsKeyframes[1].settings.cameraPos).toEqual(defaultSettings.cameraPos)
    chooseView('player')
    chooseView('above')
    expect(s().settings.settingsKeyframes.map((k) => k.settings.cameraView)).toEqual(['above', 'player', 'above'])
  })

  it('a cut belongs to its keyframe through all that is done to it, each change one entry', () => {
    const cuts = () => s().settings.settingsKeyframes.map((k) => [k.time, !!k.cut])
    const n = s().editHistory.length
    s().setKeyframeCut(20, true)
    s().setKeyframeCut(20, true)
    expect([cuts(), s().editHistory.length]).toEqual([[[10, false], [20, true]], n + 1])
    s().addKeyframe(15)
    s().moveKeyframe(20, 22)
    s().shiftKeyframes(1)
    s().selectKeyframe(23)
    s().updateSettings({ noteColor: '#123456' })
    s().resetSettings()
    expect(cuts()).toEqual([[11, false], [16, false], [23, true]])
    s().removeKeyframe(16)
    s().removeKeyframe(11)
    expect(cuts()).toEqual([[23, true]])
    s().setKeyframeCut(23, false)
    expect(s().settings.settingsKeyframes[0]).not.toHaveProperty('cut')
    s().undoEdit()
    expect(cuts()).toEqual([[23, true]])
  })

  it('"back" gives the camera of that keyframe its usual place and leaves the rest', () => {
    at(10)
    drag()
    at(20)
    drag()
    s().updateSettings({ noteColor: '#123456' })
    const before = s().settings
    toUsual()
    const [first, second] = s().settings.settingsKeyframes
    expect(first).toBe(before.settingsKeyframes[0])
    for (const k of ['cameraPos', 'cameraLookAt', 'cameraUp'] as const) second.settings[k]!.forEach((v, i) => expect(v).toBeCloseTo(defaultSettings[k][i], 9))
    const rest = (p: Partial<Settings>) => Object.entries(p).filter(([k]) => !(CAMERA as readonly string[]).includes(k))
    expect(rest(second.settings)).toEqual(rest(before.settingsKeyframes[1].settings))
    expect(s().settings.cameraPos).toBe(before.cameraPos)
  })

  it('goes from above to behind the short way, without a jump, the look and lens with it', () => {
    const pin = (time: number, o: Orbit, playerYaw: number, playerFov: number): SettingsKeyframe => ({ time, settings: { ...cameraOf(o), playerYaw, playerFov } })
    const above: Orbit = { target: [0, 0, 0], distance: 12, heading: -10, height: 90, roll: 0 }
    const behind: Orbit = { target: [0, 0, 0], distance: 8, heading: 170.5, height: 25, roll: 0 }
    const pins = [pin(0, above, -20, 50), pin(10, behind, 20, 80)]
    let last = orbitOf(resolveSettingsAt(defaultSettings, pins, 0) as Settings), way = 0
    for (let i = 1; i <= 200; i++) {
      const r = resolveSettingsAt(defaultSettings, pins, i / 20)
      const o = orbitOf(r)
      const step = turned(o.heading - last.heading)
      expect(Math.abs(step)).toBeLessThan(1)
      expect(Math.abs(o.height - last.height)).toBeLessThan(0.5)
      expect(Math.abs(o.roll)).toBeLessThan(1e-6)
      way += step
      last = o
      expect(r.playerYaw).toBeCloseTo(-20 + 0.2 * i, 9)
      expect(r.playerFov).toBeCloseTo(50 + 0.15 * i, 9)
    }
    expect(way).toBeCloseTo(-179.5, 6)
  })
})
