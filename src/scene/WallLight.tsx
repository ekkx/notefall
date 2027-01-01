import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import type { RenderCallback } from '@react-three/fiber'
import { KEYBOARD_LAYOUT } from '../keyboard/layout'
import { useModelKeys, type ModelKeys } from '../keyboard/modelKeys'
import { armU, HAND_FADE_GLSL, HAND_LIGHT_GLSL, handFadeU } from '../hands/handFade'
import { film, registerFilmed } from './filmState'
import { LINE_Z } from './footLine'
import { isLinearTarget } from './linearTarget'
import { BOARD_GLSL, IN_MIRROR_GLSL, ON_BOARD, depthFirst, makeBoard, makeMirroredKeys } from './fallboard'
import { TUNE, WALL_GLSL, WALL_H, WALL_PX, WALL_W, WALL_Y, keysMaterial, keysU } from './keysLight'
import { seesKeysBack } from './freeCamera'
import { keysBack } from './KeysBack'
import { stand, WALL_LAYER } from './noteSheet'
import { getResolvedSettings } from './automatedSettings'
import { keepAnimating } from './frameDemand'
import { InTurn } from './WallAhead'
import { aside, isMade, needsMaking, wallIn, WALL, type Wall } from './wallMade'
import { REFERENCE_PICTURE_HEIGHT, type PictureTarget } from './referenceSize'
import { skinAlbedoU } from './skinAlbedo'
import { room } from './roomLight'

/**
 * What the raised sheet of notes (noteSheet.ts) gives to the keys and the hands before it. Each frame the sheet's lights (notes, hit line, landings) are drawn
 * alone into a small picture, straight from the front. From it a draw over the keys takes what they mirror and the light that falls on them (keysLight.ts), and
 * one over the hands the light that falls on the skin from all of it, and its sheen.
 * Nothing of the keys' and hands' own materials changes, so with the notes lying in the plane of the keys there is none of this.
 *
 * The keys are one mesh here (their shapes merged, each vertex with its key's number), turned about their hinges by the same angles as the drawn ones.
 */
const PX_H = Math.round((WALL_PX * WALL_H) / WALL_W)

/** The light on the skin (as strong as on the keys), its sheen and how far that spreads. */
const skinU = { uSkin: { value: new THREE.Vector3() } }

const ADDITIVE = {
  transparent: true,
  depthWrite: false,
  depthTest: true,
  polygonOffset: true,
  polygonOffsetFactor: -1,
  polygonOffsetUnits: -2,
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
  toneMapped: false,
} as const

/** All keys' shapes in one, in the axes of their hinges, and the case around them in the keyboard's axes. */
function mergeKeys(model: ModelKeys): THREE.BufferGeometry {
  const parts: [THREE.BufferGeometry, number[]][] = [...KEYBOARD_LAYOUT.keys.map((k, i): [THREE.BufferGeometry, number[]] => [model.geometry[i], [k.x, i, k.isBlack ? 1 : 0]]), [model.surround, [0, 0, 2]]]
  const vertices = parts.reduce((n, [g]) => n + g.attributes.position.count, 0)
  const position = new Float32Array(3 * vertices), normal = new Float32Array(3 * vertices), key = new Float32Array(3 * vertices), index: number[] = []
  let at = 0
  parts.forEach(([g, of]) => {
    const p = g.attributes.position, n = g.attributes.normal
    for (let v = 0; v < p.count; v++) {
      position.set([p.getX(v), p.getY(v), p.getZ(v)], 3 * (at + v))
      normal.set([n.getX(v), n.getY(v), n.getZ(v)], 3 * (at + v))
      key.set(of, 3 * (at + v))
    }
    if (g.index) for (let q = 0; q < g.index.count; q++) index.push(at + g.index.getX(q))
    else for (let q = 0; q < p.count; q++) index.push(at + q)
    at += p.count
  })
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.BufferAttribute(position, 3))
  out.setAttribute('normal', new THREE.BufferAttribute(normal, 3))
  out.setAttribute('aKey', new THREE.BufferAttribute(key, 3))
  out.setIndex(index)
  return out
}

