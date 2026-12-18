import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import { EffectComposer } from '@react-three/postprocessing'
import { BloomSourceComposerPass, MaskedBloom, RENDERER_TONE_MAPPING, type MaskedBloomEffect } from './bloomSource'
import type { BloomEffect } from 'postprocessing'
import * as THREE from 'three'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStore, useSettingsSlice } from '../store'
import { getResolvedSettings, updateResolvedSettings } from './automatedSettings'
import { setHex } from './setHex'

const SCENE_ROOT_KEYS = [
  'backgroundColor',
  'bloomEnabled',
  'cameraFov',
  'cameraLookAt',
  'cameraPos',
] as const
const SCENE_CONTENTS_KEYS = [
  'cameraFov',
  'cameraLookAt',
  'cameraPos',
  'flashEnabled',
  'handsEnabled',
  'handVideoEnabled',
  'keyboardScreenY',
  'noteRaysEnabled',
  'floorReflectionEnabled',
  'floatLightsEnabled',
  'notesEnabled',
] as const
import { recorder } from '../audio/recorder'
import { registerR3FStateGetter } from './exportBridge'
import { Keyboard, HIT_EDGE_CLIP_PLANES } from '../keyboard/Keyboard'
import { FallingNotes } from '../notes/FallingNotes'
import { NoteRays } from '../notes/NoteRays'
import { FloorReflection } from '../notes/FloorReflection'
import { FloatingLights } from '../notes/FloatingLights'
import { LandingFlashes } from '../notes/LandingFlashes'
import { HitParticles } from '../notes/HitParticles'
import { HitLine } from '../notes/HitLine'
import { Hands, HandsBlurComposerPass } from '../hands/Hands'
import { KEYBOARD_Y, KEYBOARD_LAYOUT, NOTE_HIT_Y } from '../keyboard/layout'
import { audioEngine } from '../audio/engine'
import { pauseSong, playSong, togglePlayback } from '../audio/playback'
import { EditTools } from './EditTools'
import { CameraControls, isCameraGestureActive } from './CameraControls'
import { StageBackground } from './StageBackgroundLayer'
import { OutputBlackFloor } from './OutputBlackFloor'
import { HandVideoLayer } from './HandVideoLayer'
import { useHandVideo } from '../video/handVideo'
import { applyFraming } from './framing'
import { PICK_PLANES } from './pickPlanes'

// On-screen preview tick rate when the user opts into the lighter
// 30 fps mode. The rendered MP4 export drives its own fps regardless
// (via `frameloop="never"` + explicit `advance()`), so this only
// affects the live preview — exports stay smooth either way.
const PREVIEW_FRAME_INTERVAL_MS = 1000 / 30

export function Scene() {
  const s = useSettingsSlice(SCENE_ROOT_KEYS)
  const highFps = useStore((st) => st.settings.previewHighFps)
  // Recorder state kept here just for prop drilling into SceneContents
  // (edit-mode gating).
  const [recState, setRecState] = useState(recorder.getState())
  useEffect(() => recorder.addListener(() => setRecState(recorder.getState())), [])
  // Ref to the underlying postprocessing BloomEffect — `BloomSync`
  // pushes pin-resolved intensity / threshold / smoothing / radius
  // into it every frame so the effect animates under the export's
  // `r3f.advance()` loop (which never re-renders React props).
  const bloomRef = useRef<BloomEffect>(null)
  return (
    <Canvas
      dpr={[1, 2]}
      gl={{ antialias: true, toneMapping: RENDERER_TONE_MAPPING }}
      camera={{ position: s.cameraPos, fov: s.cameraFov, near: 0.1, far: 100 }}
      frameloop={highFps ? 'always' : 'demand'}
      onCreated={({ camera, gl }) => {
        camera.lookAt(...s.cameraLookAt)
        // Black keys are clipped at the keyboard's back edge (see
        // Keyboard.tsx) so their tilted/extended rear can't poke a
        // coloured sliver above the keyboard into the falling-note lane.
        gl.localClippingEnabled = true
      }}
    >
      <color attach="background" args={[s.backgroundColor]} />
      {/* Pin driver mounts FIRST so its useFrame subscribes before any
          consumer's — same-priority R3F callbacks run in subscription
          (mount) order, so every consumer this frame reads a snapshot
          resolved against the current playhead. */}
      <AutomatedSettingsDriver />
      <BackgroundSync />
      <StageBackground />
      <SceneContents recState={recState} />
      {!highFps && <ThrottledTicker intervalMs={PREVIEW_FRAME_INTERVAL_MS} />}
      {s.bloomEnabled && (
        <EffectComposer>
          <HandsBlurComposerPass />
          <BloomSourceComposerPass />
          <MaskedBloom
            // @react-three/postprocessing types the ref as
            // `typeof BloomEffect` (the class) instead of an instance —
            // a known typings quirk. The runtime ref IS a BloomEffect
            // instance, which is what BloomSync needs, so cast here.
            ref={bloomRef as unknown as React.Ref<typeof BloomEffect>}
          />
          <BloomSync bloomRef={bloomRef} />
        </EffectComposer>
      )}
      <OutputBlackFloor />
    </Canvas>
  )
}

