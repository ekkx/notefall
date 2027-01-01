import { useEffect, useRef, useState, type ReactNode, type ComponentProps, useLayoutEffect, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import clsx from 'clsx'
import { useStore, defaultSettings, type Settings } from '../store'
import { audioEngine } from '../audio/engine'
import { matchingRoom, ROOM_ORDER, ROOM_PRESETS, type RoomId } from '../audio/reverbConfig'
import {
  BoundColorRow,
  BoundSliderRow,
  BoundSwitchRow,
  ColorRow,
  Detail,
  SearchableBlock,
  SearchGroup,
  useSearchQuery,
  SearchProvider,
  Section,
  SelectRow,
  SliderRow,
  useEffectiveSetting,
  LookAnchorContext,
  BoundCountRow,
} from './controls'
import { GradientStops, removeGradientStop } from './look/GradientStops'
import { PresetSwatch } from './look/PresetSwatch'
import { ReorderColorRows } from './look/ReorderColorRows'
import { ImagePicker } from './look/ImagePicker'
import { VideoPicker } from './look/VideoPicker'
import { useHandVideo } from '../video/handVideo'
import { PLAYER_FOV, usePlayerView } from '../scene/playerView'
import { importHandVideo, pickAndImportHandVideo, type ActionResult } from '../projects/actions'
import { openHandVideoSetup } from '../video/setup'
import { useBarColors, useEffectiveLook } from './look/useLookState'
import { VelocityCurveEditor } from './VelocityCurveEditor'
import { MasterGainRow } from './MasterGain'
import { PianoSoundRows, useSoundfontPlays } from './PianoSoundRows'
import { Button, Icon, IconButton, Panel, GEOMETRY, SegmentedControl, usePresence } from './kit'
import { useShell } from './shell/uiState'
import { useHandVideoSetupOpen, useTakeInProgress } from './shell/takeFocus'
import { useIdle } from './shell/idle'
import { useCustomTexture } from '../notes/customTexture'
import { setVideoAspect, useVideoAspectOptions } from './videoAspect'
import { CAMERA_LIMITS } from '../scene/cameraLimits'
import { editedCamera } from '../scene/cameraMove'
import { askForWall, WALL } from '../scene/wallMade'
import { cameraOf, kept, type Orbit } from '../scene/orbit'
import { setHandsEnabled, setKeyGlowEnabled } from '../hands/setHandsEnabled'
import { setFloorReflectionEnabled } from '../notes/setFloorReflectionEnabled'
import { getHandsStatus, subscribeHandsStatus } from '../hands/handsStatus'
import { handsErrorText, wayOut } from './handsError'
import { HandsRow } from './look/HandsRow'
import {
  STAGE_BACKGROUND_ACCEPTED_TYPES,
  useStageBackground,
} from '../scene/stageBackground'
import { useStageBackgroundVideo } from '../scene/stageBackgroundVideo'
import { showAlert } from './confirm'
import {
  GRADIENT_COLOR_KEYS,
  GRADIENT_POS_KEYS,
  hitLineKeysOf,
  type HitLineId,
  HIT_LINE_GRADIENT_COLOR_KEYS,
  HIT_LINE_GRADIENT_POS_KEYS,
  RANDOM_COLOR_KEYS,
} from '../notes/noteColor'
import { EqPanel } from './EqPanel'
import { useRealLook } from '../scene/keyboardLook'
import { track } from '../usage'
import { KeyboardLookSection } from './look/LookChips'
import { CameraFinishSection, ColorGradeSection, PhotoKeyLightSection, SkinToneRows, StandardOnlyLines } from './look/PhotoRowsLazy'
import {
  NOTE_LOOK_PRESETS,
  matchNoteLookPreset,
  lightsForMaterialSwitch,
} from '../notes/looks/noteLook'

// Short alias used for the per-row `defaultValue` props that wire up
// double-click-to-reset on every control.
const def = defaultSettings

// ── Atomic settings mutation helpers ─────────────────────────────────
//
// Each section below mutates settings by name without going through a
// shared `update(patch)` closure — that closure captured the whole
// `settings` object and forced Inspector to subscribe to all of it. The
// Bound* row wrappers subscribe per-key internally, and these helpers
// give the few hand-rolled callsites the same begin/end bracketing
// without forcing a wide subscription on the parent component.
function atomicUpdate(patch: Partial<Settings>): void {
  const s = useStore.getState()
  s.beginSettingsEdit()
  s.updateSettings(patch)
  s.endSettingsEdit()
}

// ── Sub-group ────────────────────────────────────────────────────────
//
// Rows that are parameters OF the control immediately above them — a
// texture preset, a wave toggle, a glow toggle — rather than siblings of
// it. Without the rule they sit at the same level as everything else in
// the section and nothing says what they belong to.
//
// Section-level "Enabled" switches deliberately do NOT get one: the
// section header already groups their rows, so wrapping the whole body
// would add a rule and no information.
//
// Every child returns null when the Inspector's search filter excludes
// it, at which point the wrapper collapses to zero height and the rule
// goes with it instead of being left behind over empty space.
// `label` names the parent control. Rows inside drop the redundant
// prefix from what they display — "Intensity" under a Glow toggle, not
// "Glow Intensity" — and `SearchGroup` folds the name back in for the
// Inspector's search, so typing "glow" still finds every row under it.
// `heading` also shows the label above the group, for groups that have
// no parent control naming them (the note-look parameter groups); it
// hides while searching so a filtered-out group leaves no stray title.
function SubGroup({ label, heading, children }: { label: string; heading?: boolean; children: ReactNode }) {
  const query = useSearchQuery()
  return (
    <div className="grid gap-3 empty:hidden">
      {heading && !query && <div className="pt-1 text-label text-ink">{label}</div>}
      <SearchGroup label={label}>{children}</SearchGroup>
    </div>
  )
}

// ── Video shape ──────────────────────────────────────────────────────
function VideoAspectRow() {
  const { t } = useTranslation('inspector')
  const value = useEffectiveSetting('videoAspect')
  const options = useVideoAspectOptions()
  return (
    <SelectRow
      label={t('row.videoAspect')}
      value={value}
      options={options}
      onChange={setVideoAspect}
      defaultValue={def.videoAspect}
      scopeKey="videoAspect"
    />
  )
}

// ── Camera section ───────────────────────────────────────────────────
/** The angle at which the notes come down, and the mirror: the board behind the keys, which mirrors, stands only with raised notes. */
function NotesAngleRows() {
  const { t } = useTranslation('inspector')
  const raised = useEffectiveSetting('notesAngle') > 0
  return (
    <>
      <BoundSliderRow label={t('view.notesAngle')} settingKey="notesAngle" min={0} max={90} step={1} format={(v) => `${Math.round(v)}°`} />
      {raised && <BoundSliderRow label={t('view.mirror')} settingKey="keysMirror" min={0} max={2} step={0.01} />}
    </>
  )
}
function CameraSection() {
  const { t } = useTranslation('inspector')
  // (these say when the camera has changed; what it is comes from where a hand on the picture reads it too)
  useEffectiveSetting('cameraPos')
  useEffectiveSetting('cameraLookAt')
  useEffectiveSetting('cameraUp')
  const { orbit } = editedCamera()
  const { distance, heading, height, target } = orbit
  const write = (change: Partial<Orbit>) => atomicUpdate(cameraOf(kept({ ...orbit, ...change })))
  const writePivot = (axis: 0 | 1 | 2, value: number) => {
    const to: Orbit['target'] = [...target]
    to[axis] = value
    write({ target: to })
  }
  return (
    <>
      <SliderRow
        label={t('camera.distance')}
        value={distance}
        min={CAMERA_LIMITS.distance.min}
        max={CAMERA_LIMITS.distance.max}
        step={0.1}
        onChange={(v) => write({ distance: v })}
        defaultValue={def.cameraPos[2]}
        scopeKey="cameraPos"
      />
      <SliderRow
        label={t('camera.horizontal')}
        value={heading}
        min={CAMERA_LIMITS.horizontalDeg.min}
        max={CAMERA_LIMITS.horizontalDeg.max}
        step={1}
        onChange={(v) => write({ heading: v })}
        format={(v) => `${Math.round(v)}°`}
        defaultValue={0}
        scopeKey="cameraPos"
      />
      <SliderRow
        label={t('camera.vertical')}
        value={height}
        min={CAMERA_LIMITS.verticalDeg.min}
        max={CAMERA_LIMITS.verticalDeg.max}
        step={1}
        onChange={(v) => write({ height: v })}
        format={(v) => `${Math.round(v)}°`}
        defaultValue={90}
        scopeKey="cameraPos"
      />
      <SliderRow
        label={t('camera.pivotX')}
        value={target[0]}
        min={CAMERA_LIMITS.pivotX.min}
        max={CAMERA_LIMITS.pivotX.max}
        step={0.05}
        onChange={(v) => writePivot(0, v)}
        defaultValue={def.cameraLookAt[0]}
        scopeKey="cameraLookAt"
      />
      <SliderRow
        label={t('camera.pivotY')}
        value={target[1]}
        min={CAMERA_LIMITS.pivotY.min}
        max={CAMERA_LIMITS.pivotY.max}
        step={0.05}
        onChange={(v) => writePivot(1, v)}
        defaultValue={def.cameraLookAt[1]}
        scopeKey="cameraLookAt"
      />
      <SliderRow
        label={t('camera.pivotZ')}
        value={target[2]}
        min={CAMERA_LIMITS.pivotZ.min}
        max={CAMERA_LIMITS.pivotZ.max}
        step={0.05}
        onChange={(v) => writePivot(2, v)}
        defaultValue={def.cameraLookAt[2]}
        scopeKey="cameraLookAt"
      />
    </>
  )
}

// ── Notes: track color rows ──────────────────────────────────────────
function TrackColorRows() {
  const { t: tr } = useTranslation('inspector')
  const song = useStore((st) => st.song)
  const trackColors = useEffectiveSetting('trackColors')
  const noteColor = useEffectiveSetting('noteColor')
  const noteTracks =
    song?.tracks.map((t, idx) => ({ t, idx })).filter(({ t }) => t.hasNotes) ?? []
  if (noteTracks.length === 0) {
    return <BoundColorRow label={tr('row.color')} settingKey="noteColor" />
  }
  // The base colour stays editable: it colours live playing and every
  // track without its own colour.
  return (
    <>
      <BoundColorRow label={tr('coloring.baseColor')} settingKey="noteColor" />
      <p className="text-caption text-ink-faint">{tr('coloring.baseColorHint')}</p>
      {noteTracks.map(({ t, idx }) => {
        const key = String(idx)
        const hasOverride = trackColors[key] !== undefined
        const value = trackColors[key] ?? noteColor
        return (
          <ColorRow
            key={idx}
            label={t.name}
            value={value}
            onChange={(v) =>
              atomicUpdate({ trackColors: { ...trackColors, [key]: v } })
            }
            defaultValue={noteColor}
            isModified={hasOverride}
            onReset={
              hasOverride
                ? () => {
                    const next = { ...trackColors }
                    delete next[key]
                    atomicUpdate({ trackColors: next })
                  }
                : undefined
            }
          />
        )
      })}
    </>
  )
}

// ── Notes: colouring (solid + per-track / gradient / random palette) ──
function NoteColorControls() {
  const { t } = useTranslation('inspector')
  const mode = useStore((st) => st.settings.noteColorMode)
  const stops = useStore((st) => Math.round(st.settings.noteGradientStops))
  const count = useStore((st) => Math.round(st.settings.noteRandomCount))
  const randomBy = useStore((st) => st.settings.noteRandomBy)
  return (
    <>
      <SelectRow
        label={t('coloring.type')}
        value={mode}
        options={[
          { value: 'solid', label: t('coloring.modes.solid') },
          { value: 'gradient', label: t('coloring.modes.gradient') },
          { value: 'random', label: t('coloring.modes.random') },
          { value: 'hand', label: t('coloring.modes.hand') },
        ]}
        onChange={(v) => atomicUpdate({ noteColorMode: v })}
        defaultValue={def.noteColorMode}
        scopeKey="noteColorMode"
      />
      {mode === 'solid' && <TrackColorRows />}
      {mode === 'hand' && (
        <SubGroup label={t('coloring.modes.hand')}>
          <BoundColorRow label={t('coloring.leftHand')} settingKey="noteHandColorL" />
          <BoundColorRow label={t('coloring.rightHand')} settingKey="noteHandColorR" />
          <HandsRow />
        </SubGroup>
      )}
      {mode === 'gradient' && (
        <SubGroup label={t('coloring.modes.gradient')}>
          <BoundCountRow label={t('coloring.stops')} settingKey="noteGradientStops" min={2} max={5} />
          <BoundSliderRow label={t('coloring.softness')} settingKey="noteGradientSoftness" min={0} max={1} step={0.01} />
          <GradientStops
            label={t('coloring.modes.gradient')}
            colorKeys={GRADIENT_COLOR_KEYS}
            posKeys={GRADIENT_POS_KEYS}
            count={stops}
            countKey="noteGradientStops"
            softnessKey="noteGradientSoftness"
            angleKey="noteGradientAngle"
          />
          <GradientStopRows colorKeys={GRADIENT_COLOR_KEYS} posKeys={GRADIENT_POS_KEYS} countKey="noteGradientStops" count={stops} />
          <BoundSliderRow label={t('coloring.angle')} settingKey="noteGradientAngle" min={0} max={360} step={1} />
        </SubGroup>
      )}
      {mode === 'random' && (
        <SubGroup label={t('coloring.modes.random')}>
          <SelectRow
            label={t('coloring.randomBy')}
            value={randomBy}
            options={[
              { value: 'note', label: t('coloring.randomBys.note') },
              { value: 'pitch', label: t('coloring.randomBys.pitch') },
              { value: 'pitchClass', label: t('coloring.randomBys.pitchClass') },
            ]}
            onChange={(v) => atomicUpdate({ noteRandomBy: v })}
            defaultValue={def.noteRandomBy}
            scopeKey="noteRandomBy"
          />
          <BoundSliderRow label={t('coloring.seed')} settingKey="noteRandomSeed" min={0} max={99} step={1} />
          <BoundCountRow label={t('coloring.paletteSize')} settingKey="noteRandomCount" min={1} max={5} />
          <ReorderColorRows keys={RANDOM_COLOR_KEYS.slice(0, count)} label={(i) => t('coloring.paletteColor', { n: i + 1 })} />
        </SubGroup>
      )}
    </>
  )
}

// ── Pitch labels (notes / keys): naming selects ──────────────────────
function PitchLabelRows({ target }: { target: 'note' | 'key' }) {
  const { t } = useTranslation('inspector')
  const formatKey = target === 'note' ? 'noteLabelFormat' : 'keyLabelFormat'
  const accidentalKey = target === 'note' ? 'noteLabelAccidental' : 'keyLabelAccidental'
  const format = useStore((st) => st.settings[formatKey])
  const accidental = useStore((st) => st.settings[accidentalKey])
  return (
    <>
      <SelectRow
        label={t('labels.format')}
        value={format}
        options={[
          { value: 'letter', label: t('labels.formats.letter') },
          { value: 'letterOctave', label: t('labels.formats.letterOctave') },
        ]}
        onChange={(v) => atomicUpdate({ [formatKey]: v })}
        defaultValue={def[formatKey]}
        scopeKey={formatKey}
      />
      <SelectRow
        label={t('labels.accidental')}
        value={accidental}
        options={[
          { value: 'sharp', label: t('labels.accidentals.sharp') },
          { value: 'flat', label: t('labels.accidentals.flat') },
        ]}
        onChange={(v) => atomicUpdate({ [accidentalKey]: v })}
        defaultValue={def[accidentalKey]}
        scopeKey={accidentalKey}
      />
    </>
  )
}

/** What note labels show: pitch, finger number (set in the selection card), or both. */
function NoteLabelContentRow() {
  const { t } = useTranslation('inspector')
  const content = useStore((st) => st.settings.noteLabelContent)
  return (
    <SelectRow
      label={t('labels.show')}
      value={content}
      options={[
        { value: 'pitch', label: t('labels.shows.pitch') },
        { value: 'finger', label: t('labels.shows.finger') },
        { value: 'both', label: t('labels.shows.both') },
      ]}
      onChange={(v) => atomicUpdate({ noteLabelContent: v })}
      defaultValue={def.noteLabelContent}
      scopeKey="noteLabelContent"
    />
  )
}

function NoteLabelPositionRow() {
  const { t } = useTranslation('inspector')
  const position = useStore((st) => st.settings.noteLabelPosition)
  return (
    <SelectRow
      label={t('labels.position')}
      value={position}
      options={[
        { value: 'keyboard', label: t('labels.positions.keyboard') },
        { value: 'center', label: t('labels.positions.center') },
        { value: 'far', label: t('labels.positions.far') },
      ]}
      onChange={(v) => atomicUpdate({ noteLabelPosition: v })}
      defaultValue={def.noteLabelPosition}
      scopeKey="noteLabelPosition"
    />
  )
}

function KeyLabelsModeRow() {
  const { t } = useTranslation('inspector')
  const mode = useStore((st) => st.settings.keyLabelsMode)
  return (
    <SelectRow
      label={t('labels.keys')}
      value={mode}
      options={[
        { value: 'c', label: t('labels.keyModes.c') },
        { value: 'white', label: t('labels.keyModes.white') },
        { value: 'all', label: t('labels.keyModes.all') },
      ]}
      onChange={(v) => atomicUpdate({ keyLabelsMode: v })}
      defaultValue={def.keyLabelsMode}
      scopeKey="keyLabelsMode"
    />
  )
}

// ── Notes: texture subsection (depends on noteTexture preset) ────────
function TextureControls() {
  const { t } = useTranslation('inspector')
  // Older projects may still carry the removed 'liquid' / 'gem' values.
  const noteTexture = useStore((st) => (st.settings.noteTexture === 'custom' ? 'custom' : 'solid'))
  const customFileName = useCustomTexture((st) => st.fileName)
  const customBytes = useCustomTexture((st) => st.fileBytes)
  const customMime = useCustomTexture((st) => st.fileMime)
  const setCustomFile = useCustomTexture((st) => st.setFromFile)
  return (
    <>
      <SelectRow
        label={t('texture.texture')}
        value={noteTexture}
        options={[
          { value: 'solid', label: t('texture.solid') },
          { value: 'custom', label: t('texture.customImage') },
        ]}
        onChange={(v) => atomicUpdate({ noteTexture: v })}
        defaultValue={def.noteTexture}
      />
      <SubGroup label={t('texture.texture')}>
        {noteTexture === 'custom' && (
          <ImagePicker
            label={t('texture.customImage')}
            fileName={customFileName}
            bytes={customBytes}
            mime={customMime}
            accept={['image/*']}
            onPick={(file) => setCustomFile(file)}
            onClear={() => void setCustomFile(null)}
          />
        )}
        {noteTexture === 'custom' && (
          <>
            <BoundSliderRow label={t('texture.scale')} settingKey="noteTextureScale" min={0.01} max={4} step={0.01} />
            <BoundSliderRow label={t('texture.offsetX')} settingKey="noteTextureOffsetX" min={-3} max={3} step={0.01} />
            <BoundSliderRow label={t('texture.offsetY')} settingKey="noteTextureOffsetY" min={-3} max={3} step={0.01} />
            <BoundSliderRow label={t('texture.animationSpeedX')} settingKey="noteAnimSpeedX" min={-3} max={3} step={0.05} />
            <BoundSliderRow label={t('texture.animationSpeedY')} settingKey="noteAnimSpeedY" min={-3} max={3} step={0.05} />
            <BoundSliderRow label={t('texture.blur')} settingKey="noteTextureBlur" min={0} max={6} step={0.05} />
            <BoundSliderRow label={t('texture.perNoteVariation')} settingKey="noteTextureVariation" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('texture.contrast')} settingKey="noteTextureContrast" min={0.3} max={20} step={0.1} />
          </>
        )}
      </SubGroup>

    </>
  )
}