/** The sheet's light on the skin, over the finished hand; `mirrored`: the whole hand as the board shows it (fallboard.ts). */
function handMaterial(hand: 'L' | 'R', map: THREE.Texture | null, mirrored = false): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    ...(mirrored ? ON_BOARD : ADDITIVE),
    uniforms: { ...keysU, ...handFadeU, ...armU(hand), uMap: { value: map }, uTone: skinAlbedoU, ...skinU },
    vertexShader: /* glsl */ `
      #include <common>
      #include <skinning_pars_vertex>
      varying vec3 vP; varying vec3 vN; varying vec2 vMapUv;
      ${mirrored ? `varying vec3 vM; ${IN_MIRROR_GLSL}` : ''}
      void main() {
        #include <beginnormal_vertex>
        #include <skinbase_vertex>
        #include <skinnormal_vertex>
        #include <begin_vertex>
        #include <skinning_vertex>
        vP = transformed;
        vN = objectNormal;
        vMapUv = uv;
        ${mirrored ? 'vM = inMirror(vP);' : ''}
        gl_Position = projectionMatrix * viewMatrix * vec4(${mirrored ? 'vM' : 'vP'}, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vP; varying vec3 vN; varying vec2 vMapUv;
      uniform sampler2D uMap; uniform vec3 uTone; uniform vec4 uArm[2];
      uniform vec3 uSkin; // gain of the light on the skin, of its sheen, spread of the sheen
      ${WALL_GLSL}
      ${HAND_FADE_GLSL}
      ${HAND_LIGHT_GLSL}
      ${mirrored ? `varying vec3 vM; ${BOARD_GLSL}` : ''}
      void main() {
        float there = uArm[0].w * ${mirrored ? 'nfFadeAt(dot(vP - uArm[0].xyz, uArm[1].xyz), vP.y)' : 'nfArmThere(vP, uArm[0], uArm[1], cameraPosition)'};
        if (there < ${mirrored ? '0.02' : '0.004'}) discard;
        ${mirrored ? 'vec2 b = boardAt(vM); if (b.x <= 0.0) discard;' : ''}
        vec3 V = normalize(cameraPosition - vP), N = normalize(vN);
        // the sheet as a wall of lamps: three rows of five patches, larger the further the point is from it; each with the solid angle it takes at the skin
        float d = max(WALL_Y - vP.y, 0.25);
        float off = max(d * UP + (vP.z - FOOT) * BACK, 0.0);
        vec3 light = vec3(0.0);
        float low = 0.0;
        for (int r = 0; r < 3; r++) {
          float tall = d * (r == 0 ? 0.5 : r == 1 ? 0.9 : 1.6);
          float h = low + 0.5 * tall;
          low += tall;
          for (int c = -2; c <= 2; c++) {
            float wide = 0.75 * d;
            vec3 L = vec3(float(c) * wide, d + h * BACK, FOOT + h * UP - vP.z);
            float r2 = dot(L, L);
            float cosR = dot(N, L) * inversesqrt(r2);
            // (light goes round a finger a little: skin lets it through)
            float on = max(0.0, (cosR + 0.25) / 1.25);
            light += wallAt(vec2(vP.x + L.x, h), 0.5 * (tall + wide)) * (on * off * inversesqrt(r2) * tall * wide / (3.14159 * r2));
          }
        }
        vec3 albedo = texture2D(uMap, vMapUv).rgb * uTone;
        vec3 R = reflect(-V, N), sheen = vec3(0.0);
        float near = toward(R);
        if (near > 0.03 && off > 0.0) {
          float t = before(vP) / near;
          sheen = wallAt(onSheet(vP + R * t), 0.02 + uSkin.z * t) * ((0.045 + 0.955 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0)) * smoothstep(0.03, 0.12, near));
        }
        there *= nfHandLight(vP, uArm[1]);
        vec3 c = light * albedo * uSkin.x + sheen * uSkin.y;
        ${mirrored
          ? `// (they are seen further up than the keys: they move, and add little to the dark there)
          float h = heightOnBoard(vM);
          gl_FragColor = shownOnBoard((light * uSkin.x + uRoomKey.rgb * 0.8 * (1.0 + N.z)) * albedo * (b.x * there), vec2(1.0, uCover.x * mix(boardThere(h), 1.0 - smoothstep(1.2, 4.4, h), uDark)));`
          : 'gl_FragColor = vec4(added(c, 0.02) * there, 0.0);'}
      }`,
  })
}

/** What is drawn over a hand, or of it in the board, and how it leaves the list of what has to be made. */
type Over = { draws: THREE.SkinnedMesh[]; gone: () => void }
type Overs = { light?: Over; mirror?: Over }

