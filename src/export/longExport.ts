/**
 * What keeps a long export going while nobody looks at it. Safari stops a page a few minutes after its tab is hidden, its
 * window covered or the display asleep, and the export stands still until somebody looks again. So the display is kept
 * awake, and the progress stands in the tab's title: a page whose title changes may go on working (WebKit bug 252415).
 */
export type LongExport = {
  /** 0..1, shown in the title. */
  progress: (fraction: number) => void
  /** The share of the time so far in which the page was hidden, 0..1. */
  hidden: () => number
  end: () => void
}

export function beginLongExport(): LongExport {
  const title = document.title
  const began = performance.now()
  let hiddenMs = 0
  let hiddenSince = document.hidden ? began : null
  let lock: WakeLockSentinel | null = null
  let over = false

  // The browser takes the lock back whenever the page is hidden.
  const stayAwake = async () => {
    if (over || document.hidden || !navigator.wakeLock) return
    const got = await navigator.wakeLock.request('screen').catch(() => null)
    if (over) void got?.release()
    else lock = got
  }
  const onVisibility = () => {
    if (document.hidden) hiddenSince ??= performance.now()
    else {
      if (hiddenSince !== null) hiddenMs += performance.now() - hiddenSince
      hiddenSince = null
      void stayAwake()
    }
  }
  document.addEventListener('visibilitychange', onVisibility)
  void stayAwake()

  return {
    progress: (fraction) => {
      if (over) return
      const text = `${Math.floor(Math.max(0, Math.min(1, fraction)) * 100)}% · ${title}`
      if (document.title !== text) document.title = text
    },
    hidden: () => {
      const now = performance.now()
      return now > began ? (hiddenMs + (hiddenSince === null ? 0 : now - hiddenSince)) / (now - began) : 0
    },
    end: () => {
      if (over) return
      over = true
      document.removeEventListener('visibilitychange', onVisibility)
      void lock?.release()
      document.title = title
    },
  }
}
