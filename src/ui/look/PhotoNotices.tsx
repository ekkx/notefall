import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useRealLook, useRealLookDowngraded, useLookLoadFailures } from '../../scene/keyboardLook'
import { ensureMeasured } from './lookSwitch'
import { showToast } from '../kit'
import { useStore } from '../../store'

/** The setting asks for the photoreal look and the standard one is drawn (this machine cannot, or the canvas was lost): one toast says so (the setting is kept). */
export function PhotoNotices() {
  const { t } = useTranslation('inspector')
  const downgraded = useRealLookDowngraded()
  const told = useRef(false)
  const failures = useLookLoadFailures()
  const toldFailures = useRef(0)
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
    showToast({ message: t(downgraded === 'interrupted' ? 'photo.interrupted' : 'photo.downgraded'), durationMs: 7000 })
  }, [downgraded, t])
  // the photoreal code could not be fetched (offline, a hiccup): the standard look stays; choosing photoreal again tries again
  useEffect(() => {
    if (failures <= toldFailures.current) return
    toldFailures.current = failures
    showToast({ message: t('photo.loadFailed'), durationMs: 7000 })
  }, [failures, t])
  return null
}
