import { useContext, useRef, useState, type ReactNode } from 'react'
import { Button as AriaButton, Dialog as AriaDialog, DialogTrigger } from 'react-aria-components'
import { useTranslation } from 'react-i18next'
import { useStore } from '../../store'
import { useHandVideo } from '../../video/handVideo'
import {
  setItemLevel,
  setQualityMode,
  useDeviceQuality,
  levelsForMode,
  type QualityMode,
} from '../../scene/previewQualityDevice'
import { QUALITY_ITEMS, TIERS, type QualityItem, type Tier } from '../../scene/qualityTier'
import { SKIN_TONE_MAX, SKIN_TONE_MIN } from '../../scene/skinAlbedo'
import {
  BoundColorRow,
  BoundSliderRow,
  LookAnchorContext,
  Section,
  useRowMatchesQuery,
  useSearchQuery,
  rowMatchesQuery,
} from '../controls'
import { GEOMETRY, Icon, Popover, SegmentedControl, Tooltip } from '../kit'

/** Name of the level as the user reads it. */
export function useLevelLabel(): (t: Tier) => string {
  const { t } = useTranslation('inspector')
  return (tier) => t(`photo.level.${tier}`)
}

export function QualityRow() {
  const { t } = useTranslation('inspector')
  const q = useDeviceQuality()
  const level = useLevelLabel()
  const anchor = useContext(LookAnchorContext)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [crossOffset, setCrossOffset] = useState(0)
  const levels = levelsForMode(q)
  const preset = QUALITY_ITEMS.every((i) => levels[i] === levels[QUALITY_ITEMS[0]]) ? levels[QUALITY_ITEMS[0]] : null
  const value =
    q.mode === 'auto' ? t('photo.autoWith', { level: level(q.autoTier ?? 'high') }) : q.mode === 'custom' || preset === null ? t('photo.custom') : level(preset)
  const label = t('photo.quality')
  if (!useRowMatchesQuery(label)) return null
  return (
    <div data-search-label={label}>
      <DialogTrigger
        isOpen={open}
        onOpenChange={(o) => {
          if (o && anchor?.current && triggerRef.current) setCrossOffset(Math.max(0, triggerRef.current.getBoundingClientRect().top - anchor.current.getBoundingClientRect().top - 8))
          setOpen(o)
        }}
      >
        <AriaButton
          ref={triggerRef}
          aria-label={`${label}: ${value}`}
          className="nf-focus flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-field bg-fill-field px-3 text-body text-ink outline-none data-[hovered]:bg-fill-selected"
        >
          <span className="text-ink-muted">{label}</span>
          <span className="flex items-center gap-0.5">
            {value}
            <Icon.ChevronRightIcon className="h-4 w-4 text-ink-faint" />
          </span>
        </AriaButton>
        <Popover
          triggerRef={(anchor ?? triggerRef) as React.RefObject<HTMLElement>}
          placement={anchor ? 'left top' : 'bottom end'}
          offset={12}
          crossOffset={anchor ? crossOffset : 0}
          containerPadding={GEOMETRY.PILL_BOTTOM + GEOMETRY.PILL + GEOMETRY.GAP}
          className="rounded-panel"
        >
          <QualityPanel />
        </Popover>
      </DialogTrigger>
    </div>
  )
}

/** The device's preview quality: a mode on top, five items below. Nothing here is saved in the project. */
export function QualityPanel() {
  const { t } = useTranslation('inspector')
  const q = useDeviceQuality()
  const level = useLevelLabel()
  const levels = levelsForMode(q)
  const modes: { value: QualityMode; label: string }[] = [
    { value: 'auto', label: q.mode === 'auto' ? t('photo.autoWith', { level: level(q.autoTier ?? 'high') }) : t('photo.auto') },
    ...TIERS.map((tier) => ({ value: tier as QualityMode, label: level(tier) })),
    ...(q.mode === 'custom' ? [{ value: 'custom' as QualityMode, label: t('photo.custom') }] : []),
  ]
  return (
    <AriaDialog aria-label={t('photo.quality')} className="grid w-[440px] gap-3.5 p-3.5 outline-none">
      <SegmentedControl
        aria-label={t('photo.quality')}
        value={q.mode}
        onChange={(m) => setQualityMode(m)}
        options={modes}
      />
      <div className="grid gap-2.5">
        {QUALITY_ITEMS.map((item: QualityItem) => (
          <div key={item} className="flex items-center justify-between gap-3">
            <span className="min-w-0 truncate text-ink-muted">{t(`photo.item.${item}`)}</span>
            <SegmentedControl
              aria-label={t(`photo.item.${item}`)}
              className="w-[250px] flex-none"
              value={levels[item]}
              onChange={(l) => setItemLevel(item, l)}
              options={TIERS.map((tier) => ({ value: tier, label: level(tier) }))}
            />
          </div>
        ))}
      </div>
    </AriaDialog>
  )
}

// ── room ─────────────────────────────────────────────────────────────

