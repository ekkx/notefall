import { trackOnce } from '.'

/** The page is blank: the screen that takes the place of an app that throws (`ui/CrashScreen.tsx`) threw as well. Says only that. */
export function watchForCrash(root: HTMLElement): void {
  window.addEventListener('error', () => {
    window.setTimeout(() => {
      if (root.childElementCount === 0) trackOnce('error_surfaced', { context: 'crash' })
    })
  })
}
