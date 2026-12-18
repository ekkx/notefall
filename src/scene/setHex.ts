import type * as THREE from 'three'

const last = new WeakMap<THREE.Color, string>()

/**
 * `color.set(hex)` that parses the CSS string only when it differs from the one last given to this colour (a colour
 * setting is the same string for many frames in a row). Use it only on colours that nothing else writes.
 */
export function setHex(color: THREE.Color, hex: string): THREE.Color {
  if (last.get(color) !== hex) {
    color.set(hex)
    last.set(color, hex)
  }
  return color
}