export function PhotoRoomSection() {
  const { t } = useTranslation('inspector')
  return (
    <Section title={t('photo.room.section')}>
      <BoundSliderRow label={t('photo.room.level')} settingKey="photoRoomLevel" min={0} max={2} step={0.01} />
      <BoundColorRow label={t('photo.room.color')} settingKey="photoRoomColor" />
    </Section>
  )
}

// ── the lit key's light ──────────────────────────────────────────────

export function PhotoKeyLightSection({ colorRows }: { colorRows: ReactNode }) {
  const { t } = useTranslation('inspector')
  return (
    <Section title={t('photo.light.section')} enabledKey="photoLightEnabled">
      {colorRows}
      <BoundSliderRow label={t('row.keyFlashWhiten')} settingKey="photoLightWhiten" min={0} max={1} step={0.01} />
      <BoundSliderRow label={t('row.hitLight')} settingKey="photoLightIntensity" min={0} max={2} step={0.01} />
      <BoundSliderRow label={t('photo.light.spread')} settingKey="photoLightSpread" min={0} max={1} step={0.01} />
      <BoundSliderRow label={t('photo.light.fade')} settingKey="photoLightFade" min={0} max={2} step={0.01} format={(v) => `${v.toFixed(2)} s`} />
      <BoundSliderRow label={t('photo.light.size')} settingKey="photoLightSizeMm" min={4} max={120} step={1} format={(v) => `${Math.round(v)} mm`} />
      <BoundSliderRow label={t('photo.light.distance')} settingKey="photoLightDistanceMm" min={5} max={150} step={1} format={(v) => `${Math.round(v)} mm`} />
    </Section>
  )
}

// ── hands: skin ──────────────────────────────────────────────────────

export function SkinToneRows() {
  const { t } = useTranslation('inspector')
  return <BoundSliderRow label={t('photo.skin.brightness')} settingKey="photoSkinTone" min={SKIN_TONE_MIN} max={SKIN_TONE_MAX} step={0.01} />
}

// ── camera finish ────────────────────────────────────────────────────

const percent = (v: number) => `${Math.round(v * 100)}%`

export function CameraFinishSection() {
  const { t } = useTranslation('inspector')
  const loaded = useHandVideo((st) => st.element !== null)
  const enabled = useStore((st) => st.settings.handVideoEnabled)
  const video = loaded && enabled
  const section = (
    <Section title={t('photo.camera.section')} enabledKey="cameraLookEnabled">
      <BoundSliderRow label={t('photo.camera.grain')} settingKey="cameraGrain" min={0} max={3} step={0.01} format={percent} />
      <BoundSliderRow label={t('photo.camera.grainSize')} settingKey="cameraGrainSize" min={0.5} max={4} step={0.01} format={percent} />
      <BoundSliderRow label={t('photo.camera.blur')} settingKey="cameraBlur" min={0} max={3} step={0.01} format={percent} />
      <BoundSliderRow label={t('photo.camera.fringe')} settingKey="cameraFringe" min={0} max={3} step={0.01} format={percent} />
      <BoundSliderRow label={t('photo.camera.vignette')} settingKey="cameraVignette" min={0} max={3} step={0.01} format={percent} />
    </Section>
  )
  if (!video) return section
  // while a hand video is shown the finish is not drawn: the section stays, dimmed and inert, with the reason on hover
  return (
    <Tooltip label={t('photo.camera.videoOff')}>
      <div tabIndex={0} className="nf-focus opacity-40 outline-none" {...({ inert: '' } as Record<string, string>)}>
        {section}
      </div>
    </Tooltip>
  )
}

// ── colour adjustment of the filmed part ─────────────────────────────

const signed = (v: number) => (v > 0 ? `+${v.toFixed(2)}` : v.toFixed(2))

export function ColorGradeSection() {
  const { t } = useTranslation('inspector')
  return (
    <Section title={t('photo.grade.section')}>
      <BoundSliderRow label={t('photo.grade.contrast')} settingKey="photoContrast" min={0.5} max={1.5} step={0.01} />
      <BoundSliderRow label={t('photo.grade.saturation')} settingKey="photoSaturation" min={0} max={1.5} step={0.01} format={percent} />
      <BoundSliderRow label={t('photo.grade.shadows')} settingKey="photoShadows" min={-1} max={1} step={0.01} format={signed} />
      <BoundSliderRow label={t('photo.grade.highlights')} settingKey="photoHighlights" min={-1} max={1} step={0.01} format={signed} />
    </Section>
  )
}

// ── search: what is hidden in the photoreal look ─────────────────────

/** In photoreal, a search that hits a row that only the standard look has gives one line saying so. */
export function StandardOnlyLines({ labels }: { labels: string[] }) {
  const { t } = useTranslation('inspector')
  const q = useSearchQuery()
  if (!q) return null
  const hits = labels.filter((l) => rowMatchesQuery(l, q))
  if (hits.length === 0) return null
  return (
    <div className="grid gap-2 px-4 py-3">
      {hits.map((l) => (
        <div key={l} data-search-label={l} className="text-body text-ink-muted">
          {t('photo.standardOnly', { label: l })}
        </div>
      ))}
    </div>
  )
}

