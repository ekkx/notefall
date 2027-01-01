import { useFrame, useThree } from '@react-three/fiber'
import { EffectComposerContext } from '@react-three/postprocessing'
import { Suspense, lazy, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { audioEngine } from '../audio/engine'
import { handKeyPress } from '../keyboard/keyPress'
import { getResolvedSettings } from '../scene/automatedSettings'
import { buildSpeedMap } from '../midi/speedMap'
import { defaultSettings, useSettingsSlice, useStore } from '../store'
import { REAL } from '../scene/contactShading'
import { reportPhotorealFailure } from '../scene/keyboardLook'
import { setShade } from './handFade'
import { createMeshHands } from './meshHand'
import { drawHandsAgain, setHandsUndrawn, trackHandsWork, unlessExporting } from './handsStatus'
import { useServerHands } from './serverHands'
import { rehearsal, standIns, warmHands } from './warmHands'
import {
  BLUR_CONTACT_STEPS, HandsBlurPass, blurBridge, blurOffsets, blurTuning, getMotionBlur, handBounds,
  maxJointShift,
} from './motionBlur'
import { onDirect3D } from '../scene/programs'
import { hands as drawable, makeWall } from '../scene/wallMade'
import { pictureScale } from '../scene/referenceSize'
import type { HandPoses } from './types'
import { film, registerFilmed } from '../scene/filmState'
import { armsBehindNotes } from '../scene/freeCamera'
import { setHex } from '../scene/setHex'
import { room } from '../scene/roomLight'
import { useHandVideo } from '../video/handVideo'
import { handsLoaded, handsNotWanted } from './loadedUsage'

// The silver ring prototype (dev builds only, off until switched on): a lazy import behind the literal DEV check, so a production build leaves its modules
// (which pull in the photoreal look's shader code) out of the bundle instead of keeping them for their side effects.
const HandAccessories = import.meta.env.DEV ? lazy(() => import('./accessories/HandAccessories').then((m) => ({ default: m.HandAccessories }))) : null

// Virtual piano hands (beta). They come from the server (serverHands.ts) and are asked for again when the song or the timeline
// mapping changes; until the new ones are there the previous ones keep playing (edits), or no hands show (another song, or
// another speed or pitch: then the previous ones go, handsAway.ts). Poses
// come from `poseAt(audioEngine.currentSongTime())` — the same clock FallingNotes uses, routed through `audio/clock.ts` — so
// the offline exporter's frame-stepped render draws the same hands as the live preview (it waits for `handsSettled()` first).

/** What is drawn: pure functions of the timeline clock. */
export type DrawnHands = {
  poseAt(t: number): HandPoses
  /** how far the fingers of `poses` (made for `t`) push the 88 keys, 0 to 1; false = no hands there: the notes press the keys */
  keyDepths(t: number, out: Float32Array, poses: HandPoses): boolean
}

const HAND_KEYS = [
  'handsBrightness',
  'handsFlashLight',
  'handsMotionBlur',
  'handsBlurSamples',
  'handsBlurExposure',
  'bloomEnabled',
  'midiOffsetSec',
  'midiSpeedAutomation',
  'midiTrimStartSec',
  'midiTrimEndSec',
  'transpose',
  'handsSource',
] as const

const STAND_INS: DrawnHands = { poseAt: () => standIns, keyDepths: () => false }

const SIZE = new THREE.Vector2()
const BEHIND = new THREE.Color(), RGB = { r: 0, g: 0, b: 0 }

/** (an error on the way is no verdict on the programs: what is missing is then made when it is drawn) */
const notMadeAhead = (made: Promise<string | null>) => made.catch((e) => { console.error('hands: not made ahead', e); return null })

/** The driver cannot draw the hands (`why`): the photoreal look is given up, as when its other programs fail; without it they are hands that did not load. */
function handsBroken(why: string, again: () => void): void {
  console.error(`hands: a program could not be built. ${why}`)
  if (REAL) return reportPhotorealFailure(why)
  setHandsUndrawn('failed', again)
  handsLoaded('error', 'failed')
}

function resetBlurFrame() {
  blurBridge.plan = null
  if (blurBridge.renderPass) blurBridge.renderPass.enabled = true
  if (blurBridge.pass) blurBridge.pass.enabled = false
}

export function Hands() {
  const s = useSettingsSlice(HAND_KEYS)
  const song = useStore((st) => st.song)
  const invalidate = useThree((st) => st.invalidate)
  const gl = useThree((st) => st.gl)
  const camera = useThree((st) => st.camera)
  const get = useThree((st) => st.get)
  const group = useMemo(() => {
    const g = new THREE.Group()
    g.name = 'hands'
    return g
  }, [])
  const meshRef = useRef<ReturnType<typeof createMeshHands> | null>(null)
  /** the models are in and what drawing them needs is made (warmHands.ts): no hands show before */
  const ready = useRef(false)
  /** the same for the motion blur, which draws them in a way of its own */
  const blurReady = useRef(false)
  const shown = useRef<DrawnHands | null>(null)

  // (a look switch remounts this while the hands stay wanted)
  useEffect(() => () => {
    const { settings } = useStore.getState()
    if (!settings.handsEnabled || (settings.handVideoEnabled && useHandVideo.getState().element)) handsNotWanted()
  }, [])
  // the hands are part of the filmed layer (scene/filmedLayer.tsx)
  useEffect(() => registerFilmed(group), [group])

  /** how often the models were asked for: they are loaded again when they did not arrive */
  const [tried, setTried] = useState(0)
  const again = useCallback(() => setTried((n) => n + 1), [])
  useEffect(() => {
    const online = () => unlessExporting(drawHandsAgain)
    window.addEventListener('online', online)
    return () => window.removeEventListener('online', online)
  }, [])
  useEffect(() => {
    const mesh = createMeshHands(group, onDirect3D(gl))
    meshRef.current = mesh
    let mounted = true
    trackHandsWork(mesh.loaded.then(async () => {
      // Hands must never take part in picking (editor clicks / key presses go through them).
      group.traverse((o) => { o.raycast = () => {} })
      const broken = await notMadeAhead(warmHands(get, () => mounted))
      if (!mounted) return
      if (broken) return handsBroken(broken, again)
      // (what the raised notes add to them comes together with them)
      drawable.made = true
      await makeWall(get, () => mounted)
      if (!mounted) return
      ready.current = true
      blurReady.current = useStore.getState().settings.handsMotionBlur
      invalidate()
    }, () => {
      if (!mounted) return
      const why = navigator.onLine === false ? 'offline' : 'failed'
      setHandsUndrawn(why, again)
      handsLoaded('error', why)
    }))
    return () => {
      mounted = ready.current = drawable.made = false
      setHandsUndrawn(null)
      meshRef.current = null
      mesh.dispose()
    }
  }, [group, gl, invalidate, get, tried, again])

  useEffect(() => {
    if (!s.handsMotionBlur || !ready.current || blurReady.current) return
    let on = true
    trackHandsWork(notMadeAhead(warmHands(get, () => on)).then((broken) => {
      if (!on) return
      if (broken) return handsBroken(broken, again)
      blurReady.current = true
      invalidate()
    }))
    return () => { on = false }
  }, [s.handsMotionBlur, get, invalidate, again])

  const speedMap = useMemo(() => buildSpeedMap(s.midiSpeedAutomation), [s.midiSpeedAutomation])
  useServerHands(shown, song, s, speedMap)

  // The poses drawn this frame, made once for the keys (they run before this component) and the hands.
  const drawn = useRef<{ of: DrawnHands; t: number; poses: HandPoses } | null>(null)
  const drawnPoses = (of: DrawnHands, t: number): HandPoses => {
    const d = drawn.current
    if (d && d.of === of && d.t === t) return d.poses
    const poses = of.poseAt(t)
    drawn.current = { of, t, poses }
    return poses
  }
  // With the hands shown, the keys go down as far as the fingers push them (keyboard/keyPress.ts).
  useEffect(() => {
    handKeyPress.fill = (t, out) => {
      const hands = shown.current
      if (!hands || !ready.current) return false
      return hands.keyDepths(t, out, drawnPoses(hands, t))
    }
    return () => { handKeyPress.fill = null; drawn.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useFrame(() => {
    resetBlurFrame()
    const mesh = meshRef.current
    if (!mesh) return
    const hands = rehearsal.of ? STAND_INS : ready.current ? shown.current : null
    mesh.setLighting(REAL ? defaultSettings.keyboardBrightness : getResolvedSettings().keyboardBrightness * room.stage, s.handsBrightness, s.handsFlashLight, room)
    // (a picture or a video has no one brightness: a middle one)
    setHex(BEHIND, getResolvedSettings().backgroundColor).getRGB(RGB, THREE.SRGBColorSpace)
    const behind = film.stageShown ? 0.4 : 0.2126 * RGB.r + 0.7152 * RGB.g + 0.0722 * RGB.b
    mesh.setBehind(behind, armsBehindNotes())
    setShade(room.share, behind)
    mesh.setVisible(!!hands)
    if (!hands) return
    const t = audioEngine.currentSongTime()
    const poses = drawnPoses(hands, t)
    drawn.current = null // made fresh next frame (settings may have moved)
    mesh.update(poses, camera.position)

    // Motion blur: sub-poses at trailing times over a fixed exposure (seconds, times the playback rate = song time), the
    // same in the preview and at any export fps; never the real frame delta, so the picture is a pure function of t.
    // Sample 0 = t.
    const tune = blurTuning()
    const cap = tune.capOverride > 0 ? tune.capOverride : s.handsBlurSamples
    if (!s.handsMotionBlur || blurBridge.consumers < 1 || cap < 2 || rehearsal.of === 'plain' || !(blurReady.current || rehearsal.of)) return
    const win = s.handsBlurExposure * (useStore.getState().settings.playbackRate || 1)
    const far = hands.poseAt(Math.max(0, t - win))
    const mid = hands.poseAt(Math.max(0, t - 0.5 * win))
    const shift = Math.max(maxJointShift(poses, far), maxJointShift(poses, mid))
    const persp = camera as THREE.PerspectiveCamera
    const wr = poses.L?.wrist ?? poses.R?.wrist
    const dist = wr ? camera.position.distanceTo(new THREE.Vector3(wr[0], wr[1], wr[2])) : camera.position.length()
    gl.getDrawingBufferSize(SIZE)
    // travel in px of the reference picture, so the same motion takes the same number of samples in any window and in an export
    const px = shift * (SIZE.y / pictureScale(SIZE.y) / (2 * dist * Math.tan(THREE.MathUtils.degToRad(persp.fov) / 2) * (persp.view?.height ?? 1)))
    if (px < tune.minPx && !rehearsal.of) return
    const n = rehearsal.of ? BLUR_CONTACT_STEPS : Math.min(Math.round(cap), Math.max(2, Math.ceil(px / tune.pxStep)))
    const sub: HandPoses[] = blurOffsets(n, win).map((o) => (o === 0 ? poses : hands.poseAt(Math.max(0, t + o))))
    camera.updateMatrixWorld()
    blurBridge.plan = {
      count: n,
      rectsFor: (w, h) => handBounds(sub, persp, w, h, 0.5),
      handsRoot: group,
      drawAt: (i) => mesh.update(sub[i], camera.position),
    }
    if (blurBridge.renderPass) blurBridge.renderPass.enabled = false
    if (blurBridge.pass) blurBridge.pass.enabled = true
  })

  // Hands leaving the tree (or blur turned off) must hand rendering back to the default pipeline.
  useEffect(() => resetBlurFrame, [])

  return (
    <>
      <primitive object={group} />
      {/* the silver ring prototype is parked: dev builds only, off until switched on (hands/accessories/state.ts) */}
      {HandAccessories && (
        <Suspense fallback={null}>
          <HandAccessories group={group} />
        </Suspense>
      )}
      {!s.bloomEnabled && s.handsMotionBlur && <HandsBlurPlainRender />}
    </>
  )
}

/** Child of `<EffectComposer>` (before Bloom): the composer-path consumer of `blurBridge.plan`. */
export function HandsBlurComposerPass() {
  const ctx = useContext(EffectComposerContext)
  const pass = useMemo(() => (ctx ? new HandsBlurPass(ctx.scene, ctx.camera) : null), [ctx])
  useEffect(() => {
    if (!ctx || !pass) return
    // The composer's own scene pass is the first one; this pass replaces it on blurred frames.
    blurBridge.renderPass = ctx.composer.passes[0] ?? null
    blurBridge.pass = pass
    blurBridge.consumers++
    return () => {
      if (blurBridge.renderPass === ctx.composer.passes[0]) { blurBridge.renderPass.enabled = true; blurBridge.renderPass = null }
      if (blurBridge.pass === pass) blurBridge.pass = null
      blurBridge.consumers--
      blurBridge.plan = null
    }
  }, [ctx, pass])
  return pass ? <primitive object={pass} /> : null
}

/** Bloom-off consumer: takes over the canvas render (R3F skips its own once a priority > 0 subscriber exists). */
export function HandsBlurPlainRender() {
  const gl = useThree((st) => st.gl)
  useEffect(() => {
    blurBridge.consumers++
    return () => { blurBridge.consumers--; blurBridge.plan = null }
  }, [])
  useFrame(({ scene, camera }) => {
    const plan = blurBridge.plan
    if (plan) getMotionBlur(gl).render(scene, camera, plan.handsRoot, plan.rectsFor, plan.count, plan.drawAt, null)
    else gl.render(scene, camera)
  }, 1)
  return null
}
