import { useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import clsx from 'clsx'
import { useStore } from '../../store'
import { getHandsStatus, subscribeHandsStatus } from '../../hands/handsStatus'
import { keeper } from '../../hands/serverHands'
import { useConversionJob } from '../../projects/conversionJob'
import { handsErrorText, isNews, wayOut } from '../handsError'
import { GEOMETRY, Icon, IconButton, PROGRESS_SHOW_MS, Progress, showToast } from '../kit'
import { HandsNotice, standOf } from './handsNotice'
import { useHandVideoSetupOpen } from './takeFocus'

/** The hands' row while a song's are being made, the first time or again; null otherwise. `say`: a screen reader is told of it, which once a song is enough
 *  for the making after edits. */
function useHandsRow(): { label: string; fraction: number | null; say: boolean } | null {
  const { t } = useTranslation('common')
  const on = useStore((s) => s.settings.handsEnabled)
  const song = useStore((s) => s.songLoadId)
  const st = useSyncExternalStore(subscribeHandsStatus, getHandsStatus)
  const [row, setRow] = useState<{ share: number | null; say: boolean } | null>(null)
  useEffect(() => {
    let held = false
    let said = -1
    let say = false
    let share: number | null = null
    const put = (shown: boolean) => setRow((was) => (!shown ? null : was && was.share === share && was.say === say ? was : { share, say }))
    const notice = new HandsNotice(() => keeper.willFetch(), (shown) => {
      if (shown) {
        const load = useStore.getState().songLoadId
        const again = keeper.remaking() !== null
        say = !again || said !== load
        if (again) said = load
      }
      put(shown)
    })
    const look = () => {
      const stand = standOf(useStore.getState().settings.handsEnabled, getHandsStatus(), keeper)
      // (on the way out the bar stays as it was)
      if (stand.making) share = stand.share
      notice.set(stand, held)
      if (notice.shown) put(true)
    }
    const press = (e: PointerEvent) => {
      // (a move with no button down: the release was lost, to a dialog or another window)
      const now = e.type === 'pointerdown' || (e.type === 'pointermove' && e.buttons !== 0)
      if (now === held) return
      held = now
      look()
    }
    const release = () => { held = false; look() }
    const events = ['pointerdown', 'pointerup', 'pointercancel', 'pointermove'] as const
    for (const e of events) window.addEventListener(e, press, true)
    window.addEventListener('blur', release)
    const stop = subscribeHandsStatus(look)
    const stopStore = useStore.subscribe((s, was) => { if (s.settings.handsEnabled !== was.settings.handsEnabled) look() })
    look()
    return () => {
      for (const e of events) window.removeEventListener(e, press, true)
      window.removeEventListener('blur', release)
      stop()
      stopStore()
      notice.dispose()
    }
  }, [])
  // (wherever the user is; Customize keeps the line under the hands' section)
  useEffect(() => {
    if (!isNews(st, on, song) || st.state !== 'error') return
    showToast({ message: handsErrorText(t, st), action: wayOut(t, st) ?? undefined })
  }, [st, on, song, t])
  return row ? { label: t('loadingIsland.handsWorking'), fraction: row.share, say: row.say } : null
}

/** The conversion's row: shown once it has run long enough to be worth showing. */
function useConversionRow(): { fraction: number; cancel: () => void } | null {
  const fraction = useConversionJob((s) => s.progress)
  const cancel = useConversionJob((s) => s.cancel)
  const running = fraction !== null
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!running) { setLate(false); return }
    const id = window.setTimeout(() => setLate(true), PROGRESS_SHOW_MS)
    return () => window.clearTimeout(id)
  }, [running])
  return late && fraction !== null ? { fraction, cancel } : null
}

/**
 * Small island at the top centre while something the picture needs is being prepared: the piano sounds, the hands' motion
 * (one row each), and while audio is being converted to MIDI. Never blocks the app: only playback waits for the sounds (the Viewport's click-eater guards
 * destructive canvas gestures); hands simply appear when their motion is ready, the converted song when it is.
 */
export function LoadingIsland() {
  const { t } = useTranslation('common')
  const status = useStore((s) => s.loadStatus)
  const hands = useHandsRow()
  const conversion = useConversionRow()
  const rows: { key: string; label: string; fraction: number | null; cancel?: () => void; say?: boolean }[] = []
  if (status.state === 'loading') rows.push({ key: 'piano', label: t('loadingIsland.title'), fraction: status.total > 0 ? status.loaded / status.total : 0 })
  if (hands) rows.push({ key: 'hands', ...hands })
  if (conversion) rows.push({ key: 'conversion', label: t('dialogs:convert.title'), ...conversion })
  // The hand video setup has the top of the screen to itself (its bar sits where this island would).
  const setupOpen = useHandVideoSetupOpen()
  if (!rows.length || setupOpen) return null
  return (
    <div
      role={rows.some((r) => r.say !== false) ? 'status' : undefined}
      // (under the top islands, not between them: a long song name reaches the centre)
      style={{ top: GEOMETRY.EDGE + GEOMETRY.BAR + GEOMETRY.GAP }}
      className={clsx(
        'nf-glass-strong nf-notice pointer-events-none fixed left-1/2 z-40 box-border grid min-h-11 -translate-x-1/2 items-center gap-x-3.5 gap-y-1.5 rounded-round px-5 py-[13px] text-body text-ink',
        conversion ? 'grid-cols-[auto_140px_auto] pr-2.5' : 'grid-cols-[auto_140px]',
      )}
    >
      {rows.map((r) => (
        <div key={r.key} className="contents">
          <span className="whitespace-nowrap">{r.label}</span>
          <Progress value={r.fraction} label={r.label} className="w-[140px]" />
          {/* The island lets the pointer through; only the × takes it. Negative margins keep the row as high as the others. */}
          {r.cancel ? (
            <IconButton size="sm" label={t('dialogs:confirm.defaultCancel')} onPress={r.cancel} className="pointer-events-auto -my-1.5">
              <Icon.CloseIcon />
            </IconButton>
          ) : (
            conversion && <span />
          )}
        </div>
      ))}
    </div>
  )
}
