// Calls the module in ./runtime (a built file, see its README): the notes go into its memory, the hands come back in the same place.
import type { Hand } from '../midi/types'

export type SplitModule = { memory: WebAssembly.Memory; input(notes: number): number; split(notes: number): void }
/** In seconds, notes in any order; `hand` only where it is known. */
export type SplitNote = { midi: number; on: number; off: number; hand?: Hand }

/** Numbers per note in the module: midi, on, off, hand (0 left, 1 right, -1 unknown before and none after). */
const ROW = 4

/** The hand of every note: a known one stays; null = more keys at once than a hand can take. */
export function splitNotes(module: SplitModule, notes: readonly SplitNote[]): (Hand | null)[] {
  const at = module.input(notes.length)
  const rows = () => new Float64Array(module.memory.buffer, at, ROW * notes.length)
  const put = rows()
  notes.forEach((n, i) => put.set([n.midi, n.on, n.off, n.hand === 'L' ? 0 : n.hand === 'R' ? 1 : -1], ROW * i))
  module.split(notes.length)
  const got = rows() // anew: the memory may have grown
  return notes.map((_, i) => (['L', 'R'] as const)[got[ROW * i + 3]] ?? null)
}
