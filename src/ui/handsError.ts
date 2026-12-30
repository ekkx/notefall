// What the user reads when the virtual hands could not be made.
import type { TFunction } from 'i18next'
import i18n from '../i18n'
import { drawHandsAgain, type HandsStatus } from '../hands/handsStatus'
import { keeper } from '../hands/serverHands'

export function handsErrorText(t: TFunction, st: HandsStatus & { state: 'error' }): string {
  const say = (key: string, values?: Record<string, string>) => t(`inspector:hands.refused.${key}`, values)
  const when = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(i18n.language, o).format(st.until ? new Date(st.until) : new Date())
  switch (st.why) {
    case 'limit': return say(st.of === 'edits' ? 'limitEdits' : 'limit', { time: when({ hour: 'numeric', minute: '2-digit' }) })
    case 'closed': return say('closed', { date: when({ month: 'long', day: 'numeric' }) })
    case 'offline': return say('offline')
    case 'too_long': return say('tooLong')
    case 'too_many':
    case 'too_dense': return say('tooMany')
    case 'reload': return say('reload')
    case 'check_script': return say(st.of === 'blocked' ? 'blocked' : 'failed')
    default: return say('failed')
  }
}

/** What the user can do about it with a press: load the page again when it is too old for the server, else ask again, unless something about the song or the day
 *  stands against that. */
export function wayOut(t: TFunction, st: HandsStatus): { label: string; onAction: () => void } | null {
  if (st.state !== 'error' || ['limit', 'closed', 'offline', 'too_long', 'too_many', 'too_dense'].includes(st.why)) return null
  return st.why === 'reload' ? { label: t('common:reload'), onAction: () => window.location.reload() } : { label: t('common:retry'), onAction: askAgain }
}

export function askAgain(): void {
  said.delete(reason) // (a press wants an answer, also the same one)
  drawHandsAgain()
  keeper.again()
}

/** What the user was told, and the reason that stands. */
const said = new Set<string>()
let reason = ''
let before: HandsStatus | null = null
/** Is `st` a failure to tell the user of? One reason is told once a song, however many edits run into it: until hands were made again or switched on anew. */
export function isNews(st: HandsStatus, on: boolean, song: number): boolean {
  if (!on || (st.state === 'ready' && before?.state === 'working')) said.clear()
  const heard = st === before // (still the last song's when another one has just been opened)
  before = st
  if (!on || st.state !== 'error' || heard) return false
  reason = `${song} ${st.why} ${st.of}`
  if (said.has(reason)) return false
  said.add(reason)
  return true
}
