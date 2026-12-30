import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { pauseSong } from '../audio/playback'
import { endRecording } from '../audio/recordControl'
import { saveProject } from '../projects/actions'
import { useStore } from '../store'
import { Button } from './kit'
import { ScreenFrame } from './shell/ScreenFrame'

/** In the app's place when it cannot go on: what is not saved can still be saved. */
export function CrashScreen() {
  const { t } = useTranslation('screens')
  const dirty = useStore((s) => s.dirty)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    pauseSong()
    endRecording()
  }, [])
  useEffect(() => {
    if (!dirty) return
    const ask = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [dirty])
  const save = async () => {
    const r = await saveProject()
    setProblem(r.kind === 'error' ? r.message : '')
  }
  return (
    <ScreenFrame title={t('crash.title')}>
      <p className="-mt-2 mb-0 text-ink-muted">{t(dirty ? 'crash.unsaved' : 'crash.saved')}</p>
      {problem && <p role="alert" className="m-0">{t('dialogs:shortcut.couldNotSaveTitle')}<br /><span className="text-ink-muted">{problem}</span></p>}
      <div className="flex gap-2">
        {dirty && <Button variant="primary" onPress={() => void save()}>{t('crash.save')}</Button>}
        <Button variant={dirty ? 'field' : 'primary'} onPress={() => window.location.reload()}>{t('crash.reload')}</Button>
      </div>
    </ScreenFrame>
  )
}
