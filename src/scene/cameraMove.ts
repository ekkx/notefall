// Moving the camera by hand, whatever the hand does it with (CameraControls.tsx: the pointer; ui/shell/CameraBar.tsx: buttons, slider, keys). It reads and writes what the
// Inspector edits: the selected keyframe's camera, else the base's. From `begin` to `end` is one undo entry.
import { audioEngine } from '../audio/engine'
import { pauseSong } from '../audio/playback'
import { defaultSettings, useStore, type Settings } from '../store'
import { KEYBOARD_LAYOUT, NOTE_HIT_Y } from '../keyboard/layout'
import { AT_KEYFRAME, keyframeAt, wholeLook, type SettingsKeyframe } from '../midi/settingsKeyframes'
import { setHandsEnabled } from '../hands/setHandsEnabled'
import { clamp } from './cameraLimits'
import { setCameraMoving } from './cameraMoving'
import { letGo, nextStep, pulled, pullFrom, restingGaze, stretched, type Pull } from './cameraPull'
import { asSettings, eyesPlaced, onTheWay, placedOf, type Placed } from './cameraFlight'
import { cameraOf, kept, orbitOf, settled, shift, turned, type Orbit, type Vec3 } from './orbit'
import { LINE_Z } from './footLine'
import { PLAYER_FOV, playerCamera, playerHalfHeight, playerViewOn } from './playerView'
import { getLensWindow, sameWindow } from './framing'

/** The two cameras: the one that the hand takes around the piano, and the one on the player's head, whose look and lens it moves. */
export type Kind = 'free' | 'player'

/** What is edited: the selected keyframe over the base, else the base (the same routing as `updateSettings`). */
export function editedSettings(): Settings {
  const { settings: base, editingKeyframeTime: at } = useStore.getState(), pin = keyframeAt(base.settingsKeyframes, at)
  return pin ? wholeLook(base, pin.settings) : base
}
export const editedCamera = (): Placed => placedOf(editedSettings())
const USUAL: Placed = { orbit: orbitOf(defaultSettings), fov: defaultSettings.cameraFov, framing: 1, moved: [0, 0] }

/** The free camera while it is moved. */
let now: Placed | null = null
/** What a hand changes in the player's view: the lens (`playerFov`) or the look (`playerYaw`, `playerPitch`). The camera stays on the head. */
let worn: 'lens' | 'look' | null = null
/** The distance asked for: the camera takes it up again where the piano is no longer in the way. */
let wanted = 0
/** The hand in a drag of the camera, and of the look. */
let pull: Pull | null = null
let gaze: [number, number] | null = null
/** On its way to one of the two cameras: which, where the zoom's knob is meanwhile, how far the camera is on the head (0..1), and how the free one stood before. */
let flight: { to: Kind; knob: number; onHead: number; stood: Placed } | null = null
export const onHead = (): number => flight?.onHead ?? 0
/** Running glides: of the free camera, and of what a hand changes in the player's view. */
const glides = { free: 0, worn: 0 }

/** The camera that is on in what is edited, or that it is on its way to by hand. Over keyframes that is the camera of the moment, but on a flight to the next one: there it is the one it comes from. */
export const cameraKind = (): Kind => flight?.to ?? (playerViewOn(editedSettings()) ? 'player' : 'free')

const write = (settings: Partial<Settings>) => useStore.getState().updateSettings(settings)
function put(p: Placed, more: Partial<Settings> = {}): void {
  now = p
  write({ ...asSettings(p), ...more })
}

function atTheEyes(): Placed {
  const s = editedSettings()
  return eyesPlaced(playerCamera(s), s.playerFov)
}

/**
 * What a hand writes goes into the keyframe at or before the playhead, else into the base (before the first one). Short of the next keyframe it would be seen only in part,
 * and the picture would go back as the hand lets go: the song stops and goes to the time that is written. Before one that begins with a cut the picture holds, and the song only
 * stops, or it would run into that one under the hand. After the last one it runs on.
 */
