import type { Settings } from '../store'

/**
 * How bright the room round the piano is, one for both looks. The dark stage has a lamp of its own on the keys. `roomBrightness` over 0 turns on the light of the room beside it: an
 * even, soft light on everything there, many times as strong as the stage's. The camera answers as a real one does: it closes, so that a white key comes near the top of its range and
 * never over it. All else follows from these two. What gives light itself (a landing note on keys and hands, its glow) is as strong as before and so weighs less beside the room; a white
 * key is only bright and no source of light, so it does not glow (`bloomSource.tsx`). Under 0 the stage's lamp goes down, to nothing at -1: what is left is the notes' own light.
 * At 0 every number here leaves the picture as it is, to the last bit.
 */
export type RoomSettings = Pick<Settings, 'roomBrightness' | 'photoRoomColor' | 'photoRoomLevel' | 'keyboardBrightness' | 'photoContrast' | 'photoShadows' | 'photoHighlights'>

/** Set by eye, in both looks and from above and from the pianist's eyes. */
export const ROOM_TUNE = {
  /** all light on the keys in the bright room, in units of the stage's at its default. The more, the further the camera closes, and the less a lit key stands out: photoreal has only its light to show it */
  most: { standard: 24, photoreal: 14 },
  /** a white key in the full light, as the tone curve gets it: it comes out at about 222 of 255 in both looks, and leaves room for a lit one over it */
  white: 1.4,
  /** how much brighter the room's light makes the room that black keys mirror, against what falls on a white key (more, and the keys' long edges are light lines) */
  mirrored: { standard: 0.2, photoreal: 0.4 },
  /** how much of the closing of the camera the glow of the lights follows (as a power) */
  glow: 0.5,
  /** the room is a room, not a lamp to be told apart from the stage's, from this much of the slider on */
  from: 0.1,
}

/**
 * What the stage's light on a white key is, as the curve gets it (linear light x its exposure), measured: the standard look at `keyboardBrightness` 0.5, photoreal at `photoRoomLevel` 1. `lights`: how
 * much of it the scene's own lights give, which are what grows with the room (the rest is photoreal's lamp over the keys' front).
 */
const STAGE_LIGHT = { standard: { white: 0.189, lights: 1 }, photoreal: { white: 0.235, lights: 0.65 } }

export type Room = {
  /** how much of the stage's lamp is on: 1, less only under 0 of the slider */
  stage: number
  /** all light on a white key, the stage's and the room's, in units of the stage's at its default: for whatever has to know how bright the keys are */
  onKeys: number
  /** the room's part of it */
  lit: number
  /** the room's light from the scene's lights: they are 1 + this */
  added: number
  /** its share of all light on the keys */
  share: number
  /** what black keys mirror of it all, against the stage alone */
  mirrored: number
  /** what the camera lets through: 1 = as on the dark stage */
  exposure: number
  /** the color of the room's light (linear, its brightness taken out) */
  tint: [number, number, number]
  /** how bright a white key is shown (linear, its brightest channel) */
  white: number
  /** how far the slider is over 0, and how bright a white key is shown at its end */
  on: number
  whiteAtEnd: number
  /** the glow of the lights against that on the dark stage */
  glow: number
  /** 0..1: how far a surface that is only bright is kept out of the glow */
  noGlow: number
}

const DARK: Room = { stage: 1, onKeys: 1, lit: 0, added: 0, share: 0, mirrored: 1, exposure: 1, tint: [1, 1, 1], white: 0, on: 0, whiteAtEnd: 0, glow: 1, noGlow: 0 }
export const room: Room = { ...DARK }

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/** The tone curve on one channel (the ACES fit three uses; `v` = light x exposure / 0.6). */
export const curve = (v: number): number => clamp01((v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081))

/** What the color grading of photoreal makes of a gray before the curve (`GRADE_GLSL` in cameraLook.ts; `v` as in `curve`, mid-gray lies at 0.375 there). */
function graded(v: number, s: RoomSettings): number {
  const x = Math.max(v, 1e-6) / 0.375, y = x ** s.photoContrast, high = 1 / (1 + Math.exp(-0.9 * (Math.log2(y) - 1)))
  return 0.375 * y * 2 ** (1.5 * (s.photoShadows * (1 - high) + s.photoHighlights * high))
}

/** The blue of the dark stage (`photoRoomColor` as it is at first), and a room's own light, a trace warmer than white. */
const STAGE_BLUE = '#8aaaff', ROOM_WHITE = '#fff8ee'
const channels = (hex: string): [number, number, number] | null => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex), n = m && parseInt(m[1], 16)
  return n === null ? null : [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
/**
 * The color of the room's light: that of the one row there is for the light, once the user has chosen one. The blue it has at first is the dark's and not a room's: with it the bright room is white, and
 * a color goes over to the user's own within a small step from it.
 */
export function roomTint(hex: string): [number, number, number] {
  const white = channels(ROOM_WHITE)!, blue = channels(STAGE_BLUE)!, own = channels(hex) ?? blue
  const chosen = clamp01(Math.hypot(...own.map((v, i) => v - blue[i])) / 40), lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
  const c = own.map((v, i) => lin(white[i] + (v - white[i]) * chosen)), y = Math.max(0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], 0.05)
  return [c[0] / y, c[1] / y, c[2] / y]
}

/** The room as the settings say, a pure function of them. */
export function roomOf(s: RoomSettings, real: boolean): Room {
  const on = clamp01(s.roomBrightness), down = 1 - clamp01(-s.roomBrightness), stage = down * (real ? Math.max(0, s.photoRoomLevel) : 1)
  if (on === 0) return { ...DARK, stage: down, onKeys: stage }
  const look = real ? 'photoreal' : 'standard'
  // (the standard look's brightness is how much the keys give back, photoreal's how strong the stage's lamp is)
  const keys = real ? 1 : Math.max(0, s.keyboardBrightness) / 0.5
  const per = STAGE_LIGHT[look].white * Math.max(keys, 0.05), most = ROOM_TUNE.most[look]
  const lit = most ** on - 1, added = lit / STAGE_LIGHT[look].lights, light = stage + lit
  // the camera is set for a white sheet in the full light; on the way there it closes evenly
  const atEnd = per * (stage + most - 1), exposure = Math.min(1, ROOM_TUNE.white / atEnd) ** on
  const tint = real ? roomTint(s.photoRoomColor) : roomTint(STAGE_BLUE), shown = (v: number) => curve(real ? graded(v * Math.max(...tint), s) : v * Math.max(...tint))
  return {
    stage: 1,
    onKeys: light,
    lit,
    added,
    share: lit / light,
    mirrored: 1 + added * ROOM_TUNE.mirrored[look],
    exposure,
    tint,
    white: shown(per * light * exposure),
    on,
    whiteAtEnd: shown(Math.min(atEnd, ROOM_TUNE.white)),
    glow: exposure ** ROOM_TUNE.glow,
    noGlow: clamp01(on / ROOM_TUNE.from),
  }
}

/** Once a frame, before all that asks for it. */
export function updateRoom(s: RoomSettings, real: boolean): Room {
  return Object.assign(room, roomOf(s, real))
}
/** What the tone curve gets from a white key this frame in the photoreal look. */
export const whiteKeyLight = (): number => Math.max(0.02, STAGE_LIGHT.photoreal.white * room.onKeys * room.exposure)