// ── Note look: the 2D (sprite) material ─────────────────────────────
function Sprite2dControls() {
  const { t } = useTranslation('inspector')
  const outline = useStore((st) => st.settings.note2dOutline)
  const texture = useStore((st) => st.settings.note2dTexture)
  return (
    <>
      <SubGroup heading label={t('look.lighting')}>
        <BoundSliderRow label={t('look.intensity')} settingKey="noteLightIntensity" min={0} max={2} step={0.01} />
        <BoundSliderRow label={t('look.ambient')} settingKey="noteAmbient" min={0} max={1} step={0.01} />
        <BoundSliderRow label={t('look.azimuth')} settingKey="noteLightAzimuth" min={-180} max={180} step={1} />
        <BoundSliderRow label={t('look.elevation')} settingKey="noteLightElevation" min={0} max={90} step={1} />
        <BoundSliderRow label={t('look.fill')} settingKey="noteFillIntensity" min={0} max={1} step={0.01} />
        <BoundSliderRow label={t('look.fillAzimuth')} settingKey="note2dFillAzimuth" min={-180} max={180} step={1} />
        <BoundSliderRow label={t('look.fillElevation')} settingKey="note2dFillElevation" min={0} max={90} step={1} />
      </SubGroup>
      <SubGroup heading label={t('look.body2d')}>
        <BoundSliderRow label={t('look.rimWidth')} settingKey="note2dRimWidth" min={0} max={0.15} step={0.001} />
        <BoundSliderRow label={t('look.rimTilt')} settingKey="note2dRimTilt" min={0} max={89} step={1} />
        <BoundSliderRow label={t('look.hollow')} settingKey="note2dHollow" min={0} max={0.1} step={0.001} />
        <BoundSliderRow label={t('look.gloss')} settingKey="note2dGloss" min={0} max={1} step={0.01} />
        <BoundSliderRow label={t('look.glossPower')} settingKey="note2dGlossPower" min={1} max={128} step={1} />
        <BoundSliderRow label={t('look.exposure')} settingKey="note2dExposure" min={0.5} max={3} step={0.01} />
        <BoundSliderRow label={t('look.whiten')} settingKey="note2dWhiten" min={0} max={2} step={0.01} />
        <BoundSliderRow label={t('look.whitenStart')} settingKey="note2dWhitenStart" min={0} max={1.5} step={0.01} />
        <BoundSliderRow label={t('look.keySplit')} settingKey="note2dKeySplit" min={0} max={0.3} step={0.005} />
      </SubGroup>
      <SubGroup heading label={t('look.glow')}>
        <BoundSliderRow label={t('look.amount')} settingKey="note2dGlow" min={0} max={2} step={0.01} />
        <BoundSliderRow label={t('look.glowRadius')} settingKey="note2dGlowRadius" min={0.005} max={0.15} step={0.001} />
        <BoundSliderRow label={t('look.glowTail')} settingKey="note2dGlowTail" min={0} max={1} step={0.01} />
        <BoundSliderRow label={t('look.whiten')} settingKey="note2dGlowWhiten" min={0} max={1} step={0.01} />
        <BoundSliderRow label={t('look.glowBoost')} settingKey="note2dGlowBoost" min={0} max={3} step={0.01} />
      </SubGroup>
      <SubGroup heading label={t('look.outline')}>
        <SelectRow
          label={t('look.outlineMode')}
          value={outline}
          options={[
            { value: 'off', label: t('look.outlineModes.off') },
            { value: 'whole', label: t('look.outlineModes.whole') },
            { value: 'half', label: t('look.outlineModes.half') },
          ]}
          onChange={(v) => atomicUpdate({ note2dOutline: v })}
          defaultValue={def.note2dOutline}
          scopeKey="note2dOutline"
        />
        {outline !== 'off' && (
          <>
            <BoundSliderRow label={t('look.width')} settingKey="note2dOutlineWidth" min={0} max={0.08} step={0.001} />
            <BoundSliderRow label={t('look.outlineTint')} settingKey="note2dOutlineTint" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.outlineShade')} settingKey="note2dOutlineShade" min={0} max={2} step={0.01} />
            <BoundSliderRow label={t('look.outlineGrey')} settingKey="note2dOutlineGrey" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.brightness')} settingKey="note2dOutlineBrightness" min={0} max={2} step={0.01} />
            <BoundSliderRow label={t('look.relief')} settingKey="note2dOutlineRelief" min={0} max={1} step={0.01} />
          </>
        )}
      </SubGroup>
      <SubGroup heading label={t('look.shimmer')}>
        <BoundSliderRow label={t('look.amount')} settingKey="note2dShimmer" min={0} max={1} step={0.01} />
        <BoundSliderRow label={t('look.gain')} settingKey="note2dShimmerGain" min={0} max={2} step={0.01} />
        <BoundSliderRow label={t('look.scale')} settingKey="note2dShimmerScale" min={0.05} max={2} step={0.01} />
        <BoundSliderRow label={t('look.speed')} settingKey="note2dShimmerSpeed" min={0} max={3} step={0.01} />
        <BoundSliderRow label={t('look.lockToNote')} settingKey="note2dShimmerLock" min={0} max={1} step={0.01} />
      </SubGroup>
      <SubGroup heading label={t('look.emboss')}>
        <BoundSwitchRow label={t('row.enabled')} settingKey="note2dTexture" />
        {texture && (
          <>
            <BoundSliderRow label={t('look.scale')} settingKey="note2dTextureScale" min={0.05} max={2} step={0.01} />
            <BoundSliderRow label={t('look.stretch')} settingKey="note2dTextureStretch" min={0.2} max={8} step={0.05} />
            <BoundSliderRow label={t('look.contrast')} settingKey="note2dTextureContrast" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.gain')} settingKey="note2dTextureGain" min={0} max={2} step={0.01} />
            <BoundSliderRow label={t('look.relief')} settingKey="note2dTextureRelief" min={0} max={2} step={0.01} />
            <BoundSliderRow label={t('look.speed')} settingKey="note2dTextureSpeed" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.lockToNote')} settingKey="note2dTextureLock" min={0} max={1} step={0.01} />
          </>
        )}
      </SubGroup>
    </>
  )
}