function goToWhatIsWritten(): void {
  const { settings, editingKeyframeTime, transport } = useStore.getState(), at = editingKeyframeTime ?? 0
  const next = settings.settingsKeyframes.reduce<SettingsKeyframe | null>((n, k) => (k.time > at + AT_KEYFRAME && !(n && n.time <= k.time) ? k : n), null)
  if (!next) return
  if (transport === 'playing') pauseSong()
  if (!next.cut && Math.abs(audioEngine.currentSongTime() - at) > 1e-6) audioEngine.seek(at)
}

function open(): void {
  goToWhatIsWritten()
  useStore.getState().beginSettingsEdit()
  setCameraMoving(true)
}
function close(): void {
  setCameraMoving(!!(now || worn))
  useStore.getState().endSettingsEdit()
}

export function beginMove(): void {
  if (glides.free) stopGlide()
  if (worn) finishWorn()
  if (now) return
  open()
  now = editedCamera()
  pull = null
  // taken off the head it stands still where the head was
  if (playerViewOn(editedSettings())) put(atTheEyes(), { cameraView: 'above' })
  wanted = now.orbit.distance
}

function beginWorn(what: 'lens' | 'look'): void {
  if (worn) finishWorn()
  open()
  worn = what
  gaze = null
}
/** A move that only brings the picture nearer and farther (`zoomBy`, `zoomTo`): it does not take the camera off the head. */
export function beginZoom(): void {
  if (cameraKind() === 'free') return beginMove()
  if (worn !== 'lens' || glides.worn) beginWorn('lens')
}
/** The hand takes hold of the picture (`holdBy`): the free camera goes around the piano, and stops first where it is on its way; on the head it only turns the look. */
export function beginHold(): void {
  if (cameraKind() === 'free') return beginMove()
  if (worn !== 'look' || glides.worn) beginWorn('look')
}

/** `settle`: a release almost straight above goes on to straight above, one after `holdBy` to any straight position near it. */
export function endMove(settle = false): void {
  if (worn) {
    if (worn === 'look' && !glides.worn) return goGaze(restingGaze(editedGaze()), SETTLE_MS)
    return glides.worn ? undefined : finishWorn()
  }
  if (!now || glides.free) return
  const from = now
  const to = !settle ? from.orbit : pull ? letGo(from.orbit) : settled(from.orbit)
  if (to !== from.orbit && (to.height !== from.orbit.height || to.heading !== from.orbit.heading)) glide(() => ({ ...from, orbit: to }), SETTLE_MS)
  else finish()
}

function finish(): void {
  glides.free = 0
  now = pull = flight = pressedTo = null
  close()
}
function finishWorn(): void {
  if (glides.worn) cancelAnimationFrame(glides.worn)
  glides.worn = 0
  worn = gaze = pressedTo = null
  close()
}

/** The way a leaning picture (the player's head, a camera from before) stands up while it is turned, in pixels of the drag. */
const UPRIGHT_PX = 120
function turnTo(o: Orbit, px: number): void {
  const roll = Math.abs(o.roll) < 0.05 ? 0 : o.roll * Math.exp(-px / UPRIGHT_PX)
  put({ ...now!, orbit: kept({ ...o, roll }, wanted) })
}
const HOLD_DEG = 0.45
/** The picture is held and goes along by so many pixels; `height`: of the picture in them. */
export function holdBy(dx: number, dy: number, height: number): void {
  if (worn === 'look') {
    const [yaw, pitch] = (gaze ??= editedGaze()), perPx = (2 * playerHalfHeight()) / height
    const by = (deg: number, px: number) => (Math.atan(Math.tan((deg * Math.PI) / 180) + px * perPx) * 180) / Math.PI
    gaze = [clamp(by(yaw, -dx), -60, 60), clamp(by(pitch, dy), -60, 60)]
    const [playerYaw, playerPitch] = stretched(gaze)
    return write({ playerYaw, playerPitch })
  }
  if (!now) return
  const p = pulled(pull ?? pullFrom(now.orbit), dx * HOLD_DEG, dy * HOLD_DEG)
  pull = p.pull
  turnTo({ ...now.orbit, heading: p.heading, height: p.height }, Math.hypot(dx, dy))
}

