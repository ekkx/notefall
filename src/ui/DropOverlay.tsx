import { useEffect, useState } from 'react'
import clsx from 'clsx'
import { useTranslation } from 'react-i18next'
import { useConversionBlocked } from '../projects/conversionJob'
import { useStore } from '../store'
import { areaAt, dragKind, dropIntents, noteDrag, useDropOver, type DragKind } from './dropChoice'
import { Icon, usePresence } from './kit'

/**
 * What the window shows while a file is dragged over it. An audio or video file gets one tile per thing it can become;
 * the whole half of the window above and below a tile belongs to it, so there is nothing to aim at. Anything else, and
 * a drag whose type the browser does not tell, gets the plain invitation (visible through the DropZone's
 * `data-drop-target`).
 */
export function DropOverlay() {
  const { t } = useTranslation('dialogs')
  const hasSong = useStore((s) => s.song !== null)
  const blocked = useConversionBlocked()
  const [drag, setDrag] = useState<{ kind: DragKind | null; x: number }>({ kind: null, x: 0 })
  const intents = drag.kind ? dropIntents(drag.kind, hasSong, !blocked) : []
  const hovered = intents[areaAt(drag.x, intents.length)] ?? null

  useEffect(() => {
    // Capture: the drop zone stops the events it handles.
    const onDrag = (e: DragEvent) => {
      const item = Array.from(e.dataTransfer?.items ?? []).find((i) => i.kind === 'file')
      const kind = item ? dragKind(item.type) : null
      const x = e.clientX / window.innerWidth
      noteDrag(kind, x)
      setDrag((d) => (d.kind === kind && d.x === x ? d : { kind, x }))
    }
    window.addEventListener('dragenter', onDrag, true)
    window.addEventListener('dragover', onDrag, true)
    return () => {
      window.removeEventListener('dragenter', onDrag, true)
      window.removeEventListener('dragover', onDrag, true)
    }
  }, [])

  const areas = {
    use:
      drag.kind === 'video'
        ? { label: t('drop.useAsHandVideo'), icon: <Icon.HandIcon className="h-7 w-7" /> }
        : { label: t('drop.useAsAudio'), icon: <Icon.VolumeIcon className="h-7 w-7" /> },
    convert: { label: t('drop.convert'), icon: <Icon.MidiIcon className="h-7 w-7" /> },
  }

  const over = useDropOver()
  const choosing = intents.length > 0
  const { mounted, leaving } = usePresence(over && choosing)

  // `pointer-events-none` so the DropZone underneath still receives the drop wherever the user releases.
  if (!choosing) {
    return (
      <div
        aria-hidden
        className="nf-enter-fade pointer-events-none fixed inset-0 z-50 hidden flex-col items-center justify-center gap-1 bg-scrim text-center group-data-[drop-target]/dropzone:flex"
      >
        {/* the whole window is the drop target: a dashed frame just inside its edge */}
        <span className="absolute inset-2 rounded-panel border-[1.5px] border-dashed border-ink-muted" />
        <Icon.UploadIcon className="mb-1 h-7 w-7 text-ink" />
        <span className="text-title text-ink">{t('drop.title')}</span>
        <span className="text-ink-muted">{t('drop.hint')}</span>
      </div>
    )
  }
  if (!mounted) return null
  return (
    <div
      aria-hidden
      className={clsx(
        'nf-enter-fade pointer-events-none fixed inset-0 z-50 flex items-center justify-center gap-3 bg-scrim-strong text-center',
        leaving && 'nf-leaving',
      )}
    >
      {intents.map((intent) => (
        <div
          key={intent}
          className={clsx('nf-glass-strong relative h-36 w-60 rounded-panel', intent === hovered ? 'text-ink' : 'text-ink-muted')}
        >
          {intent === hovered && (
            <span className="absolute inset-0 rounded-panel bg-fill-selected shadow-[inset_0_0_0_1.5px_var(--ink)]" />
          )}
          <span className="relative flex h-full flex-col items-center justify-center gap-2">
            {areas[intent].icon}
            <span className="text-title">{areas[intent].label}</span>
          </span>
        </div>
      ))}
    </div>
  )
}