/**
 * Single per-frame driver: recomputes the pin-resolved settings
 * snapshot from the live base + `audioEngine.currentSongTime()` once
 * per frame. Mounted before every visual consumer so the snapshot is
 * fresh when they read it (R3F runs same-priority useFrames in mount
 * order). With zero pins the resolver returns `base` by reference, so
 * this is effectively free and changes nothing.
 */
function AutomatedSettingsDriver() {
  useFrame(() => {
    updateResolvedSettings()
  })
  return null
}

/**
 * Imperatively syncs `scene.background` to the pin-resolved background
 * colour each frame. The declarative `<color attach="background">`
 * still seeds the initial value (and the zero-pin steady state — the
 * resolved colour is then identical to it), but the offline exporter
 * only steps `r3f.advance()` and never re-renders React props, so the
 * per-frame imperative write is what makes the background animate in
 * the rendered MP4.
 */
function BackgroundSync() {
  const scene = useThree((s) => s.scene)
  const bg = useMemo(() => new THREE.Color(), [])
  useFrame(() => {
    setHex(bg, getResolvedSettings().backgroundColor)
    if (scene.background instanceof THREE.Color) {
      scene.background.copy(bg)
    } else {
      scene.background = bg.clone()
    }
  })
  return null
}

/**
 * Imperatively pushes pin-resolved Bloom params into the underlying
 * postprocessing `BloomEffect` each frame. React props on `<Bloom>`
 * cover the initial / zero-pin state; this write makes the values
 * animate through pins AND survive the export pass (which never
 * re-renders React, so prop-only Bloom params would freeze).
 *
 * `intensity` → effect.intensity; `radius` →
 * `mipmapBlurPass.radius`; threshold / smoothing →
 * `luminanceMaterial.threshold` / `.smoothing` (the same internal
 * properties react-three-postprocessing maps the props to).
 */
function BloomSync({ bloomRef }: { bloomRef: React.RefObject<BloomEffect | null> }) {
  useFrame(() => {
    const eff = bloomRef.current
    if (!eff) return
    const r = getResolvedSettings()
    ;(eff as MaskedBloomEffect).setParams({
      glowStrength: r.bloomGlowStrength,
      glowSize: r.bloomGlowSize,
      hazeAmount: r.bloomHazeAmount,
      hazeSize: r.bloomHazeSize,
      start: r.bloomStart,
      startSoftness: r.bloomStartSoftness,
      saturation: r.bloomSaturation,
    })
  })
  return null
}

/**
 * Beats `invalidate()` at a fixed cadence so `frameloop="demand"` still
 * advances per-frame animations (glow decay, custom-texture pan, FX
 * fade-outs) while the user is editing. Pointer events invalidate
 * automatically on top of this, so hover / drag stays responsive.
 */
function ThrottledTicker({ intervalMs }: { intervalMs: number }) {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => {
    const id = window.setInterval(() => invalidate(), intervalMs)
    return () => window.clearInterval(id)
  }, [intervalMs, invalidate])
  return null
}

function SceneContents({ recState }: { recState: 'idle' | 'recording' }) {
  const s = useSettingsSlice(SCENE_CONTENTS_KEYS)
  const transport = useStore((st) => st.transport)
  // Edit mode = not currently playing or recording. Mounting EditTools
  // (instead of PlayToggleArea) flips the meaning of every empty-area
  // click — "toggle play" becomes "select / range / add note". Live
  // performance / fast-forward UX stays untouched while playing. With
  // no song loaded the first added note bootstraps an empty song.
  const editMode = transport !== 'playing' && recState !== 'recording'
  // Hand video: real hands replace the virtual ones; the virtual keyboard
  // is hidden (still there for clicks and glow state) when the user asks.
  const handVideo = useHandVideo((st) => st.element !== null) && s.handVideoEnabled
  return (
    <>
      <ambientLight intensity={0.35} />
      <directionalLight position={[2, 6, 4]} intensity={0.8} />
      <CameraSync pos={s.cameraPos} lookAt={s.cameraLookAt} fov={s.cameraFov} screenY={s.keyboardScreenY} />
      <CameraControls />
      <R3FStateBridge />
      {editMode ? <EditTools /> : <PlayToggleArea />}
      <Keyboard />
      <KeyboardBackPanel />
      {handVideo && <HandVideoLayer />}
      {s.notesEnabled && <FallingNotes />}
      {s.notesEnabled && s.noteRaysEnabled && <NoteRays />}
      {s.floatLightsEnabled && <FloatingLights />}
      {s.flashEnabled && <LandingFlashes />}
      <HitParticles />
      <HitLine />
      {s.floorReflectionEnabled && <FloorReflection />}
      {s.handsEnabled && !handVideo && <Hands />}
    </>
  )
}

