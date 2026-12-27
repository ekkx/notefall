// What a dragged audio / video file can be dropped as, and which of those areas the pointer is over.

import { create } from 'zustand'

/** 'video': may become the hand video. 'video-other': a video the app only reads the sound of. */
export type DragKind = 'audio' | 'video' | 'video-other'

/** 'use': the file as it is (accompaniment or hand video). 'sound': a video's sound as the accompaniment. 'convert': its piano as the song. */
export type DropIntent = 'use' | 'sound' | 'convert'

// The MIME types browsers give the files the app accepts (`AUDIO_EXTENSIONS`, `VIDEO_EXTENSIONS`,
// `SOUND_ONLY_VIDEO_EXTENSIONS`); any other sound or video would be refused after the drop.
const AUDIO_TYPE = /^audio\/(mpeg|mp3|wav|x-wav|wave|vnd\.wave|ogg|opus|mp4|m4a|x-m4a|aac|x-aac|vnd\.dlna\.adts|flac|x-flac|webm|aiff|x-aiff|x-caf)$/
const VIDEO_TYPE = /^video\/(mp4|quicktime|webm|x-m4v)$/
const SOUND_ONLY_VIDEO_TYPE = /^(video\/(x-matroska|matroska|mp2t|vnd\.dlna\.mpeg-tts|3gpp)|audio\/3gpp)$/

/** From the MIME types a drag tells; null = not a file the app takes, or the browser does not say. */
export function dragKind(type: string): DragKind | null {
  if (AUDIO_TYPE.test(type)) return 'audio'
  if (VIDEO_TYPE.test(type)) return 'video'
  return SOUND_ONLY_VIDEO_TYPE.test(type) ? 'video-other' : null
}

/** The areas the drop overlay offers, left to right. */
export function dropIntents(kind: DragKind, canConvert: boolean): DropIntent[] {
  const asItIs: DropIntent[] = kind === 'video' ? ['use', 'sound'] : kind === 'audio' ? ['use'] : ['sound']
  return canConvert ? [...asItIs, 'convert'] : asItIs
}

/** The drop overlay's tiles, in px: centred in the window, side by side. The overlay lays them out from these. */
export const TILE = { width: 240, height: 144, gap: 12 }

/**
 * The tile nearest a pointer at `x` (px) in a window `width` wide, of `count` tiles: the borders lie in the middle of
 * the gaps, and everything beyond an outer tile is that tile's.
 */
export function areaAt(x: number, count: number, width: number): number {
  const left = (width - (count * TILE.width + (count - 1) * TILE.gap)) / 2
  return Math.max(0, Math.min(count - 1, Math.floor((x - left + TILE.gap / 2) / (TILE.width + TILE.gap))))
}

// Noted as the drag events arrive, not after a render: a drop may follow the last one at once.
let dragged: { kind: DragKind | null; x: number; width: number } = { kind: null, x: 0, width: 0 }
export const noteDrag = (kind: DragKind | null, x: number, width: number) => {
  dragged = { kind, x, width }
}

/** The area the file was dropped on; null = the overlay offered none. */
export function takeDropIntent(canConvert: boolean): DropIntent | null {
  const { kind, x, width } = dragged
  dragged = { kind: null, x: 0, width: 0 }
  if (!kind) return null
  const intents = dropIntents(kind, canConvert)
  return intents[areaAt(x, intents.length, width)] ?? null
}

/** Whether a file is being dragged over the app's drop zone (`ui/Layout.tsx` reports it). */
export const useDropOver = create(() => false)
