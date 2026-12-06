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
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { KEY_COUNT } from './layout'
import {
  MODEL_BLACK_FRONT,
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

/** Environment-only reflection on a black key: drops the specular of the scene's own lights (the directional light) and
 *  calms the environment reflection on faces and at grazing angles. The diffuse light, the flash / hit-line terms and
 *  the glow are untouched. */
export function patchModelKeyNoDirectSpecular(material: THREE.MeshStandardMaterial) {
  const prev = material.onBeforeCompile
  const prevKey = material.customProgramCacheKey?.bind(material)
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vKeyN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvKeyN = normal;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vKeyN;')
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
          vec3 face = spec * faceW;
          face /= (1.0 + face / ${MODEL_BLACK_FACE_PEAK.toFixed(3)});
          reflectedLight.indirectSpecular = mix(face, spec, roundness);
        }`,
      )
  }
  material.customProgramCacheKey = () => `${prevKey ? prevKey() : 'std'}-black-refl`
}

/** Thickness of the white keys' cap on the HEAD (mm, from the top down). The meshes have no step there (flat side walls),
 *  so this is a chosen value: below it the faces that look across the gap are wood (`WOOD_COLOR`). Behind the head, on the NECK (where the black keys stand beside it) there is no cap lip: the side is wood from
 *  the top down. */
export const MODEL_CAP_THICKNESS_MM = 3.5
/** Where the head ends and the neck starts: 166.5 mm in front of the hinge (the shoulder of every notched white mesh
 *  is at 166 to 167 mm), in the meshes' hinge-relative frame (world units, y toward the back). */
const NECK_START_Y = -1.665
/** Width of the slot a white key's side face looks into (mm): between two heads (pitch 23.5 mm, key 22.5 mm) and, beside
 *  a neck, the notch the black key stands in (about 3 mm seen from above). */
export const MODEL_GAP_WIDTH_HEAD_MM = 1.0
export const MODEL_GAP_WIDTH_NECK_MM = 3.0
/** Least light a side face keeps deep in the slot, so the wood stays readable (0 = fully dark). */
export const MODEL_GAP_MIN_LIGHT = 0.15
/** The keyboard brightness setting, written each frame by Keyboard, so the wood is scaled like the keys' own colour. */
export const modelWoodBrightness = { value: 1 }
const woodUniforms = { uWoodColor: { value: new THREE.Color(WOOD_COLOR) }, uWoodBrightness: modelWoodBrightness }

/** White keys: the side faces (normal across the gap, key-local x) below the cap turn wood, in the albedo, so the
 *  baked occlusion, the front shade and the flash / hit-line terms all apply on top. A hard line at the cap's lower
 *  edge (a step on the flat wall), not a gradient. Runs before the white patch's own colour block. */
export function patchModelWhiteWoodSides(material: THREE.MeshStandardMaterial) {
  const prev = material.onBeforeCompile
  const prevKey = material.customProgramCacheKey?.bind(material)
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer)
    Object.assign(shader.uniforms, woodUniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWoodN;\nvarying float vWoodDepth;\nvarying float vWoodY;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>\nvWoodN = normal;\nvWoodDepth = ${(WHITE_TOP * S).toFixed(5)} - position.z;\nvWoodY = position.y;`,
      )
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWoodN;\nvarying float vWoodDepth;\nvarying float vWoodY;\nuniform vec3 uWoodColor;\nuniform float uWoodBrightness;')
      .replace(
        '#include <tonemapping_fragment>',
        // Light reaching a point on the wall of a slot of width w at depth d: the open-sky view factor 1 - d / sqrt(d^2 + w^2).
        // It scales everything that lights the side face (scene light, baked occlusion, hit-line and flash terms, glow).
        `{
          float gapSide = max(smoothstep(0.6, 0.8, abs(vWoodN.x)), smoothstep(0.6, 0.8, vWoodN.y));
          float gapD = vWoodDepth * 100.0;
          float gapW = mix(${MODEL_GAP_WIDTH_HEAD_MM.toFixed(2)}, ${MODEL_GAP_WIDTH_NECK_MM.toFixed(2)}, step(${NECK_START_Y.toFixed(3)}, vWoodY));
          float gapVis = mix(${MODEL_GAP_MIN_LIGHT.toFixed(3)}, 1.0, 1.0 - gapD / sqrt(gapD * gapD + gapW * gapW));
          gl_FragColor.rgb *= mix(1.0, gapVis, gapSide);
        }
        #include <tonemapping_fragment>`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          // the shoulder walls (where the head steps in to the neck, facing the back) count as side faces, wood from the top down
          float shoulder = smoothstep(0.6, 0.8, vWoodN.y);
          float woodSide = max(smoothstep(0.6, 0.8, abs(vWoodN.x)) * max(step(${(MODEL_CAP_THICKNESS_MM * 0.01).toFixed(4)}, vWoodDepth), step(${NECK_START_Y.toFixed(3)}, vWoodY)), shoulder);
          diffuseColor.rgb = mix(diffuseColor.rgb, uWoodColor * uWoodBrightness, woodSide);
          // no press glow on the key's front face (the flash and hit-line terms skip it in the white patch)
          totalEmissiveRadiance *= 1.0 - smoothstep(0.6, 0.8, -vWoodN.y);
        }`,
      )
  }
  material.customProgramCacheKey = () => `${prevKey ? prevKey() : 'std'}-white-wood-sides`
}

/** How much of the baked occlusion shows: mix(1, ao, strength). 1 = as baked, 0 = none. */
export const MODEL_AO_STRENGTH = 1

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
  /** The black case around the keys (keybed rails, cheek blocks, front rim), in the keyboard group's frame. */
  surround: THREE.BufferGeometry
}

// glTF (x, y, z) -> keyboard frame (-z, -x, y), a rotation (no winding flip), scaled to world units.
const TO_KEYBOARD = new THREE.Matrix4().set(0, 0, -S, 0, -S, 0, 0, 0, 0, S, 0, 0, 0, 0, 0, 1)

/** Radius (mm) of the white keys' front corners seen from above. The cap stands 1.5 mm proud of the body at the front,
 *  so a circle of this radius around the cap's corner lies outside the body except for a sliver of at most about 0.4 mm: the body is trimmed to the same
 *  circle there, and never sticks out of the cap's outline. 0 keeps the model's corners. */
export const MODEL_WHITE_FRONT_CORNER_MM = 3.5
/** Segments of the arc per corner (the mesh is split along this many rays through the circle's centre). */
const CORNER_RAYS = 12

type Vtx = { p: number[]; n: number[]; u: number[] }
type Tri = [Vtx, Vtx, Vtx]
const lerpV = (a: Vtx, b: Vtx, t: number): Vtx => ({
  p: a.p.map((v, k) => v + (b.p[k] - v) * t),
  n: a.n.map((v, k) => v + (b.n[k] - v) * t),
  u: a.u.map((v, k) => v + (b.u[k] - v) * t),
})
const vkey = (v: Vtx) => v.p.map((x) => Math.round(x * 1e7)).join(',')

/** Cut a triangle soup by the half-space  d(p) <= 0  (d = nx * x + ny * y + nz * z - c). Returns the kept triangles and
 *  the cut segments (pairs of new vertices lying on the plane). */
function cutSoup(tris: Tri[], nx: number, ny: number, nz: number, c: number) {
  const out: Tri[] = []
  const segs: [Vtx, Vtx][] = []
  const d = (v: Vtx) => nx * v.p[0] + ny * v.p[1] + nz * v.p[2] - c
  for (const t of tris) {
    const ds = t.map(d)
    if (ds.every((x) => x <= 1e-9)) {
      out.push(t)
      continue
    }
    if (ds.every((x) => x >= -1e-9)) continue
    // Sutherland-Hodgman against the plane, remembering the two new points
    const poly: Vtx[] = []
    const added: Vtx[] = []
    for (let k = 0; k < 3; k++) {
      const a = t[k], b = t[(k + 1) % 3], da = ds[k], db = ds[(k + 1) % 3]
      if (da <= 0) poly.push(a)
      if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
        const m = lerpV(a, b, da / (da - db))
        poly.push(m)
        added.push(m)
      }
    }
    for (let k = 1; k + 1 < poly.length; k++) out.push([poly[0], poly[k], poly[k + 1]])
    if (added.length === 2) segs.push([added[0], added[1]])
  }
  return { out, segs }
}

/** Round the front corners (seen from above) of a white key mesh (glTF frame, metres: x = length, y = up, z = span).
 *  The solid is split along rays through each corner circle's centre (no triangle is removed, so the mesh stays as closed
 *  as the model's own), then every vertex that lies outside the circle in the corner's quadrant is moved radially onto it:
 *  the cap and the body, which both lie inside the cap's outline, end on the same arc and no cut face has to be built.
 *  Wall normals follow the arc; the top / bottom faces keep theirs. Nothing is scaled; uv1 is interpolated. */
function roundFrontCorners(g: THREE.BufferGeometry, radiusMm: number) {
  const index = g.getIndex()
  const pos = g.getAttribute('position') as THREE.BufferAttribute
  const nor = g.getAttribute('normal') as THREE.BufferAttribute
  const uv = g.getAttribute('uv1') as THREE.BufferAttribute | undefined
  if (!index || !uv || radiusMm <= 0) return
  const r = radiusMm / 1000
  let maxX = -1e9, maxZ = 0
  for (let i = 0; i < pos.count; i++) {
    maxX = Math.max(maxX, pos.getX(i))
    maxZ = Math.max(maxZ, Math.abs(pos.getZ(i)))
  }
  if (maxX < 0.2) return // not a white key (the black keys end at 165 mm)
  const vtx = (i: number): Vtx => ({
    p: [pos.getX(i), pos.getY(i), pos.getZ(i)],
    n: [nor.getX(i), nor.getY(i), nor.getZ(i)],
    u: [uv.getX(i), uv.getY(i)],
  })
  let tris: Tri[] = []
  for (let t = 0; t < index.count; t += 3) tris.push([vtx(index.getX(t)), vtx(index.getX(t + 1)), vtx(index.getX(t + 2))])
  const ox = maxX - r
  const centres = [1, -1].map((sz) => ({ sz, oz: sz * (maxZ - r) }))
  // Split along the rays (both sides kept): 0 and 90 degrees are the quadrant's own edges.
  for (const { sz, oz } of centres) {
    for (const k of [0, CORNER_RAYS, ...Array.from({ length: CORNER_RAYS - 1 }, (_, i) => i + 1)]) {
      const th = (k / CORNER_RAYS) * (Math.PI / 2)
      // ray direction in (x, z) = (cos, sz * sin); the plane through the centre contains it and the y axis
      const nx = -sz * Math.sin(th), nz = Math.cos(th)
      const c = nx * ox + nz * oz
      // the quadrant's own edges (0 and 90 degrees) split everything; the rays only the triangles inside the quadrant
      const inQuad = (t: Tri) => t.every((v) => v.p[0] - ox >= -1e-9 && (v.p[2] - oz) * sz >= -1e-9)
      const edge = k === 0 || k === CORNER_RAYS
      const rest = edge ? [] : tris.filter((t) => !inQuad(t))
      const work = edge ? tris : tris.filter(inQuad)
      tris = rest.concat(cutSoup(work, nx, 0, nz, c).out, cutSoup(work, -nx, 0, -nz, -c).out)
    }
  }
  // The splits can leave a corner's triangles twice (a face lying exactly in a plane): drop exact duplicates.
  const seen = new Set<string>()
  tris = tris.filter((t) => {
    const k = t.map(vkey).sort().join('|')
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
  for (const t of tris)
    for (const v of t) {
      for (const { sz, oz } of centres) {
        const dx = v.p[0] - ox, dz = (v.p[2] - oz) * sz
        if (dx < 1e-9 || dz < 1e-9) continue
        const d = Math.hypot(dx, dz)
        if (d > r) {
          v.p[0] = ox + (dx / d) * r
          v.p[2] = oz + sz * (dz / d) * r
        }
        // wall normals follow the arc (the horizontal part is turned radial, the vertical part kept)
        const h = Math.hypot(v.n[0], v.n[2])
        if (h > 0.05 && d > 1e-9) {
          v.n[0] = (dx / d) * h
          v.n[2] = sz * (dz / d) * h
        }
        break
      }
    }
  const P = new Float32Array(tris.length * 9), N = new Float32Array(tris.length * 9), U = new Float32Array(tris.length * 6)
  tris.forEach((t, i) =>
    t.forEach((v, k) => {
      P.set(v.p, i * 9 + k * 3)
      const l = Math.hypot(v.n[0], v.n[1], v.n[2]) || 1
      N.set([v.n[0] / l, v.n[1] / l, v.n[2] / l], i * 9 + k * 3)
      U.set(v.u, i * 6 + k * 2)
    }),
  )
  g.setIndex(null)
  g.setAttribute('position', new THREE.BufferAttribute(P, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(N, 3))
  g.setAttribute('uv1', new THREE.BufferAttribute(U, 2))
}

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
      roundFrontCorners(g, MODEL_WHITE_FRONT_CORNER_MM)
      g.applyMatrix4(TO_KEYBOARD)
      geoms.set(n, g)
    }),
  )
  return MODEL_PLACEMENTS.map((p) => geoms.get(p.mesh)!)
}

/** The case rim (one trimmed mesh), moved into the keyboard group's frame by the same rotation as the keys. */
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
  return g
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

/** Baked occlusion on one key's material, on top of whatever patch it already has. It scales ONLY the diffuse light that
 *  three accumulates (direct + ambient), right after the light loop. Everything the other patches add afterwards (flash
 *  light, hit-line light) and the emissive glow are untouched. The key's atlas tile is a per-material uniform, so no
 *  extra vertex attribute: the shader reads position, normal and uv1 (3 locations). */
export function patchModelKeyAo(material: THREE.MeshStandardMaterial, ao: ModelAo, index: number) {
  const prev = material.onBeforeCompile
  const prevKey = material.customProgramCacheKey?.bind(material)
  const uniforms = { uAoMap: { value: ao.texture }, uAoRect: { value: ao.rects[index] }, uAoStrength: aoStrength }
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer)
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 uv1;\nuniform vec4 uAoRect;\nvarying vec2 vAoUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAoUv = uAoRect.xy + uv1 * uAoRect.zw;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uAoMap;\nuniform float uAoStrength;\nvarying vec2 vAoUv;')
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          float bakedAo = mix(1.0, texture2D(uAoMap, vAoUv).r, uAoStrength);
          reflectedLight.directDiffuse *= bakedAo;
          reflectedLight.indirectDiffuse *= bakedAo;
        }`,
      )
  }
  material.customProgramCacheKey = () => `${prevKey ? prevKey() : 'std'}-model-ao`
}

