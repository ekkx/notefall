import { useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Dialog, DialogText, MiddleTruncate, SegmentedControl } from './kit'
import {
  answerSoundFileUse,
  getSoundFileRequest,
  subscribeSoundFileRequest,
  type SoundFileRequest,
  type SoundFileUse,
} from './soundFileRequest'

const LABELS = {
  accompaniment: 'soundFile.useAsAudio',
  handVideo: 'soundFile.useAsHandVideo',
  convert: 'soundFile.convert',
} as const

/** The dialog for an opened or dropped audio / video file. Mounted once in `Layout`. */
export function SoundFileDialog() {
  const request = useSyncExternalStore(subscribeSoundFileRequest, getSoundFileRequest)
  return request ? <Request key={request.name} request={request} /> : null
}

function Request({ request }: { request: SoundFileRequest }) {
  const { t } = useTranslation('dialogs')
  const [use, setUse] = useState<SoundFileUse>(request.uses[0])
  // One possible use leaves nothing to choose: the button names it.
  const choosing = request.uses.length > 1

  return (
    <Dialog
      isOpen
      onOpenChange={(open) => {
        if (!open) answerSoundFileUse(null)
      }}
      width={420}
      title={t(request.video ? 'soundFile.titleVideo' : 'soundFile.titleAudio')}
      actions={
        <>
          <Button onPress={() => answerSoundFileUse(null)}>{t('confirm.defaultCancel')}</Button>
          <Button autoFocus={!choosing} variant="primary" onPress={() => answerSoundFileUse(use)}>
            {choosing ? t('soundFile.open') : t(LABELS[use])}
          </Button>
        </>
      }
    >
      <DialogText>
        <MiddleTruncate text={request.name} />
      </DialogText>
      {choosing && (
        // Enter on a segment opens, as it does on the primary button. Capture: the radio keeps the key to itself.
        <div
          onKeyDownCapture={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              e.stopPropagation()
              answerSoundFileUse(use)
            }
          }}
        >
          <SegmentedControl<SoundFileUse>
            autoFocus
            aria-label={t(request.video ? 'soundFile.titleVideo' : 'soundFile.titleAudio')}
            value={use}
            onChange={setUse}
            options={request.uses.map((value) => ({ value, label: t(LABELS[value]) }))}
          />
        </div>
      )}
    </Dialog>
  )
}
