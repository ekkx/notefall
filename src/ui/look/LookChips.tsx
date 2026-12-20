import { useTranslation } from 'react-i18next'
import { Radio, RadioGroup } from 'react-aria-components'
import { photorealSupport, usePhotorealSupport } from '../../scene/keyboardLook'
import { SearchableBlock, Section } from '../controls'
import { Progress, Tooltip } from '../kit'
import { switchKeyboardLook, useLookSwitch } from './lookSwitch'
import { QualityRow } from './PhotoRowsLazy'

// ── the look chooser ─────────────────────────────────────────────────

const THUMBS = import.meta.glob('./presets/look-*.jpg', { eager: true, query: '?url', import: 'default' }) as Record<string, string>

/** One chip: a picture of the look, its name, a ring when chosen, a spinner while the switch is under way. */
function LookChip({ value, label, busy, disabled }: { value: 'standard' | 'photoreal'; label: string; busy: boolean; disabled?: boolean }) {
  const url = THUMBS[`./presets/look-${value}.jpg`]
  return (
    <Radio
      value={value}
      isDisabled={disabled}
      className="group nf-press flex cursor-pointer flex-col gap-1.5 rounded-tab outline-none data-[disabled]:cursor-default data-[disabled]:opacity-40 nf-focus"
    >
      <span
        className="relative block h-14 overflow-hidden rounded-tab bg-fill-well bg-cover bg-center"
        style={url ? { backgroundImage: `url("${url}")` } : undefined}
      >
        <span
          aria-hidden
          className="absolute inset-0 rounded-tab shadow-[inset_0_0_0_1.5px_transparent] transition-shadow duration-150 group-data-[hovered]:shadow-[inset_0_0_0_1.5px_var(--glass-edge)] group-data-[selected]:!shadow-[inset_0_0_0_1.5px_var(--ink)]"
        />
        {busy && (
          <span className="absolute inset-0 grid place-items-center rounded-tab bg-scrim">
            <span className="h-5 w-5 animate-spin rounded-full border-2 border-ink border-t-transparent motion-reduce:animate-none" />
          </span>
        )}
      </span>
      <span className="truncate px-0.5 text-center text-caption text-ink-muted group-data-[selected]:text-ink">{label}</span>
    </Radio>
  )
}

/** 鍵盤と手の見た目: the two looks as chips; in photoreal, the preview quality row under them. */
export function KeyboardLookSection({ real }: { real: boolean }) {
  const { t } = useTranslation('inspector')
  const support = usePhotorealSupport()
  const sw = useLookSwitch()
  const photorealLabel = t('photo.look.photoreal')
  const chips = (
    <RadioGroup
      aria-label={t('photo.look.section')}
      value={real ? 'photoreal' : 'standard'}
      onChange={(v) => void switchKeyboardLook(v as 'standard' | 'photoreal')}
      isDisabled={sw.busy !== 'none'}
      orientation="horizontal"
      className="grid grid-cols-2 gap-2"
      // the GPU check (two throwaway contexts) runs when the user comes to the chips, not on every page load
      onPointerEnter={() => void photorealSupport()}
      onFocus={() => void photorealSupport()}
    >
      <LookChip value="standard" label={t('photo.look.standard')} busy={false} />
      {support === null || support.ok ? (
        <LookChip value="photoreal" label={photorealLabel} busy={sw.busy !== 'none'} />
      ) : (
        <Tooltip label={t('photo.look.unsupported')}>
          <span tabIndex={0} className="nf-focus rounded-tab outline-none">
            <LookChip value="photoreal" label={photorealLabel} busy={false} disabled />
          </span>
        </Tooltip>
      )}
    </RadioGroup>
  )
  return (
    <Section title={t('photo.look.section')}>
      <SearchableBlock label={`${t('photo.look.section')} ${t('photo.look.standard')} ${photorealLabel}`}>{chips}</SearchableBlock>
      {real && <QualityRow />}
      {sw.busy === 'measuring' && (
        <div className="grid gap-1.5">
          <Progress value={sw.progress} label={t('photo.measuring')} thin />
          <span className="text-caption text-ink-muted">{t('photo.measuring')}</span>
        </div>
      )}
    </Section>
  )
}

