import type { Settings } from '../store'

/** The parts of the settings people change: the sections of Customize, and what the timeline edits. */
export type SettingsArea =
  | 'note_style'
  | 'note_color'
  | 'note_texture'
  | 'note_fall'
  | 'note_labels'
  | 'hit_line'
  | 'flash'
  | 'particles'
  | 'note_rays'
  | 'float_lights'
  | 'bloom'
  | 'background'
  | 'shape'
  | 'camera'
  | 'camera_follow'
  | 'view'
  | 'keyboard_look'
  | 'keyboard'
  | 'photoreal'
  | 'floor_reflection'
  | 'key_glow'
  | 'hit_light'
  | 'key_labels'
  | 'hands'
  | 'hand_split'
  | 'hand_video'
  | 'sound'
  | 'reverb'
  | 'clips'
  | 'speed_curve'

/** First match wins. `null`: not counted (transport, mutes, panel sizes, and what has an event of its own). */
const AREAS: [RegExp, SettingsArea | null][] = [
  [/^(volume|playbackRate|midiVolume|midiEnabled|userAudioVolume|followPlayhead|settingsKeyframes)$/, null],
  [/^(timeline|midiSpeedAutomationY)/, null],
  [/^handVideo(Keys|Bend|OctaveKnown)$/, null],
  [/^(midi|userAudio|handVideo)(Offset|Trim)/, 'clips'],
  [/^midiSpeedAutomation$/, 'speed_curve'],
  [/^noteLabel/, 'note_labels'],
  [/^noteRays/, 'note_rays'],
  [/^(noteTexture|noteAnim)/, 'note_texture'],
  [/^(noteColor|trackColors|noteGradient|noteRandom|noteHandColor)/, 'note_color'],
  [/^(notesEnabled|fall|noteOpacity|noteWidthScale|noteMinLength)/, 'note_fall'],
  [/^(note[A-Z2]|edgeEnabled)/, 'note_style'],
  [/^(hitLine|hitBar|keyHitLine)/, 'hit_line'],
  [/^hitLight/, 'hit_light'],
  [/^flash/, 'flash'],
  [/^particle/, 'particles'],
  [/^floatLights/, 'float_lights'],
  [/^bloom/, 'bloom'],
  [/^background/, 'background'],
  [/^videoAspect$/, 'shape'],
  [/^cameraFollow/, 'camera_follow'],
  [/^(camera(Fov|Pos|LookAt|Up|Framing|View|Shift[XY])|player(Fov|Yaw|Pitch)|notesAngle|keysMirror)$/, 'camera'],
  [/^(octaveLinesEnabled|previewHighFps)$/, 'view'],
  [/^keyboardLook$/, 'keyboard_look'],
  [/^(photo|camera)/, 'photoreal'],
  [/^(keyboard|whiteKey|blackKey|roomBrightness)/, 'keyboard'],
  [/^floorReflection/, 'floor_reflection'],
  [/^keyGlow/, 'key_glow'],
  [/^keyLabel/, 'key_labels'],
  [/^handsSource$/, 'hand_split'],
  [/^handVideo/, 'hand_video'],
  [/^hands/, 'hands'],
  [/^reverb/, 'reverb'],
  [/^(masterGain|pedal|softPedal|releaseTime|sampler|eq|velocity|transpose|soundfont)/, 'sound'],
]

/** Undefined: a setting nobody has sorted yet (`areas.test.ts` fails). */
export function areaOf(key: string): SettingsArea | null | undefined {
  return AREAS.find(([pattern]) => pattern.test(key))?.[1]
}

/** What another section's control moves along: the hands the key glow, the shape the camera follow, the floor reflection the keyboard. */
const MOVED_ALONG: readonly SettingsArea[] = ['key_glow', 'camera_follow', 'keyboard']

/** The areas one edit changed. A keyframe that is being edited counts as the settings it holds. */
export function changedAreas(before: Settings, after: Settings): SettingsArea[] {
  const areas = new Set<SettingsArea>()
  const compare = (a: object, b: object) => {
    for (const key of Object.keys(b)) {
      if ((a as Record<string, unknown>)[key] === (b as Record<string, unknown>)[key]) continue
      const area = areaOf(key)
      if (area) areas.add(area)
    }
  }
  compare(before, after)
  const from = before.settingsKeyframes
  const to = after.settingsKeyframes
  if (from !== to && from.length === to.length) to.forEach((k, i) => k.settings !== from[i].settings && compare(from[i].settings, k.settings))
  const own = [...areas].filter((a) => !MOVED_ALONG.includes(a))
  return own.length > 0 ? own : [...areas]
}