/** An arrow key: to the next whole step that way. */
export function stepBy(right: number, up: number): void {
  if (worn === 'look') {
    const [yaw, pitch] = editedGaze()
    const [playerYaw, playerPitch] = restingGaze([nextStep(yaw, right, GAZE_STEP), nextStep(pitch, up, GAZE_STEP)], 1e-3)
    return write({ playerYaw, playerPitch })
  }
  if (!now) return
  const { heading, height } = now.orbit
  turnTo({ ...now.orbit, heading: turned(nextStep(heading, right, TURN_STEP)), height: Math.max(TURN_STEP, Math.min(90, nextStep(height, up, TURN_STEP))) }, UPRIGHT_PX)
}
const TURN_STEP = 5
const GAZE_STEP = 2

/** The window of `to` on the picture as it lay with `from` (framing.ts): what is moved by hand moves as far as the hand, and no farther. */
function heldStill(from: Placed, to: Placed, [x, y]: Vec3): Placed {
  const { keyboardScreenY } = editedSettings(), cam = (p: Placed) => ({ keyboardScreenY, cameraFov: p.fov, ...cameraOf(p.orbit) })
  const [sx, sy] = sameWindow(cam(from), from.moved, cam(to), to.framing, x, y)
  return { ...to, moved: [clamp(sx, -FARTHEST, FARTHEST), clamp(sy, -FARTHEST, FARTHEST)] }
}
/** No picture is moved farther than this (halves of it). */
const FARTHEST = 3

/** `height`: of the picture in the same pixels. */
export function shiftBy(dx: number, dy: number, height: number): void {
  if (!now) return
  const { orbit: o, fov } = now
  const perPx = (2 * Math.tan((fov * Math.PI) / 360) * o.distance * getLensWindow().scale) / height
  put(heldStill(now, { ...now, orbit: kept(shift(o, dx * perPx, dy * perPx), wanted) }, onTheKeys(o)))
}

const HALF = KEYBOARD_LAYOUT.totalWidth / 2
/** Where the eye rests: the hit line, with the hands before it. */
const onTheKeys = (o: Orbit): Vec3 => [clamp(o.target[0], -HALF, HALF), NOTE_HIT_Y, LINE_Z]

/** Nearer or farther to `distance`, about the hit line: hands and keys grow and shrink where they are on the screen. */
function goNear(distance: number): void {
  const from = now!, on = onTheKeys(from.orbit), at = (k: number) => on.map((v, i) => v + (from.orbit.target[i] - v) * k) as Vec3
  wanted = distance
  let orbit = kept({ ...from.orbit, target: at(distance / from.orbit.distance) }, distance)
  // (where the piano is in the way it goes only so far, and so does what it looks at)
  if (Math.abs(orbit.distance - distance) > 1e-9) orbit = kept({ ...from.orbit, target: at(orbit.distance / from.orbit.distance) }, distance)
  put(heldStill(from, { ...from, orbit }, on))
}

export function moveBy(factor: number): void {
  if (!now) return
  goNear(clamp(now.orbit.distance * factor, 0.5, 50))
  // (what the limits cut off is not saved up)
  wanted = factor < 1 ? Math.min(wanted, now.orbit.distance) : now.orbit.distance
}

const tan = (fov: number) => Math.tan((fov * Math.PI) / 360)
const openLens = (fov: number) => write({ playerFov: clamp(fov, PLAYER_FOV.min, PLAYER_FOV.max) })

