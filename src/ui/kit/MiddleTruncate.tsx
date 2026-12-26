import { useLayoutEffect, useRef } from 'react'

/** Characters kept at the end: enough for an extension and what tells two takes apart. */
const TAIL = 12

/**
 * One line that gives up its middle when it does not fit: `start…end`, the end staying whole. For file names. The full
 * text is the tooltip. The cut is measured, so the ellipsis sits against both halves.
 */
export function MiddleTruncate({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    const el = ref.current!
    const chars = Array.from(text)
    const tail = chars.slice(-TAIL).join('')
    const fit = () => {
      el.textContent = text
      if (el.scrollWidth <= el.clientWidth) return
      let low = 0
      let high = Math.max(0, chars.length - TAIL)
      while (low < high) {
        const mid = Math.ceil((low + high) / 2)
        el.textContent = `${chars.slice(0, mid).join('')}…${tail}`
        if (el.scrollWidth <= el.clientWidth) low = mid
        else high = mid - 1
      }
      el.textContent = `${chars.slice(0, low).join('')}…${tail}`
    }
    fit()
    // The width follows the window and the font that arrives.
    const observer = new ResizeObserver(fit)
    observer.observe(el)
    void document.fonts.ready.then(fit)
    return () => observer.disconnect()
  }, [text])

  return <span ref={ref} className="block min-w-0 overflow-hidden text-ellipsis whitespace-pre" title={text} />
}
