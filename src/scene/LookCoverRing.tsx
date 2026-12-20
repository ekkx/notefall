import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ProgressRing } from '../ui/kit'
import { switchProgress } from './lookProgress'

/** The ring over the still while a look switch is slow (`lookCover.ts` mounts it after the shared appear delay): the switch's real progress, read each frame. */
export function LookCoverRing() {
  const { t } = useTranslation('common')
  const [v, setV] = useState(() => switchProgress())
  useEffect(() => {
    let id = 0
    const tick = () => {
      setV(switchProgress())
      id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [])
  const label = t('lookSwitch.status')
  return (
    <div className="nf-enter-fade absolute inset-0 grid place-items-center">
      <ProgressRing value={v} label={label} />
      <span role="status" className="sr-only">{label}</span>
    </div>
  )
}
