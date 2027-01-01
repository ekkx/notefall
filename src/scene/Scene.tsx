import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import { EffectComposer } from '@react-three/postprocessing'
import { getEffectiveRatio, getPreviewQuality, isExporting, subscribePreviewQuality } from './previewQuality'
import { registerFilmed } from './filmState'
import { applyPhotoLook, photorealLoaded } from './photorealHost'
import { room, updateRoom } from './roomLight'
import { GlowMarks } from './GlowMarks'
import { BloomSourceComposerPass, MaskedBloom, RENDERER_TONE_MAPPING, type MaskedBloomEffect } from './bloomSource'
import type { BloomEffect } from 'postprocessing'
import * as THREE from 'three'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useStore, useSettingsSlice } from '../store'
import { getResolvedSettings, updateResolvedSettings } from './automatedSettings'
import { setHex } from './setHex'
import { mark } from './perfFlags'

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
  'cameraUp',
  'cameraFraming',
  'cameraShiftX',
  'cameraShiftY',
  'bloomEnabled',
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
import { Keyboard, KEYS_CUT_PLANES } from '../keyboard/Keyboard'
import { FallingNotes } from '../notes/FallingNotes'
import { NoteRays } from '../notes/NoteRays'
import { FloorReflection } from '../notes/FloorReflection'
import { FloatingLights } from '../notes/FloatingLights'
import { LandingFlashes } from '../notes/LandingFlashes'
import { HitParticles } from '../notes/HitParticles'
import { HitLine } from '../notes/HitLine'
import { HitBar } from '../notes/HitBar'
import { Hands, HandsBlurComposerPass } from '../hands/Hands'
import { KEYBOARD_Y, KEYBOARD_LAYOUT, NOTE_HIT_Y } from '../keyboard/layout'
import { audioEngine } from '../audio/engine'
import { pauseSong, playSong, togglePlayback } from '../audio/playback'
import { EditTools } from './EditTools'
import { CameraControls } from './CameraControls'
import { cameraMoving } from './cameraMoving'
import { StageBackground } from './StageBackgroundLayer'
import { CONTACT_ON, REAL } from './contactShading'
import { useRealLook } from './keyboardLook'
import { OutputBlackFloor } from './OutputBlackFloor'
import { HandVideoLayer } from './HandVideoLayer'
import { useHandVideo } from '../video/handVideo'
import { applyFraming, openFraming } from './framing'
import { PICK_PLANES, PICK_RAYCASTS } from './pickPlanes'
import { now } from '../audio/clock'
import { FirstDraws } from './FirstDraws'
import { FrameDriver, isSceneRunning } from './FrameDriver'
import { ContextWatch } from './ContextWatch'
import { useCanvasLife } from './canvasLife'
import { notesEndAt, standSheet } from './noteSheet'
import { WallAhead } from './WallAhead'
import { aside, WALL, type Wall } from './wallMade'
import { filmed, lensFov, placePlayerCamera, playerEyes, playerViewOn, useWall } from './playerView'
import { placeCamera } from './freeCamera'
import { isClassicUp } from './orbit'
import { editedSettings, onHead } from './cameraMove'
import type { Shown } from './cameraFlight'
import { KeysBack } from './KeysBack'
import { KeysEnd } from './KeysEnd'
import { SheetGroup } from './SheetGroup'
import { WallLight } from './WallLight'
import { KeysPlane } from './KeysPlane'
import { keepContextAttributes } from './glEpoch'
import { frameDemandInternals } from './frameDemand'

