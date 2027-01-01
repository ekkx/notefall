// The picture's framing on top of the camera: the keyboard's place on screen (Keyboard Y), the video's shape, and the
// camera follow. All of it is one lens window (zoom + shift of the frustum, `camera.view`), so the camera itself never
// moves: no extra perspective, and the notes stay on their keys.
import * as THREE from 'three'
import { audioEngine } from '../audio/engine'
import { clockEpoch, now } from '../audio/clock'
import { keepAnimating } from './frameDemand'
import { mapSongNotes } from '../hands/songNotes'
import { KEYBOARD_LAYOUT, KEYBOARD_Y, NOTE_HIT_Y, WHITE_KEY_WIDTH } from '../keyboard/layout'
import { buildSpeedMap } from '../midi/speedMap'
import type { ParsedSong } from '../midi/types'
import { defaultSettings, useStore, type Settings } from '../store'
import { useHandVideo } from '../video/handVideo'
import { buildFollowPath, followAt, halfTravelAt, minKeysForAspect, type FollowPath, type KeyFrame } from './cameraFollow'
import { cameraOf, isClassicUp, orbitOf } from './orbit'
import { cameraNdc, keyboardViewShift, type LensWindow, type ViewShiftInput } from './visibleTop'

const DESIGN_ASPECT = 16 / 9
/** Seconds the picture takes to a new framing when the song or a setting changes under it. */
const EASE_SEC = 0.5

const OPEN: LensWindow = { scale: 1, x: 0, y: 0, fall: 1, texture: 1 }
let current: LensWindow = OPEN
type Moved = readonly [number, number]
/** The lens window this frame is drawn with (set by `CameraSync`, before every consumer). */
export const getLensWindow = (): LensWindow => current

// ---- the song's path, remade when anything it depends on changes --------------------------------------------------

const PATH_KEYS = [
  'midiOffsetSec',
  'midiSpeedAutomation',
  'midiTrimStartSec',
  'midiTrimEndSec',
  'transpose',
  'cameraFollowMinKeys',
  'cameraFollowMargin',
  'cameraFollowSmooth',
] as const satisfies readonly (keyof Settings)[]

let path: FollowPath | null = null
let pathInputs: unknown[] = []

let pointerDown = false
if (typeof window !== 'undefined') {
  const read = (e: PointerEvent) => (pointerDown = e.buttons !== 0)
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const)
    window.addEventListener(type, read, true)
}

function followPath(song: ParsedSong, s: Settings, aspect: number, hold: boolean): FollowPath | null {
  const minKeys = Math.max(s.cameraFollowMinKeys, Math.round(minKeysForAspect(aspect)))
  const inputs = [song, minKeys, ...PATH_KEYS.map((k) => s[k])]
  const same = inputs.length === pathInputs.length && inputs.every((v, i) => v === pathInputs[i])
  // A note being dragged must not move the picture under the pointer: the new path waits for the release.
  if (same || (hold && path)) return path
  pathInputs = inputs
  const notes = mapSongNotes(song, {
    speedMap: buildSpeedMap(s.midiSpeedAutomation),
    midiOffsetSec: s.midiOffsetSec,
    trimStartSec: s.midiTrimStartSec,
    trimEndSec: s.midiTrimEndSec ?? song.duration,
    transpose: s.transpose,
  }).map((e) => e.hn)
  path = buildFollowPath(notes, {
    minKeys,
    margin: s.cameraFollowMargin,
    smoothSec: s.cameraFollowSmooth,
  })
  ease.restart = true
  return path
}

// ---- the window ---------------------------------------------------------------------------------------------------

/** The framing with no follow: the camera as set, the 16:9 picture's whole width in any shape. */
function baseWindow(cam: ViewShiftInput, aspect: number): LensWindow {
  const scale = Math.max(1, DESIGN_ASPECT / aspect)
  return { scale, x: 0, y: anchoredY(cam, scale), fall: scale, texture: scale }
}

/** Window centre that leaves the keyboard's front edge at the screen height the unscaled picture has it. */
function anchoredY(cam: ViewShiftInput, scale: number): number {
  const front = cameraNdc(cam, 0, KEYBOARD_Y).y
  return front - scale * (front + 2 * keyboardViewShift(cam))
}

/**
 * The window scale at the song's typical zoom (default camera): sets the speed textures flow at. One value for the whole
 * song, and in coarse steps so an edit that shifts the typical zoom a little doesn't move them.
 */
