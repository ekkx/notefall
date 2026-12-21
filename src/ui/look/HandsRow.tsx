// "Hand split": Auto | MIDI tracks, only for a song with exactly two note tracks (whether its tracks are the left and right hand).
import { useTranslation } from 'react-i18next'
import { trackHandsOf } from '../../hands/trackHands'
import { defaultSettings, useStore } from '../../store'
import { SelectRow } from '../controls'

export function HandsRow() {
  const { t } = useTranslation('inspector')
  const twoTracks = useStore((s) => trackHandsOf(s.song) !== null)
  const source = useStore((s) => s.settings.handsSource)
  if (!twoTracks) return null
  return (
    <SelectRow
      label={t('hands.row')}
      value={source}
      options={[
        { value: 'auto', label: t('hands.sourceAuto') },
        { value: 'tracks', label: t('hands.sourceTracks') },
      ]}
      onChange={(v) => useStore.getState().updateSettings({ handsSource: v })}
      defaultValue={defaultSettings.handsSource}
      scopeKey="handsSource"
    />
  )
}
