/**
 * The step decision of `PreviewRatioController` (`tick` in PreviewRatioController.tsx calls it), a pure function so it can be tested without React / R3F
 * (ratioStep.test.ts, against the rules below):
 *  - frame time too slow (ema > target x 1.12, at least `DWELL_DOWN_MS` since the last change): jump straight to the highest step whose predicted time
 *    (ema x (1 - share + share x (r / cur)^2)) is within target x 0.95, else the lowest step; the ratio left is banned for a while
 *    (`BAN_MS`, doubling per failure up to `BAN_MAX_MS`);
 *  - frame time at the target (ema <= target x 1.06) for `DWELL_UP_MS`: probe one step up unless that step is banned.
 * `targetMs` is the pace the preview really runs at (`previewTargetMs`): a frame time at that pace is on time, not slow. `steps` may contain ratios below 1.
 */
export const TARGET_MS = 1000 / 60
/** The preview's frame interval without `previewHighFps` (`FrameDriver`). */
export const PREVIEW_FRAME_INTERVAL_MS = 1000 / 30
/** The frame time the preview aims at: its own pace, or 60 Hz with `previewHighFps`. */
export const previewTargetMs = (highFps: boolean): number => (highFps ? TARGET_MS : PREVIEW_FRAME_INTERVAL_MS)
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
