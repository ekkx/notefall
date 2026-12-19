/**
 * The step decision of `PreviewRatioController` (PreviewRatioController.tsx `tick`), as a pure function so it can be tested without React / R3F.
 * It is the same arithmetic as the controller's inline code (checked by ratioStep.test.ts against the rules in that file's doc comment):
 *  - frame time too slow (ema > target x 1.12, at least `DWELL_DOWN_MS` since the last change): jump straight to the highest step whose predicted time
 *    (ema x (1 - share + share x (r / cur)^2)) is within target x 0.95, else the lowest step; the ratio left is banned for a while
 *    (`BAN_MS`, doubling per failure up to `BAN_MAX_MS`);
 *  - frame time at the target (ema <= target x 1.06) for `DWELL_UP_MS`: probe one step up unless that step is banned.
 * Differences from the controller on purpose (to adopt when wiring): `targetMs` is a parameter (derive it from the display's refresh, review item 8:
 * `1000 / min(refreshHz, 60)`), and `steps` may contain ratios below 1 (review item 2).
 *
 * Extraction needed in PreviewRatioController.tsx (not done, the file is being edited elsewhere): replace the block between
 * `const steps = ...` and `if (next !== cur)` by `const d = decideRatio({...}); next = d.next; if (d.ban) s.ban.set(d.ban.ratio, d.ban.until), s.fails.set(d.ban.ratio, d.ban.fails)`.
 */
export const TARGET_MS = 1000 / 60
/** The part of a frame's time that follows the filmed layer's pixel count (the rest is drawn at the full ratio). */
export const FILMED_SHARE = 0.7
export const DWELL_DOWN_MS = 800
export const DWELL_UP_MS = 5000
export const BAN_MS = 15000
export const BAN_MAX_MS = 120000

export type RatioInput = {
  now: number
  /** the ratio now */
  cur: number
  /** the highest ratio allowed */
  dprCap: number
  /** all ratios, high to low */
  allSteps: readonly number[]
  /** smoothed frame time at `cur`, ms */
  ema: number
  /** ms since the ratio last changed */
  since: number
  /** the filmed layer is on (only 70 % of the cost follows the ratio) */
  filmed: boolean
  /** ratio -> time until which stepping UP to it is not tried */
  ban: ReadonlyMap<number, number>
  /** ratio -> how often leaving it was a failure */
  fails: ReadonlyMap<number, number>
  targetMs?: number
}

export type RatioDecision = { next: number; ban?: { ratio: number; until: number; fails: number } }

export function decideRatio(i: RatioInput): RatioDecision {
  const target = i.targetMs ?? TARGET_MS
  const steps = i.allSteps.filter((r) => r <= i.dprCap + 1e-6)
  if (steps.length === 0) return { next: i.cur }
  const share = i.filmed ? FILMED_SHARE : 1
  const predict = (r: number) => i.ema * (1 - share + share * (r / i.cur) ** 2)
  let next = i.cur
  let ban: RatioDecision['ban']
  if (i.ema > target * 1.12 && i.since > DWELL_DOWN_MS) {
    next = steps[steps.length - 1]
    for (const r of steps) {
      if (r < i.cur + 1e-6 && predict(r) <= target * 0.95) {
        next = r
        break
      }
    }
    if (next < i.cur) {
      const f = (i.fails.get(i.cur) ?? 0) + 1
      ban = { ratio: i.cur, until: i.now + Math.min(BAN_MAX_MS, BAN_MS * 2 ** (f - 1)), fails: f }
    }
  } else if (i.since > DWELL_UP_MS) {
    const up = [...steps].reverse().find((r) => r > i.cur + 1e-6)
    if (up !== undefined && i.ema <= target * 1.06 && (i.ban.get(up) ?? 0) < i.now) next = up
  }
  return { next, ban }
}