// ── Note look: preset + material + reflective parameters ────────────
function NoteLookControls() {
  const { t } = useTranslation('inspector')
  // The preset the effective look matches (the targeted pin's snapshot
  // over base, like every Bound* row), or 'custom' once edited.
  const preset = useStore((st) => {
    const time = st.editingKeyframeTime
    const kf =
      time === null ? undefined : st.settings.settingsKeyframes.find((p) => Math.abs(p.time - time) < 1e-6)
    return matchNoteLookPreset({ ...st.settings, ...kf?.settings }) ?? 'custom'
  })
  const lookSettings = useEffectiveLook()
  const barColors = useBarColors()
  const material = useStore((st) => st.settings.noteMaterial)
  const shape = useStore((st) => st.settings.noteShape)
  const pattern = useStore((st) => st.settings.notePattern)
  const surface = useStore((st) => st.settings.noteSurface)
  const bump = useStore((st) => st.settings.noteBump)
  return (
    <>
      <SearchableBlock label={t('look.preset')}>
        <PresetSwatch
          label={t('look.preset')}
          value={preset}
          look={lookSettings}
          colors={barColors}
          onChange={(v) => atomicUpdate(NOTE_LOOK_PRESETS[v])}
        />
      </SearchableBlock>
      <SelectRow
        label={t('look.material')}
        value={material}
        options={[
          { value: 'flat', label: t('look.flat') },
          { value: 'reflective', label: t('look.reflective') },
          { value: 'realistic', label: t('look.realistic') },
          { value: 'sprite', label: t('look.sprite') },
        ]}
        onChange={(v) => atomicUpdate({ noteMaterial: v, ...lightsForMaterialSwitch(material, v) })}
        defaultValue={def.noteMaterial}
        scopeKey="noteMaterial"
      />
      {material !== 'sprite' && (
        <SelectRow
          label={t('look.shape')}
          value={shape}
          options={[
            { value: 'round', label: t('look.shapes.round') },
            { value: 'gem', label: t('look.shapes.gem') },
            { value: 'angled', label: t('look.shapes.angled') },
          ]}
          onChange={(v) => atomicUpdate({ noteShape: v })}
          defaultValue={def.noteShape}
          scopeKey="noteShape"
        />
      )}
      <BoundSliderRow label={t('row.cornerRadius')} settingKey="noteCornerRadius" min={0} max={0.3} step={0.005} />
      {/* The flat material's emissive + legacy edge; the other materials
          draw their own outline / rim band (Detail). */}
      {material === 'flat' && (
        <BoundSliderRow label={t('row.emissive')} settingKey="noteEmissive" min={0} max={20} step={0.1} />
      )}
      {/* everything past the everyday rows: the material's own groups */}
      <Detail id="look">
      {material === 'flat' && (
        <SubGroup heading label={t('section.edge')}>
          <BoundSwitchRow label={t('row.enabled')} settingKey="edgeEnabled" />
          <BoundColorRow label={t('row.edgeColor')} settingKey="noteEdgeColor" />
          <BoundSliderRow label={t('row.edgeWidth')} settingKey="noteEdgeWidth" min={0} max={0.1} step={0.001} />
          <BoundSliderRow label={t('row.edgeIntensity')} settingKey="noteEdgeIntensity" min={0} max={5} step={0.05} />
        </SubGroup>
      )}
      {material === 'sprite' && <Sprite2dControls />}
      {(material === 'reflective' || material === 'realistic') && (
        <>
          <SubGroup heading label={t('look.lighting')}>
            <BoundSliderRow label={t('look.intensity')} settingKey="noteLightIntensity" min={0} max={2} step={0.01} />
            <BoundSliderRow label={t('look.ambient')} settingKey="noteAmbient" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.azimuth')} settingKey="noteLightAzimuth" min={-180} max={180} step={1} />
            <BoundSliderRow label={t('look.elevation')} settingKey="noteLightElevation" min={0} max={90} step={1} />
            <BoundSliderRow label={t('look.fill')} settingKey="noteFillIntensity" min={0} max={1} step={0.01} />
          </SubGroup>
          <SubGroup heading label={t('look.surface')}>
            <BoundSliderRow label={t('look.reflectivity')} settingKey="noteReflectivity" min={0} max={2} step={0.01} />
            <BoundSliderRow label={t('look.transparency')} settingKey="noteTransparency" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.saturation')} settingKey="noteSaturation" min={0} max={2} step={0.01} />
            <BoundSliderRow label={t('look.sheen')} settingKey="noteSheen" min={0} max={1} step={0.01} />
          </SubGroup>
          {material === 'realistic' && (
            <SubGroup heading label={t('look.surfaceMaps')}>
              <SelectRow
                label={t('look.surfaceSet')}
                value={surface}
                options={[
                  { value: 'scales', label: t('look.surfaces.scales') },
                  { value: 'volcanic', label: t('look.surfaces.volcanic') },
                ]}
                onChange={(v) => atomicUpdate({ noteSurface: v })}
                defaultValue={def.noteSurface}
                scopeKey="noteSurface"
              />
              <BoundSliderRow label={t('look.albedoGain')} settingKey="noteAlbedoGain" min={0} max={5} step={0.05} />
              <BoundSliderRow label={t('look.specular')} settingKey="noteSpecular" min={0} max={2} step={0.01} />
              <BoundSliderRow label={t('look.emission')} settingKey="noteEmission" min={0} max={1} step={0.01} />
              <BoundSliderRow label={t('look.contrast')} settingKey="noteSurfaceContrast" min={0} max={4} step={0.05} />
              <BoundSliderRow label={t('look.cells')} settingKey="noteSurfaceCells" min={0} max={24} step={1} />
              <BoundSliderRow label={t('look.irregularity')} settingKey="noteSurfaceIrregularity" min={0} max={1} step={0.05} />
            </SubGroup>
          )}
          <SubGroup heading label={t('look.pattern')}>
            <SelectRow
              label={t('look.patternSource')}
              value={pattern}
              options={[
                { value: 'water', label: t('look.patterns.water') },
                { value: 'crystal', label: t('look.patterns.crystal') },
                { value: 'lights', label: t('look.patterns.lights') },
              ]}
              onChange={(v) => atomicUpdate({ notePattern: v })}
              defaultValue={def.notePattern}
              scopeKey="notePattern"
            />
            <BoundSliderRow label={t('look.amount')} settingKey="notePatternAmount" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.brightness')} settingKey="notePatternBrightness" min={-1} max={1} step={0.01} />
            <BoundSliderRow label={t('look.contrast')} settingKey="notePatternContrast" min={0} max={4} step={0.05} />
            <BoundSliderRow label={t('look.scale')} settingKey="notePatternScale" min={0.5} max={20} step={0.05} />
            <BoundSliderRow label={t('look.density')} settingKey="notePatternDensity" min={0.1} max={2} step={0.01} />
            <BoundSliderRow label={t('look.speed')} settingKey="notePatternSpeed" min={0} max={3} step={0.01} />
            <BoundSliderRow label={t('look.sharpness')} settingKey="notePatternSharpness" min={0} max={4} step={0.05} />
            <BoundSliderRow label={t('look.distortion')} settingKey="notePatternDistortion" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.lockToNote')} settingKey="notePatternLock" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.knee')} settingKey="notePatternKnee" min={0} max={2} step={0.01} />
            <BoundSliderRow label={t('look.kneeSoftness')} settingKey="notePatternKneeSoftness" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.ribbon')} settingKey="notePatternRibbon" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.drift')} settingKey="notePatternDrift" min={-1} max={1} step={0.01} />
          </SubGroup>
          <SubGroup heading label={t('look.bevel')}>
            <BoundSliderRow label={t('look.width')} settingKey="noteBevelWidth" min={0} max={0.15} step={0.001} />
            <BoundSliderRow label={t('look.depth')} settingKey="noteBevelDepth" min={0} max={4} step={0.05} />
            <BoundSliderRow label={t('look.profile')} settingKey="noteBevelProfile" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.softness')} settingKey="noteBevelSoftness" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.reflect')} settingKey="noteBevelReflect" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.rimShade')} settingKey="noteRimShade" min={-1} max={1} step={0.01} />
            <BoundSliderRow label={t('look.rimFade')} settingKey="noteRimFade" min={0} max={1} step={0.01} />
          </SubGroup>
          <SubGroup heading label={t('look.bump')}>
            {material !== 'realistic' && (
              <SelectRow
                label={t('look.bumpType')}
                value={bump}
                options={[
                  { value: 'none', label: t('look.bumps.none') },
                  { value: 'hammered', label: t('look.bumps.hammered') },
                  { value: 'cast', label: t('look.bumps.cast') },
                  { value: 'crystal', label: t('look.bumps.crystal') },
                ]}
                onChange={(v) => atomicUpdate({ noteBump: v })}
                defaultValue={def.noteBump}
                scopeKey="noteBump"
              />
            )}
            {(material === 'realistic' || bump !== 'none') && (
              <>
                <BoundSliderRow label={t('look.scale')} settingKey="noteBumpScale" min={0.3} max={10} step={0.05} />
                <BoundSliderRow label={t('look.depth')} settingKey="noteBumpDepth" min={0} max={3} step={0.05} />
                <BoundSliderRow label={t('look.softness')} settingKey="noteBumpSoftness" min={0} max={1} step={0.01} />
                <BoundSliderRow label={t('look.melt')} settingKey="noteBumpMelt" min={0} max={1} step={0.01} />
                <BoundSwitchRow label={t('look.scatter')} settingKey="noteBumpScatter" />
                <BoundSliderRow label={t('look.facetEdges')} settingKey="noteFacetEdges" min={0} max={10} step={0.1} />
              </>
            )}
          </SubGroup>
          <SubGroup heading label={t('look.outline')}>
            <BoundSliderRow label={t('look.width')} settingKey="noteOutlineWidth" min={0} max={0.05} step={0.001} />
            <BoundSliderRow label={t('look.brightness')} settingKey="noteOutlineBrightness" min={0} max={2} step={0.01} />
            <BoundColorRow label={t('look.color')} settingKey="noteOutlineColor" />
            <BoundSliderRow label={t('look.blend')} settingKey="noteOutlineBlend" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.reflect')} settingKey="noteOutlineReflect" min={0} max={2} step={0.01} />
          </SubGroup>
          <SubGroup heading label={t('look.rimBand')}>
            <BoundSliderRow label={t('look.width')} settingKey="noteRimBand" min={0} max={0.03} step={0.0005} />
            <BoundSliderRow label={t('look.brightness')} settingKey="noteRimBandBrightness" min={0} max={2} step={0.01} />
            <BoundColorRow label={t('look.color')} settingKey="noteRimBandColor" />
            <BoundSliderRow label={t('look.blend')} settingKey="noteRimBandBlend" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.gap')} settingKey="noteRimGap" min={0} max={0.03} step={0.0005} />
            <BoundSliderRow label={t('look.gapDark')} settingKey="noteRimGapDark" min={0} max={1} step={0.01} />
          </SubGroup>

          <SubGroup heading label={t('look.highlight')}>
            <BoundSliderRow label={t('look.amount')} settingKey="noteHighlight" min={0} max={2} step={0.01} />
            <BoundSliderRow label={t('look.threshold')} settingKey="noteHighlightThreshold" min={0} max={1.5} step={0.005} />
            <BoundSliderRow label={t('look.softness')} settingKey="noteHighlightSoftness" min={0.02} max={1.5} step={0.01} />
          </SubGroup>
          <SubGroup heading label={t('look.cloud')}>
            <BoundSliderRow label={t('look.amount')} settingKey="noteCloud" min={0} max={2} step={0.01} />
            <BoundSliderRow label={t('look.scale')} settingKey="noteCloudScale" min={0.05} max={2} step={0.01} />
            <BoundSliderRow label={t('look.softness')} settingKey="noteCloudSoftness" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.clear')} settingKey="noteCloudClear" min={0} max={1} step={0.01} />
          </SubGroup>
          <SubGroup heading label={t('look.frost')}>
            <BoundSliderRow label={t('look.amount')} settingKey="noteFrost" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.grain')} settingKey="noteFrostGrain" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.grainSize')} settingKey="noteFrostScale" min={0.001} max={0.05} step={0.001} />
            <BoundSliderRow label={t('look.veil')} settingKey="noteFrostVeil" min={0} max={1} step={0.01} />
          </SubGroup>
          <SubGroup heading label={t('look.silk')}>
            <BoundSliderRow label={t('look.amount')} settingKey="noteSilk" min={0} max={1} step={0.01} />
            <BoundSliderRow label={t('look.scale')} settingKey="noteSilkScale" min={0.2} max={5} step={0.05} />
            <BoundSliderRow label={t('look.speed')} settingKey="noteSilkSpeed" min={0} max={3} step={0.01} />
          </SubGroup>
        </>
      )}
      {shape === 'round' && material !== 'sprite' && (
        <SubGroup heading label={t('look.merge')}>
          <BoundSliderRow label={t('look.mergeRadius')} settingKey="noteMergeRadius" min={0} max={0.1} step={0.001} />
          <BoundSliderRow label={t('look.mergeColorSpread')} settingKey="noteMergeColorSpread" min={0} max={3} step={0.01} />
          <BoundSwitchRow label={t('look.mergeSameKey')} settingKey="noteMergeSameKey" />
          <BoundSliderRow label={t('look.mergeLegatoClose')} settingKey="noteMergeLegatoClose" min={0} max={1} step={0.01} />
          <BoundSliderRow label={t('look.mergeCrease')} settingKey="noteMergeCrease" min={0} max={2} step={0.01} />
        </SubGroup>
      )}
      </Detail>
    </>
  )
}

