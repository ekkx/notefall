import { trackOnce } from '.'

/** React takes the whole tree down when a component throws while it renders, and the page stays blank. Says only that. */
export function watchForCrash(root: HTMLElement): void {
  window.addEventListener('error', () => {
    window.setTimeout(() => {
      if (root.childElementCount === 0) trackOnce('error_surfaced', { context: 'crash' })
    })
  })
}
