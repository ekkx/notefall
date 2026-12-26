import { useTranslation } from 'react-i18next'
import { useConversionJob } from '../projects/conversionJob'
import { ExportProgressModal } from './ExportProgressModal'

/** The audio-to-MIDI conversion's progress: the export's modal with the bar alone, fed by `projects/conversionJob.ts`. */
export function ConversionProgress() {
  const { t } = useTranslation('dialogs')
  const progress = useConversionJob((s) => s.progress)
  const cancel = useConversionJob((s) => s.cancel)
  return <ExportProgressModal state={progress} onCancel={cancel} cancelLabel={t('confirm.defaultCancel')} note={false} />
}
