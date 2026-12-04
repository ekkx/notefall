import type { ScreenRect } from '../scene/selectionBounds'
import { GEOMETRY } from './kit'
import { useShell } from './shell/uiState'

/** Default space between the notes and a card beside them. */
const GAP = 14
/** Keep-out inside the canvas edge. */
const PAD = 8

/**
 * Where a card beside notes may go, in the canvas wrapper's coordinates: inside the canvas, below the top islands,
 * above the pill (or the timeline when it's open), left of Customize when it's open.
 */
export function freeArea(wrap: DOMRect): { minX: number; maxX: number; minY: number; maxY: number } {
  const { EDGE, BAR, GAP: SURFACE_GAP, PILL, PILL_BOTTOM, PANEL } = GEOMETRY
  const timeline = document.querySelector('[data-timeline-panel]')
  const bottomEdge = timeline
    ? timeline.getBoundingClientRect().top - SURFACE_GAP
    : window.innerHeight - (PILL_BOTTOM + PILL + SURFACE_GAP)
  return {
    minX: Math.max(PAD, EDGE - wrap.left),
    maxX: Math.min(wrap.width, window.innerWidth - (useShell.getState().lookOpen ? EDGE + PANEL + SURFACE_GAP : EDGE) - wrap.left),
    minY: Math.max(PAD, EDGE + BAR + SURFACE_GAP - wrap.top),
    maxY: Math.min(wrap.height - PAD, bottomEdge - wrap.top),
  }
}

/**
 * Top-left (wrapper coordinates) for a `w` × `h` card `gap` px beside the client-space `rect`: on the side with room (right
 * first), vertically centred on the visible part of the notes, kept inside `freeArea`. Null when the notes are off
 * the canvas.
 */
export function placeBeside(
  rect: ScreenRect,
  wrap: DOMRect,
  w: number,
  h: number,
  gap = GAP,
): { x: number; y: number } | null {
  const l = rect.left - wrap.left
  const r = rect.right - wrap.left
  const top = rect.top - wrap.top
  const bottom = rect.bottom - wrap.top
  if (r < 0 || l > wrap.width || bottom < 0 || top > wrap.height) return null
  const area = freeArea(wrap)
  const minX = area.minX
  const maxX = area.maxX - w
  const roomRight = maxX - (r + gap)
  const roomLeft = l - gap - w - minX
  let x: number
  if (roomRight >= 0) x = r + gap
  else if (roomLeft >= 0) x = l - gap - w
  else x = roomRight >= roomLeft ? r + gap : l - gap - w
  x = Math.max(minX, Math.min(x, maxX))
  const cy = (Math.max(top, 0) + Math.min(bottom, wrap.height)) / 2
  const y = Math.max(area.minY, Math.min(cy - h / 2, area.maxY - h))
  return { x: Math.round(x), y: Math.round(y) }
}
