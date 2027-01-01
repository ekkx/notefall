// Model keys: the keyboard's key geometry (88 keys in eight mesh shapes, a case rim and baked occlusion), bundled with the
// app (./model/, hashed files in the build) and loaded when the keyboard mounts. Where the keys stand is known up front
// (modelLayout.ts, imported by layout.ts); only the meshes load here. A failed load logs the reason with console.error and
// leaves the keyboard undrawn: the rest of the scene keeps working.
//
// Source frame (glTF, metres): X = key length (player end larger), Y = up, Z = keyboard span (the highest note at -Z);
// every key mesh's origin is the key's hinge, behind its rear end. The meshes are re-expressed once, in the keyboard's
// own frame (x across, y from the front edge toward the back, z up, world units = metres x 10), still around the
// hinge, so a key is a group at its hinge that only rotates about x when pressed.
import { useEffect, useSyncExternalStore } from 'react'
import * as THREE from 'three'
import { BAKEDAO_INDIRECT, NF_VIS_DECL, REAL, keySceneK, onRealLookChange } from '../scene/contactShading'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { KEY_COUNT, WHITE_KEY_LENGTH } from './layout'
import { ACROSS_GLSL } from './seenAcross'
import {
  MODEL_BLACK_FRONT,
  MODEL_CASE_HALF,
  MODEL_CASE_LOW,
  MODEL_HINGE_Y,
  MODEL_HINGE_Z,
  MODEL_PLACEMENTS,
  MODEL_SCALE,
  MODEL_WHITE_FRONT,
  MODEL_WHITE_TOP,
} from './modelLayout'
import aoTiles from './model/ao.json'
import aoUrl from './model/ao.png?url'
import rimUrl from './model/rim.glb?url'

// The eight key shapes, by mesh index (model/key-<n>.glb).
const KEY_MESH_URLS = import.meta.glob('./model/key-*.glb', { query: '?url', import: 'default', eager: true }) as Record<string, string>

/** Wood colour of the key bodies seen through the gaps (white-key side walls below the cap). */
export const WOOD_COLOR = '#a87d38'

const S = MODEL_SCALE // metres -> world units (1 mm = 0.01 wu)
const WHITE_FRONT = MODEL_WHITE_FRONT
const WHITE_TOP = MODEL_WHITE_TOP
// Press depth. The model carries no rotation limit; real travel is about 10 mm at the front edge (an estimate).
// Distance from the hinge to the front edge: white ~218 mm, black ~165 mm.
const WHITE_ARM_MM = WHITE_FRONT * 1000
const BLACK_ARM_MM = MODEL_BLACK_FRONT * 1000
/** Option A (default): the same ANGLE for both: 0.045 rad (about 2.6 degrees) = 9.8 mm at the white front, 7.4 mm at the black front. */
export const MODEL_PRESS_ANGLE_WHITE = 0.045
export const MODEL_PRESS_ANGLE_BLACK = 0.045
/** Option B: the same front drop in mm for both (white 0.0459 rad, black 0.0606 rad). */
export const MODEL_PRESS_DROP_MM = 10
/** Flip to true for option B. */
export const MODEL_PRESS_SAME_DROP = false
export function modelPressAngle(black: boolean): number {
  if (MODEL_PRESS_SAME_DROP) return MODEL_PRESS_DROP_MM / (black ? BLACK_ARM_MM : WHITE_ARM_MM)
  return black ? MODEL_PRESS_ANGLE_BLACK : MODEL_PRESS_ANGLE_WHITE
}
// Black keys only: a reflection of a small procedural room (the white keys and the surround reflect nothing). Thin
// highlight lines on the rounded corners and the sloped front; flat tops stay dark.
export const MODEL_BLACK_ROUGHNESS = 0.06
export const MODEL_BLACK_REFL_INTENSITY = 0.9
const envCache = new WeakMap<THREE.WebGLRenderer, THREE.Texture>()
/** three's RoomEnvironment, prefiltered once per renderer. Only the black key materials use it (the scene has no environment). */
export function modelEnvironment(gl: THREE.WebGLRenderer): THREE.Texture {
  let t = envCache.get(gl)
  if (!t) {
    const pm = new THREE.PMREMGenerator(gl)
    const room = new RoomEnvironment()
    t = pm.fromScene(room, 0.04).texture
    pm.dispose()
    room.dispose()
    envCache.set(gl, t)
  }
  return t
}
// Why flat faces and grazing views looked too bright: a flat mirror-like face reflects ONE direction of the room, and for
// the side walls and the top that direction often hits the room's bright lights; and the Fresnel term grows toward 1 at
// grazing angles whatever the base reflectance is. Faces reflect little, rounded corners and edges keep full strength.
// The object-space normal tells them apart (black key mesh: sloped front (0, 0.85, 0.5), flat side / top (1, 0, 0) and
// (0, 0, 1), top-side edge chamfer (0.9, 0, 0.45), vertical corner arcs (0.3, 0.95, 0.05) .. (0.25, 0.8, 0.55)):
//   flat face:       one component near 1                       -> MODEL_BLACK_FLAT_FRACTION
//   sloped front:    the x component is 0                       -> MODEL_BLACK_SLOPE_FRACTION
//   edge or corner:  x and one of y / z both significant        -> full strength (the min of x and max(y, z) is above ~0.2)
/** Share of the reflection kept on faces aligned with a key axis (the side walls, the flat top). 1 = no calming. */
export const MODEL_BLACK_FLAT_FRACTION = 0.1
/** Share kept on the sloped front face. */
export const MODEL_BLACK_SLOPE_FRACTION = 0.25
/** A face counts as flat-aligned when its largest object-space normal component is above this (the sloped front's is
 *  about 0.85): the weight goes from the slope value to MODEL_BLACK_FLAT_FRACTION between the two values. */