/** What is seen gets so many times smaller (over 1) or larger: by the distance, in the player's view by the lens. */
export function zoomBy(factor: number): void {
  if (worn === 'lens') openLens((Math.atan(tan(editedSettings().playerFov) * factor) * 360) / Math.PI)
  else if (!worn) moveBy(factor)
}

/** The ends of the slider (wu): the whole keyboard with room around it, and a hand that fills the picture. In the player's view they are those of the lens. */
const FAR = 30
const NEAR = 3
const share = (kind: Kind, { distance = 1, fov = 1 }: { distance?: number; fov?: number }) =>
  clamp(kind === 'player' ? Math.log(tan(PLAYER_FOV.max) / tan(fov)) / Math.log(tan(PLAYER_FOV.max) / tan(PLAYER_FOV.min)) : Math.log(FAR / distance) / Math.log(FAR / NEAR), 0, 1)
/** Where between them the picture is, 0 (far, or wide) to 1. */
export function zoomed(): number {
  if (flight) return flight.knob
  return share(cameraKind(), { distance: editedCamera().orbit.distance, fov: editedSettings().playerFov })
}
/** Where it usually is. */
export const usualZoom = (kind = cameraKind()): number => share(kind, { distance: USUAL.orbit.distance, fov: defaultSettings.playerFov })
/** So near to it the slider catches. */
const CATCH = 0.025
export function zoomTo(at: number): void {
  const caught = Math.abs(at - usualZoom()) < CATCH
  if (worn === 'lens') return openLens(caught ? defaultSettings.playerFov : (Math.atan(tan(PLAYER_FOV.max) * Math.pow(tan(PLAYER_FOV.min) / tan(PLAYER_FOV.max), at)) * 360) / Math.PI)
  if (now) goNear(caught ? USUAL.orbit.distance : FAR * Math.pow(NEAR / FAR, at))
}

// ---- glides ------------------------------------------------------------------------------------------------------

const FLIGHT_MS = 520
const SETTLE_MS = 200
const STRAIGHT_MS = 260
const ease = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - (2 - 2 * u) ** 3 / 2)
const easeOut = (u: number) => 1 - (1 - u) ** 3
const calm = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** `step(0..1)` over `ms`; the last one is always 1, and `done` follows it. */
function animate(which: keyof typeof glides, ms: number, step: (u: number) => void, done: () => void): void {
  cancelAnimationFrame(glides[which])
  const end = () => {
    glides[which] = 0
    step(1)
    done()
  }
  if (calm()) return end()
  const start = performance.now()
  const tick = (t: number) => {
    const u = clamp((t - start) / ms, 0, 1)
    if (u === 1) return end()
    step(u)
    glides[which] = requestAnimationFrame(tick)
  }
  glides[which] = requestAnimationFrame(tick)
}

/** Goes to `to` (which may move meanwhile, as the head does). */
function glide(to: () => Placed, ms: number, there = () => {}): void {
  const from = now!, { knob, onHead } = flight ?? { knob: 0, onHead: 0 }, kind = flight?.to
  const slow = ms === SETTLE_MS ? easeOut : ease
  animate('free', ms, (u) => {
    const e = slow(u), at = to(), mix = (a: number, b: number) => a + (b - a) * e
    if (flight && kind) Object.assign(flight, { knob: mix(knob, share(kind, { distance: at.orbit.distance, fov: at.fov })), onHead: mix(onHead, kind === 'player' ? 1 : 0) })
    put(u === 1 ? at : onTheWay(from, at, e))
  }, () => {
    there()
    finish()
  })
}

/** Leaves the camera where it is on its way. */
export function stopGlide(): void {
  if (glides.worn) finishWorn()
  if (!glides.free) return
  cancelAnimationFrame(glides.free)
  finish()
}

