import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { defaultSettings, useStore } from '../store'
import {
  MASTER_GAIN_MAX_DB,
  MASTER_GAIN_MIN_DB,
  MASTER_GAIN_STEP_DB,
  snapMasterGainDb,
} from '../audio/masterGain'
import {
  KfMark,
  ScopeNote,
  useEffectiveSetting,
  useRowMatchesQuery,
  useSliderTrackGestures,
  ValueField,
} from './controls'
import { Knob } from './kit'
import { MasterLevelMeter } from './MasterLevelMeter'

const DEFAULT_DB = defaultSettings.masterGainDb
const format = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`
const write = (v: number) => useStore.getState().updateSettings({ masterGainDb: snapMasterGainDb(v) })
const commit = (v: number) => {
  const s = useStore.getState()
  s.beginSettingsEdit()
  write(v)
  s.endSettingsEdit()
}

/** Sound tab, on its own above the sections: the master gain with the output level. */
export function MasterGainRow() {
  const { t } = useTranslation('inspector')
  const label = t('masterGain.label')
  if (!useRowMatchesQuery(label)) return null
  return (
    <div data-search-label={label} className="grid grid-cols-[minmax(0,1fr)] gap-1.5 border-b border-glass-edge px-4 py-3">
      <GainKnob label={label} />
    </div>
  )
}

function GainKnob({ label }: { label: string }) {
  const { t } = useTranslation('inspector')
  const value = useEffectiveSetting('masterGainDb')
  // The same ⌘-click reset and right-click value menu as the slider rows.
  const gestures = useSliderTrackGestures({
    value,
    min: MASTER_GAIN_MIN_DB,
    max: MASTER_GAIN_MAX_DB,
    step: MASTER_GAIN_STEP_DB,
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
          min={MASTER_GAIN_MIN_DB}
          max={MASTER_GAIN_MAX_DB}
          step={MASTER_GAIN_STEP_DB}
          defaultValue={DEFAULT_DB}
          onChange={write}
          onChangeStart={() => useStore.getState().beginSettingsEdit()}
          onChangeEnd={() => useStore.getState().endSettingsEdit()}
        />
        <div className="grid min-w-0 flex-1 gap-1">
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5">
              <KfMark settingKey="masterGainDb" />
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
              min={MASTER_GAIN_MIN_DB}
              max={MASTER_GAIN_MAX_DB}
              step={MASTER_GAIN_STEP_DB}
              onCommit={commit}
            />
          </div>
          <MasterLevelMeter />
        </div>
      </div>
      <ScopeNote settingKey="masterGainDb" />
      {gestures.menuNode}
    </>
  )
}
