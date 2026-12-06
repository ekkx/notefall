// Piano: 88 keys, MIDI 21 (A0) .. 108 (C8)
// Top-down layout viewed straight on, the model keys' (modelLayout.ts): white keys on a uniform grid, black keys at the
// model's own offsets from the middle of their gap, with its width and extent.
//   x = lateral position
//   y = position along the keyboard (front=0, back=WHITE_KEY_LENGTH)
import { MODEL_BLACK_FRONT_Y, MODEL_BLACK_OFFSETS_MM, MODEL_BLACK_WIDTH } from './modelLayout'

export const MIDI_MIN = 21
export const MIDI_MAX = 108
export const KEY_COUNT = MIDI_MAX - MIDI_MIN + 1 // 88

// Proportions follow a real grand piano (mid-spec) at 1mm = 0.01 world units:
//   white key 23.5 × 147.5 mm
// 52 × 0.235 = 12.22 world units total — matches the visible width of the
// default 16:9 viewport (FOV 32, z = 12 → ~12.23) so the keyboard spans
// edge-to-edge with no side gap.
export const WHITE_KEY_WIDTH = 0.235
export const WHITE_KEY_LENGTH = 1.475
// Nominal black-key length (the hand-video detector's key model); the drawn keys' own extent is in KEYBOARD_LAYOUT.
export const BLACK_KEY_LENGTH = 0.95

const BLACK_PITCH_CLASSES = new Set([1, 3, 6, 8, 10])

export function isBlackKey(midi: number): boolean {
  return BLACK_PITCH_CLASSES.has(((midi % 12) + 12) % 12)
}

export type KeyInfo = {
  midi: number
  isBlack: boolean
  whiteIndex: number
  x: number // world-x of key center
  yLocal: number // local-y center within the keyboard group (0 = front edge)
  width: number
  length: number
}

function buildLayout(): { keys: KeyInfo[]; totalWidth: number; whiteCount: number } {
  const keys: KeyInfo[] = []
  let whiteIdx = 0
  const whiteIndices: number[] = new Array(KEY_COUNT).fill(0)
  const isBlackArr: boolean[] = new Array(KEY_COUNT).fill(false)
  for (let i = 0; i < KEY_COUNT; i++) {
    const midi = MIDI_MIN + i
    const black = isBlackKey(midi)
    isBlackArr[i] = black
    if (!black) {
      whiteIndices[i] = whiteIdx
      whiteIdx++
    } else {
      whiteIndices[i] = whiteIdx - 1
    }
  }
  const whiteCount = whiteIdx
  const totalWidth = whiteCount * WHITE_KEY_WIDTH
  const xOffset = -totalWidth / 2 + WHITE_KEY_WIDTH / 2

  for (let i = 0; i < KEY_COUNT; i++) {
    const midi = MIDI_MIN + i
    const black = isBlackArr[i]
    const wi = whiteIndices[i]
    const xWhite = xOffset + wi * WHITE_KEY_WIDTH
    const x = black ? xWhite + WHITE_KEY_WIDTH / 2 + MODEL_BLACK_OFFSETS_MM[midi % 12] * 0.01 : xWhite
    keys.push({
      midi,
      isBlack: black,
      whiteIndex: wi,
      x,
      // Front of keyboard is local-y=0 (visually toward bottom of screen).
      // White key center sits at half-length up from the front.
      // A black key runs from the model's front edge back to just past the
      // white key's back edge (0.01, so no sliver of white shows at the seam).
      yLocal: black ? (WHITE_KEY_LENGTH + 0.01 + MODEL_BLACK_FRONT_Y) / 2 : WHITE_KEY_LENGTH / 2,
      width: black ? MODEL_BLACK_WIDTH : WHITE_KEY_WIDTH,
      length: black ? WHITE_KEY_LENGTH + 0.01 - MODEL_BLACK_FRONT_Y : WHITE_KEY_LENGTH,
    })
  }
  return { keys, totalWidth, whiteCount }
}

export const KEYBOARD_LAYOUT = buildLayout()

export function keyForMidi(midi: number): KeyInfo | null {
  const idx = midi - MIDI_MIN
  if (idx < 0 || idx >= KEY_COUNT) return null
  return KEYBOARD_LAYOUT.keys[idx]
}

/**
 * Adjacent black keys for a given white key. White keys can have at most
 * two black neighbours (one on each side, at ±1 semitone). Used by the
 * shadow shader: the white surface only needs to project its immediate
 * neighbours, never every black key on the keyboard.
 */
export function adjacentBlackKeys(midi: number): {
  left: KeyInfo | null
  right: KeyInfo | null
} {
  const k = keyForMidi(midi)
  if (!k || k.isBlack) return { left: null, right: null }
  const candidateLeft = keyForMidi(midi - 1)
  const candidateRight = keyForMidi(midi + 1)
  return {
    left: candidateLeft && candidateLeft.isBlack ? candidateLeft : null,
    right: candidateRight && candidateRight.isBlack ? candidateRight : null,
  }
}

// World Y of the keyboard's front (player) edge. Fixed: the on-screen
// keyboard position is a lens shift (`keyboardScreenY`, see
// scene/visibleTop.ts), so the keyboard is always seen from the same angle.
export const KEYBOARD_Y = -2.0

// Notes hit the back edge of the keyboard.
export const NOTE_HIT_Y = KEYBOARD_Y + WHITE_KEY_LENGTH
