// When and how a conversion's song may take the session's place: the decisions alone, apart from the stores.
import type { ParsedSong } from '../midi/types'
import type { Settings } from '../store'
import type { FileRef } from './types'

/** Something is under way that the song must not land in the middle of. */
export const landingHeld = (now: { handVideoSetup: boolean; saving: number; audioLoading: boolean }): boolean =>
  now.handVideoSetup || now.saving > 0 || now.audioLoading

/** What a landing can throw away. */
export type Work = { song: ParsedSong | null; settings: Settings; audio: ArrayBuffer | null }

/** A song from outside clears everything tied to the old one; one under its clip only the notes and their timing. */
const DISCARDED_UNDER_CLIP = ['midiOffsetSec', 'midiTrimStartSec', 'midiTrimEndSec', 'midiSpeedAutomation'] as const
const DISCARDED_BY_NEW_SONG = [
  ...DISCARDED_UNDER_CLIP,
  'settingsKeyframes',
  'userAudioOffsetSec',
  'userAudioTrimStartSec',
  'userAudioTrimEndSec',
  'handVideoOffsetSec',
  'handVideoTrimStartSec',
  'handVideoTrimEndSec',
] as const

/** Whether something the landing discards changed since the conversion started: then it asks first. */
export function discardsWork(before: Work, now: Work, underClip: boolean): boolean {
  // The same object unless edited (undo brings the old one back).
  if (now.song && now.song !== before.song) return true
  if (!underClip && now.audio !== before.audio) return true
  const keys = underClip ? DISCARDED_UNDER_CLIP : DISCARDED_BY_NEW_SONG
  return keys.some((k) => JSON.stringify(now.settings[k]) !== JSON.stringify(before.settings[k]))
}

/**
 * A file from outside, converted, starts a project of its own, not yet saved: ⌘S must not write it over the project
 * that was open. A clip's notes stay in their project. null = the project keeps its file and name.
 */
export const identityAfterLanding = (underClip: boolean, name: string): { currentFile: FileRef | null; projectName: string } | null =>
  underClip ? null : { currentFile: null, projectName: name }

/** Whether what a save wrote is still the session on screen (`songLoadId` at packing and when the write ended). */
export const savedSessionOpen = (loadAtPack: number, loadNow: number): boolean => loadAtPack === loadNow
