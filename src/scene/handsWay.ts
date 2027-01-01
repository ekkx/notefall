// Where the hands are along the keyboard through the song, for the look that goes with them (headSight.ts).
import { frameAt, numbersAt, ROWS, stayAt, type SongHands } from '../hands/songHands'

/** The middle of the left and of the right hand (mm from the keyboard's middle to the treble), one number for each moment of a head track. */
export type HandsWay = [number[], number[]]

/** The points of a hand (`numbersAt`) between which its middle lies, beside the wrist: the tips of the three long fingers. */
const LONG_TIPS = [8, 12, 16]

/** The hands' way at `n` moments, `fps` a second from `start` on (the clock of the hands). null = there is no hand in the whole song. */
export function handsWay(m: SongHands, { start, fps, n }: { start: number; fps: number; n: number }): HandsWay | null {
  const num = new Float64Array(ROWS)
  const ways = ([0, 1] as const).map((h) =>
    between(
      Array.from({ length: n }, (_, i) => {
        const x = frameAt(m, start + i / fps), stay = stayAt(m, h, x)
        if (!stay) return NaN
        const q = numbersAt(m, h, x, [Math.max(0, stay[0]), Math.min(m.total - 1, stay[1])], num)
        const reach = LONG_TIPS.reduce((s, k) => s + q[3 * k], 0) / LONG_TIPS.length
        return q[0] + ((h ? 1 : -1) * reach) / 2
      }),
    ),
  )
  const [left, right] = [ways[0] ?? ways[1], ways[1] ?? ways[0]]
  return left && right ? [left, right] : null
}

/** While a hand is away it is taken to be on its way from where it was to where it comes back. */
function between(a: number[]): number[] | null {
  const there = a.flatMap((v, i) => (Number.isNaN(v) ? [] : [i]))
  if (!there.length) return null
  let k = 0
  return a.map((v, i) => {
    if (!Number.isNaN(v)) return v
    while (k < there.length && there[k] < i) k++
    const from = there[Math.max(0, k - 1)], to = there[Math.min(k, there.length - 1)]
    return from === to ? a[from] : a[from] + ((a[to] - a[from]) * (i - from)) / (to - from)
  })
}
