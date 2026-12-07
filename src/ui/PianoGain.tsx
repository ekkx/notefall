import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { defaultSettings, useStore } from '../store'
import {
  PIANO_GAIN_MAX_DB,
  PIANO_GAIN_MIN_DB,
  PIANO_GAIN_STEP_DB,
  snapPianoGainDb,
} from '../audio/pianoGain'
import {
  KfMark,
  ScopeNote,
  useEffectiveSetting,
  useRowMatchesQuery,
  useSliderTrackGestures,
  ValueField,
} from './controls'
import { Knob } from './kit'
import { PianoLevelMeter } from './PianoLevelMeter'

const DEFAULT_DB = defaultSettings.pianoGainDb
const format = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`
const write = (v: number) => useStore.getState().updateSettings({ pianoGainDb: snapPianoGainDb(v) })
const commit = (v: number) => {
  const s = useStore.getState()
  s.beginSettingsEdit()
  write(v)
  s.endSettingsEdit()
}

/** Sound tab: the piano's gain with its output level. */
export function PianoGainRow() {
  const { t } = useTranslation('inspector')
  const label = t('pianoGain.label')
  if (!useRowMatchesQuery(label)) return null
  return (
    <div data-search-label={label} className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
      <GainKnob label={label} />
    </div>
  )
}

function GainKnob({ label }: { label: string }) {
  const { t } = useTranslation('inspector')
  const value = useEffectiveSetting('pianoGainDb')
  // The same ⌘-click reset and right-click value menu as the slider rows.
  const gestures = useSliderTrackGestures({
    value,
    min: PIANO_GAIN_MIN_DB,
    max: PIANO_GAIN_MAX_DB,
    step: PIANO_GAIN_STEP_DB,
    defaultValue: DEFAULT_DB,
    onChange: write,
    format,
  })
  const knob = useRef<HTMLDivElement | null>(null)
  const setKnob = (node: HTMLDivElement | null) => {
    knob.current = node
    ;(gestures.ref as { current: HTMLDivElement | null }).current = node
  }
  return (
    <>
      <div className="flex items-center gap-3">
        <Knob
          ref={setKnob}
          aria-label={label}
          valueText={format(value)}
          value={value}
          min={PIANO_GAIN_MIN_DB}
          max={PIANO_GAIN_MAX_DB}
          step={PIANO_GAIN_STEP_DB}
          defaultValue={DEFAULT_DB}
          onChange={write}
          onChangeStart={() => useStore.getState().beginSettingsEdit()}
          onChangeEnd={() => useStore.getState().endSettingsEdit()}
        />
        <div className="grid min-w-0 flex-1 gap-1">
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5">
              <KfMark settingKey="pianoGainDb" />
              <span
                className="select-none truncate text-ink-muted"
                onDoubleClick={() => commit(DEFAULT_DB)}
                title={t('reset.doubleClickReset')}
              >
                {label}
              </span>
            </span>
            <ValueField
              label={label}
              shown={format(value)}
              value={value}
              min={PIANO_GAIN_MIN_DB}
              max={PIANO_GAIN_MAX_DB}
              step={PIANO_GAIN_STEP_DB}
              onCommit={commit}
            />
          </div>
          <PianoLevelMeter />
        </div>
      </div>
      <ScopeNote settingKey="pianoGainDb" />
      {gestures.menuNode}
    </>
  )
}
