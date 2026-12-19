import { KEYBOARD_LAYOUT, KEYBOARD_Y, NOTE_HIT_Y } from './layout'
import { MODEL_BLACK_TOP_Z } from './modelLayout'

/**
 * The photoreal look: the mean irradiance the white keys' tops within about six keys of a lit key receive from the lit key's light sheet, black keys' shadows included (exact rays against the black keys' boxes,
 * the sheet sampled on a grid, the sheet's sideways directionality cos^n and Lambert's cosines at both ends). The sheet's radiance times this number is what the key top receives,
 * so moving the sheet (nearer, narrower, higher) and rescaling the radiance by the ratio keeps the lit key's physical brightness: the radiance is retuned, there is no hidden scale.
 */
const KEYS = KEYBOARD_LAYOUT.keys
const REF = KEYS.find((k) => !k.isBlack && k.midi === 62)! // D4: black keys on both sides
const REACH = 1.4 // wu each side of the lit key: the strips the light spreads into
const BLACKS = KEYS.filter((k) => k.isBlack && Math.abs(k.x - REF.x) < REACH + 0.3)
const BK_Y0 = KEYBOARD_Y + BLACKS[0].yLocal - BLACKS[0].length / 2
const BK_Y1 = KEYBOARD_Y + BLACKS[0].yLocal + BLACKS[0].length / 2

function blocked(px: number, py: number, sx: number, sy: number, sz: number): boolean {
  const dx = sx - px, dy = sy - py, dz = sz
  for (const b of BLACKS) {
    let t0 = 0, t1 = 1
    const slab = (lo: number, hi: number, p: number, d: number): boolean => {
      if (Math.abs(d) < 1e-9) return p >= lo && p <= hi
      let a = (lo - p) / d, c = (hi - p) / d
      if (a > c) { const s = a; a = c; c = s }
      t0 = Math.max(t0, a); t1 = Math.min(t1, c)
      return t1 > t0
    }
    if (slab(b.x - b.width / 2, b.x + b.width / 2, px, dx) && slab(BK_Y0, BK_Y1, py, dy) && slab(0, MODEL_BLACK_TOP_Z, 0, dz)) return true
  }
  return false
}

/** Mean irradiance on the reference white key's visible top per unit sheet radiance (arbitrary units; only ratios matter). */
export function meanKeyIrradiance(wallDy: number, wallW: number, wallH: number, wallZ0: number, wallDir: number): number {
  const NX = 33, NY = 14, SX = 9, SZ = 7
  const sheetY = NOTE_HIT_Y + wallDy
  const w = Math.max(wallW, 0.005)
  const dA = (2 * w / SX) * (wallH / SZ)
  let tot = 0, n = 0
  for (let ix = 0; ix < NX; ix++) {
    const px = REF.x + ((ix + 0.5) / NX - 0.5) * 2 * REACH
    for (let iy = 0; iy < NY; iy++) {
      const py = KEYBOARD_Y + 0.02 + ((iy + 0.5) / NY) * (NOTE_HIT_Y - KEYBOARD_Y - 0.04)
      if (py > BK_Y0 && BLACKS.some((b) => Math.abs(px - b.x) < b.width / 2)) continue // under a black key
      let e = 0
      for (let jx = 0; jx < SX; jx++) {
        const sx = REF.x - w + ((jx + 0.5) / SX) * 2 * w
        for (let jz = 0; jz < SZ; jz++) {
          const sz = wallZ0 + ((jz + 0.5) / SZ) * wallH
          const dx = sx - px, dy = sheetY - py, r2 = dx * dx + dy * dy + sz * sz, r = Math.sqrt(r2)
          const hor = Math.hypot(dx, dy)
          const lobe = wallDir > 0.001 ? Math.pow(Math.max(dy / Math.max(hor, 1e-6), 0), wallDir) : 1
          if (lobe <= 0 || blocked(px, py, sx, sheetY, sz)) continue
          e += (sz / r) * (dy / r) * lobe * dA / r2
        }
      }
      tot += e; n++
    }
  }
  return tot / Math.max(n, 1)
}

/** Radiance that gives the same mean key irradiance with this sheet as `refLe` gives with `ref`. */
export function keepBrightnessLe(ref: { wallDy: number; wallW: number; wallH: number; wallZ0: number; wallDir: number; wallLe: number }, now: { wallDy: number; wallW: number; wallH: number; wallZ0: number; wallDir: number }): number {
  const e0 = meanKeyIrradiance(ref.wallDy, ref.wallW, ref.wallH, ref.wallZ0, ref.wallDir)
  const e1 = meanKeyIrradiance(now.wallDy, now.wallW, now.wallH, now.wallZ0, now.wallDir)
  return e1 > 1e-12 ? ref.wallLe * e0 / e1 : ref.wallLe
}
