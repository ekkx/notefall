// Shared camera limits: the Inspector's sliders and the hand on the picture
// both clamp against these. Horizontal = the way around the piano (0 = from the
// player's side), vertical = the height over the keys (90 = straight above).

export const CAMERA_LIMITS = {
  distance: { min: 0.5, max: 50 },
  horizontalDeg: { min: -180, max: 180 },
  verticalDeg: { min: 5, max: 90 },
  pivotX: { min: -10, max: 10 },
  pivotY: { min: -10, max: 10 },
  pivotZ: { min: -10, max: 10 },
} as const

export const clamp = (v: number, min: number, max: number) =>
  Math.max(min, Math.min(max, v))
