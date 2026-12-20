import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useSoundfont } from '../audio/soundfont/store'
import { chosenPresetKey } from '../audio/soundfont/sync'
import { listedCount, presetMenu } from '../audio/soundfont/presetMenu'
import { pickAndImportSoundfont, type ActionResult } from '../projects/actions'
import { useStore } from '../store'
import { Icon, MenuItem, MenuPopover, MenuSection, MenuSelect, MenuSeparator, SubmenuTrigger } from './kit'
import { showAlert } from './confirm'
import { ScopeNote, SearchableBlock } from './controls'

/** The SoundFont is the piano: loaded, and chosen over the built-in one. */
export function useSoundfontPlays(): boolean {
  const loaded = useSoundfont((s) => s.file !== null)
  const active = useStore((s) => s.settings.soundfontActive)
  return loaded && active
}

/** Settings that go in one undo entry with the change they belong to, like the Inspector's other rows. */
function commit(patch: { soundfontActive?: boolean; soundfontPreset?: string | null }) {
  const s = useStore.getState()
  s.beginSettingsEdit()
  s.updateSettings(patch)
  s.endSettingsEdit()
}

function FieldRow({ label, children, scope }: { label: string; children: ReactNode; scope?: boolean }) {
  return (
    <div className="grid gap-1.5">
      <span className="select-none truncate text-ink-muted">{label}</span>
      {children}
      {scope && <ScopeNote settingKey="soundfontActive" />}
    </div>
  )
}

async function report(result: ActionResult, fallbackTitle: string) {
  if (result.kind !== 'error') return
  await showAlert({ title: result.title ?? fallbackTitle, message: result.message, tone: 'error' })
}

/**
 * "Piano sound": the built-in piano, the loaded `.sf2`, and the actions to load, replace or remove it; below it
 * "Instrument" when the file holds more than one preset to choose from.
 */
export function PianoSoundRows() {
  const { t } = useTranslation('inspector')
  const { t: td } = useTranslation('dialogs')
  const fileName = useSoundfont((s) => s.fileName)
  const file = useSoundfont((s) => s.file)
  const loading = useSoundfont((s) => s.loading)
  const remove = useSoundfont((s) => s.clear)
  const active = useStore((s) => s.settings.soundfontActive)
  const chosen = useStore((s) => s.settings.soundfontPreset)
  const plays = file !== null && active

  const title = t('soundfont.title')
  const errorTitle = td('actions.couldNotLoadSoundfontTitle')
  const pick = () => void pickAndImportSoundfont().then((r) => report(r, errorTitle))

  const menu = file ? presetMenu(file.presets) : null
  const presetKey = file ? chosenPresetKey(file, chosen) : null

  return (
    <>
      <SearchableBlock label={title}>
        <FieldRow label={title} scope>
          <MenuSelect
            aria-label={title}
            isDisabled={loading}
            value={plays && fileName ? fileName : t('soundfont.builtIn')}
          >
            <MenuItem checked={!plays} onAction={() => commit({ soundfontActive: false })}>
              {t('soundfont.builtIn')}
            </MenuItem>
            {fileName && (
              <MenuItem checked={plays} onAction={() => commit({ soundfontActive: true })}>
                {fileName}
              </MenuItem>
            )}
            <MenuSeparator />
            <MenuItem icon={<Icon.UploadIcon />} onAction={pick}>
              {fileName ? t('soundfont.loadAnother') : t('soundfont.load')}
            </MenuItem>
            {fileName && (
              <MenuItem danger onAction={remove}>
                {t('soundfont.remove')}
              </MenuItem>
            )}
          </MenuSelect>
        </FieldRow>
      </SearchableBlock>
      {plays && menu && presetKey && listedCount(menu) > 1 && (
        <SearchableBlock label={t('soundfont.instrument')}>
          <FieldRow label={t('soundfont.instrument')}>
            <MenuSelect aria-label={t('soundfont.instrument')} value={menu.labelOf(presetKey)}>
              {menu.piano.length > 0 ? (
                <>
                  <MenuSection title={t('soundfont.piano')}>
                    {menu.piano.map((e) => (
                      <MenuItem key={e.key} checked={e.key === presetKey} onAction={() => commit({ soundfontPreset: e.key })}>
                        {e.label}
                      </MenuItem>
                    ))}
                  </MenuSection>
                  {menu.other.length > 0 && (
                    <>
                      <MenuSeparator />
                      <SubmenuTrigger>
                        <MenuItem textValue={t('soundfont.otherInstruments')}>{t('soundfont.otherInstruments')}</MenuItem>
                        <MenuPopover aria-label={t('soundfont.otherInstruments')} placement="end top" menuClassName="min-w-[240px]">
                          {menu.other.map((e) => (
                            <MenuItem key={e.key} checked={e.key === presetKey} onAction={() => commit({ soundfontPreset: e.key })}>
                              {e.label}
                            </MenuItem>
                          ))}
                        </MenuPopover>
                      </SubmenuTrigger>
                    </>
                  )}
                </>
              ) : (
                menu.other.map((e) => (
                  <MenuItem key={e.key} checked={e.key === presetKey} onAction={() => commit({ soundfontPreset: e.key })}>
                    {e.label}
                  </MenuItem>
                ))
              )}
            </MenuSelect>
          </FieldRow>
        </SearchableBlock>
      )}
    </>
  )
}