const FLAT_FROM = 0.88
const FLAT_TO = 0.98
/** Edge / corner weight: smoothstep(ROUND_FROM, ROUND_TO, min(|n.x|, max(|n.y|, |n.z|))), 1 = full strength. */
const ROUND_FROM = 0.18
const ROUND_TO = 0.32
/** Edge / corner facets whose normal points mostly along the key (|n.y| above this: the sloped front and the corner
 *  bevels at its foot) are treated as faces: only the lines running along the key (top-side chamfers) keep full strength. */
const FRONT_FROM = 0.3
const FRONT_TO = 0.6
/** Share of the reflection kept at a fully grazing view (grows in with the 3rd power of 1 - N.V). 1 = no cap. */
export const MODEL_BLACK_GRAZE_KEEP = 0.3
/** Soft ceiling of the reflection on FACES only (linear, before tone mapping): f / (1 + f / PEAK). The room's lights are
 *  far brighter than a key should look, so a face that happens to mirror one (the centre keys in a low view) would blow
 *  out. Edges and corners are not capped, so their highlight lines stay. */
export const MODEL_BLACK_FACE_PEAK = 0.2
/** The same for a key that is seen across the keys: there a lamp of that room stands right behind it, and its face had the brightness of a white key. A real one mirrors about an eighth of that. */
const FACE_PEAK_ACROSS = 0.015
/** How much light its long edges give there (`nfTopEdge`), which show its shape. */
const EDGE_ACROSS = 2.7

/** Environment-only reflection on a black key: drops the specular of the scene's own lights (the directional light) and
 *  calms the environment reflection on faces and at grazing angles. The diffuse light, the flash / hit-line terms and
 *  the glow are untouched. */
