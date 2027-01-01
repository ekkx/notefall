import { patchKeyContact, REAL, onRealLookChange } from "../scene/contactShading";
import { emitterFade, EMITTER_ON } from "../scene/emitter";
import { KEY_SLOTS, slotU } from "./slotUniforms";
import { useMemo, useRef, useEffect, useCallback } from "react";
import * as THREE from "three";
import { startAudioContext } from "../audio/startContext";
import { hitLineColoring, NoteColorResolver, writeGradientUniforms } from "../notes/noteColor";
import { markLivePlay } from "../usage";
import { useFrame, useThree } from "@react-three/fiber";
import type { ThreeEvent } from "@react-three/fiber";
import {
  KEYBOARD_LAYOUT,
  KEYBOARD_Y,
  KEY_COUNT,
  MIDI_MAX,
  MIDI_MIN,
  NOTE_HIT_Y,
  WHITE_KEY_LENGTH,
  WHITE_KEY_WIDTH,
} from "./layout";
import { flashLights } from "./flashLights";
import {
  MODEL_BLACK_FRONT_Y,
  MODEL_BLACK_TOP_FROM_FRONT,
  MODEL_BLACK_TOP_Z,
  MODEL_HINGE_Y,
  MODEL_HINGE_Z,
} from "./modelLayout";
import {
  modelPressAngle,
  patchModelKeyAo,
  patchModelWhiteWoodSides,
  modelWoodBrightness,
  patchModelKeyNoDirectSpecular,
  modelEnvironment,
  MODEL_BLACK_ROUGHNESS,
  MODEL_BLACK_REFL_INTENSITY,
  useModelKeys,
} from "./modelKeys";
import { patchLineLight, setLineLight } from "./lineLight";
import {
  ACTIVE_SHADOW_GROW,
  BLACK_KEY_BOUNDS,
  BLACK_KEY_COUNT,
  BLACK_KEY_INDICES,
  LIGHT_BOOST_BASE,
  LIGHT_FALLOFF_X_BASE,
  LIGHT_FALLOFF_Y_BASE,
  LIGHT_Z,
  MAX_LIGHTS,
  SHADOW_HALO_BASE,
  patchWhiteKeyMaterial,
  hitLightUniforms,
  patchBlackKeyAreaLight,
  frontShadeUniform,
  type SharedLightUniforms,
} from "./whiteKeyShader";
import { usePcKeyboardInput } from "./pcInput";
import { retriggerDip } from "./retriggerDip";
import { edgeFromSoftness, keyGlassShared, keyNoteNow, noteKeyGlow, patchModelKeyGlass, type KeyGlassUniforms } from "./keyGlass";
import { defaultSettings, useStore, useSettingsSlice, HIT_LINE_DEFAULT_BRIGHTNESS } from "../store";
import { MAX_LIVE_VISIBLE_ABOVE_HIT } from "../scene/visibleTop";
import { getResolvedSettings } from "../scene/automatedSettings";
import { room } from "../scene/roomLight";
import { knobs as perfKnobs, shadowClusterLimits } from "../scene/perfKnobs";
import { caseMaterial, lightCase } from "./caseLacquer";
import { ensureKeyVis, fitUniforms, patchFilmGrain } from "../scene/photorealHost";

// Key labels: glyph height (world units, size 1). Black-key labels sit on
// the flat top face (past the front slope, within the tapered width) so
// they lie on the key instead of hovering over the slope.
const KEY_LABEL_HEIGHT = 0.2;
const BLACK_TOP_WIDTH = 0.0787;
const KEY_LABEL_COLOR = new THREE.Color();
const KEY_LABEL_LOCAL = new THREE.Matrix4();
const KEY_LABEL_MATRIX = new THREE.Matrix4();

const KEYBOARD_KEYS = [
  "blackKeyColor",
  "cameraFov",
  "cameraLookAt",
  "cameraPos",
  "hitLight",
  "photoLightIntensity",
  "photoLightEnabled",
  "photoLightFollowNote",
  "photoLightColor",
  "photoLightWhiten",
  "photoWhiteKeyColor",
  "photoBlackKeyColor",
  "hitLightEnabled",
  "hitLightFollowNote",
  "hitLightWidth",
  "hitLightReach",
  "hitLightWhiten",
  "hitLightColor",
  "keyboardBrightness",
  "whiteKeyFrontShade",
  "keyHitLineLight",
  "keyHitLineReach",
  "keyboardScreenY",
  "keyGlowColor",
  "keyGlowDecay",
  "keyGlowEnabled",
  "keyGlowFollowNote",
  "keyGlowStrength",
  "keyGlowBrightness",
  "keyGlowHaze",
  "keyLabelsEnabled",
  "keyLabelsMode",
  "keyLabelFormat",
  "keyLabelAccidental",
  "noteColor",
  "octaveLinesEnabled",
  "trackColors",
  "whiteKeyColor",
] as const;
import { audioEngine } from "../audio/engine";
import { clockEpoch, now } from "../audio/clock";
import {
  RETRIGGER_GLOW_FLOOR,
  RETRIGGER_GLOW_TC,
  RETRIGGER_LIFT_SECONDS,
  RETRIGGER_SONG_WINDOW,
  rebuildKeyGlow,
} from "./glowModel";
import { indexNotes, toRebuildNotes } from "../notes/rebuild";
import { ambientDt, ambientFrozen, keepAnimating, onFreezeChange } from "../scene/frameDemand";
import { NoteKeyTracks, handKeyPress } from "./keyPress";
import { registerFilmed } from "../scene/filmState";
import { clockJumped } from "../notes/seekDetect";
import { mapSongNotes } from "../hands/songNotes";
import { buildSpeedMap } from "../midi/speedMap";
import { endOnSheet, glowU, onSheetZ, stand } from "../scene/noteSheet";
import { SheetGroup } from "../scene/SheetGroup";
import { KEYS_CUT } from "../scene/footLine";
import { readable } from "../scene/freeCamera";
import { createLabelMesh, labelAtlas, LABEL_CELL_ASPECT, type LabelMesh } from "../notes/pitchLabels";

// Press animation: each key's group sits at its hinge and tilts about x by `modelPressAngle × p`; `p` eases toward 1
// while the key is held with time constant PRESS_TC.
const PRESS_TC = 0.022;
// The model keys reach 0.47 wu behind the hit line (the part a real piano hides under its fallboard): cut there (`KEYS_CUT`),
// and kept out of picking so a click above the line reaches the notes' editor, not a hidden key.
const MODEL_KEY_RAYCAST = function (this: THREE.Mesh, raycaster: THREE.Raycaster, hits: THREE.Intersection[]) {
  const all: THREE.Intersection[] = [];
  THREE.Mesh.prototype.raycast.call(this, raycaster, all);
  for (const h of all) if (h.point.y <= NOTE_HIT_Y) hits.push(h);
};
/** What ends the keys, their surround and the scene's back panel at the hit line. */
export const KEYS_CUT_PLANES = [KEYS_CUT];
/** Sheet z of the lines between the octaves, in the picture from above. */
const OCTAVE_LINE_Z = 0.02;