// ── Keyboard: the hand video (src/video/) ───────────────────────────
function HandVideoControls() {
  const { t } = useTranslation('inspector')
  const tv = useTranslation('video').t
  const loaded = useHandVideo((state) => state.element !== null)
  const fade = useStore((st) => st.settings.handVideoFade)
  const report = (result: ActionResult) => {
    if (result.kind === 'error') void showAlert({ title: result.title ?? tv('error.loadTitle'), message: result.message, tone: 'error' })
  }
  return (
    <>
      <p className="text-caption text-ink-faint">{t('handVideo.subtitle')}</p>
      <SearchableBlock label={`${t('section.handVideo')} ${tv('picker.choose')} ${tv('picker.lineUp')} ${tv('picker.range')} ${tv('picker.unplayable')}`}>
        <VideoPicker
          label={t('section.handVideo')}
          onPick={() => void pickAndImportHandVideo().then(report)}
          onDropFile={(file) => void importHandVideo(file).then(report)}
          onClear={() => {
            useHandVideo.getState().clear()
            useStore.getState().markDirty()
          }}
          onLineUp={() => openHandVideoSetup('confirm')}
          onRange={() => openHandVideoSetup('range')}
        />
      </SearchableBlock>
      {loaded && (
        <>
          <BoundSliderRow label={t('row.opacity')} settingKey="handVideoOpacity" min={0} max={1} step={0.01} />
          <BoundSwitchRow label={t('handVideo.fade')} settingKey="handVideoFade" />
          {fade && (
            <Detail id="handVideoFade" label={t('handVideo.fadeDetail')}>
              <BoundSliderRow label={t('handVideo.fadeStart')} settingKey="handVideoFadeStart" min={-0.5} max={3} step={0.01} />
              <BoundSliderRow label={t('handVideo.fadeLength')} settingKey="handVideoFadeLength" min={0.1} max={4} step={0.01} />
            </Detail>
          )}
          <Detail id="handVideoColour" label={t('handVideo.colour')}>
            <BoundSliderRow label={t('row.brightness')} settingKey="handVideoBrightness" min={-1} max={1} step={0.01} />
            <BoundSliderRow label={t('handVideo.contrast')} settingKey="handVideoContrast" min={0} max={2} step={0.01} />
            <BoundSliderRow label={t('handVideo.saturation')} settingKey="handVideoSaturation" min={0} max={2} step={0.01} />
          </Detail>
        </>
      )}
    </>
  )
}

// ── Scene: project-level background image ───────────────────────────
function BackgroundImageControls() {
  const { t } = useTranslation('inspector')
  const imageName = useStageBackground((state) => state.fileName)
  const videoName = useStageBackgroundVideo((state) => state.fileName)
  const fileName = videoName ?? imageName
  // The well shows the image; a video has no thumbnail yet.
  const bgBytes = useStageBackground((state) => state.fileBytes)
  const bgMime = useStageBackground((state) => state.fileMime)
  const setBackgroundFile = useStageBackground((state) => state.setFromFile)
  const fit = useStore((state) => state.settings.backgroundImageFit)

  const chooseImage = async (file: File) => {
    try {
      await setBackgroundFile(file)
      const video = useStageBackgroundVideo.getState()
      if (video.blob === file) {
        // Early, while the user can still pick something else: the export needs to decode the file itself.
        if (!video.exportable) {
          void showAlert({
            title: t('backgroundImage.cannotExportTitle'),
            message: t('backgroundImage.cannotExportMessage', { name: file.name }),
          })
        }
      }
    } catch (error) {
      console.error(error)
      track('error_surfaced', { context: 'stage_background' })
      await showAlert({
        title: t('backgroundImage.loadErrorTitle'),
        message: t('backgroundImage.loadErrorMessage', { name: file.name }),
        tone: 'error',
      })
    }
  }

  return (
    <>
      <SubGroup heading label={t('backgroundImage.title')}>
        <SearchableBlock label={`${t('backgroundImage.title')} ${t('backgroundImage.chooseImage')}`}>
          <ImagePicker
            label={t('backgroundImage.title')}
            fileName={fileName}
            bytes={bgBytes}
            mime={bgMime}
            accept={STAGE_BACKGROUND_ACCEPTED_TYPES}
            onPick={chooseImage}
            onClear={() => void setBackgroundFile(null)}
            chooseLabel={t('backgroundImage.choose')}
            dropHint={t('backgroundImage.dropHint')}
          />
        </SearchableBlock>
        {fileName && (
          <>
            <SelectRow
              label={t('backgroundImage.fit')}
              value={fit}
              options={[
                { value: 'cover', label: t('backgroundImage.cover') },
                { value: 'contain', label: t('backgroundImage.contain') },
                { value: 'stretch', label: t('backgroundImage.stretch') },
              ]}
              onChange={(value) => atomicUpdate({ backgroundImageFit: value })}
              defaultValue={def.backgroundImageFit}
            />
            {/* Framing, mirroring the custom note texture's scale +
                offset pair so both image sources are adjusted the same
                way. Ranges match `noteTextureScale` / `noteTextureOffset*`. */}
            <BoundSliderRow
              label={t('backgroundImage.scale')}
              settingKey="backgroundImageScale"
              min={0.1}
              max={4}
              step={0.01}
            />
            <BoundSliderRow
              label={t('backgroundImage.rotation')}
              settingKey="backgroundImageRotation"
              min={-180}
              max={180}
              step={1}
              format={(v) => `${Math.round(v)}°`}
            />
            <BoundSliderRow
              label={t('backgroundImage.offsetX')}
              settingKey="backgroundImageOffsetX"
              min={-1}
              max={1}
              step={0.01}
            />
            <BoundSliderRow
              label={t('backgroundImage.offsetY')}
              settingKey="backgroundImageOffsetY"
              min={-1}
              max={1}
              step={0.01}
            />
            <BoundSliderRow
              label={t('backgroundImage.opacity')}
              settingKey="backgroundImageOpacity"
              min={0}
              max={1}
              step={0.01}
            />
          </>
        )}
      </SubGroup>
    </>
  )
}

// ── Effects: "Colour" = follow the notes | solid (one pattern for flash,
// particles and key glow; the hit line adds its own gradient) ──────────
function FollowColorRows({
  followKey,
  colorKey,
}: {
  followKey: 'flashFollowNote' | 'particleColorFollowNote' | 'keyGlowFollowNote' | 'hitLightFollowNote' | 'photoLightFollowNote'
  colorKey: 'flashColor' | 'particleColor' | 'keyGlowColor' | 'hitLightColor' | 'photoLightColor'
}) {
  const { t } = useTranslation('inspector')
  const follow = useStore((st) => st.settings[followKey])
  return (
    <>
      <SelectRow
        label={t('coloring.color')}
        value={follow ? 'note' : 'solid'}
        options={[
          { value: 'note', label: t('coloring.modes.note') },
          { value: 'solid', label: t('coloring.modes.solid') },
        ]}
        onChange={(v) => atomicUpdate({ [followKey]: v === 'note' })}
        defaultValue={def[followKey] ? 'note' : 'solid'}
        scopeKey={followKey}
      />
      {!follow && (
        <SubGroup label={t('coloring.color')}>
          <BoundColorRow label={t('coloring.solidColor')} settingKey={colorKey} />
        </SubGroup>
      )}
    </>
  )
}

/** Floating lights' colour: the hit line's (default; the notes' while it is a bar, `floatLightsColoring`) or its own two colours (specks, bokeh). */
function FloatLightsColorRows() {
  const { t } = useTranslation('inspector')
  const follow = useStore((st) => st.settings.floatLightsFollowLine)
  const bar = useStore((st) => st.settings.hitLineStyle === 'bar')
  return (
    <>
      <SelectRow
        label={t('coloring.color')}
        value={follow ? 'line' : 'solid'}
        options={[
          { value: 'line', label: t(bar ? 'coloring.modes.note' : 'coloring.modes.hitLine') },
          { value: 'solid', label: t('coloring.modes.solid') },
        ]}
        onChange={(v) => atomicUpdate({ floatLightsFollowLine: v === 'line' })}
        defaultValue={def.floatLightsFollowLine ? 'line' : 'solid'}
        scopeKey="floatLightsFollowLine"
      />
      {!follow && (
        <SubGroup label={t('coloring.color')}>
          <BoundColorRow label={t('group.floatSpecks')} settingKey="floatLightsColor" />
          <BoundColorRow label={t('group.floatBokeh')} settingKey="floatLightsBokehColor" />
        </SubGroup>
      )}
    </>
  )
}

// ── Hit line section: one feature, two lines (filaments); only the line's own rows differ per line ──
// The line shown below the switch is view state (kept while the panel stays open), not a setting.
let hitLineShown: HitLineId = 1

function HitLineSection() {
  const real = useRealLook()
  const { t } = useTranslation('inspector')
  const query = useSearchQuery()
  const style = useStore((st) => st.settings.hitLineStyle)
  const [shown, setShownState] = useState<HitLineId>(hitLineShown)
  const setShown = (l: HitLineId) => {
    hitLineShown = l
    setShownState(l)
  }
  // While searching both lines show (each row's label carries its line name), so a search finds both.
  const lines: HitLineId[] = query ? [1, 2] : [shown]
  const options = [
    { value: '1' as const, label: t('hitLine.line1') },
    { value: '2' as const, label: t('hitLine.line2') },
  ]
  // Shared rows first (everyday, then their Detail); the two lines last, under their own heading, switch and Detail,
  // so nothing shared ever sits under the line switch.
  const styleRow = (
    <SelectRow
      label={t('hitLine.style')}
      value={style}
      options={[
        { value: 'line', label: t('hitLine.styles.line') },
        { value: 'bar', label: t('hitLine.styles.bar') },
      ]}
      onChange={(v) => atomicUpdate({ hitLineStyle: v })}
      defaultValue={def.hitLineStyle}
      scopeKey="hitLineStyle"
    />
  )
  if (style === 'bar') {
    return (
      <Section title={t('section.hitLine')} enabledKey="hitLineEnabled">
        {styleRow}
        <HitLineColorControls modeKey="hitBarColorMode" colorKey="hitBarColor" />
        <BoundSliderRow label={t('row.hitBarBrightness')} settingKey="hitBarBrightness" min={0} max={2} step={0.01} />
        <BoundSliderRow label={t('row.hitBarHeight')} settingKey="hitBarHeight" min={0.01} max={0.2} step={0.005} format={(v) => v.toFixed(3)} />
        <BoundSliderRow label={t('row.hitBarDistance')} settingKey="hitBarDistance" min={0} max={0.5} step={0.01} />
        <BoundSliderRow label={t('row.hitBarReach')} settingKey="hitBarReach" min={0} max={1} step={0.01} />
        <BoundSliderRow label={t('row.hitBarFalloff')} settingKey="hitBarFalloff" min={0} max={1} step={0.01} />
        <BoundSliderRow label={t('row.hitBarBlur')} settingKey="hitBarBlur" min={0} max={0.04} step={0.001} format={(v) => v.toFixed(3)} />
        <BoundSliderRow label={t('row.hitBarBleed')} settingKey="hitBarBleed" min={0} max={2} step={0.01} />
      </Section>
    )
  }
  return (
    <Section title={t('section.hitLine')} enabledKey="hitLineEnabled">
      {styleRow}
      <HitLineColorControls modeKey="hitLineColorMode" colorKey="hitLineColor" />
      <BoundSliderRow label={t('row.hitIntensity')} settingKey="hitLineBrightness" min={0} max={4} step={0.01} />
      <BoundSliderRow label={t('row.hitGlow')} settingKey="hitLineGlow" min={0} max={2} step={0.01} />
      <BoundSliderRow label={t('row.hitHaze')} settingKey="hitLineHaze" min={0} max={2} step={0.01} />
      <BoundSliderRow label={t('row.hitDrift')} settingKey="hitLineDrift" min={-2} max={2} step={0.01} />
      {!real && <BoundSliderRow label={t('row.keyLight')} settingKey="keyHitLineLight" min={0} max={1} step={0.01} />}
      {real && <StandardOnlyLines labels={[t('row.keyLight')]} />}
      <Detail id="hitLine">
        <BoundSliderRow label={t('row.hitWhiten')} settingKey="hitLineWhiten" min={0} max={1} step={0.01} />
        <BoundSliderRow label={t('row.hitY')} settingKey="hitLineY" min={-1} max={1} step={0.01} />
        {!real && <BoundSliderRow label={t('row.keyLightReach')} settingKey="keyHitLineReach" min={0.05} max={1} step={0.01} />}
        <BoundSliderRow label={t('row.hitGlowWidth')} settingKey="hitLineGlowWidth" min={0.01} max={0.6} step={0.005} format={(v) => v.toFixed(3)} />
        <BoundSliderRow label={t('row.hitHazeHeight')} settingKey="hitLineHazeHeight" min={0.05} max={1.5} step={0.01} />
        <BoundSliderRow label={t('row.hitHazeContrast')} settingKey="hitLineHazeContrast" min={0} max={1.5} step={0.01} />
        <BoundSliderRow label={t('row.hitHazeScale')} settingKey="hitLineHazeScale" min={0.1} max={3} step={0.01} />
        <BoundSliderRow label={t('row.hitChurn')} settingKey="hitLineChurn" min={0} max={3} step={0.01} />
      </Detail>
      <SubGroup heading label={t('hitLine.lines')}>
        {!query && (
          <SegmentedControl
            value={String(shown) as '1' | '2'}
            onChange={(v) => setShown(v === '2' ? 2 : 1)}
            options={options}
            aria-label={t('hitLine.lines')}
          />
        )}
        {lines.map((l) => (
          <HitLineOwnRows key={l} line={l} detail={false} tag={!!query} />
        ))}
        <Detail id="hitLineLines" label={(open) => t(open ? 'hitLine.detailHide' : 'hitLine.detailShow')}>
          {lines.map((l) => (
            <HitLineOwnRows key={l} line={l} detail tag={!!query} />
          ))}
        </Detail>
      </SubGroup>
    </Section>
  )
}

