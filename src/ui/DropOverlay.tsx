import { useEffect, useState } from 'react'
import clsx from 'clsx'
import { useTranslation } from 'react-i18next'
import { useConversionBlocked } from '../projects/conversionJob'
import { useStore } from '../store'
import { areaAt, dragKind, dropIntents, noteDrag, type DragKind } from './dropChoice'
import { Icon } from './kit'

/**
 * What the window shows while a file is dragged over it (visible through the DropZone's `data-drop-target`). An audio
 * or video file gets one area per thing it can become, side by side: dropping on one does it. Anything else, and a
 * drag whose type the browser does not tell, gets the plain invitation.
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

  // `pointer-events-none` so the DropZone underneath still receives the drop wherever the user releases.
  return (
    <div
      aria-hidden
      className="nf-enter-fade pointer-events-none fixed inset-0 z-50 hidden flex-col items-center justify-center gap-1 bg-scrim text-center group-data-[drop-target]/dropzone:flex"
    >
      {intents.length === 0 ? (
        <>
          {/* the whole window is the drop target: a dashed frame just inside its edge */}
          <span className="absolute inset-2 rounded-panel border-[1.5px] border-dashed border-ink-muted" />
          <Icon.UploadIcon className="mb-1 h-7 w-7 text-ink" />
          <span className="text-title text-ink">{t('drop.title')}</span>
          <span className="text-ink-muted">{t('drop.hint')}</span>
        </>
      ) : (
        <div className="absolute inset-2 flex gap-2">
          {intents.map((intent) => (
            <div
              key={intent}
              className={clsx(
                'flex flex-1 flex-col items-center justify-center gap-2 rounded-panel border-[1.5px] border-dashed',
                intent === hovered ? 'border-ink bg-fill-selected text-ink' : 'border-ink-muted text-ink-muted',
              )}
            >
              {areas[intent].icon}
              <span className="text-title">{areas[intent].label}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