// Retrigger lift: a note-on that lands while the key is still (mostly)
// down — same-pitch notes with a tiny or zero gap, where the off and the
// next on can even arrive in the same frame — would leave the key looking
// held through both notes. Instead the key rises for RETRIGGER_LIFT_SECONDS
// before pressing again. Long enough for PRESS_TC to bring it nearly all
// the way up, and longer than one frame at 24 fps so exports show it too.
const RETRIGGER_PRESS_THRESHOLD = 0.35;
// (RETRIGGER_SONG_WINDOW, the glow's floor and time constant: keyboard/glowModel.ts, shared with the rebuild after a seek.)


// Target the hit lights' colour is lerped toward (hitLightWhiten).
const WHITE_LIGHT_TARGET = new THREE.Color(1, 1, 1);

// The hit lights (the piano's own light at a hit) light the keys AND the hands, independent of the flash sprite's
// settings: `hitLight` (uLightStrength = hitLight x base) scales the strength, `hitLightWidth` / `hitLightReach` (1 = base) the
// sideways / front falloff.
const KEY_LIGHT_STRENGTH_BASE = 0.5; // uLightStrength at hitLight = 1
// Photoreal has its own strength row (`photoLightIntensity`, default 0.8): the lit key's emitter radiance, 1 = the look's own. The standard `hitLight` is a
// different quantity (painted light), so each look reads only its own.
// `?real=1` (`emitNorm`): a lit key's emitter radiance has the luminance of the DEFAULT hit-light colour (the default note colour #87a5ff, not whitened: the
// look the owner tuned the sheet's radiance against), whatever the note colour is, so a dark blue note lights the keys as much as a pale one. Pure hue otherwise.
const EMIT_LUM_REF = (() => { const c = new THREE.Color("#87a5ff"); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; })();
/** largest factor the normalisation applies (a near-black note colour would otherwise ask for an absurd radiance) */
const EMIT_NORM_MAX = 24;
function emitterScale(r: number, g: number, b: number): number {
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 1e-5 ? Math.min(EMIT_NORM_MAX, EMIT_LUM_REF / lum) : 1;
}
// Per-slot colour of the key lights (the hands have their own, `flashLights.colors`).
let KEY_LIGHT_COLORS = new Float32Array(MAX_LIGHTS * 3);
onRealLookChange(() => { KEY_LIGHT_COLORS = new Float32Array(MAX_LIGHTS * 3) });
if (import.meta.env.DEV && typeof window !== "undefined") Object.assign(window as unknown as Record<string, unknown>, { __nfFL: flashLights });
// Scratch reused in the per-frame per-slot colour resolver so the lerp
// + hex parse don't allocate on every frame.
const LIGHT_COLOR_SCRATCH = new THREE.Color();

// What places a song's notes on the timeline clock (the same inputs the falling notes and the hands use).
const NOTE_MAP_KEYS = ["midiOffsetSec", "midiSpeedAutomation", "midiTrimStartSec", "midiTrimEndSec", "transpose"] as const;

