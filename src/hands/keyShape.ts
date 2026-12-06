// Where the black keys stand, for the hand runtime: read from the shared layout, so it is what is drawn (the model keys'
// black keys sit off-centre in their gaps, see ../keyboard/modelLayout.ts).
import { KEYBOARD_LAYOUT, WHITE_KEY_WIDTH } from '../keyboard/layout'
import { MODEL_BLACK_FRONT_Y, MODEL_BLACK_TOP_Z } from '../keyboard/modelLayout'
import type { KeyLayout } from './runtime/hands'

const SLOT: Record<number, number> = { 1: 0, 3: 1, 6: 2, 8: 3, 10: 4 }

/** Offset of each black key's centre (C#, D#, F#, G#, A#, averaged over the octaves) from the middle of the gap between its
 *  white neighbours, the black keys' width, the height of their tops above the white tops and the distance of their front edge from the white keys' front
 *  edge, all in white-key pitches. */
export function drawnKeyLayout(): KeyLayout {
  const sum = [0, 0, 0, 0, 0]
  const n = [0, 0, 0, 0, 0]
  let width = 0
  let count = 0
  const keys = KEYBOARD_LAYOUT.keys
  keys.forEach((k, i) => {
    if (!k.isBlack) return
    const slot = SLOT[k.midi % 12]
    sum[slot] += (k.x - (keys[i - 1].x + keys[i + 1].x) / 2) / WHITE_KEY_WIDTH
    n[slot]++
    width += k.width / WHITE_KEY_WIDTH
    count++
  })
  return { blackOffset: sum.map((v, i) => v / n[i]) as KeyLayout['blackOffset'], blackWidth: width / count, blackHeight: MODEL_BLACK_TOP_Z / WHITE_KEY_WIDTH, blackFront: MODEL_BLACK_FRONT_Y / WHITE_KEY_WIDTH }
}