/** One press of the slider's ends. */
const PRESS = 0.15
let pressedTo: number | null = null
export function pressZoom(by: 1 | -1): void {
  const to = clamp((pressedTo ?? zoomed()) + by * PRESS, 0, 1), kind = cameraKind()
  if (pressedTo === null) beginZoom()
  pressedTo = to
  const from = zoomed()
  animate(kind === 'player' ? 'worn' : 'free', SETTLE_MS, (u) => zoomTo(from + (to - from) * easeOut(u)), () => {
    pressedTo = null
    if (kind === 'player') finishWorn()
    else finish()
  })
}

const editedGaze = (): [number, number] => {
  const { playerYaw, playerPitch } = editedSettings()
  return [playerYaw, playerPitch]
}
function goGaze([yaw, pitch]: readonly [number, number], ms: number, fov?: number): void {
  const [y, p] = editedGaze(), was = editedSettings().playerFov
  if (y === yaw && p === pitch && (fov === undefined || fov === was)) return finishWorn()
  animate('worn', ms, (u) => {
    const e = easeOut(u)
    write({
      playerYaw: u === 1 ? yaw : y + (yaw - y) * e,
      playerPitch: u === 1 ? pitch : p + (pitch - p) * e,
      ...(fov !== undefined && { playerFov: u === 1 ? fov : was * Math.pow(fov / was, e) }),
    })
  }, finishWorn)
}

// ---- the two cameras ---------------------------------------------------------------------------------------------

/** To the other camera: onto the head, or back to where the free one was left. Each keeps what the hand has set. */
export function goTo(kind: Kind): void {
  if (cameraKind() === kind) return
  // (a way that is turned back on itself is one move)
  if (flight) flight = { ...flight, to: kind }
  else {
    stopGlide()
    if (worn) finishWorn()
    if (now) finish()
    const stood = editedCamera(), knob = zoomed()
    beginMove()
    flight = { to: kind, knob, onHead: kind === 'player' ? 0 : 1, stood }
  }
  const { stood } = flight
  if (kind === 'free') return glide(() => stood, FLIGHT_MS)
  glide(atTheEyes, FLIGHT_MS, () => {
    // (the eyes are no camera of the settings: those keep the one from before)
    write(asSettings(stood))
    chooseView('player')
  })
}

/** The user picks a view. The player's own is one of the hands at work, and only they bring a head: they are switched on with it. Whoever switches them off keeps them off. */
export function chooseView(view: Settings['cameraView']): void {
  const s = useStore.getState()
  s.beginSettingsEdit()
  s.updateSettings({ cameraView: view })
  if (view === 'player') setHandsEnabled(true)
  s.endSettingsEdit()
}

/** Does the camera that is on stand as it usually does? */
export function cameraIsUsual(): boolean {
  const near = (x: number, y: number, by: number) => Math.abs(x - y) < by
  if (cameraKind() === 'player') {
    const s = editedSettings()
    return near(s.playerYaw, 0, 0.05) && near(s.playerPitch, 0, 0.05) && near(s.playerFov, defaultSettings.playerFov, 0.2)
  }
  const { orbit: a, ...p } = editedCamera(), b = USUAL.orbit
  return (
    near(turned(a.heading - b.heading), 0, 0.05) && near(a.height, b.height, 0.05) && near(a.roll, b.roll, 0.05) && near(a.distance, b.distance, 0.03) && near(p.fov, USUAL.fov, 0.2) &&
    near(p.framing, 1, 0.01) && a.target.every((v, i) => near(v, b.target[i], 0.004)) && p.moved.every((v) => near(v, 0, 0.004))
  )
}
/** What the hand has changed of the camera that is on goes back to the usual, softly. The other one stays as it is. */
export function toUsual(): void {
  if (flight || cameraIsUsual()) return
  if (cameraKind() === 'player') {
    beginWorn('look')
    return goGaze([0, 0], STRAIGHT_MS, defaultSettings.playerFov)
  }
  beginMove()
  glide(() => USUAL, FLIGHT_MS)
}