function textureScale(aspect: number, typical: number): number {
  const width = 2 * Math.abs(defaultSettings.cameraPos[2]) * Math.tan((defaultSettings.cameraFov * Math.PI) / 360) * aspect
  return Math.pow(2, Math.round(Math.log2((2 * typical * WHITE_KEY_WIDTH) / width) * 4) / 4)
}

/**
 * `stretch`: how much of the zoom the notes' length makes up for. 1 = all of it (the same length on screen), 0 = none
 * (they scale with the keys). Measured from the song's typical zoom, so it never changes the fall speed as a whole.
 */
function followWindow(
  cam: ViewShiftInput,
  aspect: number,
  { centre, half }: KeyFrame,
  typical: number,
  stretch: number,
): LensWindow {
  const x = (key: number) =>
    cameraNdc(cam, key * WHITE_KEY_WIDTH - KEYBOARD_LAYOUT.totalWidth / 2, NOTE_HIT_Y).x / aspect
  const l = x(centre - half)
  const r = x(centre + half)
  const scale = Math.max(1e-3, (r - l) / 2)
  return {
    scale,
    x: (l + r) / 2,
    y: anchoredY(cam, scale),
    fall: scale * Math.pow(typical / half, 1 - stretch),
    texture: textureScale(aspect, typical),
  }
}

const smooth = (a: number, b: number, v: number) => {
  const u = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return u * u * (3 - 2 * u)
}
/**
 * The window of a camera that goes around the piano. Seen from the player's side it is the one from above: the keys at the height Keyboard Y says. As the camera
 * turns, the picture from straight above turns as a whole; lower down the shift is gone by the side, and from there on the piano lies in the middle.
 * `framing`: how much of all this there is (`cameraFraming`). `moved` belongs to the picture from there and goes the same way.
 */
function freeWindow(cam: Required<ViewShiftInput>, framing: number, moved: Moved, aspect: number, follow: KeyFrame | null, typical: number, stretch: number): LensWindow {
  const o = orbitOf(cam)
  const front = frontOf(cam)
  const base = baseWindow(front, aspect)
  const c = Math.cos((o.heading * Math.PI) / 180)
  const s = Math.sin((o.heading * Math.PI) / 180)
  let w = base
  const across = follow ? smooth(0.6, 0.9, Math.abs(c)) : 0
  if (follow && across > 0) {
    // the keys run across the picture, from behind the other way round: what is played stays in it as from above
    const f = followWindow(front, aspect, follow, typical, stretch)
    const g = (v: number, u: number) => v * Math.pow(u / v, across)
    w = { scale: g(base.scale, f.scale), x: f.x * across, y: base.y + (f.y - base.y) * across, fall: g(base.fall, f.fall), texture: f.texture }
  }
  w = movedBy(w, moved)
  const above = smooth(60, 90, o.height)
  const low = smooth(0.25, 0.9, c)
  const y = w.y * (low + (c - low) * above)
  const x = w.x * c + (w.y * s * above) / aspect
  return {
    scale: Math.pow(w.scale, framing),
    x: x * framing,
    y: y * framing,
    fall: Math.pow(w.fall, framing),
    texture: Math.pow(w.texture, framing),
  }
}

/** The same camera on the player's side. */
const frontOf = (cam: ViewShiftInput): ViewShiftInput => ({ ...cam, ...cameraOf({ ...orbitOf(cam), heading: 0, roll: 0 }) })
/** The picture moved by so much of its halves, right and up (`cameraShiftX`, `cameraShiftY`). */
const movedBy = (w: LensWindow, [x, y]: Moved): LensWindow => (x || y ? { ...w, x: w.x - x * w.scale, y: w.y - y * w.scale } : w)

let travelPath: FollowPath | null = null
let travelScale = 1
let travelPower = 0
/** `fall` summed over a stretch of the song (seconds; the window's own value times its length when nothing follows). */
export function fallTravel(from: number, to: number): number {
  if (!travelPath) return current.fall * (to - from)
  return travelScale * (halfTravelAt(travelPath, to, travelPower) - halfTravelAt(travelPath, from, travelPower))
}

const ease = {
  from: current,
  start: -Infinity,
  restart: false,
  mode: '',
  epoch: clockEpoch(),
}

/** The song's path if the camera follows it now. */
function followed(aspect: number): FollowPath | null {
  const { settings: s, song, transport } = useStore.getState()
  return s.cameraFollowEnabled && song && useHandVideo.getState().editing === null
    ? followPath(song, s, aspect, transport !== 'playing' && pointerDown)
    : null
}