/** `much` of it can be needed. Its place in the order of the frame is taken before, or all that comes after it had to be made anew with it. It has to come after the hands: `turn`
 *  changes when they are mounted. */
export function WallLight({ much, turn }: { much: Wall; turn: string }) {
  const raised = much >= WALL.raised, mirrored = much >= WALL.mirror
  const model = useModelKeys()
  const parts = useMemo(() => {
    if (!raised) return null
    const target = new THREE.WebGLRenderTarget(WALL_PX, PX_H, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter })
    // the notes' surfaces are filtered as in a picture of the reference size
    ;(target as PictureTarget).nfPictureHeight = REFERENCE_PICTURE_HEIGHT
    const camera = new THREE.OrthographicCamera(-WALL_W / 2, WALL_W / 2, WALL_H, 0, 0.1, 10)
    camera.layers.set(WALL_LAYER)
    keysU.uWall.value = target.texture
    return { target, camera, material: keysMaterial() }
  }, [raised])
  useEffect(() => () => {
    parts?.target.dispose()
    parts?.material.dispose()
  }, [parts])
  // (the small picture has the notes' programs made once more)
  useEffect(() => (parts ? needsMaking(parts, 'raised') : undefined), [parts])

  const keys = useMemo(() => {
    if (!model || !parts) return null
    const m = new THREE.Mesh(mergeKeys(model), parts.material)
    m.frustumCulled = false
    m.raycast = () => {}
    m.renderOrder = 0.5
    m.onBeforeRender = (gl) => { keysU.uLinearTarget.value = isLinearTarget(gl.getRenderTarget()) ? 1 : 0 }
    return m
  }, [model, parts])
  // the same draw over what closes the keyboard for a camera behind it (KeysBack.tsx): the notes stand on it and are mirrored in it
  const back = useMemo(() => {
    if (!keys) return null
    const m = plain(keys.clone(), keys.onBeforeRender)
    m.visible = false
    return m
  }, [keys])
  useEffect(() => (back ? registerFilmed(back) : undefined), [back])
  const foot = useMemo(() => keys && plain(makeBoard(), keys.onBeforeRender), [keys])
  useEffect(() => {
    if (!foot) return
    const off = registerFilmed(foot)
    return () => {
      off()
      ;(foot.material as THREE.Material).dispose()
      foot.geometry.dispose()
    }
  }, [foot])
  const inBoard = useMemo(() => {
    if (!keys || !mirrored) return null
    const g = new THREE.Group()
    g.add(...makeMirroredKeys(keys.geometry).map((m) => plain(m, keys.onBeforeRender)))
    return g
  }, [keys, mirrored])
  useEffect(() => {
    if (!inBoard) return
    const off = registerFilmed(inBoard), gone = needsMaking(inBoard, 'mirror')
    return () => {
      off()
      gone()
      for (const m of inBoard.children as THREE.Mesh[]) (m.material as THREE.Material).dispose()
    }
  }, [inBoard])
  useEffect(() => {
    if (!keys) return
    const off = registerFilmed(keys)
    return () => {
      off()
      keys.geometry.dispose()
    }
  }, [keys])

  const skins = useMemo(() => new Map<THREE.SkinnedMesh, Overs>(), [])
  const letGo = (of: THREE.SkinnedMesh) => {
    for (const over of Object.values(skins.get(of)!)) {
      over.gone()
      for (const m of over.draws) {
        m.removeFromParent()
        ;(m.material as THREE.Material).dispose()
      }
    }
    skins.delete(of)
  }
  useEffect(() => () => { for (const m of [...skins.keys()]) letGo(m) }, [skins])

  const frame: RenderCallback = ({ gl, scene, camera: { position: eye } }) => {
    if (!parts) return
    const t = TUNE[film.active ? 'filmed' : 'plain'], { sin, cos } = stand, risen = stand.risen * wallIn('raised')
    if (risen > 0 && risen < stand.risen) keepAnimating()
    const gain = t.gain * risen * (film.active ? 1 : room.exposure)
    skinU.uSkin.value.set(gain, 0.6 * gain, 0.6)
    // (how far the board is there, how the keys are turned and where they end: KeysEnd.tsx)
    const on = keysU.uCover.value.x, strength = aside.on ? 1 : getResolvedSettings().keysMirror
    // (nothing is mirrored for a camera behind the sheet)
    const mirror = on > 0 && strength > 0 && (WALL_Y - eye.y) * sin + (eye.z - LINE_Z) * cos > 0
    keysU.uMirror.value = strength
    if (keys) keys.visible = risen > 0
    if (back) {
      back.visible = risen > 0 && seesKeysBack(eye)
      if (back.visible) back.geometry = keysBack().geometry
    }
    if (foot) foot.visible = on > 0
    if (inBoard) inBoard.visible = mirror && isMade(inBoard)
    // the hands' skin as it is drawn: one more draw over each
    const hands = scene.getObjectByName('meshHands')
    for (const m of [...skins.keys()]) if (m.parent?.parent !== hands) letGo(m)
    hands?.traverse((o) => {
      const m = o as THREE.SkinnedMesh
      if (!m.isSkinnedMesh || m.renderOrder !== 5 || m.userData.nfWall || !m.parent || (m.material as THREE.Material).transparent) return
      const have = skins.get(m) ?? {}
      if (have.light && (have.mirror || !mirrored)) return
      const hand = m.skeleton.bones.some((b) => b.name.endsWith('_L')) ? 'L' : 'R', map = (m.material as THREE.MeshStandardMaterial).map
      const over = (draws: [THREE.Material, number][]): Over => made(draws.map(([material, order]) => {
        const over = new THREE.SkinnedMesh(m.geometry, material)
        over.bind(m.skeleton, m.bindMatrix)
        over.userData.nfWall = true
        over.frustumCulled = false
        over.matrixAutoUpdate = false
        over.renderOrder = order
        over.raycast = () => {}
        over.onBeforeRender = (r) => { keysU.uLinearTarget.value = isLinearTarget(r.getRenderTarget()) ? 1 : 0 }
        return over
      }))
      have.light ??= over([[handMaterial(hand, map), 5.5]])
      if (mirrored && !have.mirror) {
        // (in the board its depth first, then its light)
        const shown = handMaterial(hand, map, true)
        have.mirror = over([[depthFirst(shown), 0.3], [shown, 0.5]])
      }
      skins.set(m, have)
    })
    for (const [m, { light, mirror: shown }] of skins) for (const [over, seen] of [[light, risen > 0], [shown, mirror]] as const) over?.draws.forEach((o) => {
      if (!o.parent) m.parent!.add(o)
      o.visible = isMade(over.draws) && seen
    })
    if (risen === 0) return

    // the sheet's lights alone, on what a plain background gives of light itself
    const was = { target: gl.getRenderTarget(), auto: gl.autoClear, background: scene.background, alpha: gl.getClearAlpha() }
    gl.getClearColor(clear)
    scene.background = null
    behind.set(getResolvedSettings().backgroundColor)
    keysU.uDark.value = film.stageShown ? 0 : 1 - THREE.MathUtils.smoothstep(Math.max(behind.r, behind.g, behind.b), 0.01, 0.08)
    gl.setClearColor(behind.multiplyScalar(BACKGROUND_LIGHT), 0)
    gl.autoClear = true
    // (straight from the front, wherever the sheet stands: it always shows the same part of it)
    parts.camera.up.set(0, cos, sin)
    parts.camera.position.set(0, WALL_Y - 5 * sin, LINE_Z + 5 * cos)
    parts.camera.lookAt(0, WALL_Y, LINE_Z)
    parts.camera.updateMatrixWorld()
    gl.setRenderTarget(parts.target)
    gl.render(scene, parts.camera)
    gl.setRenderTarget(was.target)
    gl.autoClear = was.auto
    gl.setClearColor(clear, was.alpha)
    scene.background = was.background
  }

  return (
    <>
      {keys && <primitive object={keys} dispose={null} />}
      {back && <primitive object={back} dispose={null} />}
      {foot && <primitive object={foot} dispose={null} />}
      {inBoard && <primitive object={inBoard} dispose={null} />}
      <InTurn key={turn} frame={frame} />
    </>
  )
}
const made = (draws: THREE.SkinnedMesh[]): Over => ({ draws, gone: needsMaking(draws, 'hand') })
/** A part of what stands behind the keys: always drawn, never hit. */
function plain(m: THREE.Mesh, before: THREE.Mesh['onBeforeRender']): THREE.Mesh {
  m.frustumCulled = false
  m.raycast = () => {}
  m.onBeforeRender = before
  return m
}
const clear = new THREE.Color(), behind = new THREE.Color()
/** A bright background lights the keys, though not as the notes do. */
const BACKGROUND_LIGHT = 0.15