/**
 * The rows that belong to one hit line (everyday: shown / strength / wobble; detail: its shape). `tag` adds the
 * line's name to each label (while searching). A line switched off shows only its switch, like a Section that's off.
 */
function HitLineOwnRows({ line, detail, tag }: { line: HitLineId; detail: boolean; tag: boolean }) {
  const { t } = useTranslation('inspector')
  const K = hitLineKeysOf(line)
  const on = useEffectiveSetting(K.enabled)
  const name = t(line === 1 ? 'hitLine.line1' : 'hitLine.line2')
  const L = (key: string) => (tag ? `${t(key)} (${name})` : t(key))
  const open = on || tag
  if (!detail) {
    return (
      <>
        <BoundSwitchRow label={L('row.hitLineShow')} settingKey={K.enabled} />
        {open && (
          <>
            <BoundSliderRow label={L('row.hitLine')} settingKey={K.line} min={0} max={2} step={0.01} />
            <BoundSliderRow label={L('row.hitWobble')} settingKey={K.wobble} min={0} max={0.2} step={0.001} format={(v) => v.toFixed(3)} />
          </>
        )}
      </>
    )
  }
  if (!open) return null
  return (
    <>
      <BoundSliderRow label={L('row.hitLineWidth')} settingKey={K.lineWidth} min={0.002} max={0.12} step={0.001} format={(v) => v.toFixed(3)} />
      <BoundSliderRow label={L('row.hitLineBlur')} settingKey={K.lineBlur} min={0} max={0.15} step={0.001} format={(v) => v.toFixed(3)} />
      <BoundSliderRow label={L('row.hitLineTangle')} settingKey={K.lineTangle} min={0} max={3} step={0.01} />
      <BoundSliderRow label={L('row.hitWobbleScale')} settingKey={K.wobbleScale} min={0.05} max={2} step={0.01} />
      <BoundSliderRow label={L('row.hitWobbleSpeed')} settingKey={K.wobbleSpeed} min={0} max={3} step={0.01} />
    </>
  )
}

// ── Hit line: colouring (solid / own gradient / follow the notes), as a line or as a bar ──────
function HitLineColorControls({ modeKey, colorKey }: { modeKey: 'hitLineColorMode' | 'hitBarColorMode'; colorKey: 'hitLineColor' | 'hitBarColor' }) {
  const { t } = useTranslation('inspector')
  const mode = useStore((st) => st.settings[modeKey])
  const stops = useStore((st) => Math.round(st.settings.hitLineGradientStops))
  // random / by-hand note colours have no single colour to follow: the line keeps its own
  const ownColor = useStore(
    (st) =>
      st.settings[modeKey] === 'solid' ||
      (st.settings[modeKey] === 'note' && (st.settings.noteColorMode === 'random' || st.settings.noteColorMode === 'hand')),
  )
  return (
    <>
      <SelectRow
        label={t('coloring.color')}
        value={mode}
        options={[
          { value: 'note', label: t('coloring.modes.note') },
          { value: 'solid', label: t('coloring.modes.solid') },
          { value: 'gradient', label: t('coloring.modes.gradient') },
        ]}
        onChange={(v) => atomicUpdate({ [modeKey]: v })}
        defaultValue={def[modeKey]}
        scopeKey={modeKey}
      />
      {mode === 'note' && ownColor && (
        <p className="text-caption text-ink-faint">{t('coloring.randomNotesHint')}</p>
      )}
      {ownColor && (
        <SubGroup label={t('coloring.color')}>
          <BoundColorRow label={t('coloring.solidColor')} settingKey={colorKey} />
        </SubGroup>
      )}
      {mode === 'gradient' && (
        <SubGroup label={t('coloring.modes.gradient')}>
          <BoundCountRow label={t('coloring.stops')} settingKey="hitLineGradientStops" min={2} max={5} />
          <BoundSliderRow label={t('coloring.softness')} settingKey="hitLineGradientSoftness" min={0} max={1} step={0.01} />
          <GradientStops
            label={t('coloring.modes.gradient')}
            colorKeys={HIT_LINE_GRADIENT_COLOR_KEYS}
            posKeys={HIT_LINE_GRADIENT_POS_KEYS}
            count={stops}
            countKey="hitLineGradientStops"
            softnessKey="hitLineGradientSoftness"
          />
          <GradientStopRows
            colorKeys={HIT_LINE_GRADIENT_COLOR_KEYS}
            posKeys={HIT_LINE_GRADIENT_POS_KEYS}
            countKey="hitLineGradientStops"
            count={stops}
          />
        </SubGroup>
      )}
    </>
  )
}

/**
 * One colour row per active stop (positions are set by dragging the stops on the gradient bar). Above two
 * stops each row can remove its stop, the first one included; the later stops move up.
 */
function GradientStopRows({
  colorKeys,
  posKeys,
  countKey,
  count,
}: {
  colorKeys: ComponentProps<typeof ReorderColorRows>['keys']
  posKeys: readonly (keyof Settings)[]
  countKey: keyof Settings
  count: number
}) {
  const { t } = useTranslation('inspector')
  return (
    <>
      <ReorderColorRows
        keys={colorKeys.slice(0, count)}
        label={(i) => t('coloring.stopColor', { n: i + 1 })}
        onRemove={count > 2 ? (i) => removeGradientStop(colorKeys, posKeys, countKey, i) : undefined}
      />
    </>
  )
}

// ── Audio: parametric EQ ─────────────────────────────────────────────
function EqRow() {
  const { t } = useTranslation('inspector')
  return (
    <>
      <BoundSwitchRow label={t('eq.block')} settingKey="eqEnabled" />
      <SearchableBlock label={t('eq.block')}>
        <EqPanel />
      </SearchableBlock>
    </>
  )
}

// ── Notes: fall direction select ─────────────────────────────────────
function FallDirectionRow() {
  const { t } = useTranslation('inspector')
  const fallDirection = useStore((st) => st.settings.fallDirection)
  return (
    <SelectRow
      label={t('row.direction')}
      value={fallDirection}
      options={[
        { value: 'down', label: t('direction.topToBottom') },
        { value: 'up', label: t('direction.bottomToTop') },
      ]}
      onChange={(v) => atomicUpdate({ fallDirection: v })}
      defaultValue={def.fallDirection}
      scopeKey="fallDirection"
    />
  )
}

// ── Particles: blending select ───────────────────────────────────────
function ParticleBlendingRow() {
  const { t } = useTranslation('inspector')
  const blending = useStore((st) => st.settings.particleBlending)
  return (
    <SelectRow
      label={t('row.particleBlending')}
      value={blending}
      options={[
        { value: 'alpha', label: t('particleBlending.alpha') },
        { value: 'additive', label: t('particleBlending.additive') },
      ]}
      onChange={(v) => atomicUpdate({ particleBlending: v })}
      defaultValue={def.particleBlending}
      scopeKey="particleBlending"
    />
  )
}

// ── Audio: pre-delay needs unit conversion (s ↔ ms) ──────────────────
function PreDelayRow() {
  const { t } = useTranslation('inspector')
  const reverbPreDelaySec = useStore((st) => st.settings.reverbPreDelaySec)
  return (
    <SliderRow
      label={t('row.preDelay')}
      value={reverbPreDelaySec * 1000}
      min={0}
      max={200}
      step={1}
      onChange={(v) => atomicUpdate({ reverbPreDelaySec: v / 1000 })}
      defaultValue={def.reverbPreDelaySec * 1000}
    />
  )
}

// Listening position is stored 0..1; the row shows 0..100 (0 = at the piano).
function ListeningPositionRow() {
  const { t } = useTranslation('inspector')
  const position = useStore((st) => st.settings.reverbDistance)
  return (
    <SliderRow
      label={t('row.reverbDistance')}
      value={position * 100}
      min={0}
      max={100}
      step={1}
      onChange={(v) => atomicUpdate({ reverbDistance: v / 100 })}
      defaultValue={def.reverbDistance * 100}
    />
  )
}

// Room type: the preset the reverb values match, else Custom (derived, like the note look's preset).
function RoomTypeRow() {
  const { t } = useTranslation('inspector')
  const room = useStore((st) => matchingRoom(st.settings) ?? 'custom')
  const options = [
    ...ROOM_ORDER.map((id) => ({ value: id as RoomId | 'custom', label: t(`room.${id}`) })),
    { value: 'custom' as const, label: t('room.custom') },
  ]
  return (
    <SelectRow
      label={t('row.reverbRoom')}
      value={room}
      options={options}
      onChange={(v) => {
        if (v !== 'custom') atomicUpdate(ROOM_PRESETS[v])
      }}
    />
  )
}

// ── Keyframes header ─────────────────────────────────────────────────
//
// Shown ONLY while the playhead sits on a keyframe (`editingKeyframeTime`, kept by `PinTargetSync`: the nearest
// keyframe at or before the head). Names it, says how the look comes to it (little by little, or with a cut), steps
// to its neighbours and shows all keyframes across the song.

