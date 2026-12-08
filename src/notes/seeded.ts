// Repeatable randomness for effects that have to look the same in the preview and the export.

/** Next number in [0, 1) of the stream whose state is `st[i]` (mulberry32). */
export const next = (st: Int32Array, i: number) => {
  const a = (st[i] = (st[i] + 0x6d2b79f5) | 0)
  let t = Math.imul(a ^ (a >>> 15), 1 | a)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/** A seed from two integers. */
export const mix = (a: number, b: number) => {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13) ^ b, 0xc2b2ae35)
  h = Math.imul(h ^ (h >>> 16), 0x27d4eb2f)
  return h ^ (h >>> 15)
}

/** Live notes (no song note id) are told apart by a per-key count from here on. */
export const LIVE_ID = 0x40000000
