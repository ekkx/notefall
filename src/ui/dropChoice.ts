// What a dragged audio / video file can be dropped as, and which of those areas the pointer is over.

import { create } from 'zustand'

/** 'video': may become the hand video. 'video-other': a video the app only reads the sound of. */
export type DragKind = 'audio' | 'video' | 'video-other'

/** 'use': the file as it is (accompaniment or hand video). 'convert': its piano as the song. */
export type DropIntent = 'use' | 'convert'

/** From the MIME types a drag tells; null = not a sound file, or the browser does not say. */
export function dragKind(type: string): DragKind | null {
  if (/^audio\/(x-)?midi?$/.test(type)) return null
  if (type.startsWith('audio/')) return 'audio'
  if (/^video\/(mp4|quicktime|webm|x-m4v)$/.test(type)) return 'video'
  return type.startsWith('video/') ? 'video-other' : null
}

/** The areas the drop overlay offers, left to right. */
export function dropIntents(kind: DragKind, hasSong: boolean, canConvert: boolean): DropIntent[] {
  const use = kind === 'video' || (kind === 'audio' && hasSong)
  return [...(use ? (['use'] as const) : []), ...(canConvert ? (['convert'] as const) : [])]
}

/** Which of `count` areas side by side a pointer at `x` (share of the window's width) is over. */
export const areaAt = (x: number, count: number) => Math.max(0, Math.min(count - 1, Math.floor(x * count)))

// Noted as the drag events arrive, not after a render: a drop may follow the last one at once.
let dragged: { kind: DragKind | null; x: number } = { kind: null, x: 0 }
export const noteDrag = (kind: DragKind | null, x: number) => {
  dragged = { kind, x }
}

/** The area the file was dropped on; null = the overlay offered none. */
export function takeDropIntent(hasSong: boolean, canConvert: boolean): DropIntent | null {
  const { kind, x } = dragged
  dragged = { kind: null, x: 0 }
  if (!kind) return null
  const intents = dropIntents(kind, hasSong, canConvert)
  return intents[areaAt(x, intents.length)] ?? null
}

/** Whether a file is being dragged over the app's drop zone (`ui/Layout.tsx` reports it). */
export const useDropOver = create(() => false)