const fmtClock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Select a keyframe and move the playhead to it (the same two calls as a click on the timeline's keyframe lane). */
function goToKeyframe(time: number): void {
  const t = Math.max(0, time)
  useStore.getState().selectKeyframe(time)
  audioEngine.seek(t)
  useStore.getState().setCurrentTime(t)
}

function KeyframesHeader() {
  const { t } = useTranslation('inspector')
  const keyframes = useStore((st) => st.settings.settingsKeyframes)
  const editing = useStore((st) => st.editingKeyframeTime)
  const songDuration = useStore((st) => st.song?.duration ?? 0)
  const currentTime = useStore((st) => st.currentTime)
  if (editing === null) return null
  const idx = keyframes.findIndex((p) => Math.abs(p.time - editing) < 1e-6)
  if (idx < 0) return null
  const last = keyframes[keyframes.length - 1].time
  const span = Math.max(songDuration, last, currentTime, 1)
  const pct = (sec: number) => `${Math.min(100, Math.max(0, (sec / span) * 100))}%`
  const kf = keyframes[idx]
  const prev = keyframes[idx - 1]
  const next = keyframes[idx + 1]
  const way = (name: string, icon: ReactNode) => (
    <span title={name} className="grid place-items-center [&>svg]:h-[18px] [&>svg]:w-[18px]">
      {icon}
      <span className="sr-only">{name}</span>
    </span>
  )
  return (
    <div className="grid gap-2 border-b border-glass-edge py-2.5 pl-4 pr-3">
      <div className="flex items-center gap-1.5">
        <Icon.KeyframeIcon className="h-3.5 w-3.5 flex-none" />
        <span className="truncate text-heading">{t('keyframes.title', { time: fmtClock(kf.time) })}</span>
        <span className="ml-auto flex flex-none items-center">
          {/* (nothing comes before a keyframe at the very start) */}
          {(prev || kf.time > 0) && (
            <SegmentedControl
              size="sm"
              aria-label={t('keyframes.way')}
              value={kf.cut ? 'cut' : 'glide'}
              onChange={(v) => useStore.getState().setKeyframeCut(kf.time, v === 'cut')}
              options={[
                { value: 'glide', label: way(t('keyframes.glide'), <Icon.GlideIcon />) },
                { value: 'cut', label: way(t('keyframes.cut'), <Icon.CutIcon />) },
              ]}
              className="mr-1"
            />
          )}
          <IconButton size="sm" label={t('keyframes.prev')} isDisabled={!prev} onPress={() => prev && goToKeyframe(prev.time)}>
            <Icon.ChevronLeftIcon />
          </IconButton>
          <IconButton size="sm" label={t('keyframes.next')} isDisabled={!next} onPress={() => next && goToKeyframe(next.time)}>
            <Icon.ChevronRightIcon />
          </IconButton>
        </span>
      </div>
      <div role="group" aria-label={t('keyframes.strip')} className="px-1.5">
        <div className="relative h-4">
          <div aria-hidden className="absolute inset-x-0 top-[7px] h-0.5 rounded-[1px] bg-fill-track" />
          {keyframes.map((k, i) => (
            <button
              key={k.time}
              type="button"
              aria-label={k.cut ? `${fmtClock(k.time)}, ${t('keyframes.cut')}` : fmtClock(k.time)}
              aria-current={i === idx || undefined}
              onClick={() => goToKeyframe(k.time)}
              className="nf-focus absolute top-0 -ml-2 grid h-4 w-4 cursor-pointer place-items-center rounded-field p-0 outline-none"
              style={{ left: pct(k.time) }}
            >
              {k.cut && <span aria-hidden className={clsx('absolute inset-y-0.5 left-0 w-[1.5px] rounded-[1px]', i === idx ? 'bg-ink' : 'bg-ink-muted')} />}
              <span
                className={clsx(
                  'h-2.5 w-2.5 rotate-45 rounded-[2px] border-[1.5px]',
                  i === idx ? 'border-ink bg-ink' : 'border-ink-muted',
                )}
              />
            </button>
          ))}
          <span
            aria-hidden
            className="pointer-events-none absolute -bottom-0.5 -top-0.5 -ml-px w-0.5 bg-ink-muted"
            style={{ left: pct(currentTime) }}
          />
        </div>
      </div>
    </div>
  )
}

type InspectorTab = 'notes' | 'effects' | 'keyboard' | 'scene' | 'sound'
const INSPECTOR_TABS: InspectorTab[] = ['notes', 'effects', 'keyboard', 'scene', 'sound']
/** The tab Customize reopens on: the last one used, Notes after a page load. */
let lastTab: InspectorTab = 'notes'
// One tab's cards. Only the active tab renders; while searching every
// tab renders its matches under the tab's name (hidden when it has none).
function TabPanel({ title, active, children }: { title: string; active: boolean; children: ReactNode }) {
  const q = useSearchQuery()
  const ref = useRef<HTMLDivElement>(null)
  const [hasMatch, setHasMatch] = useState(true)
  // Checked a frame after the query changes: the cards inside hide
  // themselves in their own layout effects first.
  useEffect(() => {
    if (!q) {
      setHasMatch(true)
      return
    }
    const id = requestAnimationFrame(() =>
      setHasMatch(!!ref.current && ref.current.querySelector('[data-search-label]') !== null),
    )
    return () => cancelAnimationFrame(id)
  }, [q])
  if (!q && !active) return null
  return (
    <div ref={ref} hidden={!!q && !hasMatch}>
      {q && (
        <div className="px-4 pt-3 text-caption text-ink-faint">{title}</div>
      )}
      {children}
    </div>
  )
}


function PedalNoiseRow() {
  const { t } = useTranslation('inspector')
  if (useSoundfontPlays()) return null
  return <BoundSliderRow label={t('row.pedalNoise')} settingKey="pedalNoiseVolume" min={0} max={0.5} step={0.01} />
}

function VelocityCompensationRow() {
  const { t } = useTranslation('inspector')
  if (useSoundfontPlays()) return null
  return (
    <BoundSliderRow label={t('row.velocityLayerBalance')} settingKey="velocityLayerBalance" min={0} max={1} step={0.05} />
  )
}

/** Why the hands are missing, when they could not be made (progress shows in the loading island). */
function HandsStatusLine() {
  const { t } = useTranslation('inspector')
  const st = useSyncExternalStore(subscribeHandsStatus, getHandsStatus)
  if (st.state !== 'error') return null
  const way = wayOut(t, st)
  return (
    <div className="flex items-center gap-2">
      <p className="text-caption text-danger">{handsErrorText(t, st)}</p>
      {way && (
        <Button variant="quiet" size="sm" onPress={way.onAction}>
          {way.label}
        </Button>
      )}
    </div>
  )
}

export function Inspector() {
  const lookOpen = useShell((st) => st.lookOpen)
  // a take in progress has the screen to itself
  const takeInProgress = useTakeInProgress()
  const setupOpen = useHandVideoSetupOpen()
  const { mounted, leaving } = usePresence(lookOpen && !takeInProgress && !setupOpen)
  if (!mounted) return null
  return <LookPanel leaving={leaving} />
}

function LookPanel({ leaving }: { leaving: boolean }) {
  // Closing the panel under the pointer must not leave the chrome hidden.
  useEffect(() => () => useIdle.getState().setOverPanel(false), [])
  const { t } = useTranslation('inspector')
  const reset = useStore((st) => st.resetSettings)
  const keyframeTargeted = useStore((st) => st.editingKeyframeTime !== null)
  const motionBlurOn = useEffectiveSetting('handsMotionBlur')
  const playerView = usePlayerView()
  const real = useRealLook()
  const setLookOpen = useShell((st) => st.setLookOpen)
  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [tab, setTabState] = useState(lastTab)
  const panelRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const setTab = (next: InspectorTab) => {
    setTabState(next)
    lastTab = next
    // each tab starts at its top, not at the previous tab's scroll offset
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }
  const searchButtonRef = useRef<HTMLButtonElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const tabsRowRef = useRef<HTMLDivElement>(null)
  const closeSearch = () => {
    const hadFocus = searchInputRef.current?.parentElement?.contains(document.activeElement)
    setQuery('')
    setSearchOpen(false)
    // keyboard users land back on the search button (after it leaves `inert`)
    if (hadFocus) requestAnimationFrame(() => searchButtonRef.current?.focus())
  }
  // The field stays mounted so it can grow out of / fold back into the search button; the hidden half is inert.
  useEffect(() => {
    if (tabsRowRef.current) tabsRowRef.current.inert = searchOpen
    const field = searchInputRef.current?.parentElement
    if (field) field.inert = !searchOpen
    if (searchOpen) searchInputRef.current?.focus()
  }, [searchOpen])

  return (
    <LookAnchorContext.Provider value={panelRef}>
      <Panel
        ref={panelRef}
        aria-label={t('panel.title')}
        data-look-panel=""
        className={clsx('fixed z-20 nf-enter-right', leaving && 'nf-leaving')}
        onPointerEnter={(e) => e.pointerType === 'mouse' && useIdle.getState().setOverPanel(true)}
        onPointerLeave={() => useIdle.getState().setOverPanel(false)}
        style={{
          right: GEOMETRY.EDGE,
          top: GEOMETRY.EDGE + GEOMETRY.BAR + GEOMETRY.GAP,
          bottom: GEOMETRY.PILL_BOTTOM + GEOMETRY.PILL + GEOMETRY.GAP,
          width: GEOMETRY.PANEL,
        }}
      >
        <div className="relative flex flex-none items-center border-b border-glass-edge p-2">
          <div
            ref={tabsRowRef}
            className={clsx(
              'flex flex-1 items-center gap-1 transition-opacity duration-150 ease-[var(--ease-out)]',
              searchOpen && 'opacity-0',
            )}
          >
            <SegmentedTabs tab={tab} onChange={setTab} />
            <IconButton ref={searchButtonRef} size="sm" label={t('search.open')} onPress={() => setSearchOpen(true)}>
              <Icon.SearchIcon />
            </IconButton>
          </div>
          {/* Grows leftward out of the search button (`nf-reveal-left`). */}
          <div data-open={searchOpen || undefined} className="nf-reveal-left absolute inset-x-2 top-1/2 -translate-y-1/2">
            <Icon.SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Escape') closeSearch()
              }}
              aria-label={t('search.open')}
              placeholder={t('search.placeholder')}
              spellCheck={false}
              className="nf-focus h-8 w-full rounded-tab bg-fill-field pl-9 pr-9 text-body text-ink outline-none placeholder:text-ink-faint"
            />
            <IconButton
              size="sm"
              label={t('search.clear')}
              tooltip={false}
              onPress={closeSearch}
              className="absolute right-0.5 top-1/2 -translate-y-1/2 text-ink-muted"
            >
              <Icon.CloseIcon />
            </IconButton>
          </div>
        </div>
        <KeyframesHeader />
        <SearchProvider query={query}>
          <div ref={scrollRef} className="scroll-thin min-h-0 flex-1 overflow-y-auto">
            <TabPanel title={t('tab.notes')} active={tab === 'notes'}>
              <Section title={t('section.style')}>
                <NoteLookControls />
              </Section>

              <Section title={t('section.coloring')}>
                <NoteColorControls />
              </Section>

              <Section title={t('section.texture')} defaultOpen={false}>
                <TextureControls />
              </Section>

              <Section title={t('section.falling')} enabledKey="notesEnabled">
                <BoundSliderRow label={t('row.fallTime')} settingKey="fallDurationSec" min={0.5} max={8} step={0.1} />
                <BoundSliderRow label={t('row.width')} settingKey="noteWidthScale" min={0.2} max={1.5} step={0.01} />
                <BoundSliderRow label={t('row.opacity')} settingKey="noteOpacity" min={0} max={1} step={0.01} />
                <BoundSliderRow label={t('row.minLength')} settingKey="noteMinLength" min={0} max={0.6} step={0.01} />
                <FallDirectionRow />
              </Section>

              <Section title={t('section.noteLabels')} enabledKey="noteLabelsEnabled">
                <NoteLabelContentRow />
                <PitchLabelRows target="note" />
                <NoteLabelPositionRow />
                <BoundSliderRow label={t('labels.size')} settingKey="noteLabelSize" min={0.3} max={2} step={0.01} />
                <BoundColorRow label={t('row.color')} settingKey="noteLabelColor" />
                <BoundSliderRow label={t('row.opacity')} settingKey="noteLabelOpacity" min={0} max={1} step={0.01} />
                <BoundSliderRow label={t('labels.outlineWidth')} settingKey="noteLabelOutlineWidth" min={0} max={1} step={0.01} />
                <BoundColorRow label={t('labels.outlineColor')} settingKey="noteLabelOutlineColor" />
                <BoundSliderRow label={t('labels.offset')} settingKey="noteLabelOffset" min={0} max={1} step={0.01} />
              </Section>
            </TabPanel>

            <TabPanel title={t('tab.effects')} active={tab === 'effects'}>
              <HitLineSection />

              <Section title={t('section.flash')} enabledKey="flashEnabled">
                <FollowColorRows followKey="flashFollowNote" colorKey="flashColor" />
                <BoundSliderRow label={t('row.flashIntensity')} settingKey="flashIntensity" min={0} max={2} step={0.05} />
                <BoundSliderRow label={t('row.flashCoreSize')} settingKey="flashCoreSize" min={0.05} max={3} step={0.01} />
                <BoundSliderRow label={t('row.flashRays')} settingKey="flashRays" min={0} max={2} step={0.01} />
                <Detail id="flash">
                  <BoundSliderRow label={t('row.flashWhiten')} settingKey="flashWhiten" min={0} max={1} step={0.01} />
                  <BoundSliderRow label={t('row.flashCoreAspect')} settingKey="flashCoreAspect" min={1} max={4} step={0.05} />
                  <BoundSliderRow label={t('row.flashCoreSoftness')} settingKey="flashCoreSoftness" min={0} max={1} step={0.01} />
                  <BoundSliderRow label={t('row.flashRaysLength')} settingKey="flashRaysLength" min={0.5} max={12} step={0.1} />
                  <BoundSliderRow label={t('row.flashRaysCount')} settingKey="flashRaysCount" min={4} max={16} step={1} />
                  <BoundSliderRow label={t('row.flashRaysWidth')} settingKey="flashRaysWidth" min={0.02} max={0.5} step={0.005} />
                  <BoundSliderRow label={t('row.flashRaysSoftness')} settingKey="flashRaysSoftness" min={0} max={1} step={0.01} />
                  <BoundSliderRow label={t('row.flashRaysBelow')} settingKey="flashRaysBelow" min={0} max={1} step={0.01} />
                  <BoundSliderRow label={t('row.flashFlicker')} settingKey="flashFlicker" min={0} max={1} step={0.01} />
                  <BoundSliderRow label={t('row.flashHaze')} settingKey="flashHaze" min={0} max={2} step={0.01} />
                  <BoundSliderRow label={t('row.flashHazeWidth')} settingKey="flashHazeWidth" min={1} max={16} step={0.1} />
                  <BoundSliderRow label={t('row.flashHazeHeight')} settingKey="flashHazeHeight" min={0.2} max={4} step={0.05} />
                </Detail>
              </Section>

              <Section title={t('section.particles')} enabledKey="particlesEnabled">
                <FollowColorRows followKey="particleColorFollowNote" colorKey="particleColor" />
                <BoundSliderRow label={t('row.particleCount')} settingKey="particleDotCount" min={0} max={10} step={0.05} />
                <BoundSliderRow label={t('row.particleSize')} settingKey="particleDotSize" min={0} max={3} step={0.01} />
                <BoundSliderRow label={t('row.particleOpacity')} settingKey="particleDotOpacity" min={0} max={1} step={0.01} />
                <BoundSliderRow label={t('row.particleBrightness')} settingKey="particleDotBrightness" min={0} max={3} step={0.01} />
                <BoundSliderRow label={t('row.particleLife')} settingKey="particleLife" min={0.1} max={3} step={0.05} />
                <BoundSliderRow label={t('row.particleRise')} settingKey="particleRise" min={0} max={4} step={0.05} />
                <Detail id="particles">
                  <ParticleBlendingRow />
                  <BoundSliderRow label={t('row.particleSpread')} settingKey="particleSpread" min={0} max={2} step={0.01} />
                  <BoundSliderRow label={t('row.emitterWidth')} settingKey="particleEmitterWidth" min={0} max={3} step={0.05} />
                  <SubGroup heading label={t('group.turbulence')}>
                    <BoundSliderRow label={t('row.flowStrength')} settingKey="particleFlowStrength" min={0} max={4} step={0.05} />
                    <BoundSliderRow label={t('row.flowX')} settingKey="particleFlowX" min={0} max={2} step={0.01} />
                    <BoundSliderRow label={t('row.flowY')} settingKey="particleFlowY" min={0} max={2} step={0.01} />
                    <BoundSliderRow label={t('row.flowZ')} settingKey="particleFlowZ" min={0} max={2} step={0.01} />
                    <BoundSliderRow label={t('row.octaves')} settingKey="particleFlowOctaves" min={1} max={4} step={1} />
                    <BoundSliderRow label={t('row.octaveScale')} settingKey="particleFlowOctaveScale" min={0.5} max={3} step={0.01} />
                    <BoundSliderRow label={t('row.octaveGain')} settingKey="particleFlowOctaveGain" min={0} max={2} step={0.01} />
                    <BoundSliderRow label={t('row.flowFrequency')} settingKey="particleFlowFrequency" min={0.1} max={5} step={0.05} />
                    <BoundSliderRow label={t('row.flowEvolution')} settingKey="particleFlowEvolution" min={0} max={5} step={0.05} />
                    <BoundSliderRow label={t('row.flowFollow')} settingKey="particleFlowFollow" min={0} max={1} step={0.01} />
                  </SubGroup>
                  <SubGroup heading label={t('group.motion')}>
                    <BoundSliderRow label={t('row.launchSpeed')} settingKey="particleLaunchSpeed" min={0} max={5} step={0.05} />
                    <BoundSliderRow label={t('row.randomDirection')} settingKey="particleRandomDirection" min={0} max={1} step={0.01} />
                    <BoundSliderRow label={t('row.randomSpeed')} settingKey="particleRandomSpeed" min={0} max={1} step={0.01} />
                    <BoundSliderRow label={t('row.airFriction')} settingKey="particleAirFriction" min={0} max={2} step={0.01} />
                    <BoundSliderRow label={t('row.gravityCurl')} settingKey="particleGravityCurl" min={0} max={2} step={0.01} />
                    <BoundSliderRow label={t('row.twirl')} settingKey="particleTwirl" min={0} max={3} step={0.05} />
                    <BoundSliderRow label={t('row.twirlVariance')} settingKey="particleTwirlVariance" min={0} max={2} step={0.05} />
                    <BoundSwitchRow label={t('row.motionTrail')} settingKey="particleMotionTrail" />
                  </SubGroup>
                  <SubGroup heading label={t('group.rays')}>
                    <BoundSwitchRow label={t('row.enabled')} settingKey="particleRaysEnabled" />
                    <BoundSliderRow label={t('row.rayLength')} settingKey="particleRayLength" min={0} max={4} step={0.05} />
                    <BoundSliderRow label={t('row.rayOpacity')} settingKey="particleRayOpacity" min={0} max={1} step={0.01} />
                    <BoundSliderRow label={t('row.rayAngle')} settingKey="particleRayAngle" min={-180} max={180} step={1} />
                    <BoundSliderRow label={t('row.raySpread')} settingKey="particleRaySpread" min={-180} max={180} step={1} />
                  </SubGroup>
                  <SubGroup heading label={t('group.fog')}>
                    <BoundSwitchRow label={t('row.enabled')} settingKey="particleFogEnabled" />
                    <BoundSliderRow label={t('row.fogCount')} settingKey="particleFogCount" min={0} max={5} step={0.05} />
                    <BoundSliderRow label={t('row.fogOpacity')} settingKey="particleFogOpacity" min={0} max={1} step={0.01} />
                  </SubGroup>
                  <SubGroup heading label={t('group.wisps')}>
                    <BoundSwitchRow label={t('row.enabled')} settingKey="particleWispsEnabled" />
                    <BoundSliderRow label={t('row.wispCount')} settingKey="particleWispCount" min={0} max={5} step={0.05} />
                    <BoundSliderRow label={t('row.wispOpacity')} settingKey="particleWispOpacity" min={0} max={2} step={0.01} />
                    <BoundSliderRow label={t('row.wispSpeed')} settingKey="particleWispSpeed" min={0.1} max={3} step={0.05} />
                    <BoundSliderRow label={t('row.wispLife')} settingKey="particleWispLife" min={0.1} max={3} step={0.05} />
                    <BoundSliderRow label={t('row.wispLength')} settingKey="particleWispLength" min={0.1} max={3} step={0.05} />
                    <BoundSliderRow label={t('row.wispWidth')} settingKey="particleWispWidth" min={0.1} max={4} step={0.05} />
                    <BoundSliderRow label={t('row.wispWobble')} settingKey="particleWispWobble" min={0} max={4} step={0.05} />
                  </SubGroup>
                  <SubGroup heading label={t('group.stars')}>
                    <BoundSwitchRow label={t('row.enabled')} settingKey="particleStarsEnabled" />
                    <BoundSliderRow label={t('row.starChance')} settingKey="particleStarChance" min={0} max={1} step={0.01} />
                    <BoundSliderRow label={t('row.starSpeed')} settingKey="particleStarSpeed" min={0.2} max={3} step={0.05} />
                    <BoundSliderRow label={t('row.starSize')} settingKey="particleStarSize" min={0.2} max={4} step={0.05} />
                    <BoundSliderRow label={t('row.starBrightness')} settingKey="particleStarBrightness" min={0} max={2} step={0.05} />
                    <BoundSliderRow label={t('row.starTwinkle')} settingKey="particleStarTwinkle" min={0} max={1} step={0.01} />
                    <BoundSliderRow label={t('row.starBurnout')} settingKey="particleStarBurnout" min={0} max={3} step={0.01} />
                    <BoundSliderRow label={t('row.starTrail')} settingKey="particleStarTrail" min={0} max={4} step={0.05} />
                    <Detail id="stars" label={(open) => t(open ? 'starsDetail.hide' : 'starsDetail.show')}>
                      <BoundSliderRow label={t('row.starCore')} settingKey="particleStarCore" min={0.02} max={1.5} step={0.01} />
                      <BoundSliderRow label={t('row.starRays')} settingKey="particleStarRays" min={0} max={16} step={1} />
                      <BoundSliderRow label={t('row.starRayRandom')} settingKey="particleStarRayRandom" min={0} max={1} step={0.01} />
                      <BoundSliderRow label={t('row.starTwinkleSpeed')} settingKey="particleStarTwinkleSpeed" min={0.2} max={4} step={0.05} />
                      <BoundSliderRow label={t('row.starSpeedSpread')} settingKey="particleStarSpeedSpread" min={0} max={2} step={0.01} />
                      <BoundSliderRow label={t('row.starSpeedChange')} settingKey="particleStarSpeedChange" min={0} max={1} step={0.01} />
                      <BoundSliderRow label={t('row.starSpeedChangeRate')} settingKey="particleStarSpeedChangeRate" min={0.2} max={4} step={0.05} />
                      <BoundSliderRow label={t('row.starSideways')} settingKey="particleStarSideways" min={0} max={1} step={0.01} />
                      <BoundSliderRow label={t('row.starWander')} settingKey="particleStarWander" min={0} max={2} step={0.05} />
                      <BoundSliderRow label={t('row.starBurnoutVariation')} settingKey="particleStarBurnoutVariation" min={0} max={2} step={0.01} />
                      <BoundSliderRow label={t('row.starHaze')} settingKey="particleStarHaze" min={0} max={1} step={0.01} />
                      <BoundSliderRow label={t('row.sparkleWhiten')} settingKey="particleSparkleWhiten" min={0} max={1} step={0.01} />
                      <BoundSliderRow label={t('row.starTrailSize')} settingKey="particleStarTrailSize" min={0.2} max={4} step={0.05} />
                      <BoundSliderRow label={t('row.starTrailLife')} settingKey="particleStarTrailLife" min={0.2} max={4} step={0.05} />
                      <BoundSliderRow label={t('row.starTrailDrift')} settingKey="particleStarTrailDrift" min={0} max={4} step={0.05} />
                      <BoundSliderRow label={t('row.starTrailTwinkle')} settingKey="particleStarTrailTwinkle" min={0} max={1} step={0.01} />
                    </Detail>
                  </SubGroup>
                </Detail>
              </Section>

              <Section title={t('section.noteRays')} enabledKey="noteRaysEnabled">
                <BoundSliderRow label={t('row.raysIntensity')} settingKey="noteRaysIntensity" min={0} max={1} step={0.001} format={(v) => v.toFixed(3)} />
                <BoundSliderRow label={t('row.raysReach')} settingKey="noteRaysLength" min={0} max={1} step={0.01} />
                <BoundSliderRow label={t('row.raysCenterX')} settingKey="noteRaysCenterX" min={0} max={1} step={0.01} />
                <BoundSliderRow label={t('row.raysCenterY')} settingKey="noteRaysCenterY" min={0} max={1} step={0.01} />
              </Section>

              <Section title={t('section.floatLights')} enabledKey="floatLightsEnabled">
                <FloatLightsColorRows />
                <BoundSliderRow label={t('row.floatSpeed')} settingKey="floatLightsSpeed" min={0} max={3} step={0.05} />
                <SubGroup heading label={t('group.floatSpecks')}>
                  <BoundSliderRow label={t('row.floatAmount')} settingKey="floatLightsAmount" min={0} max={2} step={0.05} />
                  <BoundSliderRow label={t('row.floatBrightness')} settingKey="floatLightsBrightness" min={0} max={2} step={0.01} />
                </SubGroup>
                <SubGroup heading label={t('group.floatBokeh')}>
                  <BoundSliderRow label={t('row.floatAmount')} settingKey="floatLightsBokehAmount" min={0} max={3} step={0.05} />
                  <BoundSliderRow label={t('row.floatBrightness')} settingKey="floatLightsBokehBrightness" min={0} max={2} step={0.01} />
                </SubGroup>
                <Detail id="floatLights">
                  <SubGroup heading label={t('group.floatSpecks')}>
                    <BoundSliderRow label={t('row.floatSize')} settingKey="floatLightsSize" min={0.3} max={3} step={0.01} />
                    <BoundSliderRow label={t('row.floatHeight')} settingKey="floatLightsHeight" min={0.1} max={2} step={0.01} />
                    <BoundSliderRow label={t('row.floatTwinkle')} settingKey="floatLightsTwinkle" min={0} max={1} step={0.01} />
                  </SubGroup>
                  <SubGroup heading label={t('group.floatBokeh')}>
                    <BoundSliderRow label={t('row.floatSize')} settingKey="floatLightsBokehSize" min={0.3} max={3} step={0.01} />
                  </SubGroup>
                </Detail>
              </Section>

              {/* Bloom is a global post-process applied AFTER all the visual
                  emitters above, so it closes the tab. */}
              <Section title={t('section.bloom')} enabledKey="bloomEnabled">
                <BoundSliderRow label={t('row.bloomGlowStrength')} settingKey="bloomGlowStrength" min={0} max={2} step={0.01} />
                <BoundSliderRow label={t('row.bloomGlowSize')} settingKey="bloomGlowSize" min={0} max={1} step={0.01} />
                <BoundSliderRow label={t('row.bloomStart')} settingKey="bloomStart" min={0} max={2} step={0.01} />
                <Detail id="bloom">
                  <BoundSliderRow label={t('row.bloomStartSoftness')} settingKey="bloomStartSoftness" min={0} max={1} step={0.01} />
                  <BoundSliderRow label={t('row.bloomSaturation')} settingKey="bloomSaturation" min={0} max={2} step={0.01} />
                  <SubGroup heading label={t('group.bloomHaze')}>
                    <BoundSliderRow label={t('row.bloomHazeAmount')} settingKey="bloomHazeAmount" min={0} max={1} step={0.01} />
                    <BoundSliderRow label={t('row.bloomHazeSize')} settingKey="bloomHazeSize" min={0} max={1} step={0.01} />
                  </SubGroup>
                </Detail>
              </Section>
            </TabPanel>

            <TabPanel title={t('tab.scene')} active={tab === 'scene'}>
              <Section title={t('section.background')}>
                {/* Colour and image are siblings, not alternatives: the image
                    composites OVER the colour, which still shows through at
                    opacity < 1 and in whatever the fit / scale / offset leaves
                    uncovered. The framing rows appear only once an image is
                    loaded, the way `TextureControls` gates its rows. */}
                <BoundColorRow
                  label={t('backgroundImage.selectColor')}
                  settingKey="backgroundColor"
                />
                <BackgroundImageControls />
              </Section>

              <Section title={t('section.video')}>
                <VideoAspectRow />
              </Section>

              <Section title={t('section.camera')}>
                {/* (what another view needs is made when the user comes to these rows, not on every page load) */}
                <div className="contents" onPointerEnter={() => askForWall(WALL.mirror)} onFocus={() => askForWall(WALL.mirror)}>
                  <NotesAngleRows />
                  {playerView ? (
                    <BoundSliderRow label={t('view.lens')} settingKey="playerFov" {...PLAYER_FOV} step={1} format={(v) => `${Math.round(v)}°`} />
                  ) : (
                    <CameraSection />
                  )}
                </div>
              </Section>

              {!playerView && <Section title={t('section.cameraFollow')} enabledKey="cameraFollowEnabled">
                <p className="text-caption text-ink-faint">{t('cameraFollow.hint')}</p>
                <BoundSliderRow label={t('cameraFollow.minKeys')} settingKey="cameraFollowMinKeys" min={12} max={52} step={1} />
                <BoundSliderRow label={t('cameraFollow.margin')} settingKey="cameraFollowMargin" min={0} max={10} step={0.5} />
                <BoundSliderRow label={t('cameraFollow.smooth')} settingKey="cameraFollowSmooth" min={0.5} max={6} step={0.1} />
                <BoundSliderRow label={t('cameraFollow.noteStretch')} settingKey="cameraFollowNoteStretch" min={0} max={2} step={0.05} />
              </Section>}

              <Section title={t('section.view')}>
                <BoundSwitchRow label={t('row.octaveLines')} settingKey="octaveLinesEnabled" />
                <BoundSwitchRow label={t('row.highFpsPreview')} settingKey="previewHighFps" />
              </Section>
            </TabPanel>

            <TabPanel title={t('tab.keyboard')} active={tab === 'keyboard'}>
              <KeyboardLookSection real={real} />

              <Section title={t('roomLight.section')}>
                <BoundSliderRow label={t('roomLight.level')} settingKey="roomBrightness" min={-1} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} />
                {real && <BoundColorRow label={t('roomLight.color')} settingKey="photoRoomColor" />}
              </Section>

              <Section title={t('section.keyboard')}>
                {!playerView && <BoundSliderRow label={t('row.keyboardY')} settingKey="keyboardScreenY" min={0} max={1} step={0.01} />}
                {!real && <BoundSliderRow label={t('row.frontShade')} settingKey="whiteKeyFrontShade" min={0} max={1} step={0.01} />}
                <BoundColorRow label={t('row.whiteKeys')} settingKey={real ? 'photoWhiteKeyColor' : 'whiteKeyColor'} />
                <BoundColorRow label={t('row.blackKeys')} settingKey={real ? 'photoBlackKeyColor' : 'blackKeyColor'} />
              </Section>

              {!real && !playerView && (
                <Section title={t('section.floorReflection')} enabledKey="floorReflectionEnabled" onEnabledChange={setFloorReflectionEnabled}>
                  <BoundSliderRow label={t('row.floorOpacity')} settingKey="floorReflectionOpacity" min={0} max={1} step={0.01} />
                  <BoundSliderRow label={t('row.floorLength')} settingKey="floorReflectionLength" min={2} max={24} step={0.5} />
                  <BoundSliderRow label={t('row.floorBlur')} settingKey="floorReflectionBlur" min={0} max={2} step={0.01} />
                  <Detail id="floorReflection">
                    <BoundSliderRow label={t('row.floorSquash')} settingKey="floorReflectionSquash" min={0} max={1} step={0.01} />
                    <BoundSliderRow label={t('row.floorBlurReach')} settingKey="floorReflectionBlurReach" min={0} max={1} step={0.01} />
                    <BoundSliderRow label={t('row.floorBlurGradient')} settingKey="floorReflectionBlurGradient" min={0} max={1} step={0.01} />
                  </Detail>
                </Section>
              )}

              {!real && (
                <Section title={t('section.keyGlow')} enabledKey="keyGlowEnabled" onEnabledChange={setKeyGlowEnabled}>
                  <FollowColorRows followKey="keyGlowFollowNote" colorKey="keyGlowColor" />
                  <BoundSliderRow label={t('row.keyGlowStrength')} settingKey="keyGlowStrength" min={0} max={1} step={0.01} />
                  <BoundSliderRow label={t('row.keyGlowBrightness')} settingKey="keyGlowBrightness" min={0} max={2} step={0.01} />
                  <BoundSliderRow label={t('row.keyGlowHaze')} settingKey="keyGlowHaze" min={0} max={2} step={0.01} />
                  <BoundSliderRow label={t('row.keyGlowEdge')} settingKey="keyGlowEdge" min={0} max={3} step={0.01} />
                  <BoundSliderRow label={t('row.keyGlowEdgeSoftness')} settingKey="keyGlowEdgeSoftness" min={0} max={1} step={0.01} />
                  <BoundSliderRow label={t('row.glowDecay')} settingKey="keyGlowDecay" min={0} max={2} step={0.01} />
                </Section>
              )}

              {real ? (
                <PhotoKeyLightSection colorRows={<FollowColorRows followKey="photoLightFollowNote" colorKey="photoLightColor" />} />
              ) : (
                <Section title={t('section.hitLight')} enabledKey="hitLightEnabled">
                  <FollowColorRows followKey="hitLightFollowNote" colorKey="hitLightColor" />
                  <BoundSliderRow label={t('row.keyFlashWhiten')} settingKey="hitLightWhiten" min={0} max={1} step={0.01} />
                  <BoundSliderRow label={t('row.hitLight')} settingKey="hitLight" min={0} max={3} step={0.01} />
                  <BoundSliderRow label={t('row.keyFlashWidth')} settingKey="hitLightWidth" min={0.25} max={3} step={0.01} />
                  <BoundSliderRow label={t('row.keyFlashReach')} settingKey="hitLightReach" min={0.25} max={3} step={0.01} />
                </Section>
              )}

              <Section title={t('section.keyLabels')} enabledKey="keyLabelsEnabled">
                <KeyLabelsModeRow />
                <PitchLabelRows target="key" />
                <BoundSliderRow label={t('labels.size')} settingKey="keyLabelSize" min={0.3} max={2} step={0.01} />
                <BoundSliderRow label={t('row.opacity')} settingKey="keyLabelOpacity" min={0} max={1} step={0.01} />
                <BoundColorRow label={t('labels.whiteKeyColor')} settingKey="keyLabelWhiteColor" />
                <BoundColorRow label={t('labels.blackKeyColor')} settingKey="keyLabelBlackColor" />
                <BoundSliderRow label={t('labels.keyOffset')} settingKey="keyLabelOffset" min={0} max={0.8} step={0.01} />
              </Section>

              <Section title={t('section.hands')} enabledKey="handsEnabled" onEnabledChange={setHandsEnabled}>
                <HandsRow />
                <HandsStatusLine />
                {real ? (
                  <SkinToneRows />
                ) : (
                  <>
                    <BoundSliderRow label={t('row.handsBrightness')} settingKey="handsBrightness" min={0} max={3} step={0.05} />
                    <BoundSliderRow label={t('row.handsFlashLight')} settingKey="handsFlashLight" min={0} max={2} step={0.05} />
                  </>
                )}
                <BoundSwitchRow label={t('row.handsMotionBlur')} settingKey="handsMotionBlur" />
                {motionBlurOn && (
                  <>
                    <BoundSliderRow
                      label={t('row.handsBlurExposure')}
                      settingKey="handsBlurExposure"
                      min={0.004}
                      max={0.04}
                      step={0.0005}
                      format={(v) => `${+(v * 1000).toFixed(1)} ms`}
                    />
                    <BoundSliderRow label={t('row.handsBlurSamples')} settingKey="handsBlurSamples" min={2} max={16} step={1} />
                  </>
                )}
              </Section>

              {real && <CameraFinishSection />}

              {real && <ColorGradeSection />}

              <Section title={t('section.handVideo')} enabledKey="handVideoEnabled">
                <HandVideoControls />
              </Section>

              {real && (
                <StandardOnlyLines
                  labels={[
                    t('section.keyGlow'),
                    t('row.frontShade'),
                    t('row.keyFlashWidth'),
                    t('row.keyFlashReach'),
                    t('row.handsFlashLight'),
                    t('section.floorReflection'),
                  ]}
                />
              )}
            </TabPanel>

            <TabPanel title={t('tab.sound')} active={tab === 'sound'}>
              <MasterGainRow />
              <Section title={t('section.audio')}>
                <PianoSoundRows />
                <BoundSwitchRow label={t('row.pedalEnabled')} settingKey="pedalEnabled" />
                <PedalNoiseRow />
                <BoundSliderRow label={t('row.softPedal')} settingKey="softPedalStrength" min={0} max={1} step={0.01} />
                <BoundSliderRow label={t('row.transpose')} settingKey="transpose" min={-24} max={24} step={1} />
                <BoundSliderRow label={t('row.release')} settingKey="releaseTime" min={0.01} max={1.5} step={0.01} />
                <EqRow />
                <Detail id="audio">
                  <BoundSliderRow label={t('row.detune')} settingKey="samplerDetune" min={-100} max={100} step={1} />
                  <VelocityCurveEditor />
                  <VelocityCompensationRow />
                </Detail>
              </Section>
              <Section title={t('section.reverb')} enabledKey="reverbEnabled">
                <RoomTypeRow />
                <BoundSliderRow label={t('row.reverbAmount')} settingKey="reverbAmount" min={0} max={1.5} step={0.01} />
                <ListeningPositionRow />
                <BoundSliderRow label={t('row.reverbDecayTime')} settingKey="reverbDecayTime" min={0.3} max={8} step={0.05} />
                <Detail id="reverb">
                  <BoundSliderRow label={t('row.reverbRoomSize')} settingKey="reverbRoomSize" min={0.3} max={3} step={0.05} />
                  <PreDelayRow />
                  <BoundSliderRow label={t('row.reverbBassRatio')} settingKey="reverbBassRatio" min={1} max={2} step={0.05} />
                  <BoundSliderRow label={t('row.reverbTrebleDecay')} settingKey="reverbTrebleDecay" min={0} max={0.99} step={0.01} />
                  <BoundSliderRow label={t('row.reverbLowCutHz')} settingKey="reverbLowCutHz" min={20} max={1000} step={10} />
                  <BoundSliderRow label={t('row.reverbHiCutHz')} settingKey="reverbHiCutHz" min={500} max={20000} step={100} />
                  <BoundSliderRow label={t('row.reverbWidth')} settingKey="reverbWidth" min={0} max={2} step={0.05} />
                  <BoundSliderRow label={t('row.reverbEarly')} settingKey="reverbEarly" min={0} max={2} step={0.05} />
                </Detail>
              </Section>
            </TabPanel>
          </div>
        </SearchProvider>
        <div className="flex flex-none items-center justify-between gap-2 border-t border-glass-edge px-2 py-1.5">
          <Button
            variant="quiet"
            size="sm"
            icon={<Icon.ResetIcon />}
            onPress={() => reset()}
            className="text-ink-muted"
          >
            {keyframeTargeted ? t('reset.keyframe') : t('reset.button')}
          </Button>
          <IconButton size="sm" label={t('keyframes.close')} onPress={() => setLookOpen(false)}>
            <Icon.CloseIcon />
          </IconButton>
        </div>
      </Panel>
    </LookAnchorContext.Provider>
  )
}

