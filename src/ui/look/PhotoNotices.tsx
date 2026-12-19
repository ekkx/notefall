import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useRealLook, useRealLookDowngraded } from '../../scene/keyboardLook'
import { ensureMeasured } from './lookSwitch'
import { showToast } from '../kit'
import { useStore } from '../../store'

/** A project saved with the photoreal look, opened on a machine that cannot draw it: one toast says the standard look is shown (the setting is kept). */
export function PhotoNotices() {
  const { t } = useTranslation('inspector')
  const downgraded = useRealLookDowngraded()
  const told = useRef(false)
  const real = useRealLook()
  // not measured yet on this machine: measure once the canvas runs and the song is not playing (a measurement never runs over playback)
  const playing = useStore((st) => st.transport === 'playing')
  useEffect(() => {
    if (real && !playing) void ensureMeasured()
  }, [real, playing])
  useEffect(() => {
    if (!downgraded) {
      told.current = false
      return
    }
    if (told.current) return
    told.current = true
    showToast({ message: t('photo.downgraded'), durationMs: 7000 })
  }, [downgraded, t])
  return null
}