/**
 * Back panel behind the keys: a thin opaque black box that plugs the seams between the keys (so a light
 * `backgroundColor` can't bleed through as pale slivers) and closes the keyboard off from behind. Its top is at the
 * hit line (clipped there on screen like the keys, see `HIT_EDGE_CLIP_PLANES`); its bottom reaches a touch in front of
 * the keyboard's player edge. `raycast={() => null}` so it never intercepts editor / play-toggle clicks.
 */
const BACK_PANEL_FRONT_OVERHANG = 0.02
// Only needs enough z-thickness to act as an opaque surface plugging the inter-key seams. Anchored by its REAR face
// (`BACK_PANEL_BACK_Z`).
const BACK_PANEL_BACK_Z = -0.35
const BACK_PANEL_DEPTH = 0.01
const BACK_PANEL_COLOR = '#0c0c0c'
function KeyboardBackPanel() {
  const backTopY = NOTE_HIT_Y
  const backBottomY = KEYBOARD_Y - BACK_PANEL_FRONT_OVERHANG
  const backHeight = backTopY - backBottomY
  const backCenterY = (backTopY + backBottomY) / 2
  const noRaycast = useMemo(() => () => null, [])
  return (
    <mesh position={[0, backCenterY, BACK_PANEL_BACK_Z + BACK_PANEL_DEPTH / 2]} raycast={noRaycast}>
      <boxGeometry args={[KEYBOARD_LAYOUT.totalWidth, backHeight, BACK_PANEL_DEPTH]} />
      <meshStandardMaterial color={BACK_PANEL_COLOR} roughness={1} metalness={0} clippingPlanes={HIT_EDGE_CLIP_PLANES} />
    </mesh>
  )
}

/**
 * Invisible click regions above and below the keyboard. Short click toggles
 * play/pause; pressing-and-holding (>200ms) temporarily doubles the playback
 * rate and releasing restores the slider value. Sits behind the notes
 * (z < note z); notes have no event handlers so the raycast falls through.
 */
const HOLD_THRESHOLD_MS = 200

function PlayToggleArea() {
  const holdTimer = useRef<number | null>(null)
  const fastForwardActive = useRef(false)
  // Whether the song was already playing when the hold began. If false the
  // hold actively starts playback for the duration of the hold and the song
  // is paused again on release (preview / scrubbing behaviour).
  const wasPlayingBeforeHold = useRef(false)
  // Token to invalidate the async playSong() if the user releases mid-await.
  const holdToken = useRef(0)

  const stopFastForward = useCallback(() => {
    holdToken.current++
    if (holdTimer.current !== null) {
      clearTimeout(holdTimer.current)
      holdTimer.current = null
    }
    if (fastForwardActive.current) {
      fastForwardActive.current = false
      // Restore to whatever the slider currently says — user may have
      // changed it mid-hold.
      audioEngine.setRate(useStore.getState().settings.playbackRate)
      useStore.getState().setFastForward(false)
      // If we started playback because the hold began from a paused state,
      // pause it again now that the hold is over.
      if (!wasPlayingBeforeHold.current) {
        pauseSong()
      }
    }
  }, [])

  // Window-level cleanup so the rate always restores even if the pointer
  // leaves the mesh, the tab loses focus, or pointercancel fires.
  useEffect(() => {
    const onUp = () => stopFastForward()
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    window.addEventListener('blur', onUp)
    return () => {
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      window.removeEventListener('blur', onUp)
      stopFastForward()
    }
  }, [stopFastForward])

  const onPointerDown = (e: ThreeEvent<PointerEvent>) => {
    // Middle button is reserved for camera orbit and right button for the
    // browser context menu — only left clicks should toggle playback or
    // arm the press-and-hold fast-forward.
    if (e.nativeEvent.button !== 0) return
    e.stopPropagation()
    if (holdTimer.current !== null || fastForwardActive.current) return
    holdTimer.current = window.setTimeout(async () => {
      holdTimer.current = null
      const token = ++holdToken.current
      const { transport, settings } = useStore.getState()
      wasPlayingBeforeHold.current = transport === 'playing'
      audioEngine.setRate(settings.playbackRate * 2)
      fastForwardActive.current = true
      useStore.getState().setFastForward(true)
      if (!wasPlayingBeforeHold.current) {
        await playSong()
        // If the user released while playSong was awaiting (sample load /
        // AudioContext resume), the cleanup pauseSong already ran but
        // playSong then re-set transport to 'playing' — undo that.
        if (holdToken.current !== token) {
          pauseSong()
        }
      }
    }, HOLD_THRESHOLD_MS)
  }

  const onPointerUp = (e: ThreeEvent<PointerEvent>) => {
    if (e.nativeEvent.button !== 0) return
    e.stopPropagation()
    const wasArmed = holdTimer.current !== null
    const wasFastForward = fastForwardActive.current
    stopFastForward()
    // Short click (released before the hold timer fired) → treat as toggle.
    if (wasArmed && !wasFastForward) {
      void togglePlayback()
    }
  }

  return (
    <>
      {PICK_PLANES.map((p) => (
        <mesh key={p.name} position={p.position} onPointerDown={onPointerDown} onPointerUp={onPointerUp}>
          <planeGeometry args={p.size} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>
      ))}
    </>
  )
}

