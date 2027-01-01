import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings, useStore } from '../store'
import { useCameraBar } from '../ui/shell/cameraWay'
import { grab } from './CameraControls'
import { chooseView } from './cameraMove'
import { cameraMoving } from './cameraMoving'
import { PLAYER_FOV } from './playerView'

vi.mock('../audio/engine', () => ({ audioEngine: { currentSongTime: () => 0 } }))

const s = () => useStore.getState()
const page = new EventTarget()
/** The canvas, the bar beside it, and a panel over it. */
const element = (name: string) => Object.assign(new EventTarget(), { name, dataset: {}, clientHeight: 700, setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => true })
const canvas = Object.assign(element('canvas'), { contains: (o: unknown) => o === canvas })
const bar = Object.assign(element('bar'), { contains: (o: unknown) => o === canvas || o === bar })
const panel = Object.assign(element('panel'), { contains: (o: unknown) => o === panel })

/** An event as the browser brings it to the window first; says what became of it. */
function send(type: string, props: Record<string, unknown>, target: unknown = canvas): { taken: boolean; prevented: boolean } {
  const e = new Event(type, { cancelable: true, bubbles: true })
  let taken = false
  for (const [k, value] of Object.entries({ target, isTrusted: true, ...props, stopPropagation: () => void (taken = true) })) Object.defineProperty(e, k, { value })
  page.dispatchEvent(e)
  return { taken, prevented: e.defaultPrevented }
}
const wheel = (deltaY: number, key: { ctrlKey?: boolean; metaKey?: boolean } = {}, target?: unknown) => send('wheel', { deltaY, deltaMode: 0, ctrlKey: false, metaKey: false, ...key }, target)
const touch = (type: string, pointerId: number, clientX: number, clientY = 100) => send(type, { pointerId, clientX, clientY, pointerType: 'touch', button: 0, shiftKey: false, altKey: false })

let off = () => {}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  vi.stubGlobal('window', Object.assign(page, { setTimeout, clearTimeout }))
  useStore.setState({ settings: { ...defaultSettings }, editHistory: [], editFuture: [], editingKeyframeTime: null } as never)
})
afterEach(() => {
  vi.runAllTimers()
  off()
  useCameraBar.setState({ open: false })
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const WAYS = [['with the bar shut', false], ['with the bar open', true]] as const
const TURNS = [['a pinch', { ctrlKey: true }, 4, 20], ['Ctrl + wheel', { ctrlKey: true }, 100, 3], ['Cmd + wheel', { metaKey: true }, 100, 3]] as const

describe.each(WAYS)('zooming %s', (_, open) => {
  beforeEach(() => {
    off = grab(canvas as never)
    useCameraBar.setState({ open })
  })
  it.each(TURNS)('%s opens and closes the player’s lens, and moves every other camera', (_, key, dy, times) => {
    for (const [view, sign] of [['player', 1], ['player', -1], ['above', 1], ['above', -1]] as const) {
      chooseView(view)
      const { settings: was, editHistory } = s()
      for (let i = 0; i < times; i++) expect(wheel(sign * dy, key)).toEqual({ taken: true, prevented: true })
      expect(cameraMoving()).toBe(true)
      vi.advanceTimersByTime(300)
      expect(cameraMoving()).toBe(false)
      expect(s().editHistory).toHaveLength(editHistory.length + 1)
      const by = view === 'player' ? s().settings.playerFov - was.playerFov : s().settings.cameraPos[2] - was.cameraPos[2]
      expect(Math.sign(by)).toBe(sign)
      expect(Math.abs(by)).toBeGreaterThan(2)
      expect(s().settings).toEqual({ ...was, ...(view === 'player' ? { playerFov: s().settings.playerFov } : { cameraPos: s().settings.cameraPos, cameraLookAt: s().settings.cameraLookAt, cameraShiftY: s().settings.cameraShiftY }) })
      s().undoEdit()
    }
  })
  it('zooms beside the picture too, where the browser would zoom the page, and leaves panels alone', () => {
    chooseView('player')
    expect(wheel(4, { ctrlKey: true }, bar).prevented).toBe(true)
    expect(s().settings.playerFov).toBeGreaterThan(defaultSettings.playerFov)
    vi.advanceTimersByTime(1000)
    expect(wheel(4, { ctrlKey: true }, panel)).toEqual({ taken: false, prevented: false })
  })
  it('leaves the wheel alone to the song’s time, but not what a trackpad still sends after a zoom', () => {
    expect(wheel(100).taken).toBe(false)
    wheel(100, { metaKey: true })
    for (let i = 0; i < 40; i++) {
      vi.advanceTimersByTime(16)
      expect(wheel(30).taken).toBe(true)
    }
    vi.advanceTimersByTime(150)
    expect(wheel(100).taken).toBe(false)
  })
})

describe('two fingers with the bar open', () => {
  beforeEach(() => {
    off = grab(canvas as never)
    useCameraBar.setState({ open: true })
  })
  const pinch = () => {
    touch('pointerdown', 1, 300)
    touch('pointermove', 1, 306) // (a finger hardly comes down without a move)
    touch('pointerdown', 2, 400)
    for (let x = 400; x <= 500; x += 10) touch('pointermove', 2, x)
    touch('pointerup', 2, 500)
    for (let x = 306; x <= 360; x += 6) touch('pointermove', 1, x)
    touch('pointerup', 1, 360)
  }
  it('close the player’s lens, and the last finger to leave does not take the camera off the head', () => {
    chooseView('player')
    const was = s().settings
    pinch()
    expect(s().settings).toEqual({ ...was, playerFov: s().settings.playerFov })
    expect(s().settings.playerFov).toBeLessThan(was.playerFov - 5)
    expect(s().settings.playerFov).toBeGreaterThan(PLAYER_FOV.min - 1)
    expect(s().editHistory).toHaveLength(2)
  })
  it('bring every other camera nearer', () => {
    pinch()
    expect(Math.hypot(...s().settings.cameraPos)).toBeLessThan(8)
    expect(s().editHistory).toHaveLength(1)
  })
})
