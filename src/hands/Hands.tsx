import { useFrame, useThree } from '@react-three/fiber'
import { EffectComposerContext } from '@react-three/postprocessing'
import { Suspense, lazy, useContext, useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { audioEngine } from '../audio/engine'
import { handKeyPress } from '../keyboard/keyPress'
import { getResolvedSettings } from '../scene/automatedSettings'
import { buildSpeedMap } from '../midi/speedMap'
import { defaultSettings, useSettingsSlice, useStore } from '../store'
import { REAL } from '../scene/contactShading'
import { withEntrance } from './entrance'
import { createMeshHands } from './meshHand'
import { songWithTrackHands, usesTrackHands } from './effectiveHands'
import { retainHandsRuntime, songHandNotes, synthHandMotion, trackHandsWork, type ReadyMotion } from './motion'
import {
  HandsBlurPass, blurBridge, blurOffsets, blurTuning, getMotionBlur, handBounds,
  maxJointShift,
} from './motionBlur'
import { pictureScale } from '../scene/referenceSize'
import type { HandPoses } from './types'
import { registerFilmed } from '../scene/filmState'
import { useHandVideo } from '../video/handVideo'
import type { HandsMotion } from './motion'
import { handsLoaded, handsNotWanted, handsWanted } from './loadedUsage'

// The silver ring prototype (dev builds only, off until switched on): a lazy import behind the literal DEV check, so a production build leaves its modules
// (which pull in the photoreal look's shader code) out of the bundle instead of keeping them for their side effects.
const HandAccessories = import.meta.env.DEV ? lazy(() => import('./accessories/HandAccessories').then((m) => ({ default: m.HandAccessories }))) : null

// Virtual piano hands (beta). The motion comes from the hand runtime (motion.ts) and is remade (debounced, in its Worker)
// when the song or the timeline mapping changes; until the new one is ready the previous one keeps playing (edits), or
// no hands show (another song). Poses come from `poseAt(motion, audioEngine.currentSongTime())` — the same clock
// FallingNotes uses, routed through `audio/clock.ts` — so the offline exporter's frame-stepped render draws the same
// hands as the live preview (it waits for `handsSettled()` first).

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

/** Edits / clip drags change the inputs many times per second; rebuild once they settle. */
const REBUILD_DEBOUNCE_MS = 150

const SIZE = new THREE.Vector2()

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
  const group = useMemo(() => {
    const g = new THREE.Group()
    g.name = 'hands'
    return g
  }, [])
  const meshRef = useRef<ReturnType<typeof createMeshHands> | null>(null)
  const motionRef = useRef<(ReadyMotion & { song: string }) | null>(null)

  useEffect(() => retainHandsRuntime(), [])
  // (a look switch remounts this while the hands stay wanted)
  useEffect(() => () => {
    const { settings } = useStore.getState()
    if (!settings.handsEnabled || (settings.handVideoEnabled && useHandVideo.getState().element)) handsNotWanted()
  }, [])
  // the hands are part of the filmed layer (scene/filmedLayer.tsx)
  useEffect(() => registerFilmed(group), [group])

  useEffect(() => {
    const mesh = createMeshHands(group)
    meshRef.current = mesh
    trackHandsWork(mesh.loaded)
    // Hands must never take part in picking (editor clicks / key presses go through them).
    mesh.loaded.then(() => group.traverse((o) => { o.raycast = () => {} })).catch(() => {})
    return () => {
      meshRef.current = null
      mesh.dispose()
    }
  }, [group])

  const speedMap = useMemo(() => buildSpeedMap(s.midiSpeedAutomation), [s.midiSpeedAutomation])
  useEffect(() => {
    if (!song) {
      motionRef.current = null
      handsNotWanted()
      return
    }
    // Edits keep the song's name: the previous motion plays on until the new one is ready. Another song: no hands meanwhile.
    if (motionRef.current && motionRef.current.song !== song.name) motionRef.current = null
    const ctl = new AbortController()
    const run = () => {
      const notes = songHandNotes(usesTrackHands(song, s.handsSource) ? songWithTrackHands(song) : song, {
        speedMap,
        midiOffsetSec: s.midiOffsetSec,
        trimStartSec: s.midiTrimStartSec,
        trimEndSec: s.midiTrimEndSec ?? song.duration,
        transpose: s.transpose,
      })
      if (!notes.length) {
        motionRef.current = null
        invalidate()
        return
      }
      handsWanted()
      synthHandMotion(notes, ctl.signal)
        .then((m) => {
          motionRef.current = { ...m, song: song.name }
          invalidate()
          return meshRef.current?.loaded.then(() => handsLoaded('ok'))
        })
        .catch((e) => {
          // cancelled by a newer request, or failed (the status says so)
          if ((e as Error).name !== 'AbortError') handsLoaded('error')
        })
    }
    const id = window.setTimeout(run, motionRef.current ? REBUILD_DEBOUNCE_MS : 0)
    return () => {
      window.clearTimeout(id)
      ctl.abort()
    }
  }, [song, speedMap, s.midiOffsetSec, s.midiTrimStartSec, s.midiTrimEndSec, s.transpose, s.handsSource, invalidate])

  // The poses drawn this frame, made once for the keys (they run before this component) and the hands.
  const drawn = useRef<{ motion: HandsMotion; t: number; poses: HandPoses } | null>(null)
  const drawnPoses = (ready: ReadyMotion, t: number): HandPoses => {
    const d = drawn.current
    if (d && d.motion === ready.motion && d.t === t) return d.poses
    const poses = withEntrance(ready.poseAt(ready.motion, t), getResolvedSettings())
    drawn.current = { motion: ready.motion, t, poses }
    return poses
  }
  // With the hands shown, the keys go down as far as the fingers push them (keyboard/keyPress.ts).
  useEffect(() => {
    handKeyPress.fill = (t, out) => {
      const ready = motionRef.current
      const mesh = meshRef.current
      if (!ready || !mesh?.ready) return false
      ready.keyDepths(ready.motion, t, out, drawnPoses(ready, t))
      return true
    }
    return () => { handKeyPress.fill = null; drawn.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useFrame(() => {
    resetBlurFrame()
    const mesh = meshRef.current
    if (!mesh) return
    const ready = motionRef.current
    mesh.setLighting(REAL ? defaultSettings.keyboardBrightness : getResolvedSettings().keyboardBrightness, s.handsBrightness, s.handsFlashLight)
    mesh.setVisible(!!ready)
    if (!ready || !mesh.ready) return
    const { motion } = ready
    const poseAt = (m: typeof motion, at: number) => withEntrance(ready.poseAt(m, at), getResolvedSettings())
    const t = audioEngine.currentSongTime()
    const poses = drawnPoses(ready, t)
    drawn.current = null // made fresh next frame (settings may have moved)
    mesh.update(poses, false)

    // Motion blur: sub-poses at trailing times over a fixed exposure (seconds, times the playback rate = song time), the
    // same in the preview and at any export fps; never the real frame delta, so the picture is a pure function of t.
    // Sample 0 = t.
    const tune = blurTuning()
    const cap = tune.capOverride > 0 ? tune.capOverride : s.handsBlurSamples
    if (!s.handsMotionBlur || blurBridge.consumers < 1 || cap < 2) return
    const win = s.handsBlurExposure * (useStore.getState().settings.playbackRate || 1)
    const far = poseAt(motion, Math.max(0, t - win))
    const mid = poseAt(motion, Math.max(0, t - 0.5 * win))
    const shift = Math.max(maxJointShift(poses, far), maxJointShift(poses, mid))
    const persp = camera as THREE.PerspectiveCamera
    const wr = poses.L?.wrist ?? poses.R?.wrist
    const dist = wr ? camera.position.distanceTo(new THREE.Vector3(wr[0], wr[1], wr[2])) : camera.position.length()
    gl.getDrawingBufferSize(SIZE)
    // travel in px of the reference picture, so the same motion takes the same number of samples in any window and in an export
    const px = shift * (SIZE.y / pictureScale(SIZE.y) / (2 * dist * Math.tan(THREE.MathUtils.degToRad(persp.fov) / 2) * (persp.view?.height ?? 1)))
    if (px < tune.minPx) return
    const n = Math.min(Math.round(cap), Math.max(2, Math.ceil(px / tune.pxStep)))
    const sub: HandPoses[] = blurOffsets(n, win).map((o) => (o === 0 ? poses : poseAt(motion, Math.max(0, t + o))))
    camera.updateMatrixWorld()
    blurBridge.plan = {
      count: n,
      rectsFor: (w, h) => handBounds(sub, persp, w, h, 0.5),
      handsRoot: group,
      drawAt: (i) => mesh.update(sub[i], false),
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