/**
 * Registers the R3F state with the export bridge for the lifetime of
 * the Canvas. The video exporter (src/export/renderVideo.ts) reads
 * gl/scene/camera/advance/set imperatively through the bridge, so this
 * has to live INSIDE the Canvas — `useThree` only resolves under a
 * Canvas's R3F context.
 */
function R3FStateBridge() {
  const get = useThree((s) => s.get)
  useEffect(() => registerR3FStateGetter(get), [get])
  return null
}

function CameraSync({
  pos,
  lookAt,
  fov,
  screenY,
}: {
  pos: [number, number, number]
  lookAt: [number, number, number]
  fov: number
  screenY: number
}) {
  const { camera } = useThree()
  // Non-pin (or zero-pin) path: apply on prop change so a slider drag
  // updates the camera immediately even while paused. With pins this
  // sets the base framing; the per-frame block below then overrides
  // with the resolved (interpolated) values.
  useEffect(() => {
    camera.position.set(...pos)
    if ('fov' in camera) {
      ;(camera as THREE.PerspectiveCamera).fov = fov
      ;(camera as THREE.PerspectiveCamera).updateProjectionMatrix()
      applyFraming(camera as THREE.PerspectiveCamera, {
        keyboardScreenY: screenY,
        cameraPos: pos,
        cameraLookAt: lookAt,
        cameraFov: fov,
      })
    }
    camera.lookAt(...lookAt)
  }, [camera, pos, lookAt, fov, screenY])
  // Follow the pin-resolved camera every frame. With zero pins the
  // resolved values equal the props, so position/fov writes are
  // idempotent and this collapses to the original "re-aim lookAt each
  // frame in case other code moved the camera" behaviour.
  const prevFov = useRef<number | null>(null)
  useFrame(() => {
    // While the user is actively orbiting / panning / wheel-dollying,
    // show the value the gesture is WRITING — the edit target: the
    // selected pin's snapshot (animatable) or base, identical to the
    // Inspector's `useEffectiveSetting`. Otherwise the playhead-time
    // resolver pulls the camera back to the interpolated state every
    // frame and the gesture can't actually move it. Idle / playback /
    // export (never a gesture) keep the time-resolved path untouched,
    // so pin animation preview and export parity are unchanged.
    let cp: readonly [number, number, number]
    let cl: readonly [number, number, number]
    let cf: number
    let cs: number
    if (isCameraGestureActive()) {
      const st = useStore.getState()
      const base = st.settings
      const kt = st.editingKeyframeTime
      const kf =
        kt !== null
          ? base.settingsKeyframes.find((p) => Math.abs(p.time - kt) < 1e-6)
          : undefined
      cp = (kf?.settings.cameraPos ?? base.cameraPos) as [number, number, number]
      cl = (kf?.settings.cameraLookAt ?? base.cameraLookAt) as [number, number, number]
      cf = kf?.settings.cameraFov ?? base.cameraFov
      cs = kf?.settings.keyboardScreenY ?? base.keyboardScreenY
    } else {
      const r = getResolvedSettings()
      cp = r.cameraPos
      cl = r.cameraLookAt
      cf = r.cameraFov
      cs = r.keyboardScreenY
    }
    const [px, py, pz] = cp
    const [lx, ly, lz] = cl
    camera.position.set(px, py, pz)
    if ('fov' in camera) {
      const persp = camera as THREE.PerspectiveCamera
      if (persp.fov !== cf || prevFov.current !== cf) {
        persp.fov = cf
        persp.updateProjectionMatrix()
        prevFov.current = cf
      }
      applyFraming(persp, {
        keyboardScreenY: cs,
        cameraPos: cp,
        cameraLookAt: cl,
        cameraFov: cf,
      })
    }
    camera.lookAt(lx, ly, lz)
  })
  return null
}
