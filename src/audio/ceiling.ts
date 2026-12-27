// The ceiling over the sum of the master bus: exactly linear up to `CEILING_KNEE`, then a soft
// approach to full scale. It has no memory and no delay.

/** Linear below this (-0.9 dBFS). */
export const CEILING_KNEE = 0.9
/** The curve covers inputs up to this (+12 dBFS); beyond it the output stays at the top. */
export const CEILING_RANGE = 4
/** Odd, so 0 is a point of the curve; the step is a power of two, so the linear points are exact. */
const POINTS = 65537

export function ceiling(x: number): number {
  const a = Math.abs(x)
  if (a <= CEILING_KNEE) return x
  const room = 1 - CEILING_KNEE
  return Math.sign(x) * (CEILING_KNEE + room * Math.tanh((a - CEILING_KNEE) / room))
}

/** `WaveShaperNode` curve for an input scaled by `1 / CEILING_RANGE` (the node clamps beyond ±1). */
export function ceilingCurve(): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(POINTS)
  const mid = (POINTS - 1) / 2
  for (let i = 0; i < POINTS; i++) curve[i] = ceiling(((i - mid) / mid) * CEILING_RANGE)
  return curve
}
