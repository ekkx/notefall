// When the hands' row of the loading island is up. One row from the first edit until what is drawn is what the song says, never one that only flashes.
import type { HandsStatus } from '../../hands/handsStatus'
import type { HandsKeeper } from '../../hands/handsKeeper'
import { PROGRESS_SHOW_MS, REMAKING_LEAST_MS, REMAKING_SHOW_MS } from '../kit/timing'

/** `first`: a song's hands; `asking` / `waiting`: made again, with a request out or with an edit that has yet to go quiet. */
export type Making = 'first' | 'asking' | 'waiting' | null
export type Stand = {
  making: Making
  /** how far, 0 to 1; null = not known */
  share: number | null
  /** switched off or failed: a row that is up goes at once */
  gone: boolean
}

export function standOf(on: boolean, st: HandsStatus, keeper: Pick<HandsKeeper, 'state' | 'remaking'>): Stand {
  const none = { making: null, share: null }
  // (a reason that is not the keeper's: the models did not load, and no making helps)
  if (!on || (st.state === 'error' && st !== keeper.state)) return { ...none, gone: true }
  if (st.state === 'working' && !st.update) return { making: 'first', share: st.fraction > 0 ? st.fraction : null, gone: false }
  const again = keeper.remaking()
  if (again) return { making: again.asking ? 'asking' : 'waiting', share: again.share, gone: false }
  return { ...none, gone: st.state === 'error' }
}

export class HandsNotice {
  shown = false
  private since = 0
  private making: Making = null
  private show: ReturnType<typeof setTimeout> | undefined
  private hide: ReturnType<typeof setTimeout> | undefined

  /** `sure`: will the edit that is waited with really ask the server for hands? */
  constructor(private readonly sure: () => boolean | Promise<boolean>, private readonly changed: (shown: boolean) => void) {}

  /** `held`: a pointer is down, so an edit may still be under the hand. */
  set({ making, gone }: Pick<Stand, 'making' | 'gone'>, held: boolean): void {
    this.making = making
    if (!making) {
      this.show = void clearTimeout(this.show)
      if (!this.shown || (this.hide !== undefined && !gone)) return
      const rest = gone ? 0 : this.since + REMAKING_LEAST_MS - performance.now()
      if (gone) this.put(false)
      else if (rest > 0) this.hide = setTimeout(() => this.put(false), rest)
      // (with the frame that draws the new hands, but not between two steps made in one go)
      else queueMicrotask(() => { if (!this.making && this.shown) this.put(false) })
      return
    }
    this.hide = void clearTimeout(this.hide)
    if (this.shown) return
    if (making === 'waiting' && held) {
      this.show = void clearTimeout(this.show)
      return
    }
    this.show ??= setTimeout(() => {
      this.show = undefined
      if (this.making !== 'waiting') return this.put(true)
      const sure = this.sure()
      // (the look into the browser's store takes a moment, and much may have happened by then)
      const then = (yes: boolean) => { if (this.making && !this.shown && (yes || this.making !== 'waiting')) this.put(true) }
      if (typeof sure === 'boolean') then(sure)
      else void sure.then(then)
    }, making === 'first' ? PROGRESS_SHOW_MS : REMAKING_SHOW_MS)
  }

  private put(shown: boolean): void {
    this.hide = void clearTimeout(this.hide)
    this.shown = shown
    if (shown) this.since = performance.now()
    this.changed(shown)
  }

  dispose(): void {
    this.making = null
    clearTimeout(this.show)
    clearTimeout(this.hide)
    this.show = this.hide = undefined
  }
}
