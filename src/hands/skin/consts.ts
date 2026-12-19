import { KEYBOARD_LAYOUT } from '../../keyboard/layout'

/** x of the first white key's centre (the keys' own grid starts here) */
export const WK_X0 = KEYBOARD_LAYOUT.keys.filter((k) => !k.isBlack)[0].x
export const f = (n: number) => n.toFixed(4)
/** The skin maps' UV span per mm of the posed model (about 3.7 texels / mm at 2048): from the model's UV area over its posed surface area. */
export const UV_PER_MM = 0.00186
/** Skin constants: the diffuse normal blended toward the geometric one per channel (SSS blur), GGX roughness / F0, the room's ambient level. */
export const REAL = {
  NORMAL_BLUR: [0.85, 0.5, 0.3],
  ROUGH: 0.5, F0: 0.028,
  SHEEN: 0.04,
}

/** Share of a lit key's own irradiance that its top gives back as radiance: key albedo (~0.9) x the sheet's mean form factor over the top (~0.3). */
export const BOUNCE = 0.27
/** Most rays across the sheet's width the hand-shadow march can use (`uSkinRays`: 3 live, more in an export). */
export const SKIN_RAYS_MAX = 9