export function Keyboard() {
  const settings = useSettingsSlice(KEYBOARD_KEYS);
  const song = useStore((s) => s.song);
  const mapSettings = useSettingsSlice(NOTE_MAP_KEYS);
  // Each key's press from the song's notes (used while no hands are shown): a pure function of the timeline clock.
  const [noteKeys, glowNotes] = useMemo(() => {
    if (!song) return [null, null] as const;
    const speedMap = buildSpeedMap(mapSettings.midiSpeedAutomation);
    const mapped = mapSongNotes(song, {
      speedMap,
      midiOffsetSec: mapSettings.midiOffsetSec,
      trimStartSec: mapSettings.midiTrimStartSec,
      trimEndSec: mapSettings.midiTrimEndSec ?? song.duration,
      transpose: mapSettings.transpose,
    });
    return [
      new NoteKeyTracks(mapped.map((e) => e.hn as { midi: number; on: number; off: number; velocity: number })),
      indexNotes(toRebuildNotes(mapped)),
    ] as const;
  }, [song, mapSettings]);
  const noteKeysRef = useRef(noteKeys);
  noteKeysRef.current = noteKeys;
  // The same notes per key, for the glow rebuild after a seek (and its bookkeeping: the song time last frame, a rebuild due).
  const glowNotesRef = useRef(glowNotes);
  glowNotesRef.current = glowNotes;
  const seekRef = useRef({ lastT: null as number | null, wasPlaying: false, force: true });
  const setLoadStatus = useStore((s) => s.setLoadStatus);
  const { gl } = useThree();

  // Hover counter + deferred reset: a horizontal cursor sweep across
  // adjacent key meshes fires OUT(prev) → OVER(next) pairs in either
  // order (R3F's order depends on raycast). Naively setting/clearing
  // the cursor flickers; counting+deferring keeps it stable.
  const hoverCountRef = useRef(0);
  const resetTimerRef = useRef<number | null>(null);
  const onKeyPointerOver = useCallback(() => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    hoverCountRef.current++;
    gl.domElement.style.cursor = "pointer";
  }, [gl]);
  const onKeyPointerOut = useCallback(() => {
    hoverCountRef.current = Math.max(0, hoverCountRef.current - 1);
    if (hoverCountRef.current === 0) {
      if (resetTimerRef.current !== null)
        window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = window.setTimeout(() => {
        resetTimerRef.current = null;
        if (hoverCountRef.current === 0) gl.domElement.style.cursor = "";
      }, 0);
    }
  }, [gl]);

  const glow = useMemo(() => new Float32Array(KEY_COUNT), []);
  // `?real=1`: each lit key's emitter radiance (0..0.6), ramping with the look's attack / release times; the key light, the black keys'
  // light and the hands all read it, so they start and end together
  const emit = useMemo(() => new Float32Array(KEY_COUNT), []);
  const emitShown = useMemo(() => new Float32Array(KEY_COUNT), []);
  if (import.meta.env.DEV && REAL && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfEmit = emitShown;
  const held = useMemo(() => new Uint8Array(KEY_COUNT), []);
  // Live input's press (touch / mouse / PC keyboard / MIDI device): eased toward the held keys, at the event (no future to look at).
  const press = useMemo(() => new Float32Array(KEY_COUNT), []);
  const liveHeld = useMemo(() => new Uint8Array(KEY_COUNT), []);
  // Scratch: the press the song's notes / the hands ask for this frame, and the one drawn.
  const songPress = useMemo(() => new Float32Array(KEY_COUNT), []);
  // When each key last let go (now() seconds): a note-on right after it is a retrigger.
  const lastOffAt = useMemo(() => new Float64Array(KEY_COUNT).fill(-1e9), []);
  // Absolute time until which a retriggered key is held up (see
  // RETRIGGER_LIFT_SECONDS). Reset on clock epoch like glow / press.
  const liftUntil = useMemo(() => new Float64Array(KEY_COUNT), []);
  // Glow as drawn this frame: `glow` scaled by `retriggerDip`, which dims
  // while a key lifts, so the emissive, black-key tint, and the light /
  // shadow on the white keys all dim with it. `glow` keeps integrating.
  const shownGlow = useMemo(() => new Float32Array(KEY_COUNT), []);
  const lastEpoch = useRef(clockEpoch());
  // Glass look: one set of uniforms per key material, and the smoke's integrated time phase.
  const glassRefs = useRef<(KeyGlassUniforms | null)[]>([]);
  const glassPhase = useRef({ t: 0, last: now() });
  // Scratch buffer for top-K light selection; allocated once to keep
  // useFrame allocation-free.
  const claimed = useMemo(() => new Uint8Array(KEY_COUNT), []);
  // `?real=1`: the lit keys of this frame (key indices) and how many slots the last frame wrote
  const litIdx = useMemo(() => new Uint8Array(KEY_COUNT), []);
  const lastSlotN = useRef(0);

  const meshRefs = useRef<(THREE.Mesh | null)[]>([]);
  // Group wraps each key with its origin at the hinge; animating the
  // group's rotation tilts the key during press.
  const keyGroupRefs = useRef<(THREE.Group | null)[]>([]);
  const matRefs = useRef<(THREE.MeshStandardMaterial | null)[]>([]);

  // Model keys (null while loading, or when they could not be loaded: nothing is drawn then).
  const model = useModelKeys();

  // Shared across every white-key material; in-place Float32Array updates
  // in useFrame propagate to all 52 materials via the {value} reference.
  const sharedLightUniforms = useMemo<SharedLightUniforms>(
    () => ({
      uBlackBounds: { value: BLACK_KEY_BOUNDS },
      // `?real=1`: one packed slot per possible lit key (slotUniforms.ts), shared with the hands. Normal app: the six strongest, shared with `flashLights`.
      ...(REAL
        ? { uLightA: slotU.uLightA, uLightB: slotU.uLightB, uLightN: slotU.uLightN }
        : { uLightXYs: { value: flashLights.xy }, uLightIntensities: { value: flashLights.intensities }, uLightColors: { value: KEY_LIGHT_COLORS }, uLightPc: { value: new Float32Array(MAX_LIGHTS) } }),
      uLightStrength: { value: 0 },
      uBlackGlow: { value: new Float32Array(BLACK_KEY_COUNT) },
      uActiveShadowGrow: { value: ACTIVE_SHADOW_GROW },
      uLightBoost: { value: LIGHT_BOOST_BASE },
      uFalloffX: { value: LIGHT_FALLOFF_X_BASE },
      uFalloffY: { value: LIGHT_FALLOFF_Y_BASE },
      uShadowHalo: { value: SHADOW_HALO_BASE },
      // Per-slot tint, packed as [r,g,b] × MAX_LIGHTS. Each slot can
      // carry its own (per-track) colour so simultaneously-active keys
      // from different tracks light the keyboard in different hues.
    }),
    [],
  );

  // One material per model key: the white ones take the shading / light patch (their mesh frame is the key's hinge, so
  // `uMeshOriginXY` + position is the key's point in the keyboard frame).
  const modelMaterials = useMemo(() => {
    if (!model) return null;
    return KEYBOARD_LAYOUT.keys.map((k, i) => {
      // No specular from the scene's generic lights (specularIntensity 0, no metalness, no environment): only diffuse
      // shading plus the visible sources (hit-line and flash light terms, glow) reach these keys.
      // Black keys alone may reflect: a low-roughness environment reflection, never the scene lights' own specular.
      const reflect = k.isBlack;
      const mat = new THREE.MeshPhysicalMaterial({
        color: k.isBlack ? (REAL ? settings.photoBlackKeyColor : settings.blackKeyColor) : (REAL ? settings.photoWhiteKeyColor : settings.whiteKeyColor),
        roughness: reflect ? MODEL_BLACK_ROUGHNESS : 1,
        metalness: 0,
        specularIntensity: reflect ? 1 : 0,
        // The key meshes have no underside (open edges along their bottoms) and are cut at the hit line: drawing both
        // sides keeps them solid-looking from below and shows a closed end where they are cut.
        side: THREE.DoubleSide,
      });
      if (reflect && REAL) {
        // `?real=1`: no generic environment; the emitters' analytic glint (patchBlackKeyAreaLight) and a dim dark room instead
        mat.specularIntensity = 0;
        patchBlackKeyAreaLight(mat, sharedLightUniforms, k.x);
      } else if (reflect) {
        mat.envMap = modelEnvironment(gl);
        mat.envMapIntensity = MODEL_BLACK_REFL_INTENSITY;
        patchModelKeyNoDirectSpecular(mat);
        patchBlackKeyAreaLight(mat, sharedLightUniforms);
      }
      mat.clippingPlanes = KEYS_CUT_PLANES;
      if (!k.isBlack) {
        patchWhiteKeyMaterial(
          mat,
          {
            uMeshOriginXY: { value: new THREE.Vector2(k.x, MODEL_HINGE_Y) },
            uLightZ: { value: LIGHT_Z },
            uBlackKeyTop: { value: MODEL_BLACK_TOP_Z },
          },
          sharedLightUniforms,
        );
        patchModelWhiteWoodSides(mat);
      }
      patchModelKeyAo(mat, model.ao, i);
      patchKeyContact(mat);
      glassRefs.current[i] = patchModelKeyGlass(mat, k.x, k.isBlack);
      patchLineLight(mat, k.isBlack);
      patchFilmGrain(mat);
      return mat;
    });
    // Initial colours from settings; later updates flow through useFrame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, sharedLightUniforms, gl]);
  useEffect(
    () => () => {
      for (const m of modelMaterials ?? []) m.dispose();
    },
    [modelMaterials],
  );

  const caseLacquer = useMemo(() => caseMaterial(KEYS_CUT_PLANES), []);
  useEffect(() => () => caseLacquer.dispose(), [caseLacquer]);

  // Mirror imperatively-created key materials into matRefs[] so the
  // per-frame color/emissive loop reaches them like declarative refs do.
  useEffect(() => {
    for (let i = 0; i < KEY_COUNT; i++) {
      const m = modelMaterials?.[i];
      if (m) matRefs.current[i] = m;
    }
  }, [modelMaterials]);

  const activePointers = useRef<
    Map<number, { midi: number; release: () => void }>
  >(new Map());
  // Pending midi during async audio init; cleared on pointerup so a release
  // during loading doesn't leak a stuck note.
  const pendingMidi = useRef<Map<number, number>>(new Map());

  // Per-key track index of the latest note-on. -1 = no track / live
  // input. The render loop reads this to look up the per-track tint
  // from settings.trackColors so the glow matches the colour of the
  // falling note that triggered it.
  const lastTrack = useMemo(() => {
    const a = new Int32Array(KEY_COUNT);
    a.fill(-1);
    return a;
  }, []);
  // Song note id of that note-on (-1 = live input), for per-note random colours.
  const lastNoteId = useMemo(() => {
    const a = new Int32Array(KEY_COUNT);
    a.fill(-1);
    return a;
  }, []);
  const colorResolver = useMemo(() => new NoteColorResolver(), []);
  const lastHitHex = useRef<string | null>(null);
  const [keyColorCache, whiteColor, blackColor] = useMemo(
    () => [{ white: "", black: "", brightness: NaN }, new THREE.Color(), new THREE.Color()] as [
      { white: string; black: string; brightness: number },
      THREE.Color,
      THREE.Color,
    ],
    [],
  );
  // A real pause freezes every key's glow / press / dip where it is; a key event on a key (the user plays it, a seek
  // lights or releases it) lets that key's own state move again from there. A resume lets all go.
  const stilled = useMemo(() => new Uint8Array(KEY_COUNT), []);
  useEffect(
    () =>
      onFreezeChange((frozen) => {
        stilled.fill(frozen ? 1 : 0);
      }),
    [stilled],
  );
  useEffect(() => {
    // held[] is a refcount, not a flag — back-to-back retriggers may emit
    // on/off in either order within a frame; counting handles overlap.
    const off = audioEngine.addKeyListener((ev) => {
      const idx = ev.midi - MIDI_MIN;
      if (idx < 0 || idx >= KEY_COUNT) return;
      stilled[idx] = 0;
      if (ev.type === "on") {
        const t = now();
        // A song note's key is placed by the notes (keyPress.ts), not by this listener; a retrigger shows in the glow's dip. Live input
        // keeps the eased press and its lift.
        const retrigger = ev.id === undefined
          ? press[idx] > RETRIGGER_PRESS_THRESHOLD
          : held[idx] > 0 || t - lastOffAt[idx] < RETRIGGER_SONG_WINDOW;
        if (retrigger && t >= liftUntil[idx]) {
          liftUntil[idx] = t + RETRIGGER_LIFT_SECONDS;
        }
        glow[idx] = Math.max(glow[idx], 0.5 + ev.velocity * 0.6);
        held[idx]++;
        lastTrack[idx] = ev.track ?? -1;
        lastNoteId[idx] = ev.id ?? -1;
      } else {
        held[idx] = Math.max(0, held[idx] - 1);
        lastOffAt[idx] = now();
      }
    });
    const offLive = audioEngine.addLiveListener((ev) => {
      if (ev.type !== "noteOn" && ev.type !== "noteOff") return;
      const idx = ev.midi - MIDI_MIN;
      if (idx < 0 || idx >= KEY_COUNT) return;
      stilled[idx] = 0;
      liveHeld[idx] = ev.type === "noteOn" ? liveHeld[idx] + 1 : Math.max(0, liveHeld[idx] - 1);
    });
    return () => {
      off();
      offLive();
    };
  }, [glow, held, press, liveHeld, liftUntil, lastOffAt, lastTrack, lastNoteId, stilled]);

  // Window-level release so dragging off the canvas still stops the note.
  useEffect(() => {
    const onUp = (e: PointerEvent) => {
      const id = e.pointerId;
      const entry = activePointers.current.get(id);
      if (entry) {
        entry.release();
        activePointers.current.delete(id);
      }
      pendingMidi.current.delete(id);
    };
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);

  const ensureAudio = useCallback(async () => {
    if (audioEngine.isReady()) return true;
    const status = useStore.getState().loadStatus;
    if (status.state === "loading") {
      while (useStore.getState().loadStatus.state === "loading") {
        await new Promise((r) => setTimeout(r, 50));
      }
      return audioEngine.isReady();
    }
    setLoadStatus({ state: "loading", loaded: 0, total: 1 });
    try {
      await audioEngine.init((p) =>
        setLoadStatus({ state: "loading", loaded: p.loaded, total: p.total }),
      );
      setLoadStatus({ state: "ready" });
      return true;
    } catch {
      setLoadStatus({ state: "idle" });
      return false;
    }
  }, [setLoadStatus]);

  const triggerForPointer = useCallback((pointerId: number, midi: number) => {
    const prev = activePointers.current.get(pointerId);
    if (prev) {
      if (prev.midi === midi) return;
      prev.release();
      activePointers.current.delete(pointerId);
    }
    const handle = audioEngine.triggerKey(midi, 0.78);
    if (!handle) return;
    activePointers.current.set(pointerId, { midi, release: handle.release });
  }, []);

  const onPointerDown = useCallback(
    async (e: ThreeEvent<PointerEvent>, midi: number) => {
      // Middle button is reserved for camera orbit/pan
      // (see scene/CameraControls.tsx) — don't trigger the key.
      if (e.nativeEvent.button === 1) return;
      e.stopPropagation();
      const id = e.pointerId;
      markLivePlay(e.nativeEvent.pointerType === "touch" ? "touch" : "mouse");

      // Release implicit pointer capture (touch sets it automatically) so
      // pointerEnter on sibling keys fires while dragging.
      const target = e.nativeEvent.target as Element | null;
      if (
        target &&
        typeof target.hasPointerCapture === "function" &&
        target.hasPointerCapture(id)
      ) {
        try {
          target.releasePointerCapture(id);
        } catch {
          /* ignored */
        }
      }

      startAudioContext();

      if (audioEngine.isReady()) {
        triggerForPointer(id, midi);
        return;
      }

      // Track intent through async load. pointerEnter may update the desired
      // midi; pointerup clears the entry so we trigger nothing on release.
      pendingMidi.current.set(id, midi);
      const ready = await ensureAudio();
      if (!pendingMidi.current.has(id)) return;
      const targetMidi = pendingMidi.current.get(id)!;
      pendingMidi.current.delete(id);
      if (!ready) return;
      triggerForPointer(id, targetMidi);
    },
    [ensureAudio, triggerForPointer],
  );

  const onPointerEnter = useCallback(
    (e: ThreeEvent<PointerEvent>, midi: number) => {
      const id = e.pointerId;
      if (pendingMidi.current.has(id)) {
        pendingMidi.current.set(id, midi);
        return;
      }
      if (activePointers.current.has(id)) {
        triggerForPointer(id, midi);
      }
    },
    [triggerForPointer],
  );

  usePcKeyboardInput(ensureAudio);

  // Pitch labels on the keys: one instanced mesh under the keyboard group,
  // each label placed in its key group's frame so it tilts with the press.
  const rootRef = useRef<THREE.Group>(null);
  const keyLabelsRef = useRef<LabelMesh | null>(null);
  const filmedRef = useRef<THREE.Group>(null);
  useEffect(() => registerFilmed(filmedRef.current), []);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const labels = createLabelMesh(KEY_COUNT);
    labels.mesh.visible = false;
    root.add(labels.mesh);
    keyLabelsRef.current = labels;
    return () => {
      root.remove(labels.mesh);
      labels.dispose();
      keyLabelsRef.current = null;
    };
  }, []);

  useFrame(({ frameloop, gl }, delta) => {
    ensureKeyVis(gl, frameloop, BLACK_KEY_BOUNDS);

    // Pin-resolved settings for every animatable key in this pass.
    // Non-animatable toggles (keyGlowEnabled / keyGlowFollowNote /
    // flashEnabled / flashFollowNote) keep reading the React `settings`
    // slice. Zero pins ⇒ `rs` is the live settings object by reference,
    // so every value below is bit-identical to the pre-pin code.
    const rs = getResolvedSettings();
    colorResolver.update(rs);
    const noteHexAt = (i: number): string => {
      const t = lastTrack[i];
      const id = lastNoteId[i];
      return colorResolver.hex(i + MIDI_MIN, t < 0 ? undefined : t, id < 0 ? undefined : id);
    };
    // A clock swap (the exporter installing its virtual clock) starts a
    // new timeline. The engine already sent note-offs for everything
    // sounding, but glow / press only decay over `keyGlowDecay`, so keys
    // lit by playback right before Export stayed lit in the video's
    // opening frames. Drop them so the render starts from a dark keyboard.
    const epoch = clockEpoch();
    if (epoch !== lastEpoch.current) {
      lastEpoch.current = epoch;
      glow.fill(0);
      emit.fill(0);
      seekRef.current.force = true;
      seekRef.current.lastT = null;
      glassPhase.current.t = 0;
      glassPhase.current.last = now();
      press.fill(0);
      lastOffAt.fill(-1e9);
      liftUntil.fill(0);
      retriggerDip.fill(1);
    }
    const nowSec = now();
    // photoreal: the overall brightness row is gone, so the look reads the default (a hidden setting, or a keyframe of it, must not change it)
    const brightness = REAL ? defaultSettings.keyboardBrightness : rs.keyboardBrightness * room.stage;
    // each look reads its own key colours
    const whiteHex = REAL ? rs.photoWhiteKeyColor : rs.whiteKeyColor;
    const blackHex = REAL ? rs.photoBlackKeyColor : rs.blackKeyColor;
    if (keyColorCache.white !== whiteHex || keyColorCache.black !== blackHex || keyColorCache.brightness !== brightness) {
      keyColorCache.white = whiteHex;
      keyColorCache.black = blackHex;
      keyColorCache.brightness = brightness;
      whiteColor.set(whiteHex).multiplyScalar(brightness);
      blackColor.set(blackHex).multiplyScalar(brightness);
    }
    {
      const gp = glassPhase.current;
      gp.t = (gp.t + ambientDt(Math.min(Math.max(nowSec - gp.last, 0), 0.1))) % 1000;
      gp.last = nowSec;
      keyGlassShared.uGlassTime.value = gp.t;
      keyGlassShared.uGlassTexture.value = Math.max(0, rs.keyGlowHaze);
      keyGlassShared.uGlassEdge.value = Math.max(0, rs.keyGlowEdge);
      keyGlassShared.uGlassEdgeFrom.value = edgeFromSoftness(rs.keyGlowEdgeSoftness);
    }
    // (the shade toward the player is that of the stage's lamp: the room's light has none)
    frontShadeUniform.value = REAL ? 0 : rs.whiteKeyFrontShade * (1 - room.share);
    modelWoodBrightness.value = brightness;
    lightCase(gl.toneMappingExposure);
    {
      // Hit-line light on the keys: the line's own colour.
      const { gradient, hex } = hitLineColoring(rs);
      writeGradientUniforms(hitLightUniforms as unknown as Parameters<typeof writeGradientUniforms>[0], gradient);
      if (hex !== lastHitHex.current) {
        hitLightUniforms.uHitColor.value.set(hex);
        lastHitHex.current = hex;
      }
      hitLightUniforms.uHitReach.value = rs.keyHitLineReach;
      // `?real=1`: the hit line is a virtual layer and no longer lights the keys' backs (dev panel: Real light > "Hit line lights the keys")
      hitLightUniforms.uHitLight.value = rs.hitLineEnabled && rs.hitLineStyle === "line" && !REAL
        ? rs.keyHitLineLight * Math.min(rs.hitLineBrightness / HIT_LINE_DEFAULT_BRIGHTNESS, 2)
        : 0;
      setLineLight(rs, 1 - glowU.uGlowOver.value);
    }
    const pressK = 1 - Math.exp(-delta / Math.max(0.005, PRESS_TC));
    // The press the song asks for: the fingers' (hands shown) or the notes' (a pure function of the clock).
    {
      const tSong = audioEngine.currentSongTime();
      if (!handKeyPress.fill?.(tSong, songPress)) {
        const nk = noteKeysRef.current;
        if (nk) nk.fill(tSong, songPress);
        else songPress.fill(0);
      }
    }
    // The playhead jumped (seek, scrub, loop, an export starting): the glow of every key is what playing the song up to here
    // leaves (glowModel.ts); nothing of this runs while time just advances.
    {
      const sk = seekRef.current;
      const songT = audioEngine.currentSongTime();
      const playing = audioEngine.isPlaying();
      let due = sk.force;
      if (sk.lastT !== null) {
        if (clockJumped(songT, sk.lastT, playing, sk.wasPlaying, 0.75)) due = true;
      }
      sk.lastT = songT;
      sk.wasPlaying = playing;
      if (due) {
        sk.force = false;
        const keys = glowNotesRef.current;
        if (keys) {
          rebuildKeyGlow(keys, songT, rs.keyGlowDecay, 1 / 60, nowSec - songT, { glow, dip: retriggerDip, liftUntil, lastOffAt });
        } else {
          glow.fill(0);
          retriggerDip.fill(1);
        }
        press.fill(0);
        stilled.fill(ambientFrozen() ? 1 : 0);
        // The keys' light (the lit-sheet emitters, read by the keys, the black keys and the hands) is what the notes sounding at the new
        // time say: on for a held key, off for the rest, with no attack or release carried across the jump. (The seek's own key events have
        // already counted held[]; the stilled keys above would otherwise keep the old time's emitters for as long as the pause lasts.)
        if (REAL) {
          for (let i = 0; i < KEY_COUNT; i++) {
            emit[i] = held[i] ? EMITTER_ON : 0;
            emitShown[i] = emit[i] * retriggerDip[i];
          }
        }
      }
    }
    const dipK = 1 - Math.exp(-delta / RETRIGGER_GLOW_TC);
    for (let i = 0; i < KEY_COUNT; i++) {
      if (stilled[i]) {
        // Frozen by a pause: glow, press and dip stay as they were.
        shownGlow[i] = glow[i] * retriggerDip[i];
        if (REAL) emitShown[i] = emit[i] * retriggerDip[i];
      } else {
        const decay = rs.keyGlowDecay;
        const target = held[i] ? Math.max(glow[i], 0.6) : 0;
        const k1 = 1 - Math.exp(-delta / Math.max(0.01, decay));
        glow[i] += (target - glow[i]) * k1;

        const lifting = nowSec < liftUntil[i];
        retriggerDip[i] += ((lifting ? RETRIGGER_GLOW_FLOOR : 1) - retriggerDip[i]) * dipK;
        shownGlow[i] = glow[i] * retriggerDip[i];
        if (REAL) {
          if (held[i]) {
            const tau = Math.max(0.001, emitterFade.attack);
            emit[i] += (EMITTER_ON - emit[i]) * (1 - Math.exp(-delta / tau));
          } else if (emit[i] > 0) {
            // Release: a straight ramp to zero over `release` seconds (0 = off within the frame), the same everywhere on the key. An exponential
            // fade spends most of its time at low brightness, where the lit area contracts toward the source (the faint outer part sinks under
            // the display's black first), which read as the light shrinking away; a ramp passes through it at the same speed as the rest.
            const rel = emitterFade.release;
            emit[i] = rel > 1e-4 ? Math.max(0, emit[i] - (EMITTER_ON / rel) * delta) : 0;
          }
          emitShown[i] = emit[i] * retriggerDip[i];
          if (held[i] ? Math.abs(EMITTER_ON - emit[i]) > 0.002 : emit[i] > 0) keepAnimating();
        }

        const pressTarget = liveHeld[i] && !lifting ? 1 : 0;
        press[i] += (pressTarget - press[i]) * pressK;
        // Paused rendering: a key still lit, held, pressed or dipping keeps frames coming until it settles.
        // (A key the song still holds at the pause stays lit but is settled, so it does not count.)
        if (Math.abs(target - glow[i]) > 0.001 || Math.abs(pressTarget - press[i]) > 0.0005 || Math.abs(retriggerDip[i] - 1) > 0.001) keepAnimating();
      }

      const mat = matRefs.current[i];
      const k = KEYBOARD_LAYOUT.keys[i];
      const group = keyGroupRefs.current[i];
      if (group) {
        // The keys hinge about x at their real pivot.
        group.position.z = MODEL_HINGE_Z;
        group.rotation.x = modelPressAngle(k.isBlack) * Math.max(press[i], songPress[i]);
      }
      if (!mat) continue;

      // The two key colours are parsed once per change, not once per key per frame.
      mat.color.copy(k.isBlack ? blackColor : whiteColor);
      // (the small room a black key mirrors is as bright as the light in it)
      if (k.isBlack && !REAL) mat.envMapIntensity = MODEL_BLACK_REFL_INTENSITY * room.mirrored * room.stage;
      const e = shownGlow[i];
      // photoreal draws no key glow (the lit keys' emitters light the key; the setting is kept for the standard look)
      const glowOn = e > 0.001 && settings.keyGlowEnabled && !REAL;
      const gu = glassRefs.current[i];
      if (gu) {
        // Strength blends between the key's own look and the full glow (a lower strength brings the key back toward
        // plain white / black instead of darkening it); brightness darkens or brightens the glow's colour itself.
        const amount = Math.min(1, Math.max(0, rs.keyGlowStrength));
        gu.uGlass.value = glowOn ? Math.min(1, e * 1.7) * amount : 0;
        if (glowOn) {
          // Resolve the glow tint per-key: in "follow note" mode, the colour
          // of the most recent note-on on this key (notes/noteColor.ts);
          // the explicit `keyGlowColor` mode stays global.
          gu.uGlassColor.value.set(settings.keyGlowFollowNote ? noteHexAt(i) : rs.keyGlowColor);
          // (not the room's: a lit key shines in the dark too)
          gu.uGlassGain.value = Math.min(2, rs.keyboardBrightness / defaultSettings.keyboardBrightness);
          gu.uGlassBright.value = Math.max(0, rs.keyGlowBrightness);
        }
        noteKeyGlow(i, k.isBlack, gu);
      }
      const sounds = Math.min(1, REAL ? emitShown[i] / EMITTER_ON : e * 1.7);
      if (sounds > 0.001) LIGHT_COLOR_SCRATCH.set(noteHexAt(i)).toArray(keyNoteNow, 4 * i);
      keyNoteNow[4 * i + 3] = sounds > 0.001 ? sounds : 0;


    }

    // (normal app only: `?real=1` fills the packed slots below)
    const lightXYs = REAL ? flashLights.xy : sharedLightUniforms.uLightXYs!.value;
    const lightIntensities = REAL ? flashLights.intensities : sharedLightUniforms.uLightIntensities!.value;
    const blackGlow = sharedLightUniforms.uBlackGlow.value;
    // each look reads its own light settings (photoreal: `photoLight*`)
    const keyLightOn = REAL ? settings.photoLightEnabled : settings.hitLightEnabled;
    const lightColorHex = REAL ? rs.photoLightColor : rs.hitLightColor;
    const widthS = Math.max(0.05, rs.hitLightWidth);
    const reachS = Math.max(0.05, rs.hitLightReach);
    sharedLightUniforms.uLightStrength.value = keyLightOn
      ? (REAL ? rs.photoLightIntensity : rs.hitLight) * KEY_LIGHT_STRENGTH_BASE
      : 0;
    sharedLightUniforms.uLightBoost.value = LIGHT_BOOST_BASE;
    sharedLightUniforms.uFalloffX.value = LIGHT_FALLOFF_X_BASE / (widthS * widthS);
    sharedLightUniforms.uFalloffY.value = LIGHT_FALLOFF_Y_BASE / (reachS * reachS);
    sharedLightUniforms.uShadowHalo.value = SHADOW_HALO_BASE;
    // The hands are lit by the same hit lights as the keys (hitLight* settings): same strength, falloff and colour
    // source; the flash sprite's settings no longer reach them. Off with the hit lights.
    flashLights.strength = keyLightOn ? (REAL ? rs.photoLightIntensity : rs.hitLight) * KEY_LIGHT_STRENGTH_BASE : 0;
    flashLights.boost = LIGHT_BOOST_BASE;
    flashLights.falloffX = LIGHT_FALLOFF_X_BASE / (widthS * widthS);
    flashLights.falloffY = LIGHT_FALLOFF_Y_BASE / (reachS * reachS);
    // Per-slot light colour: the colour of the key's most recent note-on when following the note, else the
    // explicit hitLightColor. The keys' is lifted toward white by hitLightWhiten; the hands keep the colour as it
    // is in the standard look (photoreal fills both from photoLight*). Lerps run in scratch colours, no allocation.
    const lightColors = REAL ? flashLights.colors : sharedLightUniforms.uLightColors!.value;
    const followNote = REAL ? settings.photoLightFollowNote : settings.hitLightFollowNote;
    const keyFollow = followNote;
    const keyWhiten = REAL ? rs.photoLightWhiten : rs.hitLightWhiten;
    LIGHT_COLOR_SCRATCH.set(keyFollow ? rs.noteColor : lightColorHex);
    const fallbackR = LIGHT_COLOR_SCRATCH.r;
    const fallbackG = LIGHT_COLOR_SCRATCH.g;
    const fallbackB = LIGHT_COLOR_SCRATCH.b;
    LIGHT_COLOR_SCRATCH.lerp(WHITE_LIGHT_TARGET, keyWhiten);
    const keyFallbackR = LIGHT_COLOR_SCRATCH.r;
    const keyFallbackG = LIGHT_COLOR_SCRATCH.g;
    const keyFallbackB = LIGHT_COLOR_SCRATCH.b;
    for (let bk = 0; bk < BLACK_KEY_COUNT; bk++) {
      blackGlow[bk] = Math.min(1, (REAL ? emitShown : shownGlow)[BLACK_KEY_INDICES[bk]]);
    }
    if (keyLightOn && REAL) {
      // Every lit key is one slot (packed, uncapped). The keys and the hands read the
      // same slots, at the same level (no retrigger dip on either); the colour is the note's, lifted toward white, with the same luminance for every note colour.
      const A = slotU.uLightA.value;
      const B = slotU.uLightB.value;
      const keyOf = emit;
      const kSlots = import.meta.env.DEV && frameloop !== "never" ? perfKnobs.keySlots : KEY_SLOTS;
      const hSlots = import.meta.env.DEV && frameloop !== "never" ? perfKnobs.handSlots : KEY_SLOTS;
      const cap = Math.min(KEY_SLOTS, Math.max(kSlots, hSlots));
      let nc = 0;
      for (let i = 0; i < KEY_COUNT; i++) {
        if (keyOf[i] > 0.005) litIdx[nc++] = i;
      }
      // strongest first (ties: the lower key): only matters when a cap or a per-consumer limit drops some
      if (nc > 1 && (nc > cap || nc > kSlots || nc > hSlots)) {
        for (let a = 1; a < nc; a++) {
          const ia = litIdx[a], va = keyOf[ia];
          let b = a - 1;
          while (b >= 0 && keyOf[litIdx[b]] < va) { litIdx[b + 1] = litIdx[b]; b--; }
          litIdx[b + 1] = ia;
        }
      }
      const n = Math.min(nc, cap);
      LIGHT_COLOR_SCRATCH.set(keyFollow ? rs.noteColor : lightColorHex).lerp(WHITE_LIGHT_TARGET, keyWhiten);
      for (let slot = 0; slot < n; slot++) {
        const bestI = litIdx[slot];
        const k4 = slot * 4;
        const key = KEYBOARD_LAYOUT.keys[bestI];
        const iKey = slot < kSlots ? Math.min(1, keyOf[bestI]) : 0;
        const iHand = slot < hSlots ? Math.min(1, emit[bestI]) : 0;
        A[k4] = key.x;
        A[k4 + 1] = iKey;
        A[k4 + 2] = key.midi % 12;
        A[k4 + 3] = iHand;
        const hex = keyFollow ? noteHexAt(bestI) : undefined;
        if (hex) LIGHT_COLOR_SCRATCH.set(hex).lerp(WHITE_LIGHT_TARGET, keyWhiten);
        else LIGHT_COLOR_SCRATCH.set(keyFollow ? rs.noteColor : lightColorHex).lerp(WHITE_LIGHT_TARGET, keyWhiten);
        let cr = LIGHT_COLOR_SCRATCH.r, cg = LIGHT_COLOR_SCRATCH.g, cb = LIGHT_COLOR_SCRATCH.b;
        {
          const f = emitterScale(cr, cg, cb);
          cr *= f; cg *= f; cb *= f;
        }
        // strength (Customize "Strength"): the colour is the slot's radiance, keys and hands read the same; 1 = the look's own
        const hs = rs.photoLightIntensity;
        B[k4] = cr * hs; B[k4 + 1] = cg * hs; B[k4 + 2] = cb * hs;
        // dev mirrors (the light-source overlay reads them)
        lightXYs[slot * 2] = key.x; lightXYs[slot * 2 + 1] = WHITE_KEY_LENGTH;
        lightIntensities[slot] = A[k4 + 1];
        flashLights.handIntensities[slot] = iHand;
        lightColors[slot * 3] = cr; lightColors[slot * 3 + 1] = cg; lightColors[slot * 3 + 2] = cb;
      }
      for (let s2 = n; s2 < Math.min(KEY_SLOTS, lastSlotN.current); s2++) { lightIntensities[s2] = flashLights.handIntensities[s2] = 0; }
      lastSlotN.current = n;
      slotU.uLightN.value = n;
      // The hands' shadow clusters: runs of adjacent lit keys (consecutive slots, ascending x) share one shadow march per run (skinReal.ts); an export, and the top quality, share nothing.
      {
        const C = slotU.uLightC.value;
        const lim = shadowClusterLimits(frameloop === "never");
        fitUniforms.uLobeMin.value = lim.lobeMin;
        const maxSpan = lim.span * WHITE_KEY_WIDTH, maxGap = lim.gap * WHITE_KEY_WIDTH;
        let head = 0, id = 0;
        for (let slot = 0; slot < n; slot++) {
          const x = A[slot * 4];
          const last = slot === n - 1;
          const nextJoins = !last && maxSpan > 0 && A[(slot + 1) * 4] - x >= 0 && A[(slot + 1) * 4] - x <= maxGap && A[(slot + 1) * 4] - A[head * 4] <= maxSpan;
          if (nextJoins) continue;
          const x0 = A[head * 4], x1 = x;
          for (let m = head; m <= slot; m++) { C[m * 4] = (x0 + x1) / 2; C[m * 4 + 1] = (x1 - x0) / 2; C[m * 4 + 2] = id; }
          id++;
          head = slot + 1;
        }
      }
    } else if (keyLightOn) {
      claimed.fill(0);
      // Perf knobs (dev panel; an export keeps all slots): the strongest lit keys come first, so a lower cap drops the weakest light. keySlots / handSlots cap each consumer.
      const kSlots = import.meta.env.DEV && frameloop !== "never" ? perfKnobs.keySlots : MAX_LIGHTS;
      const hSlots = import.meta.env.DEV && frameloop !== "never" ? perfKnobs.handSlots : MAX_LIGHTS;
      const nSlots = Math.min(MAX_LIGHTS, Math.max(kSlots, hSlots));
      for (let s = nSlots; s < MAX_LIGHTS; s++) lightIntensities[s] = flashLights.handIntensities[s] = 0;
      // Top-K selection sort: 6 × 88 = 528 comparisons per frame.
      for (let slot = 0; slot < nSlots; slot++) {
        let bestI = -1;
        let bestVal = 0.005;
        for (let i = 0; i < KEY_COUNT; i++) {
          if (claimed[i]) continue;
          const v = (REAL ? emitShown : shownGlow)[i];
          if (v > bestVal) {
            bestVal = v;
            bestI = i;
          }
        }
        if (bestI < 0) {
          for (let s = slot; s < MAX_LIGHTS; s++) lightIntensities[s] = flashLights.handIntensities[s] = 0;
          break;
        }
        claimed[bestI] = 1;
        lightIntensities[slot] = slot < kSlots ? Math.min(1, bestVal) : 0;
        flashLights.handIntensities[slot] = slot < hSlots ? Math.min(1, (REAL ? emit : glow)[bestI]) : 0;
        lightXYs[slot * 2] = KEYBOARD_LAYOUT.keys[bestI].x;
        sharedLightUniforms.uLightPc!.value[slot] = KEYBOARD_LAYOUT.keys[bestI].midi % 12;
        lightXYs[slot * 2 + 1] = WHITE_KEY_LENGTH;
        // Per-slot colour: the colour of this key's most recent note-on
        // when following the note; else the fallback above (only the keys' is lifted toward white).
        const c3 = slot * 3;
        const handOverride = followNote ? noteHexAt(bestI) : undefined;
        const handColors = flashLights.colors;
        if (handOverride) {
          LIGHT_COLOR_SCRATCH.set(handOverride);
          handColors[c3] = LIGHT_COLOR_SCRATCH.r;
          handColors[c3 + 1] = LIGHT_COLOR_SCRATCH.g;
          handColors[c3 + 2] = LIGHT_COLOR_SCRATCH.b;
        } else {
          handColors[c3] = fallbackR;
          handColors[c3 + 1] = fallbackG;
          handColors[c3 + 2] = fallbackB;
        }
        const keyOverride = keyFollow ? noteHexAt(bestI) : undefined;
        if (keyOverride) {
          LIGHT_COLOR_SCRATCH.set(keyOverride).lerp(WHITE_LIGHT_TARGET, keyWhiten);
          lightColors[c3] = LIGHT_COLOR_SCRATCH.r;
          lightColors[c3 + 1] = LIGHT_COLOR_SCRATCH.g;
          lightColors[c3 + 2] = LIGHT_COLOR_SCRATCH.b;
        } else {
          lightColors[c3] = keyFallbackR;
          lightColors[c3 + 1] = keyFallbackG;
          lightColors[c3 + 2] = keyFallbackB;
        }
      }
    } else {
      if (REAL) { slotU.uLightN.value = 0; lastSlotN.current = 0; }
      for (let slot = 0; slot < MAX_LIGHTS; slot++) {
        lightIntensities[slot] = flashLights.handIntensities[slot] = 0;
      }
    }


    const keyLabels = keyLabelsRef.current;
    if (keyLabels) {
      keyLabels.mesh.visible = settings.keyLabelsEnabled;
      if (settings.keyLabelsEnabled) writeKeyLabels(keyLabels, rs);
    }
  });

  function writeKeyLabels(labels: LabelMesh, rs: ReturnType<typeof getResolvedSettings>) {
    const atlas = labelAtlas(settings.keyLabelFormat, settings.keyLabelAccidental);
    const u = labels.material.uniforms;
    u.uAtlas.value = atlas.texture;
    u.uOutline.value = 0;
    const offset = Math.max(rs.keyLabelOffset, 0);
    const colors = labels.colors;
    KEY_LABEL_COLOR.set(rs.keyLabelWhiteColor).convertLinearToSRGB();
    const wr = KEY_LABEL_COLOR.r, wg = KEY_LABEL_COLOR.g, wb = KEY_LABEL_COLOR.b;
    KEY_LABEL_COLOR.set(rs.keyLabelBlackColor).convertLinearToSRGB();
    const opacity = Math.min(Math.max(rs.keyLabelOpacity, 0), 1);
    const size = Math.max(rs.keyLabelSize, 0.05);
    const mode = settings.keyLabelsMode;
    const text = readable(true);
    const out = labels.mesh.instanceMatrix.array as Float32Array;
    let n = 0;
    for (let i = 0; i < KEY_COUNT; i++) {
      const k = KEYBOARD_LAYOUT.keys[i];
      if (mode === "c" ? k.midi % 12 !== 0 : mode === "white" && k.isBlack) continue;
      const group = keyGroupRefs.current[i];
      if (!group) continue;
      group.updateMatrix();
      const faceW = k.isBlack ? BLACK_TOP_WIDTH : k.width * 0.8;
      const h = Math.min(KEY_LABEL_HEIGHT * size, faceW / atlas.textAspect[i]);
      // The group is the hinge, MODEL_HINGE_Y behind the front edge, MODEL_HINGE_Z below the white tops.
      const front = (k.isBlack ? MODEL_BLACK_FRONT_Y + MODEL_BLACK_TOP_FROM_FRONT : 0) - MODEL_HINGE_Y;
      const top = (k.isBlack ? MODEL_BLACK_TOP_Z : 0) - MODEL_HINGE_Z;
      KEY_LABEL_LOCAL.makeScale(h * LABEL_CELL_ASPECT * text.x, h * text.y, 1).setPosition(
        0,
        front + offset + h / 2,
        top + 0.001,
      );
      KEY_LABEL_MATRIX.multiplyMatrices(group.matrix, KEY_LABEL_LOCAL).toArray(out, n * 16);
      labels.glyphs[n] = i;
      labels.alphas[n] = opacity;
      colors[n * 3] = k.isBlack ? KEY_LABEL_COLOR.r : wr;
      colors[n * 3 + 1] = k.isBlack ? KEY_LABEL_COLOR.g : wg;
      colors[n * 3 + 2] = k.isBlack ? KEY_LABEL_COLOR.b : wb;
      n++;
    }
    labels.commit(n);
  }

  const octaveDividerMaterial = useMemo(
    () => new THREE.MeshBasicMaterial({ color: "#3a3a3a", transparent: true, toneMapped: false, depthWrite: false }),
    [],
  );
  useEffect(() => () => octaveDividerMaterial.dispose(), [octaveDividerMaterial]);
  // (seen along the sheet they would sweep over the whole picture with the smallest turn)
  const octaveDividersRef = useRef<THREE.Group>(null);
  useFrame(() => {
    octaveDividerMaterial.opacity = 0.45 * stand.faced;
    // (they end at the hit line as the notes do: scene/footLine.ts)
    const z = onSheetZ(OCTAVE_LINE_Z);
    octaveDividersRef.current?.position.set(0, KEYBOARD_Y + endOnSheet(z) - NOTE_HIT_Y, z);
  });
  // X positions of B→C octave boundaries.
  const octaveDividerXs = useMemo(() => {
    const xs: number[] = [];
    for (let midi = MIDI_MIN; midi <= MIDI_MAX; midi++) {
      if (((midi % 12) + 12) % 12 !== 11) continue;
      const k = KEYBOARD_LAYOUT.keys[midi - MIDI_MIN];
      xs.push(k.x + WHITE_KEY_WIDTH / 2);
    }
    return xs;
  }, []);

  // Octave dividers run from the keyboard's back edge past the top of any
  // view (the same cap the falling notes use).
  const dividerLength = MAX_LIVE_VISIBLE_ABOVE_HIT;

  return (
    <>
    <group ref={rootRef} position={[0, KEYBOARD_Y, 0]}>
      {/* the filmed part (case + keys): drawn into the filmed layer's own target, see scene/filmedLayer.tsx */}
      <group ref={filmedRef}>
      {model && (
        // The black case around the keys. Whole pieces beside and in front of the keys; the file already ends at the hit line. Never picked.
        <mesh geometry={model.surround} material={caseLacquer} raycast={() => null} dispose={null} />
      )}
      <group name="keys">
      {model &&
        modelMaterials &&
        KEYBOARD_LAYOUT.keys.map((k, i) => (
          <group
            key={k.midi}
            ref={(g) => (keyGroupRefs.current[i] = g)}
            position={[k.x, MODEL_HINGE_Y, MODEL_HINGE_Z]}
          >
            <mesh
              ref={(m) => (meshRefs.current[i] = m)}
              geometry={model.geometry[i]}
              material={modelMaterials[i]}
              raycast={MODEL_KEY_RAYCAST}
              dispose={null}
              onPointerDown={(e) => onPointerDown(e, k.midi)}
              onPointerEnter={(e) => onPointerEnter(e, k.midi)}
              onPointerOver={onKeyPointerOver}
              onPointerOut={onKeyPointerOut}
            />
          </group>
        ))}
      </group>
      </group>
    </group>
    <SheetGroup>
      <group ref={octaveDividersRef} position={[0, KEYBOARD_Y, OCTAVE_LINE_Z]}>
        {settings.octaveLinesEnabled &&
          octaveDividerXs.map((x, i) => (
            <mesh
              key={`octave-divider-${i}`}
              position={[x, WHITE_KEY_LENGTH + dividerLength / 2, 0]}
            >
              <planeGeometry args={[0.008, dividerLength]} />
              <primitive object={octaveDividerMaterial} attach="material" />
            </mesh>
          ))}
      </group>
    </SheetGroup>
    </>
  );
}