/** The five areas as tabs; the selected fill slides to the chosen tab. Arrow keys move between tabs. */
function SegmentedTabs({ tab, onChange }: { tab: InspectorTab; onChange: (t: InspectorTab) => void }) {
  const { t } = useTranslation('inspector')
  const listRef = useRef<HTMLDivElement>(null)
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null)
  // The tabs share the row (flex-auto), so their widths follow the label font and the panel width:
  // measure again whenever either changes (the web font arriving after the first paint, a locale
  // switch, a scrollbar), not only when the selection does. offset* ignore the panel's enter transform.
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const measure = () => {
      const el = list.querySelector<HTMLElement>(`[data-tab="${tab}"]`)
      if (el) setPill((p) => (p && p.x === el.offsetLeft && p.w === el.offsetWidth ? p : { x: el.offsetLeft, w: el.offsetWidth }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(list)
    list.querySelectorAll('[data-tab]').forEach((b) => ro.observe(b))
    void document.fonts?.ready.then(measure)
    document.fonts?.addEventListener?.('loadingdone', measure)
    return () => {
      ro.disconnect()
      document.fonts?.removeEventListener?.('loadingdone', measure)
    }
  }, [tab, t])
  const onKeyDown = (e: React.KeyboardEvent) => {
    const i = INSPECTOR_TABS.indexOf(tab)
    const next =
      e.key === 'ArrowRight' ? INSPECTOR_TABS[(i + 1) % INSPECTOR_TABS.length]
      : e.key === 'ArrowLeft' ? INSPECTOR_TABS[(i + INSPECTOR_TABS.length - 1) % INSPECTOR_TABS.length]
      : null
    if (!next) return
    e.preventDefault()
    onChange(next)
    listRef.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus()
  }
  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={t('tab.label')}
      onKeyDown={onKeyDown}
      className="relative flex min-w-0 flex-1 gap-0.5"
    >
      {pill && (
        <span
          aria-hidden
          className="absolute inset-y-0 left-0 rounded-tab bg-fill-selected transition-[transform,width] duration-200 ease-[var(--ease-out)] motion-reduce:transition-none"
          style={{ width: pill.w, transform: `translateX(${pill.x}px)` }}
        />
      )}
      {INSPECTOR_TABS.map((id) => (
        <button
          key={id}
          type="button"
          role="tab"
          data-tab={id}
          tabIndex={tab === id ? 0 : -1}
          aria-selected={tab === id}
          onClick={() => onChange(id)}
          className={clsx(
            'nf-focus relative h-8 flex-auto cursor-pointer whitespace-nowrap rounded-tab px-1.5 text-center text-label outline-none transition-colors duration-150',
            tab === id ? 'text-ink' : 'text-ink-muted hover:text-ink',
          )}
        >
          {t(`tab.${id}`)}
        </button>
      ))}
    </div>
  )
}