/** Does this camera have the window of one that goes around the piano? */
const goesAround = (cam: ViewShiftInput, framing: number) => cam.cameraUp !== undefined && (framing !== 1 || !isClassicUp(cam.cameraUp))
/** The window of a camera on the player's side. */
function plainWindow(cam: ViewShiftInput, aspect: number, follow: FollowPath | null): LensWindow {
  return follow ? followWindow(cam, aspect, followAt(follow, audioEngine.currentSongTime()), follow.typical, useStore.getState().settings.cameraFollowNoteStretch) : baseWindow(cam, aspect)
}

/** The shape of the picture last drawn. */
let shape = DESIGN_ASPECT
/**
 * A camera that a hand moves from `from` to `to` brings a window of its own: Keyboard Y is measured on keys that are larger now, and the picture would slide up while one
 * zooms. This is the shift with which it lies as before. Where the follow makes it wider or narrower by itself, (`x`, `y`) in the plane of the keys stays in its place.
 */
export function sameWindow(from: ViewShiftInput, moved: Moved, to: ViewShiftInput, framing: number, x: number, y: number): Moved {
  const follow = followed(shape), [a, b] = [from, to].map((cam) => (goesAround(cam, framing) ? frontOf(cam) : cam))
  const was = movedBy(plainWindow(a, shape, follow), moved), now = plainWindow(b, shape, follow), wider = now.scale / was.scale, at = cameraNdc(b, x, y)
  const shift = (p: number, k: 'x' | 'y') => (now[k] - (p - (p - was[k]) * wider)) / now.scale
  // (no dust: a picture that has not been moved draws what it always did)
  return [shift(at.x / shape, 'x'), shift(at.y, 'y')].map((v) => (Math.abs(v) < 1e-9 ? 0 : v)) as [number, number]
}

/** Works out this frame's window and puts it on the camera. */
export function applyFraming(camera: THREE.PerspectiveCamera, cam: ViewShiftInput, framing = 1, moved: Moved = [0, 0]): void {
  const { settings: s } = useStore.getState()
  const aspect = (shape = camera.aspect)
  const follow = followed(aspect)
  let target = goesAround(cam, framing)
    ? freeWindow(cam as Required<ViewShiftInput>, framing, moved, aspect, follow && followAt(follow, audioEngine.currentSongTime()), follow?.typical ?? 1, s.cameraFollowNoteStretch)
    : movedBy(plainWindow(cam, aspect, follow), moved)

  const t = now()
  const mode = follow ? 'follow' : 'base'
  if (ease.epoch !== clockEpoch()) {
    // An export starts or ends: the first frame is already the right one.
    ease.epoch = clockEpoch()
    ease.start = -Infinity
  } else if (ease.restart || ease.mode !== mode) {
    ease.from = current
    ease.start = t
  }
  ease.restart = false
  ease.mode = mode

  const u = (t - ease.start) / EASE_SEC
  if (u >= 0 && u < 1) {
    keepAnimating()
    const e = u * u * (3 - 2 * u)
    const f = ease.from
    target = {
      scale: f.scale * Math.pow(target.scale / f.scale, e),
      x: f.x + (target.x - f.x) * e,
      y: f.y + (target.y - f.y) * e,
      fall: f.fall * Math.pow(target.fall / f.fall, e),
      texture: target.texture,
    }
  }
  current = target
  travelPath = follow
  if (follow) {
    travelPower = s.cameraFollowNoteStretch
    travelScale = target.fall / Math.pow(followAt(follow, audioEngine.currentSongTime()).half, travelPower)
  }
  setLensWindow(camera, target)
}

/** The picture as the lens gives it, with no window: the player's view (playerView.ts). */
export function openFraming(camera: THREE.PerspectiveCamera): void {
  current = OPEN
  travelPath = null
  // back above is a cut, not a slide from here
  ease.epoch = -1
  if (!camera.view) return
  camera.view = null
  camera.updateProjectionMatrix()
}

/** Puts a window on `camera.view`, which `updateProjectionMatrix` honours, so R3F resizes and the export keep it. */
function setLensWindow(camera: THREE.PerspectiveCamera, w: LensWindow): void {
  const offsetX = (1 + w.x - w.scale) / 2
  const offsetY = (1 - w.y - w.scale) / 2
  const v = camera.view
  if (v && v.offsetX === offsetX && v.offsetY === offsetY && v.width === w.scale) return
  camera.view = {
    enabled: true,
    fullWidth: 1,
    fullHeight: 1,
    offsetX,
    offsetY,
    width: w.scale,
    height: w.scale,
  }
  camera.updateProjectionMatrix()
}
