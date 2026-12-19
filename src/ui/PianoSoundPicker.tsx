import { useState, type DragEvent } from 'react'
import clsx from 'clsx'
import { useTranslation } from 'react-i18next'
import { useSoundfont } from '../audio/soundfont/store'
import { importSoundfont, pickAndImportSoundfont, type ActionResult } from '../projects/actions'
import { Button, Icon } from './kit'
import { showAlert } from './confirm'

const BYTES_PER_MB = 1024 * 1024

/**
 * Which piano plays: a card naming the current sound (the built-in grand or the loaded SoundFont, with its
 * presets and size), a drop target for an `.sf2`, and the buttons to load, replace or go back to the built-in piano.
 */
export function PianoSoundPicker({ label }: { label: string }) {
  const { t } = useTranslation('inspector')
  const fileName = useSoundfont((s) => s.fileName)
  const presetCount = useSoundfont((s) => s.file?.presets.length ?? 0)
  const sizeBytes = useSoundfont((s) => s.fileBytes?.byteLength ?? 0)
  const loading = useSoundfont((s) => s.loading)
  const error = useSoundfont((s) => s.error)
  const useBuiltIn = useSoundfont((s) => s.clear)
  const [dragOver, setDragOver] = useState(false)

  const report = async (result: ActionResult) => {
    if (result.kind !== 'error') return
    await showAlert({
      title: result.title ?? t('soundfont.loadErrorTitle'),
      message: result.message,
      tone: 'error',
    })
  }
  const pick = () => void pickAndImportSoundfont().then(report)

  // Keeps the drag from the app-wide drop zone, as ImagePicker does.
  const dropProps = {
    onDragEnter: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      e.stopPropagation()
      setDragOver(true)
    },
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'copy'
      setDragOver(true)
    },
    onDragLeave: () => setDragOver(false),
    onDrop: (e: DragEvent) => {
      const file = e.dataTransfer.files[0]
      setDragOver(false)
      if (!file) return
      e.preventDefault()
      e.stopPropagation()
      void importSoundfont(file).then(report)
    },
  }

  const custom = fileName !== null && !loading
  const name = loading ? t('soundfont.loading') : custom ? fileName : t('soundfont.builtIn')
  const detail = loading
    ? null
    : custom
      ? [
          t('soundfont.kind'),
          t('soundfont.presets', { count: presetCount }),
          t('soundfont.size', { mb: (sizeBytes / BYTES_PER_MB).toFixed(sizeBytes < 10 * BYTES_PER_MB ? 1 : 0) }),
        ].join(' · ')
      : t('soundfont.builtInDetail')

  return (
    <div className="grid gap-1.5" {...dropProps}>
      <span className="select-none truncate text-ink-muted">{label}</span>
      <div
        className={clsx(
          'flex min-w-0 items-center gap-3 rounded-field bg-fill-field p-2 pr-3 transition-shadow duration-150',
          dragOver && 'shadow-[inset_0_0_0_1.5px_var(--ink)]',
        )}
      >
        <span
          className={clsx(
            'grid h-10 w-10 flex-none place-items-center rounded-field bg-fill-well text-ink-muted [&>svg]:h-5 [&>svg]:w-5',
            loading && 'animate-pulse',
          )}
        >
          {custom ? <Icon.SoundfontIcon /> : <Icon.PianoIcon />}
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="truncate text-ink" title={custom ? fileName : undefined}>
            {name}
          </span>
          {detail && <span className="truncate text-caption text-ink-muted">{detail}</span>}
        </span>
      </div>
      {custom ? (
        <div className="grid grid-cols-2 gap-1.5">
          <Button variant="field" size="sm" className="w-full justify-center" onPress={pick}>
            {t('soundfont.replace')}
          </Button>
          <Button variant="field" size="sm" className="w-full justify-center" onPress={useBuiltIn}>
            {t('soundfont.useBuiltIn')}
          </Button>
        </div>
      ) : (
        <Button
          variant="field"
          size="sm"
          icon={<Icon.UploadIcon />}
          className="w-full"
          hint={t('soundfont.dropHint')}
          isDisabled={loading}
          onPress={pick}
        >
          {t('soundfont.load')}
        </Button>
      )}
      {error && !loading && <p className="text-caption text-danger">{error}</p>}
    </div>
  )
}