export function Scene() {
  const s = useSettingsSlice(SCENE_ROOT_KEYS)
  // Recorder state kept here just for prop drilling into SceneContents
  // (edit-mode gating).
  const [recState, setRecState] = useState(recorder.getState())
  useEffect(() => recorder.addListener(() => setRecState(recorder.getState())), [])
  // Ref to the underlying postprocessing BloomEffect — `BloomSync`
  // pushes pin-resolved intensity / threshold / smoothing / radius
  // into it every frame so the effect animates under the export's
  // `r3f.advance()` loop (which never re-renders React props).
  const bloomRef = useRef<BloomEffect>(null)
  // Preview-only look / speed options (dev panel; the defaults are the shipped values): see previewQuality.ts.
  // The MSAA option is applied to the mounted composer without re-rendering (rebuilding the composer left the scene undrawn): `bloomSource.tsx`.
  const dprCap = useSyncExternalStore(subscribePreviewQuality, getEffectiveRatio)
  // The keyboard look (scene/keyboardLook.ts): a switch makes a NEW canvas, so the other look's context, materials, passes and targets are gone, not hidden
  const photoreal = useRealLook()
  // the photoreal code (a chunk of its own, loaded before the look turns on; dev builds always have it): null while the standard look has never been asked to leave
  const P = photorealLoaded()
  // The new canvas starts with no key held: a switch while paused re-seeks to the same time, which makes the engine announce the notes sounding there again (lit keys, flashes).
  // The same for a scene made anew because its canvas could not draw any more (`canvasLife.ts`).
  const { canvas } = useCanvasLife()
  const lastLook = useRef(canvas === 0 ? photoreal : null)
  useEffect(() => {
    if (lastLook.current === photoreal) return
    lastLook.current = photoreal
    if (useStore.getState().transport === 'playing') return
    const id = window.setTimeout(() => {
      // checked when the timer fires: play pressed in the meantime, or an export that owns the clock, must not be seeked
      if (useStore.getState().transport === 'playing' || isExporting()) return
      const t = audioEngine.currentSongTime()
      audioEngine.seek(0)
      audioEngine.seek(t)
    }, 400)
    return () => window.clearTimeout(id)
  }, [photoreal])
  const [initialMsaa] = useState(() => getPreviewQuality().msaa)
  return (
    <Canvas
      key={photoreal ? 'photoreal' : 'standard'}
      dpr={[1, REAL && getPreviewQuality().filmed ? 2 : dprCap]}
      // `?real=1` with the filmed layer: every edge that needs multisampling (keys, case, hands) is drawn into the layer's own MSAA target and everything else
      // has analytic edges, so the canvas's own 4 samples (a stored + resolved 3200x1800 buffer a frame) would buy nothing. Fixed at creation.
      gl={{ antialias: !(REAL && getPreviewQuality().filmed) && !(import.meta.env.DEV && new URLSearchParams(location.search).get('noaa') === '1'), toneMapping: RENDERER_TONE_MAPPING }}
      camera={{ position: s.cameraPos, fov: s.cameraFov, near: 0.1, far: 100 }}
      frameloop="demand"
      onCreated={(state) => {
        const { camera, gl } = state
        keepContextAttributes(gl)
        // the photoreal canvas draws nothing until its programs are built (PhotoWarmup)
        if (photoreal) photorealLoaded()?.holdFirstFrames(state)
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
      {photoreal && P && <P.filmedLayer.FilmedBegin />}
      <BackgroundSync />
      <SceneContents recState={recState} />
      {s.bloomEnabled && (
        <EffectComposer multisampling={initialMsaa}>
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
      <FrameDriver />
      {(photoreal || import.meta.env.DEV) && P && <P.PreviewRatioController />}
      {photoreal && P && <P.PhotoWarmup />}
      <FirstDraws />
      <ContextWatch />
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
  useFrame((state) => {
    mark(state.gl, 'start')
    // Paused / export / first frame after idle: decides whether ambient integrators step (frameDemand.ts).
    const exporting = state.frameloop === 'never'
    frameDemandInternals.beginFrame(isSceneRunning(), exporting, now())
    updateResolvedSettings()
    const rs = getResolvedSettings()
    state.gl.toneMappingExposure = updateRoom(rs, REAL).exposure
    applyPhotoLook(rs)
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
      glowStrength: r.bloomGlowStrength * room.glow,
      glowSize: r.bloomGlowSize,
      hazeAmount: r.bloomHazeAmount * room.glow,
      hazeSize: r.bloomHazeSize,
      start: r.bloomStart,
      startSoftness: r.bloomStartSoftness,
      saturation: r.bloomSaturation,
    })
  })
  return null
}

function SceneContents({ recState }: { recState: 'idle' | 'recording' }) {
  const P = photorealLoaded()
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
  // the felt, the board and the wall's light, once there, stay: where nothing of them is seen they draw nothing, and made anew at each drag they would stop the picture
  const [wall, setWall] = useState<Wall>(WALL.none), needed = useWall()
  if (needed > wall) setWall(needed)
  const handVideo = useHandVideo((st) => st.element !== null) && s.handVideoEnabled
  return (
    <>
      <RoomLights />
      <CameraSync pos={s.cameraPos} lookAt={s.cameraLookAt} fov={s.cameraFov} screenY={s.keyboardScreenY} up={s.cameraUp} framing={s.cameraFraming} shiftX={s.cameraShiftX} shiftY={s.cameraShiftY} />
      {/* (after the camera of the frame, before all that asks what is behind the notes) */}
      <StageBackground />
      <CameraControls />
      <R3FStateBridge />
      {editMode ? <EditTools /> : <PlayToggleArea />}
      <Keyboard />
      <KeyboardBackPanel />
      <KeysBack />
      {handVideo && <HandVideoLayer />}
      {s.notesEnabled && <FallingNotes />}
      {s.notesEnabled && s.noteRaysEnabled && <NoteRays />}
      {s.floatLightsEnabled && <FloatingLights />}
      {s.flashEnabled && (
        <SheetGroup>
          <LandingFlashes />
        </SheetGroup>
      )}
      <HitParticles />
      <SheetGroup>
        <HitLine />
        <HitBar />
      </SheetGroup>
      {s.bloomEnabled && <GlowMarks />}
      {s.floorReflectionEnabled && !REAL && <FloorReflection />}
      {s.handsEnabled && !handVideo && <Hands />}
      {/* The contact maps and the skin prepass read this frame's hand poses, so their useFrames must run AFTER Hands'. R3F runs
          same-priority subscribers in the order they subscribed, and Hands mounts whenever hands are switched on (a project
          opening, the toggle), long after the first frame. A ContactPasses that stayed mounted would then run BEFORE it and draw
          the previous frame's hands: a shadow one frame late, and the last live frame's shadow on an export's frame 0. The key
          remounts it together with Hands (same commit, tree order), whatever the order of the toggles. The keys of the siblings must
          differ: with one shared key React keeps only one of them in its key map and the other is never unmounted (every re-render
          then left one more ContactPasses subscribed, each running all its passes every frame). */}
      {CONTACT_ON && P && <P.ContactPasses key={s.handsEnabled && !handVideo ? 'contact-with-hands' : 'contact-no-hands'} />}
      {s.handsEnabled && !handVideo && REAL && CONTACT_ON && P && <P.SkinSss />}
      <KeysEnd needed={wall >= WALL.edge} />
      {/* (these stay, with all that was made for them: only their turn is taken anew) */}
      <WallLight much={wall} turn={s.handsEnabled && !handVideo ? 'with-hands' : 'no-hands'} />
      <KeysPlane needed={wall >= WALL.raised} turn={s.handsEnabled && !handVideo ? 'with-hands' : 'no-hands'} />
      {REAL && P && <P.filmedLayer.FilmedLayer key={s.handsEnabled && !handVideo ? 'film-with-hands' : 'film-no-hands'} />}
      <WallAhead needed={needed} there={wall} mount={setWall} />
      {import.meta.env.DEV && REAL && P && <P.LightSourceOverlay />}
    </>
  )
}

/**
 * The light on keys, case and hands: the stage's, and beside it that of the room (`roomLight.ts`), which comes from the same sides. Photoreal has the light's color in its
 * materials (`photoLook.ts`).
 */
function RoomLights() {
  const ambient = useRef<THREE.AmbientLight>(null), lamp = useRef<THREE.DirectionalLight>(null)
  useFrame(() => {
    const [r, g, b] = room.tint.map((v) => 1 + room.added * (REAL ? 1 : v))
    ambient.current?.color.setRGB(r, g, b)
    lamp.current?.color.setRGB(r, g, b)
  })
  return (
    <>
      <ambientLight ref={ambient} intensity={0.35} />
      <directionalLight ref={lamp} position={[2, 6, 4]} intensity={0.8} />
    </>
  )
}

/**
 * Back panel behind the keys: a thin opaque black box that plugs the seams between the keys (so a light
 * `backgroundColor` can't bleed through as pale slivers) and closes the keyboard off from behind. Its top is at the
 * hit line (clipped there like the keys, see `KEYS_CUT_PLANES`); its bottom reaches a touch in front of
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
  const meshRef = useRef<THREE.Mesh>(null)
  useEffect(() => registerFilmed(meshRef.current), [])
  return (
    <mesh ref={meshRef} position={[0, backCenterY, BACK_PANEL_BACK_Z + BACK_PANEL_DEPTH / 2]} raycast={noRaycast}>
      <boxGeometry args={[KEYBOARD_LAYOUT.totalWidth, backHeight, BACK_PANEL_DEPTH]} />
      <meshStandardMaterial color={BACK_PANEL_COLOR} roughness={1} metalness={0} clippingPlanes={KEYS_CUT_PLANES} />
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

  const stopFastForward = useCallback(() => {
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
      const { transport, settings } = useStore.getState()
      wasPlayingBeforeHold.current = transport === 'playing'
      audioEngine.setRate(settings.playbackRate * 2)
      fastForwardActive.current = true
      useStore.getState().setFastForward(true)
      // (a release while this still waits for the samples pauses, which takes the start back)
      if (!wasPlayingBeforeHold.current) await playSong()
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
        <mesh key={p.name} position={p.position} visible={false} raycast={PICK_RAYCASTS[p.name]} onPointerDown={onPointerDown} onPointerUp={onPointerUp}>
          <planeGeometry args={p.size} />
          <meshBasicMaterial side={THREE.DoubleSide} />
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
  up,
  framing,
  shiftX,
  shiftY,
}: {
  pos: [number, number, number]
  lookAt: [number, number, number]
  fov: number
  screenY: number
  up: [number, number, number]
  framing: number
  shiftX: number
  shiftY: number
}) {
  const { camera } = useThree()
  // Non-pin (or zero-pin) path: apply on prop change so a slider drag
  // updates the camera immediately even while paused. With pins this
  // sets the base framing; the per-frame block below then overrides
  // with the resolved (interpolated) values.
  useEffect(() => {
    if (playerViewOn(useStore.getState().settings)) return
    camera.position.set(...pos)
    camera.up.set(...up)
    if ('fov' in camera) {
      ;(camera as THREE.PerspectiveCamera).fov = fov
      ;(camera as THREE.PerspectiveCamera).updateProjectionMatrix()
      applyFraming(camera as THREE.PerspectiveCamera, {
        keyboardScreenY: screenY,
        cameraPos: pos,
        cameraLookAt: lookAt,
        cameraUp: up,
        cameraFov: fov,
      }, framing, [shiftX, shiftY])
    }
    camera.lookAt(...lookAt)
  }, [camera, pos, lookAt, fov, screenY, up, framing, shiftX, shiftY])
  // Follow the pin-resolved camera every frame. With zero pins the
  // resolved values equal the props, so position/fov writes are
  // idempotent and this collapses to the original "re-aim lookAt each
  // frame in case other code moved the camera" behaviour.
  const prevFov = useRef<number | null>(null)
  useFrame(() => {
    // While the user moves the camera (cameraMove.ts), show what that WRITES: the edit target, i.e. the selected pin's snapshot (animatable) or base, identical to the
    // Inspector's `useEffectiveSetting`. Otherwise the playhead-time resolver pulls the camera back to the interpolated state
    // every frame and it can't actually be moved. Idle / playback / export (never a gesture) keep the time-resolved path untouched, so pin animation preview and export
    // parity are unchanged.
    const asked: Shown = cameraMoving() ? { ...editedSettings(), onHead: onHead() } : getResolvedSettings()
    const rs: Shown = aside.on ? { ...asked, cameraView: 'player', handVideoEnabled: false, notesAngle: aside.deg } : asked
    if (playerViewOn(rs)) {
      standSheet(rs.notesAngle, playerEyes().eye, false, notesEndAt(rs))
      openFraming(camera as THREE.PerspectiveCamera)
      placePlayerCamera(camera as THREE.PerspectiveCamera, rs.playerFov, [rs.playerYaw, rs.playerPitch])
      placeCamera(camera as THREE.PerspectiveCamera, 'head')
      return
    }
    const { cameraPos: cp, cameraLookAt: cl, cameraUp: cu, cameraFraming: cw, keyboardScreenY: cs } = rs
    standSheet(rs.notesAngle, cp, filmed(rs), notesEndAt(rs))
    let cf = rs.cameraFov
    const [px, py, pz] = cp
    const [lx, ly, lz] = cl
    camera.position.set(px, py, pz)
    camera.up.set(...cu)
    const free = !isClassicUp(cu) || cw !== 1
    if ('fov' in camera) {
      const persp = camera as THREE.PerspectiveCamera
      // (without the framing from above an upright picture opens the lens instead)
      if (cw !== 1) cf += (1 - cw) * (lensFov(persp.aspect, cf) - cf)
      if (persp.fov !== cf || prevFov.current !== cf) {
        persp.fov = cf
        persp.updateProjectionMatrix()
        prevFov.current = cf
      }
      applyFraming(persp, {
        keyboardScreenY: cs,
        cameraPos: cp,
        cameraLookAt: cl,
        cameraUp: cu,
        cameraFov: cf,
      }, cw, [rs.cameraShiftX, rs.cameraShiftY])
    }
    camera.lookAt(lx, ly, lz)
    placeCamera(camera as THREE.PerspectiveCamera, free ? rs : null, rs.onHead)
  })
  return null
}