export function patchModelKeyNoDirectSpecular(material: THREE.MeshStandardMaterial) {
  const prev = material.onBeforeCompile
  const prevKey = material.customProgramCacheKey?.bind(material)
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vKeyN;\nvarying vec3 vKeyP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvKeyN = normal;\nvKeyP = position;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vKeyN;\nvarying vec3 vKeyP;\n${ACROSS_GLSL}`)
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        reflectedLight.directSpecular = vec3(0.0);
        {
          vec3 kn = abs(normalize(vKeyN));
          float flatness = smoothstep(${FLAT_FROM.toFixed(2)}, ${FLAT_TO.toFixed(2)}, max(kn.x, max(kn.y, kn.z)));
          float roundness = smoothstep(${ROUND_FROM.toFixed(2)}, ${ROUND_TO.toFixed(2)}, min(kn.x, max(kn.y, kn.z)));
          // the front corner facets (normal mostly toward the player) are small wedges at the foot of the slope: they count as faces
          roundness *= 1.0 - smoothstep(${FRONT_FROM.toFixed(2)}, ${FRONT_TO.toFixed(2)}, kn.y);
          float faceW = mix(${MODEL_BLACK_SLOPE_FRACTION.toFixed(3)}, ${MODEL_BLACK_FLAT_FRACTION.toFixed(3)}, flatness);
          float graze = pow(1.0 - clamp(dot(normal, geometryViewDir), 0.0, 1.0), 3.0);
          vec3 spec = reflectedLight.indirectSpecular * mix(1.0, ${MODEL_BLACK_GRAZE_KEEP.toFixed(3)}, graze);
          float across = nfAcross(inverseTransformDirection(geometryViewDir, viewMatrix)), thin = nfThin(normal, geometryPosition, geometryViewDir);
          if (across > 0.0) spec *= mix(1.0, thin, across);
          vec3 face = spec * faceW;
          face /= (1.0 + face / mix(${MODEL_BLACK_FACE_PEAK.toFixed(3)}, ${FACE_PEAK_ACROSS.toFixed(3)}, across));
          reflectedLight.indirectSpecular = mix(face, spec, roundness);
          float line = across * nfTopEdge(vKeyP);
          if (line > 0.0) reflectedLight.indirectSpecular += (${EDGE_ACROSS.toFixed(2)} * line) * material.specularColor
            * getIBLRadiance(geometryViewDir, normalize((viewMatrix * vec4(sign(vKeyP.x) * 0.707, 0.0, 0.707, 0.0)).xyz), 0.4);
        }`,
      )
  }
  material.customProgramCacheKey = () => `${prevKey ? prevKey() : 'std'}-black-refl`
}

/* White-key sides: one rule for every wall that looks across a slot (head and neck, front to back).
 *
 * Regions of a white key (mesh frame: x across, y along, front at y = -WHITE_FRONT, z up):
 *   top + top chamfer        scene light, baked occlusion. Plain white.
 *   cap band                 side walls (and the shoulder walls) from the top down to the cap's thickness
 *                            (`MODEL_CAP_THICKNESS_MM`): white, the whole length of the key.
 *   body side                the same walls below the band: wood. The mesh decides where it starts: the body's sharp
 *                            front corner stands where the cap's corner arc ends, so no colour edge is placed by a
 *                            distance from the front.
 *   front + corner arc       the cap's front face, its 2 mm corner arcs and the recessed body front. At the front edge a
 *                            wall is lit exactly like the front face (its normal is replaced by the front's), with no
 *                            hit-line / flash / press glow.
 *   slot shade               every wall is shaded by how deep it sits in its slot (open-sky view factor of a slot of
 *                            width w, band and body side alike). Over `MODEL_SLOT_SHADE_REACH_MM` from the front ONE
 *                            smoothstep hands the wall over from the front's light to the slot shade (no plateau, so
 *                            no box or step at the end of the dark seam). */

/** Cap thickness (mm, from the top down): the cap lip's height in the models, 29.814 - 27.806 = 2.008 mm in all of
 *  Key2..Key8. The side walls are flat, full-height walls with no step, so the same thickness is used along the whole key. */
export const MODEL_CAP_THICKNESS_MM = 2.0
/** How far behind the front (mm) the slot shade is complete. At the front edge a wall is lit exactly as the front face
 *  (its normal is replaced by the front's: the white wrap of the cap's 2 mm corner arcs and the walls beside them); from
 *  there ONE smooth ramp hands the wall over to the shade of the slot (smoothstep, no plateau, so no edge anywhere). */
export const MODEL_SLOT_SHADE_REACH_MM = 4.0
/** Width of the slot a side wall looks into (mm): the 1 mm between two keys (pitch 23.5, key 22.5), or the notch a black
 *  key stands in (about 3 mm). A wall at the key's full width faces a neighbouring key; a recessed one faces a notch. */
