import { useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { KEYBOARD_Y, NOTE_HIT_Y } from '../keyboard/layout'
import { flashLights } from '../keyboard/flashLights'
import { MAX_LIGHTS } from '../keyboard/whiteKeyShader'
import { KEYLIGHT_LINE_H, fitUniforms } from '../keyboard/keyAreaLight'
import { getExportFps } from './exportBridge'
import { getResolvedSettings } from './automatedSettings'
import { lightViz } from './realLook'

/**
 * Dev only (`?real=1`, dev panel "Real light > Show light sources"): draws where the light comes from, so the emitters can be tuned
 * by eye. Each lit key's sheet is a thin outline rectangle at its real place (offset behind the hit line, width, height, sideways
 * offset) with a dot at its centre, its opacity following the slot's current intensity; the room lamp and the hit line's lamp are
 * lines with a dot. An overlay only: no depth test, drawn last, never raycast, never in an export, nothing reads it back into the lighting.
 */
const SHEET_COLOR = new THREE.Color(1, 0.8, 0.15)
const ROOM_COLOR = new THREE.Color(0.2, 0.85, 1)
const LINE_COLOR = new THREE.Color(1, 0.3, 0.85)
const ORDER = 10000
const NO_RAY = () => null

function overlayMaterial(color: THREE.Color) {
  return new THREE.LineBasicMaterial({ color, transparent: true, depthTest: false, depthWrite: false, toneMapped: false })
}

export function LightSourceOverlay() {
  const parts = useMemo(() => {
    const root = new THREE.Group()
    root.visible = false
    const rectGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-1, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 0, 1), new THREE.Vector3(-1, 0, 1)])
    const dotGeo = new THREE.SphereGeometry(0.03, 10, 8)
    const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-6.2, 0, 0), new THREE.Vector3(6.2, 0, 0)])
    const mk = <T extends THREE.Object3D>(o: T) => {
      o.renderOrder = ORDER
      o.raycast = NO_RAY
      o.frustumCulled = false
      root.add(o)
      return o
    }
    const dotOf = (color: THREE.Color) => {
      const m = new THREE.MeshBasicMaterial({ color, transparent: true, depthTest: false, depthWrite: false, toneMapped: false })
      return mk(new THREE.Mesh(dotGeo, m))
    }
    const sheets = Array.from({ length: MAX_LIGHTS }, () => ({
      rect: mk(new THREE.LineLoop(rectGeo, overlayMaterial(SHEET_COLOR.clone()))) as THREE.LineLoop,
      dot: dotOf(SHEET_COLOR.clone()) as THREE.Mesh,
    }))
    const room = { line: mk(new THREE.Line(lineGeo, overlayMaterial(ROOM_COLOR.clone()))) as THREE.Line, dot: dotOf(ROOM_COLOR.clone()) as THREE.Mesh }
    const hit = { line: mk(new THREE.Line(lineGeo, overlayMaterial(LINE_COLOR.clone()))) as THREE.Line, dot: dotOf(LINE_COLOR.clone()) as THREE.Mesh }
    return { root, sheets, room, hit, geos: [rectGeo, dotGeo, lineGeo] }
  }, [])
  useEffect(() => () => parts.geos.forEach((g) => g.dispose()), [parts])

  useFrame(() => {
    const on = lightViz.on && getExportFps() === null
    parts.root.visible = on
    if (!on) return
    const wall = fitUniforms.uWall.value
    const y0 = NOTE_HIT_Y + wall.x
    const dx = fitUniforms.uShadow.value.w
    for (let i = 0; i < MAX_LIGHTS; i++) {
      const s = parts.sheets[i]
      const it = flashLights.intensities[i] * (flashLights.strength > 0 ? 1 : 0)
      const vis = it >= 0.005
      s.rect.visible = vis
      s.dot.visible = vis
      if (!vis) continue
      const cx = flashLights.xy[i * 2] + dx
      s.rect.position.set(cx, y0, fitUniforms.uWallB.value)
      s.rect.scale.set(wall.z, 1, wall.y)
      s.dot.position.set(cx, y0, fitUniforms.uWallB.value + wall.y / 2)
      const a = Math.min(1, 0.2 + 0.8 * it)
      ;(s.rect.material as THREE.Material).opacity = a
      ;(s.dot.material as THREE.Material).opacity = a
    }
    const roomV = fitUniforms.uRoom.value
    parts.room.line.position.set(0, KEYBOARD_Y - roomV.x, roomV.y)
    parts.room.dot.position.set(0, KEYBOARD_Y - roomV.x, roomV.y)
    const hh = (KEYLIGHT_LINE_H * Math.max(getResolvedSettings().keyHitLineReach, 0.05)) / 0.8
    parts.hit.line.position.set(0, NOTE_HIT_Y, hh)
    parts.hit.dot.position.set(0, NOTE_HIT_Y, hh)
  })
  return <primitive object={parts.root} />
}
