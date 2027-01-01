// Where the model keys stand, known the moment the module loads (no mesh has to be fetched): the placement file is
// small and imported directly, so `KEYBOARD_LAYOUT` (layout.ts) is the drawn keyboard from the start and every
// consumer (notes, flashes, particles, shadows, the hands) reads the same black-key positions.
//
// Source frame (glTF, metres): X = key length (player end larger), Y = up, Z = keyboard span (the highest note at -Z);
// every key mesh's origin is the key's hinge, behind its rear end. See modelKeys.ts for the conversion to the scene.
import placementData from './model/layout.json'

/** metres -> world units (1 mm = 0.01 wu). */
export const MODEL_SCALE = 10
// The white keys' front edge, in metres in front of the hinge. It lands on the keyboard's front edge (local y = 0).
export const MODEL_WHITE_FRONT = 0.2179
// Top face of the white keys above the hinge: it lands on z = 0, the plane the white tops lie in.
export const MODEL_WHITE_TOP = 0.0298138
// Distance from the hinge to the black keys' front edge, and the height of their top above the hinge (metres).
export const MODEL_BLACK_FRONT = 0.1649
const MODEL_BLACK_TOP = 0.0423497

/** Hinge of every key in the keyboard group's frame (y, z); x is per key. */
export const MODEL_HINGE_Y = MODEL_WHITE_FRONT * MODEL_SCALE
export const MODEL_HINGE_Z = -MODEL_WHITE_TOP * MODEL_SCALE
/** Height of the black keys' top above the white keys' top, and where their front edge is (keyboard-local y). */
export const MODEL_BLACK_TOP_Z = MODEL_BLACK_TOP * MODEL_SCALE + MODEL_HINGE_Z
export const MODEL_BLACK_FRONT_Y = MODEL_HINGE_Y - MODEL_BLACK_FRONT * MODEL_SCALE
/** Distance from the black keys' front edge back to where their flat top starts (label placement). */
export const MODEL_BLACK_TOP_FROM_FRONT = 0.18
/** The case around the keys (model/rim.glb and its sides, modelKeys.ts): half its width, and how far down it goes (world units). */
export const MODEL_CASE_HALF = 7.16
export const MODEL_CASE_LOW = -0.8
/** Base width of the black keys (world units): the mesh's extent across the keyboard (12.0 mm). */
export const MODEL_BLACK_WIDTH = 0.12001514

export type KeyPlacement = {
  /** Index of the key mesh (model/key-<mesh>.glb). */
  mesh: number
  midi: number
  black: boolean
  /** Hinge position across the keyboard (cm, the highest note at the low end). */
  z: number
}

/** The 88 placements in ascending pitch order. */
export const MODEL_PLACEMENTS: KeyPlacement[] = (placementData.keys as KeyPlacement[]).slice().sort((a, b) => a.midi - b.midi)

/** Mean offset (mm, higher notes toward +x) of each black pitch class (1, 3, 6, 8, 10) from the middle of the gap between
 *  its two white neighbours. White keys stay on the uniform grid; the meshes are never scaled. */
export const MODEL_BLACK_OFFSETS_MM: Record<number, number> = (() => {
  const zMm = (i: number) => -MODEL_PLACEMENTS[i].z * 10
  const sums: Record<number, number[]> = {}
  for (let i = 1; i < MODEL_PLACEMENTS.length - 1; i++) {
    if (!MODEL_PLACEMENTS[i].black) continue
    ;(sums[MODEL_PLACEMENTS[i].midi % 12] ??= []).push(zMm(i) - (zMm(i - 1) + zMm(i + 1)) / 2)
  }
  const out: Record<number, number> = {}
  for (const pc of [1, 3, 6, 8, 10]) {
    const v = sums[pc]
    if (!v?.length) throw new Error('missing black key')
    out[pc] = v.reduce((a, b) => a + b, 0) / v.length
  }
  return out
})()