export const MODEL_SLOT_WIDTH_MM = 1.0
export const MODEL_NOTCH_WIDTH_MM = 3.0
/** Least light a wall keeps deep in the slot, so the wood stays readable (0 = fully dark). */
export const MODEL_SLOT_MIN_LIGHT = 0.45
/** Light a slot wall gets from the room bouncing around inside the slot, as a share of the wood colour (linear). */
export const MODEL_SLOT_WALL_AMBIENT = 0.14
/** Half the keys' width (mm): the mesh's side walls (all seven shapes). */
const KEY_HALF_WIDTH = 0.1125
/** The keyboard brightness setting, written each frame by Keyboard, so the wood is scaled like the keys' own colour. */
export const modelWoodBrightness = { value: 1 }
const woodUniforms = { uWoodColor: { value: new THREE.Color(WOOD_COLOR) }, uWoodBrightness: modelWoodBrightness }

/** White keys: the region rules above, in the albedo and on top of the light, so the baked occlusion, the front shade and
 *  the flash / hit-line terms all apply. Runs before the white patch's own colour block. */
export function patchModelWhiteWoodSides(material: THREE.MeshStandardMaterial) {
  const prev = material.onBeforeCompile
  const prevKey = material.customProgramCacheKey?.bind(material)
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer)
    Object.assign(shader.uniforms, woodUniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWoodN;\nvarying float vWoodDepth;\nvarying float vWoodY;\nvarying float vWoodX;\nvarying vec3 vFrontViewN;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>\nvWoodN = normal;\nvWoodDepth = ${(WHITE_TOP * S).toFixed(5)} - position.z;\nvWoodY = position.y;\nvWoodX = position.x;
        {
          // the key's front-face normal (key-local -y, toward the player) in view space
          vec3 fn = vec3(0.0, -1.0, 0.0);
          #ifdef USE_INSTANCING
            fn = mat3(instanceMatrix) * fn;
          #endif
          vFrontViewN = normalize(normalMatrix * fn);
        }`,
      )
    shader.fragmentShader = shader.fragmentShader
      // the hit-line and flash terms skip the wrap too (they skip the front face): it is the same surface
      .replaceAll('* vLightMask;', '* vLightMask * (1.0 - nfWrapW());')
      .replace('#include <common>', '#include <common>\n' + NF_VIS_DECL + 'varying vec3 vWoodN;\nvarying float vWoodDepth;\nvarying float vWoodY;\nvarying float vWoodX;\nvarying vec3 vFrontViewN;\nuniform vec3 uWoodColor;\nuniform float uWoodBrightness;\n' + `
// weight of a wall facing across a slot (the side walls) or toward the back (the shoulder walls)
float nfSideW() {
  float w = max(smoothstep(0.6, 0.8, abs(vWoodN.x)), smoothstep(0.6, 0.8, vWoodN.y));
  // the rounded vertical corner between the two (back of the notch): its normal turns from +y to ±x, so neither term
  // above covers its middle; any vertical face turned toward the back counts
  float backCorner = step(0.001, vWoodN.y) * (1.0 - smoothstep(0.1, 0.3, abs(vWoodN.z)))
    * smoothstep(0.6, 0.8, length(vWoodN.xy) / max(length(vWoodN), 1e-4));
  return max(w, backCorner);
}
// 0 at the front edge (lit as the front face), 1 once the slot shade has taken over
float nfSlotT() {
  float f = max(vWoodY + ${(WHITE_FRONT * S).toFixed(5)}, 0.0) * 100.0;
  return smoothstep(0.0, ${MODEL_SLOT_SHADE_REACH_MM.toFixed(3)}, f);
}
// weight of the wrap: vertical faces (the cap's walls and arcs), not the top or its chamfer
float nfWrapW() { return (1.0 - nfSlotT()) * (1.0 - smoothstep(0.3, 0.6, abs(vWoodN.z))); }`)
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          // wrap: light the arcs and the walls beside them with the front face's normal, so they match the front
          normal = normalize(mix(normal, vFrontViewN, nfWrapW()));
        }`,
      )
      .replace(
        '#include <tonemapping_fragment>',
        // Light reaching a point on the wall of a slot of width w at depth d: the open-sky view factor 1 - d / sqrt(d^2 + w^2).
        // It scales everything that lights the wall (scene light, baked occlusion, hit-line and flash terms, glow).
        `{
          float plainWall = step(${(KEY_HALF_WIDTH - 0.0005).toFixed(4)}, abs(vWoodX)) * step(0.5, abs(vWoodN.x));
          float slotW = mix(${MODEL_NOTCH_WIDTH_MM.toFixed(2)}, ${MODEL_SLOT_WIDTH_MM.toFixed(2)}, plainWall);
          float slotD = vWoodDepth * 100.0;
          float slotVis = mix(${MODEL_SLOT_MIN_LIGHT.toFixed(3)}, 1.0, 1.0 - slotD / sqrt(slotD * slotD + slotW * slotW));
          vec3 slotLit = max(gl_FragColor.rgb * slotVis, uWoodColor * uWoodBrightness * ${MODEL_SLOT_WALL_AMBIENT.toFixed(4)} * slotVis);
          ${REAL ? '' : 'gl_FragColor.rgb = mix(gl_FragColor.rgb, slotLit, nfSideW() * nfSlotT());'}
          nfVis *= mix(1.0, slotVis, nfSideW() * nfSlotT());
        }
        #include <tonemapping_fragment>`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          // below the cap band the walls are wood (side and shoulder walls alike)
          float woodSide = nfSideW() * smoothstep(${(MODEL_CAP_THICKNESS_MM * 0.01 - 0.0008).toFixed(4)}, ${(MODEL_CAP_THICKNESS_MM * 0.01 + 0.0008).toFixed(4)}, vWoodDepth);
          diffuseColor.rgb = mix(diffuseColor.rgb, uWoodColor * uWoodBrightness, woodSide);
          // no press glow on the key's front face or the wrap beside it (the flash and hit-line terms skip it in the white patch)
          totalEmissiveRadiance *= 1.0 - max(smoothstep(0.6, 0.8, -vWoodN.y), nfWrapW());
        }`,
      )
  }
  material.customProgramCacheKey = () => `${prevKey ? prevKey() : 'std'}-white-wood-sides`
}

/** How much of the baked occlusion shows: mix(1, ao, strength). 1 = as baked, 0 = none. */
export const MODEL_AO_STRENGTH = 1
/** How much of the baked occlusion is dropped on the plain side walls (the ones at the key's full width, facing the next
 *  key across the 1 mm slot; 0 = as baked, 1 = none). The slot is already darkened by depth in
 *  `patchModelWhiteWoodSides` (`MODEL_SLOT_*`); the baked occlusion on top of it made the dark line between the keys
 *  about 0.4 px wider than the slot (measured at 1920 px) and lit the wall twice over. The notch walls beside the black
 *  keys keep their baked occlusion, and so do the tops everywhere. */
export const MODEL_AO_HEAD_WALL_RELIEF = 1

export type ModelAo = {
  texture: THREE.Texture
  /** Per key (index = midi - MIDI_MIN): the tile in atlas UV, (offset.x, offset.y, scale.x, scale.y). */
  rects: THREE.Vector4[]
}

export type ModelKeys = {
  /** Per key (index = midi - MIDI_MIN): geometry (shared between keys). */
  geometry: THREE.BufferGeometry[]
  /** The baked ambient occlusion (one atlas, a tile per key). */
  ao: ModelAo
  /** The black case around the keys (keybed rails, cheek blocks, front rim, sides), in the keyboard group's frame. */
  surround: THREE.BufferGeometry
}

// glTF (x, y, z) -> keyboard frame (-z, -x, y), a rotation (no winding flip), scaled to world units.
const TO_KEYBOARD = new THREE.Matrix4().set(0, 0, -S, 0, -S, 0, 0, 0, 0, S, 0, 0, 0, 0, 0, 1)

const HINGE_SRC = new THREE.Vector3(0.681162, 0.672792, 0)

function firstGeometry(gltf: { scene: THREE.Object3D }): THREE.BufferGeometry {
  let found: THREE.BufferGeometry | null = null
  gltf.scene.traverse((o) => {
    if (!found && (o as THREE.Mesh).isMesh) found = (o as THREE.Mesh).geometry
  })
  if (!found) throw new Error('no mesh in file')
  return found
}

async function loadKeys(loader: GLTFLoader): Promise<THREE.BufferGeometry[]> {
  const meshes = [...new Set(MODEL_PLACEMENTS.map((p) => p.mesh))]
  const geoms = new Map<number, THREE.BufferGeometry>()
  await Promise.all(
    meshes.map(async (n) => {
      const url = KEY_MESH_URLS[`./model/key-${n}.glb`]
      if (!url) throw new Error(`missing key shape ${n}`)
      const g = firstGeometry(await loader.loadAsync(url)).clone()
      g.deleteAttribute('uv')
      g.deleteAttribute('tangent') // uv1 stays: the baked occlusion is addressed by it
      g.applyMatrix4(TO_KEYBOARD)
      geoms.set(n, g)
    }),
  )
  return MODEL_PLACEMENTS.map((p) => geoms.get(p.mesh)!)
}

/** The rim's file has nothing under the blocks beside the keys: from the side one would look in there. These close it, down to where the slip ends, a trifle inside, as a joint: each as (from, to) along the
 *  keys and in height. From above one does not see them. */
const CASE_SIDES = [[-0.05, WHITE_KEY_LENGTH, MODEL_CASE_LOW, -0.21], [WHITE_KEY_LENGTH - 0.05, WHITE_KEY_LENGTH, -0.21, 0.078]]
function withSides(rim: THREE.BufferGeometry): THREE.BufferGeometry {
  const HALF = MODEL_CASE_HALF - 0.015
  const position = [...(rim.attributes.position.array as Float32Array)], normal = [...(rim.attributes.normal.array as Float32Array)], index = [...rim.index!.array]
  for (const s of [-1, 1]) for (const [y0, y1, z0, z1] of CASE_SIDES) {
    const at = position.length / 3
    for (const [y, z] of [[y0, z0], [y1, z0], [y1, z1], [y0, z1]]) position.push(s * HALF, y, z), normal.push(s, 0, 0)
    index.push(...(s > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]).map((i) => at + i))
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3))
  g.setIndex(index)
  return g
}

/** The case around the keys: the rim (one trimmed mesh), moved into the keyboard group's frame by the same rotation as the keys, and its sides. */
async function loadSurround(loader: GLTFLoader): Promise<THREE.BufferGeometry> {
  const zMid = (MODEL_PLACEMENTS[0].z + MODEL_PLACEMENTS[KEY_COUNT - 1].z) / 200
  const g = firstGeometry(await loader.loadAsync(rimUrl)).clone()
  g.deleteAttribute('uv')
  g.applyMatrix4(
    new THREE.Matrix4()
      .makeTranslation(0, MODEL_HINGE_Y, MODEL_HINGE_Z)
      .multiply(TO_KEYBOARD)
      .multiply(new THREE.Matrix4().makeTranslation(-HINGE_SRC.x, -HINGE_SRC.y, -zMid)),
  )
  return withSides(g)
}

/** The occlusion atlas: linear data in the R channel, v measured downward (flipY false), no mipmaps. */
async function loadAo(): Promise<ModelAo> {
  const texture = await new THREE.TextureLoader().loadAsync(aoUrl)
  texture.flipY = false
  texture.colorSpace = THREE.NoColorSpace
  texture.generateMipmaps = false
  texture.minFilter = THREE.LinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.needsUpdate = true
  const tiles = aoTiles.tiles as Record<string, { scale: number[]; offset: number[] }>
  const rects: THREE.Vector4[] = []
  for (let i = 0; i < KEY_COUNT; i++) {
    const k = tiles[String(i + 1)]
    if (!k) throw new Error(`no occlusion tile for key ${i + 1}`)
    rects.push(new THREE.Vector4(k.offset[0], k.offset[1], k.scale[0], k.scale[1]))
  }
  return { texture, rects }
}

async function load(): Promise<ModelKeys | null> {
  try {
    const loader = new GLTFLoader()
    const [geometry, surround, ao] = await Promise.all([loadKeys(loader), loadSurround(loader), loadAo()])
    return { geometry, surround, ao }
  } catch (e) {
    console.error('Model keys could not be loaded; the keyboard is not drawn.', e)
    return null
  }
}

let loading: Promise<ModelKeys | null> | null = null
let loaded: ModelKeys | null = null
const subs = new Set<() => void>()

/** Start (once) and await the load. Never rejects: a failure is logged and resolves null. */
export function loadModelKeys(): Promise<ModelKeys | null> {
  loading ??= load().then((m) => {
    loaded = m
    subs.forEach((f) => f())
    return m
  })
  return loading
}

/** The model keys once loaded; null while loading or when they could not be loaded (nothing is drawn then). */
export function useModelKeys(): ModelKeys | null {
  useEffect(() => {
    void loadModelKeys()
  }, [])
  return useSyncExternalStore(
    (f) => {
      subs.add(f)
      return () => subs.delete(f)
    },
    () => loaded,
  )
}

/** Resolves once the model keys are loaded and drawn, for the exporter's frame 0. Never rejects. */
export async function modelKeysSettled(): Promise<void> {
  await loadModelKeys()
  // React draws the keys once the hook has handed them over
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
}

const aoStrength = { value: MODEL_AO_STRENGTH }
const aoRelief = { value: REAL ? 0 : MODEL_AO_HEAD_WALL_RELIEF }
onRealLookChange(() => { aoRelief.value = REAL ? 0 : MODEL_AO_HEAD_WALL_RELIEF })

/** Baked occlusion on one key's material, on top of whatever patch it already has. It scales ONLY the diffuse light that
 *  three accumulates (direct + ambient), right after the light loop. Everything the other patches add afterwards (flash
 *  light, hit-line light) and the emissive glow are untouched. The key's atlas tile is a per-material uniform, so no
 *  extra vertex attribute: the shader reads position, normal and uv1 (3 locations). */
export function patchModelKeyAo(material: THREE.MeshStandardMaterial, ao: ModelAo, index: number) {
  const prev = material.onBeforeCompile
  const prevKey = material.customProgramCacheKey?.bind(material)
  const uniforms = { uAoMap: { value: ao.texture }, uAoRect: { value: ao.rects[index] }, uAoStrength: aoStrength, uAoRelief: aoRelief, uKeySceneK: keySceneK }
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer)
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 uv1;\nuniform vec4 uAoRect;\nvarying vec2 vAoUv;\nvarying float vAoWall;\nvarying float vAoFromFront;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vAoUv = uAoRect.xy + uv1 * uAoRect.zw;
vAoWall = smoothstep(0.85, 0.95, abs(normal.x)) * step(${(KEY_HALF_WIDTH - 0.0005).toFixed(4)}, abs(position.x));
vAoFromFront = max(position.y + ${(WHITE_FRONT * S).toFixed(5)}, 0.0) * 100.0;`,
      )
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + NF_VIS_DECL + 'uniform sampler2D uAoMap;\nuniform float uAoStrength;\nuniform float uAoRelief;\nuniform vec2 uKeySceneK;\nvarying vec2 vAoUv;\nvarying float vAoWall;\nvarying float vAoFromFront;')
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          float bakedAo = mix(1.0, texture2D(uAoMap, vAoUv).r, uAoStrength);
          // the white wrap (corner arc + side strip) is part of the front: it keeps its baked occlusion like the front face
          bakedAo = mix(bakedAo, 1.0, uAoRelief * vAoWall * smoothstep(0.0, ${MODEL_SLOT_SHADE_REACH_MM.toFixed(3)}, vAoFromFront));
          nfBaked = bakedAo;
          nfVis *= bakedAo;
          ${BAKEDAO_INDIRECT ? '' : 'reflectedLight.directDiffuse *= bakedAo;'}
          reflectedLight.indirectDiffuse *= bakedAo;
          ${REAL ? 'reflectedLight.indirectDiffuse *= uKeySceneK.x; reflectedLight.directDiffuse *= uKeySceneK.y;' : ''}
        }`,
      )
  }
  material.customProgramCacheKey = () => `${prevKey ? prevKey() : 'std'}-model-ao${BAKEDAO_INDIRECT ? 'i' : ''}${REAL ? 'R' : ''}`
}

